import { useMemo, useState } from 'react'
import type { Allocations, Goal, Holding } from '../lib/types'
import { fmtDate, inr, inrShort } from '../lib/format'
import { computeGoalStats } from '../lib/goals'
import { classifyHolding, finishDateISO, monthsToReach } from '../lib/analysis'
import { useNavHistories } from '../lib/useNavHistory'
import {
  CHART_COLORS,
  dailyChangeSeries,
  portfolioValueSeries,
  toMs,
} from '../lib/charts'
import { DonutChart, GroupedBars, LineChart, ProgressRing } from './charts'
import { shortHoldingName } from '../lib/activity'
import { combineSameHoldings, countDuplicateGroups } from '../lib/holdingsMerge'
import { milestones, streak, todayInsight } from '../lib/insights'

/**
 * Engagement, honestly: one insight a day from real data, milestones that
 * actually happened, and a local-only check-in streak (no server).
 */
export function EngagementCards({
  holdings,
  goals,
  allocations,
  checkIns,
  allTimeHigh,
}: {
  holdings: Holding[]
  goals: Goal[]
  allocations: Allocations
  checkIns: string[]
  allTimeHigh: number | null
}) {
  const insight = todayInsight(holdings, goals, allocations)
  const totalCurrent = holdings.filter((h) => !h.valuePending).reduce((s, h) => s + h.currentValue, 0)
  const miles = milestones(holdings, goals, allocations, totalCurrent, allTimeHigh)
  const st = streak(checkIns)
  return (
    <div className="space-y-6">
      <ChartCard title="Today" sub="One plain-language insight a day, from your real numbers — never a generic tip.">
        {insight ? (
          <p className="text-sm leading-relaxed text-slate-700">{insight}</p>
        ) : (
          <ChartEmpty>
            No insight yet — import your Detailed CAS and your daily insight will show up here.
          </ChartEmpty>
        )}
      </ChartCard>

      <ChartCard title="Milestones" sub="Goals crossed, SIP anniversaries and new highs — only things that really happened.">
        {miles.length === 0 ? (
          <ChartEmpty>No milestones yet — they appear here as your goals progress and your SIPs age.</ChartEmpty>
        ) : (
          <ul className="space-y-2">
            {miles.map((m, i) => (
              <li key={`${m.date}-${i}`} className="flex items-start gap-3 rounded-xl border border-slate-100 bg-slate-50 px-3 py-2 text-sm leading-relaxed text-slate-700">
                <span className="shrink-0 font-semibold text-slate-900">{fmtDate(m.date)}</span>
                <span>{m.text}</span>
              </li>
            ))}
          </ul>
        )}
      </ChartCard>

      <ChartCard title="Check-in streak" sub="Days you opened the app and refreshed your NAV. Stored only on this device.">
        {st.days > 0 ? (
          <p className="text-sm leading-relaxed text-slate-700">
            <span className="text-2xl font-bold" style={{ color: 'var(--primary)' }}>{st.days}-day streak</span>
            {' — '}
            last check-in {st.last ? fmtDate(st.last) : '—'}. Open the app and refresh your NAV tomorrow to
            keep it going.
          </p>
        ) : (
          <p className="text-sm leading-relaxed text-slate-500">
            No streak yet — refresh your NAV today to start day 1. Your streak is just for you; it never
            leaves this device.
          </p>
        )}
      </ChartCard>
    </div>
  )
}

type Range = '1M' | '6M' | '1Y' | 'All'
const RANGE_DAYS: Record<Range, number> = { '1M': 30, '6M': 182, '1Y': 365, All: 36500 }

function shortDate(ms: number): string {
  return new Date(ms).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
}

function ChartCard({
  title,
  sub,
  children,
}: {
  title: string
  sub?: string
  children: React.ReactNode
}) {
  return (
    <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
      <h3 className="text-base font-bold text-slate-900">{title}</h3>
      {sub && <p className="mt-0.5 text-sm leading-relaxed text-slate-500">{sub}</p>}
      <div className="mt-4">{children}</div>
    </section>
  )
}

function ChartEmpty({ children }: { children: React.ReactNode }) {
  return (
    <p className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm leading-relaxed text-slate-500">
      {children}
    </p>
  )
}

/**
 * Dashboard visuals — all drawn from real NAV history (mfapi.in) × units and
 * CAS transactions. Nothing is faked: each chart says plainly when its data
 * is missing and what to do about it.
 */
export default function PortfolioCharts({
  holdings,
  goals,
  allocations,
}: {
  holdings: Holding[]
  goals: Goal[]
  allocations: Allocations
}) {
  const codes = useMemo(
    () => holdings.filter((h) => h.units != null && h.units > 0 && h.schemeCode != null).map((h) => h.schemeCode as number),
    [holdings],
  )
  const { data: hist, loading, failed } = useNavHistories(codes)
  const [range, setRange] = useState<Range>('1Y')
  const [donutMode, setDonutMode] = useState<'fund' | 'goal' | 'category'>('fund')
  const [combineFunds, setCombineFunds] = useState(true)
  const [donutSort, setDonutSort] = useState<'value' | 'name'>('value')
  const hasDuplicates = useMemo(() => countDuplicateGroups(holdings) > 0, [holdings])

  const valueSeries = useMemo(() => portfolioValueSeries(holdings, hist), [holdings, hist])
  const hasUnits = codes.length > 0
  const hasHistory = valueSeries.length > 1
  const hasTxns = holdings.some((h) => (h.transactions ?? []).length > 0)

  const ranged = useMemo(() => {
    const cutoff = Date.now() - RANGE_DAYS[range] * 24 * 3600 * 1000
    return valueSeries.filter((p) => toMs(p.date) >= cutoff || range === 'All')
  }, [valueSeries, range])

  const goalStats = useMemo(() => computeGoalStats(goals, holdings, allocations), [goals, holdings, allocations])
  const totalCurrent = holdings.filter((h) => !h.valuePending).reduce((s, h) => s + h.currentValue, 0)

  const donutSegments = useMemo(() => {
    let segs: { label: string; value: number; color: string }[]
    if (donutMode === 'fund') {
      const list = combineFunds ? combineSameHoldings(holdings, allocations, goals).holdings : holdings
      segs = list
        .filter((h) => !h.valuePending && h.currentValue > 0)
        .map((h, i) => ({ label: shortHoldingName(h.name), value: h.currentValue, color: CHART_COLORS[i % CHART_COLORS.length] }))
    } else if (donutMode === 'goal') {
      segs = goalStats
        .filter((s) => s.current > 0)
        .map((s, i) => ({ label: s.goal.name, value: s.current, color: CHART_COLORS[i % CHART_COLORS.length] }))
    } else {
      const sums: Record<string, number> = { equity: 0, debt: 0, gold: 0 }
      for (const h of holdings) if (!h.valuePending) sums[classifyHolding(h)] += h.currentValue
      const labels: Record<string, string> = { equity: 'Equity', debt: 'Debt / Liquid', gold: 'Gold' }
      const colors: Record<string, string> = { equity: '#3b82f6', debt: '#22c55e', gold: '#f59e0b' }
      segs = Object.entries(sums)
        .filter(([, v]) => v > 0)
        .map(([k, v]) => ({ label: labels[k], value: v, color: colors[k] }))
    }
    return [...segs].sort((a, b) =>
      donutSort === 'value' ? b.value - a.value : a.label.localeCompare(b.label),
    )
  }, [donutMode, holdings, goalStats, combineFunds, allocations, goals, donutSort])

  const dayChanges = useMemo(() => dailyChangeSeries(holdings, hist, 30), [holdings, hist])

  return (
    <div className="space-y-6">
      {/* Portfolio value over time */}
      <ChartCard
        title="Portfolio value over time"
        sub="Your actual value each day, from real NAVs × your units. The second line is what you put in (from your CAS transactions)."
      >
        {!hasUnits ? (
          <ChartEmpty>
            No chart yet — import your Detailed CAS so we can draw your portfolio&rsquo;s history from real
            NAVs. We never draw made-up numbers.
          </ChartEmpty>
        ) : loading ? (
          <p className="text-sm text-slate-500">Loading NAV history…</p>
        ) : !hasHistory ? (
          <ChartEmpty>
            {failed.length > 0
              ? `NAV history failed to load for ${failed.length} fund${failed.length === 1 ? '' : 's'} — check your connection and tap Refresh NAV.`
              : 'Not enough NAV history yet to draw a line — try again after a NAV refresh.'}
          </ChartEmpty>
        ) : (
          <>
            <div className="mb-3 flex gap-2" role="group" aria-label="Chart range">
              {(['1M', '6M', '1Y', 'All'] as Range[]).map((r) => (
                <button
                  key={r}
                  onClick={() => setRange(r)}
                  aria-pressed={range === r}
                  className="rounded-full px-3.5 py-1.5 text-xs font-semibold"
                  style={
                    range === r
                      ? { background: 'var(--gradient-brand)', color: '#fff', boxShadow: 'var(--shadow-glow)' }
                      : { border: '1px solid var(--card-border)', color: 'var(--text-secondary)', background: 'var(--card-bg)' }
                  }
                >
                  {r}
                </button>
              ))}
            </div>
            <LineChart
              height={220}
              yFmt={(n) => inrShort(n)}
              tooltipYFmt={(n) => inr(n)}
              xFmt={shortDate}
              showDiff={hasTxns}
              series={[
                {
                  label: 'Value',
                  color: 'var(--primary)',
                  area: true,
                  points: ranged.map((p) => ({ x: toMs(p.date), y: p.value })),
                },
                ...(hasTxns
                  ? [
                      {
                        label: 'You put in',
                        color: '#9ca3af',
                        dashed: true,
                        points: ranged.filter((p) => p.invested != null).map((p) => ({ x: toMs(p.date), y: p.invested as number })),
                      },
                    ]
                  : []),
              ]}
            />
            {!hasTxns && (
              <p className="mt-2 text-sm text-slate-500">
                The &ldquo;you put in&rdquo; line needs your CAS transactions — import your Detailed CAS to see
                it.
              </p>
            )}
          </>
        )}
      </ChartCard>

      {/* Asset allocation donut */}
      <ChartCard title="Where your money sits" sub="Tap a slice to highlight it. Switch between by fund, by goal, or by type (equity / debt / gold).">
        {totalCurrent <= 0 ? (
          <ChartEmpty>Add a fund or import a CAS and your allocation will show up here.</ChartEmpty>
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2" role="group" aria-label="Allocation view">
              <div className="flex gap-2">
                {([
                  ['fund', 'By fund'],
                  ['goal', 'By goal'],
                  ['category', 'By type'],
                ] as const).map(([m, label]) => (
                  <button
                    key={m}
                    onClick={() => setDonutMode(m)}
                    aria-pressed={donutMode === m}
                    className="rounded-full px-3.5 py-1.5 text-xs font-semibold"
                    style={
                      donutMode === m
                        ? { background: 'var(--gradient-brand)', color: '#fff', boxShadow: 'var(--shadow-glow)' }
                        : { border: '1px solid var(--card-border)', color: 'var(--text-secondary)', background: 'var(--card-bg)' }
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDonutSort((s) => (s === 'value' ? 'name' : 'value'))}
                  className="rounded-full border px-3 py-1.5 text-xs font-semibold"
                  style={{ borderColor: 'var(--card-border)', color: 'var(--text-secondary)', background: 'var(--card-bg)' }}
                  title="Toggle sort order"
                >
                  Sort: {donutSort === 'value' ? 'Value ↓' : 'Name A–Z'}
                </button>
                {donutMode === 'fund' && hasDuplicates && (
                  <button
                    type="button"
                    onClick={() => setCombineFunds((v) => !v)}
                    aria-pressed={combineFunds}
                    className="rounded-full border px-3 py-1.5 text-xs font-semibold"
                    style={
                      combineFunds
                        ? { borderColor: 'var(--accent-border)', background: 'var(--accent-soft)', color: 'var(--primary)' }
                        : { borderColor: 'var(--card-border)', color: 'var(--text-secondary)', background: 'var(--card-bg)' }
                    }
                  >
                    {combineFunds ? '✓ Combined (Demat + Non-Demat)' : 'Combine same fund'}
                  </button>
                )}
              </div>
            </div>
            {donutSegments.length === 0 ? (
              <ChartEmpty>Nothing allocated yet — link your funds to goals from the Holdings tab.</ChartEmpty>
            ) : (
              <DonutChart segments={donutSegments} centreLabel="Total value" centreValue={inr(totalCurrent)} valueFmt={inr} />
            )}
          </>
        )}
      </ChartCard>

      {/* Goal progress rings */}
      <ChartCard title="Goal progress" sub="Each ring is one goal — how far along it is, what's left, and when it finishes at your current SIP.">
        {goalStats.length === 0 ? (
          <ChartEmpty>
            No goals yet — create a goal and its progress ring will show up here.
          </ChartEmpty>
        ) : (
          <div className="flex flex-wrap gap-x-6 gap-y-5">
            {goalStats.map((s) => {
              const finishMonths = s.gap <= 0 ? 0 : monthsToReach(s.current, s.goal.targetAmount, s.goal.monthlySip ?? 0)
              const finish = s.gap <= 0 ? null : finishDateISO(finishMonths)
              return (
                <div key={s.goal.id} className="flex flex-col items-center">
                  <ProgressRing
                    pct={s.progressPct}
                    label={s.goal.name}
                    sub={`${inrShort(s.current)} of ${inrShort(s.goal.targetAmount)}`}
                  />
                  <p className="mt-1 max-w-[140px] text-center text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    {s.gap <= 0 ? 'Goal reached.' : `${inrShort(s.gap)} to go${finish ? ` · finishes ~${fmtDate(finish)}` : ''}`}
                  </p>
                </div>
              )
            })}
          </div>
        )}
      </ChartCard>

      {/* Daily change, last 30 days */}
      <ChartCard title="Daily change — last 30 days" sub="How much your portfolio moved each day, from NAV changes. Green is up, red is down. Tap a day to see the amount.">
        {dayChanges.length === 0 ? (
          <ChartEmpty>
            {hasUnits
              ? 'No daily moves to draw yet — tap Refresh NAV to fetch two days of NAVs.'
              : 'Import your Detailed CAS (with units) and your daily moves will show up here.'}
          </ChartEmpty>
        ) : (
          <GroupedBars
            height={180}
            yFmt={(n) => inrShort(n)}
            groups={dayChanges.map((d) => ({
              label: shortDate(toMs(d.date)),
              bars: [{ label: 'Change', value: d.change, color: d.change >= 0 ? 'var(--success)' : 'var(--error)' }],
            }))}
          />
        )}
      </ChartCard>
    </div>
  )
}
