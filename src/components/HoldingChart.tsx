import { useMemo, useState } from 'react'
import type { Holding } from '../lib/types'
import { inr, inrShort, signedInr } from '../lib/format'
import { useNavHistories } from '../lib/useNavHistory'
import { portfolioValueSeries, toMs } from '../lib/charts'
import {
  PROFIT_RANGES,
  profitDayDifference,
  profitRangeSummary,
  profitSeries,
  sliceProfitRange,
  type ProfitRange,
} from '../lib/profitChart'
import { LineChart } from './charts'
import { shortHoldingName } from '../lib/activity'

type ChartMode = 'growth' | 'nav' | 'profit'

const fmtDate = (ms: number) =>
  new Date(ms).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' })

/** Per-holding Growth / P&L (Value vs Invested), Profit-only, and 12M NAV chart. */
export default function HoldingChart({ holding }: { holding: Holding }) {
  const [mode, setMode] = useState<ChartMode>('growth')
  const [range, setRange] = useState<ProfitRange>('1Y')
  const { data, loading } = useNavHistories(holding.schemeCode != null ? [holding.schemeCode] : [])
  const hist = holding.schemeCode != null ? data[holding.schemeCode] ?? [] : []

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

  const fullProfit = useMemo(() => profitSeries(growthSeries), [growthSeries])
  const profitSlice = useMemo(
    () => sliceProfitRange(fullProfit, range),
    [fullProfit, range],
  )
  const profitSummary = useMemo(
    () => profitRangeSummary(profitSlice.points),
    [profitSlice],
  )
  const profitByMs = useMemo(() => {
    const m = new Map<number, { date: string; profit: number; pct: number | null }>()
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
  const summaryWord = profitSummary && profitSummary.change < 0 ? 'Loss grew by' : 'Profit'
  const currentWord = profitSummary && profitSummary.current < 0 ? 'Loss' : 'Profit'

  return (
    <div className="gt-chart">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm" style={{ color: 'var(--text-secondary)' }}>
          {mode === 'growth' && <>Growth &amp; Profit/Loss</>}
          {mode === 'profit' && <>Profit only — value minus invested, no principal</>}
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
          </div>
          {profitSummary && profitSlice.points.length >= 2 ? (
            <p className="mb-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
              {summaryWord}{' '}
              <strong style={{ color: profitSummary.change >= 0 ? 'var(--success)' : 'var(--error)' }}>
                {signedInr(profitSummary.change)}
              </strong>{' '}
              {profitSlice.sinceFirstInvestment
                ? `since first investment (${fmtDate(toMs(profitSlice.points[0].date))})`
                : `in last ${rangeLabel}`}
              {' · '}
              {currentWord} now{' '}
              <strong style={{ color: profitSummary.current >= 0 ? 'var(--success)' : 'var(--error)' }}>
                {signedInr(profitSummary.current)}
                {profitSummary.currentPct != null &&
                  ` (${profitSummary.currentPct >= 0 ? '+' : ''}${profitSummary.currentPct.toFixed(1)}% of invested)`}
              </strong>
            </p>
          ) : null}
          {profitSlice.points.length >= 2 && profitSlice.maxGapDays > 10 && (
            <p className="mb-2 text-xs" style={{ color: 'var(--text-muted)' }}>
              NAV history has gaps in this range — showing the available days only, nothing filled in.
            </p>
          )}
        </>
      )}

      {mode === 'growth' && growthSeries.length >= 2 ? (
        <LineChart
          height={200}
          yFmt={(n) => inrShort(n)}
          tooltipYFmt={(n) => inr(n)}
          xFmt={fmtDate}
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
        profitSlice.points.length >= 2 ? (
          <LineChart
            height={200}
            yFmt={(n) => inrShort(n)}
            tooltipYFmt={(n) => signedInr(n)}
            xFmt={fmtDate}
            zeroBaseline
            tooltipNote={(x) => {
              const p = profitByMs.get(x)
              if (!p) return null
              const diff = profitDayDifference(fullProfit, p.date)
              if (p.pct == null && diff == null) return null
              const rounded = diff == null ? null : Math.round(diff)
              return (
                <>
                  {p.pct != null && (
                    <div>{`${p.pct >= 0 ? '+' : ''}${p.pct.toFixed(1)}% of invested on this day`}</div>
                  )}
                  {rounded != null &&
                    (rounded === 0 ? (
                      <div>No change vs previous day</div>
                    ) : (
                      <div
                        className="font-semibold tabular-nums"
                        style={{ color: rounded > 0 ? 'var(--success)' : 'var(--error)' }}
                      >
                        {rounded > 0 ? '▲' : '▼'} {signedInr(rounded)} vs previous day
                      </div>
                    ))}
                </>
              )
            }}
            series={[
              {
                label: 'Profit',
                color: 'var(--success)',
                area: true,
                signSplit: true,
                points: profitSlice.points.map((p) => ({ x: toMs(p.date), y: p.profit })),
              },
            ]}
          />
        ) : (
          <p className="mt-2 text-sm leading-relaxed text-[var(--muted)]">
            Not enough daily profit history in this range yet — profit needs at least two NAV
            days after your first investment. Try a longer range.
          </p>
        )
      ) : (
        <LineChart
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
