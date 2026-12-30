import { useMemo, useState } from 'react'
import type { Holding } from '../lib/types'
import { inr, inrShort, signedInr } from '../lib/format'
import { useNavHistories } from '../lib/useNavHistory'
import { mergeNavPoints, snapshotNavPoints, storedNavPoints, type NavSnapshots } from '../lib/nav'
import { portfolioValueSeries, toMs } from '../lib/charts'
import {
  PROFIT_RANGES,
  dailyProfitSeries,
  dailyProfitSummary,
  profitLegendParts,
  sliceDailyProfitRange,
  type ProfitRange,
} from '../lib/profitChart'
import { LineChart } from './charts'
import { profitAxisTickCount } from '../lib/chartAxis'
import { shortHoldingName } from '../lib/activity'

type ChartMode = 'growth' | 'nav' | 'profit'

const fmtDate = (ms: number) =>
  new Date(ms).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' })

/** Axis ticks stay short ("15 Dec") so dates never overlap at phone width;
 *  the tooltip keeps the full date. */
const fmtTickDate = (ms: number) =>
  new Date(ms).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })

type ProfitChartStyle = 'bars' | 'line'
const STYLE_KEY = 'mf-profit-chart-style'
const savedStyle = (): ProfitChartStyle => {
  try {
    return sessionStorage.getItem(STYLE_KEY) === 'line' ? 'line' : 'bars'
  } catch {
    return 'bars'
  }
}

/** Per-holding Growth / P&L (Value vs Invested), Profit-only, and 12M NAV chart. */
export default function HoldingChart({ holding, navSnapshots, navGapCheckedThrough }: { holding: Holding; navSnapshots?: NavSnapshots; navGapCheckedThrough?: string | null }) {
  const [mode, setMode] = useState<ChartMode>('growth')
  const [range, setRange] = useState<ProfitRange>('1W')
  const [chartStyle, setChartStyle] = useState<ProfitChartStyle>(savedStyle)
  const flipStyle = () =>
    setChartStyle((cur) => {
      const next = cur === 'bars' ? 'line' : 'bars'
      try {
        sessionStorage.setItem(STYLE_KEY, next)
      } catch {
        /* session memory is a nicety, never a blocker */
      }
      return next
    })
  const { data, loading } = useNavHistories(holding.schemeCode != null ? [holding.schemeCode] : [])
  // History source can lag the stored AMFI pair — merge it in so Growth,
  // Profit and NAV modes all end at the latest stored NAV date.
  const hist = useMemo(
    () =>
      holding.schemeCode != null
        ? mergeNavPoints(data[holding.schemeCode] ?? [], [
            ...snapshotNavPoints(navSnapshots, holding.schemeCode),
            ...storedNavPoints(holding),
          ])
        : [],
    [data, holding, navSnapshots],
  )

  const year = useMemo(() => {
    const cutoff = Date.now() - 365 * 24 * 3600 * 1000
    return hist.filter((p) => toMs(p.date) >= cutoff)
  }, [hist])

  const change1y = useMemo(() => {
    if (year.length < 2) return null
    const first = year[0].nav
    const last = year[year.length - 1].nav
    return first > 0 ? ((last - first) / first) * 100 : null
  }, [year])

  const growthSeries = useMemo(() => {
    if (holding.schemeCode == null || hist.length === 0) return []
    const pts = portfolioValueSeries([holding], { [holding.schemeCode]: hist })
    if (pts.length === 0) return []
    const firstTxnDate = (holding.transactions ?? [])
      .map((t) => t.date)
      .sort()[0]
    if (!firstTxnDate) return pts.slice(-260)
    return pts.filter((p) => p.date >= firstTxnDate)
  }, [holding, hist])

  const fullProfit = useMemo(() => {
    const pts = dailyProfitSeries(holding, hist)
    // Weekdays already backfill-checked with no NAV anywhere are market
    // holidays (e.g. 25 Dec), not missing data — don't flag those bars.
    if (!navGapCheckedThrough) return pts
    return pts.map((pt) => ({
      ...pt,
      missingWeekdays: (pt.missingWeekdays ?? []).filter((d) => d > navGapCheckedThrough),
    }))
  }, [holding, hist, navGapCheckedThrough])
  const profitSlice = useMemo(
    () => sliceDailyProfitRange(fullProfit, range),
    [fullProfit, range],
  )
  const profitSummary = useMemo(
    () => dailyProfitSummary(profitSlice.points),
    [profitSlice],
  )
  const profitByMs = useMemo(() => {
    const m = new Map<number, { date: string; profit: number; navPct: number | null; prevDate?: string; missingWeekdays?: string[] }>()
    for (const p of profitSlice.points) m.set(toMs(p.date), p)
    return m
  }, [profitSlice])

  if (holding.schemeCode == null) {
    return (
      <p className="mt-2 text-sm leading-relaxed text-[var(--muted)]">
        Link this fund to a scheme (Holdings → Link NAV scheme) to see its Growth, Profit/Loss, and NAV chart.
      </p>
    )
  }
  if (loading) return <p className="mt-2 text-sm text-[var(--muted)]">Loading NAV &amp; growth history…</p>
  if (hist.length < 2) {
    return (
      <p className="mt-2 text-sm leading-relaxed text-[var(--muted)]">
        NAV history didn&rsquo;t load for this fund — check your connection and click Refresh NAV.
      </p>
    )
  }

  const toggle = (id: ChartMode, label: string) => (
    <button
      type="button"
      key={id}
      onClick={() => setMode(id)}
      aria-pressed={mode === id}
      className={`rounded-full px-3 text-xs font-semibold ${
        mode === id ? '' : 'border border-[var(--border-strong)] bg-[var(--card-bg)] text-[var(--text-secondary)]'
      }`}
      style={
        mode === id
          ? { minHeight: 44, background: 'var(--primary)', color: 'var(--on-primary)' }
          : { minHeight: 44 }
      }
    >
      {label}
    </button>
  )

  const rangeLabel = PROFIT_RANGES.find((r) => r.id === range)?.label ?? range
  const latestWord = profitSummary?.latestSinceDate
    ? `Latest move since ${fmtTickDate(toMs(profitSummary.latestSinceDate))}`
    : profitSummary && profitSummary.latest < 0
      ? 'Latest day loss'
      : 'Latest day'

  return (
    <div className="gt-chart">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm" style={{ color: 'var(--text-secondary)' }}>
          {mode === 'growth' && <>Growth &amp; Profit/Loss</>}
          {mode === 'profit' && <>Daily profit — each day&rsquo;s gain or loss, no principal</>}
          {mode === 'nav' && (
            <>
              NAV, last 12 months
              {change1y != null && (
                <>
                  {' — '}
                  <strong style={{ color: change1y >= 0 ? 'var(--success)' : 'var(--error)' }}>
                    {change1y >= 0 ? '+' : ''}{change1y.toFixed(1)}% in 1Y
                  </strong>
                </>
              )}
            </>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {toggle('growth', 'Growth & P/L')}
          {toggle('profit', 'Profit')}
          {toggle('nav', 'NAV (12M)')}
        </div>
      </div>

      {mode === 'profit' && (
        <>
          <div className="mb-2 flex flex-wrap items-center gap-1.5" role="group" aria-label="Profit chart range">
            {PROFIT_RANGES.map((r) => (
              <button
                type="button"
                key={r.id}
                onClick={() => setRange(r.id)}
                aria-pressed={range === r.id}
                className={`rounded-full px-3.5 text-xs font-semibold ${
                  range === r.id
                    ? ''
                    : 'border border-[var(--border-strong)] bg-[var(--card-bg)] text-[var(--text-secondary)]'
                }`}
                style={
                  range === r.id
                    ? { minHeight: 44, background: 'var(--highlight)', color: 'var(--text-primary)', border: '1.5px solid var(--primary)' }
                    : { minHeight: 44 }
                }
              >
                {r.label}
              </button>
            ))}
            <button
              type="button"
              onClick={flipStyle}
              aria-pressed={chartStyle === 'line'}
              aria-label={chartStyle === 'bars' ? 'Convert bar graph to line graph' : 'Convert line graph to bar graph'}
              className="ml-auto flex items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--card-bg)] px-3.5 text-xs font-semibold text-[var(--text-secondary)]"
              style={{ minHeight: 44 }}
            >
              <span aria-hidden="true">{chartStyle === 'bars' ? '╱╲' : '▮▮▮'}</span>
              {chartStyle === 'bars' ? 'Line graph' : 'Bar graph'}
            </button>
          </div>
          {profitSummary && profitSlice.points.length >= 1 ? (
            <div className="mb-2 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              <p>
                {profitSummary.total >= 0 ? 'Total profit' : 'Total loss'}{' '}
                {profitSlice.sinceFirstInvestment
                  ? `since first investment (${fmtDate(toMs(profitSlice.points[0].date))})`
                  : `in last ${rangeLabel}`}
                {': '}
                <strong style={{ color: profitSummary.total >= 0 ? 'var(--success)' : 'var(--error)' }}>
                  {signedInr(profitSummary.total)}
                </strong>
                {profitSummary.growthPct != null && (
                  <>
                    {' '}
                    (
                    <strong style={{ color: profitSummary.growthPct >= 0 ? 'var(--success)' : 'var(--error)' }}>
                      {profitSummary.growthPct >= 0 ? '+' : ''}
                      {profitSummary.growthPct.toFixed(1)}%
                    </strong>{' '}
                    of holding value at period start)
                  </>
                )}
                {' · '}
                {latestWord}{' '}
                <strong style={{ color: profitSummary.latest >= 0 ? 'var(--success)' : 'var(--error)' }}>
                  {signedInr(profitSummary.latest)}
                </strong>
              </p>
              <p>
                {profitSummary.bestLabel} {fmtDate(toMs(profitSummary.best.date))}{' '}
                <strong style={{ color: profitSummary.best.profit >= 0 ? 'var(--success)' : 'var(--error)' }}>
                  {signedInr(profitSummary.best.profit)}
                </strong>
                {' · '}
                {profitSummary.worstLabel} {fmtDate(toMs(profitSummary.worst.date))}{' '}
                <strong style={{ color: profitSummary.worst.profit >= 0 ? 'var(--success)' : 'var(--error)' }}>
                  {signedInr(profitSummary.worst.profit)}
                </strong>
              </p>
              {/* Profit/loss day counts live in the legend strip under
                  the chart (with totals) — not repeated here. Flat days
                  have no legend side, so they stay as a note. */}
              {profitSummary.flatDays > 0 && (
                <p>
                  {profitSummary.flatDays} flat {profitSummary.flatDays === 1 ? 'day' : 'days'} in this period
                </p>
              )}
            </div>
          ) : null}
          {/liquid|overnight/i.test(holding.name) && (
            <p className="mb-2 text-xs" style={{ color: 'var(--text-muted)' }}>
              Liquid funds earn daily — NAV is published on holidays and weekends too, so
              those bars are real published NAVs, not filled-in days.
            </p>
          )}
          {profitSlice.points.some((pt) => (pt.missingWeekdays?.length ?? 0) > 0) && (
            <p className="mb-2 text-xs" style={{ color: 'var(--text-muted)' }}>
              Some weekday NAVs are missing from available history — those bars show the move
              since the previous NAV date, not one day. Nothing is filled in.
            </p>
          )}
        </>
      )}

      {mode === 'growth' && growthSeries.length >= 2 ? (
        <LineChart
          key={`${holding.id}-growth`}
          height={200}
          yFmt={(n) => inrShort(n)}
          tooltipYFmt={(n) => inr(n)}
          xFmt={fmtDate}
          xTickFmt={fmtTickDate}
          showDiff={growthSeries.some((p) => p.invested != null)}
          series={[
            {
              label: 'Value',
              color: 'var(--chart-value)',
              area: true,
              points: growthSeries.map((p) => ({ x: toMs(p.date), y: p.value })),
            },
            ...(growthSeries.some((p) => p.invested != null)
              ? [
                  {
                    label: 'Invested',
                    color: 'var(--chart-muted-line)',
                    dashed: true,
                    points: growthSeries
                      .filter((p) => p.invested != null)
                      .map((p) => ({ x: toMs(p.date), y: p.invested as number })),
                  },
                ]
              : []),
          ]}
        />
      ) : mode === 'profit' ? (
        profitSlice.points.length >= 1 ? (
          <LineChart
            key={`${holding.id}-${range}-${chartStyle}`}
            height={200}
            yFmt={(n) => inrShort(n)}
            tooltipYFmt={(n) => signedInr(n)}
            xFmt={fmtDate}
            xTickFmt={fmtTickDate}
            xTickCount={profitAxisTickCount(range)}
            cleanDateAxis
            zeroBaseline
            tooltipNote={(x) => {
              const p = profitByMs.get(x)
              if (!p || p.navPct == null) return null
              const since =
                (p.missingWeekdays?.length ?? 0) > 0 && p.prevDate
                  ? `since ${fmtTickDate(toMs(p.prevDate))} (${p.missingWeekdays!.map((d) => fmtTickDate(toMs(d))).join(', ')} NAV missing)`
                  : 'that day'
              return (
                <div>{`NAV ${p.navPct >= 0 ? '+' : ''}${p.navPct.toFixed(2)}% ${since}`}</div>
              )
            }}
            series={[
              {
                label: 'Day profit',
                color: 'var(--success)',
                bars: chartStyle === 'bars',
                area: chartStyle === 'line',
                signSplit: true,
                positiveLabel: 'Day profit',
                negativeLabel: 'Day loss',
                // Legend strip = chart key with real numbers: day
                // count + total per side, recomputed per range.
                ...(profitSummary
                  ? {
                      positiveLegend: profitLegendParts(profitSummary).positive,
                      negativeLegend: profitLegendParts(profitSummary).negative,
                    }
                  : {}),
                points: profitSlice.points.map((p) => ({ x: toMs(p.date), y: p.profit })),
              },
            ]}
          />
        ) : (
          <p className="mt-2 text-sm leading-relaxed text-[var(--muted)]">
            Not enough daily profit history in this range yet — daily profit needs at least
            two NAV days after your first investment. Try a longer range.
          </p>
        )
      ) : (
        <LineChart
          key={`${holding.id}-nav`}
          height={180}
          yFmt={(n) => `₹${n.toFixed(2)}`}
          tooltipYFmt={(n) => `₹${n.toFixed(2)}`}
          xFmt={(ms) => new Date(ms).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
          series={[
            {
              label: shortHoldingName(holding.name),
              color: 'var(--chart-value)',
              area: true,
              points: year.map((p) => ({ x: toMs(p.date), y: p.nav })),
            },
          ]}
        />
      )}
    </div>
  )
}
