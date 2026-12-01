import type { Allocations, Goal, GoalEvent, Holding } from '../lib/types'
import { fmtDate, inr, inrShort, localDateString, pct } from '../lib/format'
import { computeGoalStats } from '../lib/goals'
import { CPI_META, realGain, realXirr } from '../lib/cpi'
import { extractSipsFromHoldings, totalMonthlySip, upcomingSipsNext30Days } from '../lib/sips'
import { finishDateISO, monthsToReach } from '../lib/analysis'
import ActivityFeed from './ActivityFeed'
import Explain from './Explain'
import PortfolioCharts, { EngagementCards } from './PortfolioCharts'
import { useNavHistories } from '../lib/useNavHistory'
import { portfolioValueSeries } from '../lib/charts'
import { useMemo } from 'react'

/**
 * Selected-goal card — the ONLY place the selected goal's amount lives
 * (the header shows no value). Picked with the goal-selector chips above.
 */
function SelectedGoalCard({
  goals,
  holdings,
  allocations,
  selectedGoalId,
}: {
  goals: Goal[]
  holdings: Holding[]
  allocations: Allocations
  selectedGoalId: string | null
}) {
  const stats = computeGoalStats(goals, holdings, allocations)
  const sel = stats.find((s) => s.goal.id === selectedGoalId) ?? stats[0]
  if (!sel) return null
  const g = sel.goal
  const finishMonths = sel.gap <= 0 ? 0 : monthsToReach(sel.current, g.targetAmount, g.monthlySip ?? 0)
  const finish = sel.gap <= 0 ? null : finishDateISO(finishMonths)
  return (
    <div
      className="rounded-3xl border p-5 shadow-sm"
      style={{ background: 'var(--gradient-surface)', borderColor: 'var(--card-border)', boxShadow: 'var(--shadow-md)' }}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
            Selected goal
          </p>
          <p className="mt-1 text-lg font-bold" style={{ color: 'var(--text-primary)' }}>{g.name}</p>
        </div>
        <p className="text-right text-sm" style={{ color: 'var(--text-secondary)' }}>
          <span className="block text-xl font-bold" style={{ color: 'var(--text-primary)' }}>
            {inr(sel.current)}
          </span>
          of {inrShort(g.targetAmount)} · {pct(sel.progressPct)} done
        </p>
      </div>
      <div className="mt-3 h-2.5 overflow-hidden rounded-full" style={{ background: 'var(--input-bg)' }}>
        <div
          className="animate-bar h-full rounded-full"
          style={{ width: `${Math.min(100, sel.progressPct)}%`, background: 'var(--gradient-brand)' }}
        />
      </div>
      <p className="mt-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
        {sel.gap <= 0 ? (
          <>Goal reached — well done.</>
        ) : (
          <>
            {inr(sel.gap)} to go. At {inr(g.monthlySip ?? 0)}/month you finish around{' '}
            <strong style={{ color: 'var(--text-primary)' }}>{finish ? fmtDate(finish) : '—'}</strong>
            {sel.sipAt10 > (g.monthlySip ?? 0) && (
              <> — or put in {inr(Math.ceil(sel.sipAt10))}/month to get there on time.</>
            )}
          </>
        )}
      </p>
    </div>
  )
}

// Colour rule for values (30 Nov 2026 — a +20.77% XIRR was showing in red and
// reading as a loss): neutral amounts use the default text colour; signed
// performance (gain, XIRR, 1-day change) is green when >= 0 and red when < 0;
// red is never used for a plain amount. Brand red is for buttons/links only —
// note text-indigo-600 renders as brand red via the index.css override, so it
// must never be used on a number.
function StatCard({
  label,
  value,
  accent,
}: {
  label: string
  value: string
  accent?: 'green' | 'red' | 'neutral'
}) {
  const color =
    accent === 'green'
      ? 'text-emerald-600'
      : accent === 'red'
        ? 'text-rose-600'
        : 'text-slate-900'
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm sm:p-5">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 sm:text-xs">{label}</p>
      <p className={`mt-1.5 break-words text-lg font-bold sm:mt-2 sm:text-2xl ${color}`}>{value}</p>
    </div>
  )
}

/** Compact row that jumps to another tab — replaces the full goal-rings row and holdings table. */
function NavLinkRow({
  title,
  summary,
  onGo,
  ariaLabel,
}: {
  title: string
  summary: string
  onGo?: () => void
  ariaLabel: string
}) {
  return (
    <button
      type="button"
      onClick={() => onGo?.()}
      aria-label={ariaLabel}
      className="flex w-full items-center justify-between gap-3 rounded-2xl border px-4 py-3.5 text-left shadow-sm"
      style={{ background: 'var(--card-bg)', borderColor: 'var(--card-border)' }}
    >
      <span className="min-w-0">
        <span className="block text-sm font-bold" style={{ color: 'var(--text-primary)' }}>{title}</span>
        <span className="mt-0.5 block truncate text-xs" style={{ color: 'var(--text-secondary)' }}>{summary}</span>
      </span>
      <span aria-hidden className="shrink-0 text-lg font-bold" style={{ color: 'var(--primary)' }}>→</span>
    </button>
  )
}

export default function Dashboard({
  holdings,
  goals,
  allocations,
  selectedGoalId,
  goalEvents,
  checkIns,
  snapshotXirr,
  liveXirr,
  lastNavRefresh,
  navFailedFunds,
  onImportCas,
  onAddFund,
  onCreateGoal,
  onRefreshNav,
  refreshing,
  onGoGoals,
  onGoFunds,
}: {
  holdings: Holding[]
  goals: Goal[]
  allocations: Allocations
  selectedGoalId: string | null
  goalEvents: GoalEvent[]
  checkIns: string[]
  snapshotXirr: number
  liveXirr: number | null
  lastNavRefresh?: string | null
  navFailedFunds?: string[]
  onRefreshNav: () => void
  refreshing: boolean
  onImportCas: () => void
  onAddFund: () => void
  onCreateGoal: () => void
  onGoGoals?: () => void
  onGoFunds?: () => void
}) {
  const invested = holdings.reduce((s, h) => s + h.invested, 0)
  const pendingInvested = holdings.filter((h) => h.valuePending).reduce((s, h) => s + h.invested, 0)
  const knownInvested = invested - pendingInvested
  const current = holdings.filter((h) => !h.valuePending).reduce((s, h) => s + h.currentValue, 0)
  const gain = current - knownInvested
  const gainPct = knownInvested > 0 ? (gain / knownInvested) * 100 : 0
  const isEmpty = holdings.length === 0
  // All-time high for the milestones card — from the same cached NAV histories
  // the charts use (no extra network cost).
  const codes = useMemo(
    () => holdings.filter((h) => h.units != null && h.units > 0 && h.schemeCode != null).map((h) => h.schemeCode as number),
    [holdings],
  )
  const { data: hist } = useNavHistories(codes)
  const allTimeHigh = useMemo(() => {
    const series = portfolioValueSeries(holdings, hist)
    return series.length > 0 ? Math.max(...series.map((p) => p.value)) : null
  }, [holdings, hist])
  // Goal totals for the compact "Goals →" link row (rings live on the Goals tab now).
  const goalTotals = useMemo(() => {
    const stats = computeGoalStats(goals, holdings, allocations)
    return {
      count: stats.length,
      current: stats.reduce((s, x) => s + x.current, 0),
      target: stats.reduce((s, x) => s + x.goal.targetAmount, 0),
    }
  }, [goals, holdings, allocations])

  return (
    <div className="space-y-6">
      {isEmpty && (
        <div className="rounded-3xl border border-slate-200 bg-white p-6 text-center shadow-sm sm:p-8">
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full text-2xl" style={{ background: 'var(--accent-soft)', color: 'var(--primary)' }} aria-hidden>
            ↑
          </div>
          <p className="text-lg font-bold text-slate-900">Start your tracker</p>
          <p className="mx-auto mt-1 max-w-md text-sm leading-relaxed text-slate-500">
            Upload your Detailed CAS or add a fund to start — nothing is pre-filled. Your holdings,
            goals and returns will appear here once you add them.
          </p>
          <div className="mt-4">
            <button onClick={onImportCas} className="w-full rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white sm:w-auto">
              Import CAS
            </button>
            <p className="mt-3 text-sm" style={{ color: 'var(--text-secondary)' }}>
              or{' '}
              <button onClick={onAddFund} className="font-semibold underline" style={{ color: 'var(--primary)' }}>
                add a fund manually
              </button>
              {' '}·{' '}
              <button onClick={onCreateGoal} className="font-semibold underline" style={{ color: 'var(--primary)' }}>
                create a goal first
              </button>
            </p>
          </div>
        </div>
      )}

      {/* Desktop two-column: left = KPIs + charts, right = goals/SIPs/feed/engagement. Mobile stays single column. */}
      <div className="grid gap-6 lg:grid-cols-5">
        <div className="min-w-0 space-y-6 lg:col-span-3">
          <div className="grid grid-cols-2 gap-2.5 sm:gap-4">
            <StatCard label="Invested" value={inr(invested)} />
            <StatCard label="Current value" value={inr(current)} />
            <StatCard
              label="Gain / loss"
              value={isEmpty ? '—' : `${gain >= 0 ? '+' : ''}${inr(gain)}`}
              accent={isEmpty ? 'neutral' : gain >= 0 ? 'green' : 'red'}
            />
            <StatCard
              label="XIRR"
              value={isEmpty ? '—' : liveXirr != null ? pct(liveXirr * 100, 2) : snapshotXirr > 0 ? `${pct(snapshotXirr, 2)}*` : '—'}
              accent={
                // A positive XIRR is a gain — green. (Was indigo, which renders as
                // brand red, so +20.77% looked like a loss.)
                isEmpty
                  ? 'neutral'
                  : (liveXirr != null ? liveXirr * 100 : snapshotXirr) > 0
                    ? 'green'
                    : (liveXirr != null ? liveXirr * 100 : snapshotXirr) < 0
                      ? 'red'
                      : 'neutral'
              }
            />
          </div>

          <div className="flex flex-wrap gap-x-6">
            <Explain label="What is XIRR?">
              XIRR is your real yearly return — it looks at WHEN you put money in and took it out, not just
              how much. If you invested early and the fund grew, your XIRR is higher than a simple gain %.
              It needs your CAS transactions to calculate.
            </Explain>
            <Explain label="What is NAV?">
              NAV is the price of one unit of a fund, set once a day (by ~11pm). Your holding&rsquo;s value is
              your units × today&rsquo;s NAV. That&rsquo;s why values move once a day, not all day.
            </Explain>
          </div>

          {!isEmpty && (() => {
            const allTxns = holdings.flatMap((h) => h.transactions ?? [])
            if (allTxns.length === 0) return null
            const today = localDateString()
            const rXirr = realXirr(allTxns, current, today)
            const rGain = realGain(allTxns, current, today)
            return (
              <div className="rounded-2xl border border-slate-200 bg-white px-4 py-3 text-xs shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                    <span className="font-semibold text-slate-700">Inflation-adjusted (Real):</span>
                    <span>
                      Real gain:{' '}
                      <strong className={rGain >= 0 ? 'text-emerald-600' : 'text-rose-600'}>
                        {rGain >= 0 ? '+' : ''}{inr(rGain)}
                      </strong>
                    </span>
                    <span>
                      Real XIRR:{' '}
                      <strong className={rXirr != null && rXirr >= 0 ? 'text-emerald-600' : 'text-rose-600'}>
                        {rXirr != null ? pct(rXirr * 100, 2) : '—'}
                      </strong>
                    </span>
                  </div>
                  <span className="text-[11px] text-slate-500">
                    CPI source: {CPI_META.source} (as of {CPI_META.asOf})
                  </span>
                </div>
              </div>
            )
          })()}

          {/* Charts — value over time, allocation donut, daily change (goal rings moved to the Goals tab) */}
          <PortfolioCharts holdings={holdings} goals={goals} allocations={allocations} />
        </div>

        <div className="min-w-0 space-y-6 lg:col-span-2">
          {/* Selected-goal amount card — the only place this number lives */}
          {goals.length > 0 && (
            <SelectedGoalCard goals={goals} holdings={holdings} allocations={allocations} selectedGoalId={selectedGoalId} />
          )}

          <NavLinkRow
            title="Goals"
            summary={
              goalTotals.count === 0
                ? 'No goals yet — create one to track progress'
                : `${goalTotals.count} goal${goalTotals.count === 1 ? '' : 's'} · ${inrShort(goalTotals.current)} of ${inrShort(goalTotals.target)}`
            }
            onGo={onGoGoals}
            ariaLabel="Go to Goals tab"
          />
          <NavLinkRow
            title="Funds"
            summary={
              holdings.length === 0
                ? 'No funds yet — import a CAS or add a fund'
                : `${holdings.length} fund${holdings.length === 1 ? '' : 's'} · worth ${inr(current)}`
            }
            onGo={onGoFunds}
            ariaLabel="Go to Funds tab"
          />

          {/* Active & Upcoming SIPs (Phase 5) */}
          {!isEmpty && (() => {
            const detectedSips = extractSipsFromHoldings(holdings)
            if (detectedSips.length === 0) return null
            const totalSip = totalMonthlySip(detectedSips)
            const upcoming = upcomingSipsNext30Days(detectedSips)
            return (
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-base font-semibold text-slate-900">Active &amp; Upcoming SIPs (Next 30 Days)</h3>
                    <p className="text-xs text-slate-500">
                      Detected from your CAS systematic rows · Total monthly SIP commitment:{' '}
                      <strong className="text-slate-900">{inr(totalSip)}/mo</strong>
                    </p>
                  </div>
                </div>
                {upcoming.length > 0 && (
                  <ul className="mt-3 divide-y divide-slate-100 text-sm">
                    {upcoming.map((u) => (
                      <li key={u.sip.id} className="flex items-center justify-between gap-2 py-2">
                        <span className="min-w-0 truncate text-slate-700">{u.sip.name}</span>
                        <span className="shrink-0 text-xs text-slate-500">
                          {fmtDate(u.dueDate)} ({u.daysAway === 0 ? 'today' : `in ${u.daysAway}d`}) ·{' '}
                          <strong className="text-slate-900">{inr(u.sip.amount)}</strong>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )
          })()}

          {/* "What's happening" — plain-language activity feed */}
          <ActivityFeed
            holdings={holdings}
            goals={goals}
            allocations={allocations}
            goalEvents={goalEvents}
            lastNavRefresh={lastNavRefresh}
            navFailedFunds={navFailedFunds}
            liveXirr={liveXirr}
            onImportCas={onImportCas}
            onRefreshNav={onRefreshNav}
            refreshing={refreshing}
          />

          <EngagementCards holdings={holdings} goals={goals} allocations={allocations} checkIns={checkIns} allTimeHigh={allTimeHigh} />
        </div>
      </div>

      {!isEmpty && (
        <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-relaxed text-amber-800">
          Upload a Detailed CAS (Import tab) to get real units and transactions — then the NAV refresh
          revalues each holding every day and the XIRR becomes live. This is a tracking tool, not
          investment advice. Past returns do not guarantee future returns.
        </p>
      )}
    </div>
  )
}
