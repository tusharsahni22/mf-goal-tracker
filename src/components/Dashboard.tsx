import type { Allocations, Goal, GoalEvent, Holding } from '../lib/types'
import { fmtDate, inr, inrShort, localDateString, pct } from '../lib/format'
import { computeGoalStats } from '../lib/goals'
import { CPI_META, realGain, realXirr } from '../lib/cpi'
import { extractSipsFromHoldings, totalMonthlySip, upcomingSipsNext30Days } from '../lib/sips'
import { classifyHolding, finishDateISO, monthsToReach } from '../lib/analysis'
import ActivityFeed from './ActivityFeed'
import Explain from './Explain'
import PortfolioCharts, { EngagementCards } from './PortfolioCharts'
import { useNavHistories } from '../lib/useNavHistory'
import { portfolioValueSeries } from '../lib/charts'
import { useMemo, useState, type ReactNode } from 'react'
import { combineSameHoldings, countDuplicateGroups } from '../lib/holdingsMerge'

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
  sub,
  accent,
}: {
  label: string
  value: string
  sub: string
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
      <p className="mt-1 text-[11px] leading-snug text-slate-500 sm:text-xs">{sub}</p>
    </div>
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
  mobileIntro,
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
  mobileIntro?: ReactNode
}) {
  const [combineHoldingsTable, setCombineHoldingsTable] = useState(true)
  const [holdingSearch, setHoldingSearch] = useState('')
  const [holdingType, setHoldingType] = useState<'all' | 'equity' | 'debt' | 'gold'>('all')
  const [holdingSort, setHoldingSort] = useState<'current' | 'gain' | 'gainPct' | 'invested' | 'units' | 'name'>('current')
  const [holdingSortDir, setHoldingSortDir] = useState<'desc' | 'asc'>('desc')
  const hasDupes = useMemo(() => countDuplicateGroups(holdings) > 0, [holdings])
  const displayedHoldings = useMemo(
    () => (combineHoldingsTable ? combineSameHoldings(holdings, allocations, goals).holdings : holdings),
    [combineHoldingsTable, holdings, allocations, goals],
  )
  const filteredSortedHoldings = useMemo(() => {
    const q = holdingSearch.trim().toLowerCase()
    const list = displayedHoldings.filter((h) => {
      if (holdingType !== 'all' && classifyHolding(h) !== holdingType) return false
      if (!q) return true
      return (
        h.name.toLowerCase().includes(q) ||
        (h.folio ?? '').toLowerCase().includes(q) ||
        String(h.schemeCode ?? '').includes(q)
      )
    })
    const dir = holdingSortDir === 'asc' ? 1 : -1
    return [...list].sort((a, b) => {
      if (holdingSort === 'name') return a.name.localeCompare(b.name) * dir
      if (holdingSort === 'units') return ((a.units ?? 0) - (b.units ?? 0)) * dir
      if (holdingSort === 'invested') return (a.invested - b.invested) * dir
      if (holdingSort === 'gain') return ((a.currentValue - a.invested) - (b.currentValue - b.invested)) * dir
      if (holdingSort === 'gainPct') {
        const pa = a.invested > 0 ? (a.currentValue - a.invested) / a.invested : 0
        const pb = b.invested > 0 ? (b.currentValue - b.invested) / b.invested : 0
        return (pa - pb) * dir
      }
      return (a.currentValue - b.currentValue) * dir
    })
  }, [displayedHoldings, holdingSearch, holdingType, holdingSort, holdingSortDir])
  const toggleSort = (col: typeof holdingSort) => {
    if (holdingSort === col) setHoldingSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))
    else {
      setHoldingSort(col)
      setHoldingSortDir(col === 'name' ? 'asc' : 'desc')
    }
  }
  const invested = holdings.reduce((s, h) => s + h.invested, 0)
  const pendingInvested = holdings.filter((h) => h.valuePending).reduce((s, h) => s + h.invested, 0)
  const knownInvested = invested - pendingInvested
  const current = holdings.filter((h) => !h.valuePending).reduce((s, h) => s + h.currentValue, 0)
  const gain = current - knownInvested
  const gainPct = knownInvested > 0 ? (gain / knownInvested) * 100 : 0
  const withUnits = holdings.filter((h) => h.units != null).length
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

  return (
    <div className="space-y-6">
      {isEmpty && (
        <div className="rounded-3xl border border-slate-200 bg-white p-6 text-center shadow-sm sm:p-8">
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full text-2xl" style={{ background: 'var(--accent-soft)', color: '#ef4444' }} aria-hidden>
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

      <div className="grid grid-cols-2 gap-2.5 sm:gap-4 lg:grid-cols-4">
        <StatCard
          label="Invested"
          value={inr(invested)}
          sub={isEmpty ? 'No holdings yet' : `What you put in, across ${holdings.length} fund${holdings.length === 1 ? '' : 's'}`}
        />
        <StatCard
          label="Current value"
          value={inr(current)}
          sub={
            isEmpty
              ? 'Add a fund or import a CAS'
              : pendingInvested > 0
                ? `Known value only — ${inr(pendingInvested)} pending NAV (${withUnits} of ${holdings.length} have units)`
                : `What it is worth today at the latest NAV (${withUnits} of ${holdings.length} have units)`
          }
        />
        <StatCard
          label="Gain / loss"
          value={isEmpty ? '—' : `${gain >= 0 ? '+' : ''}${inr(gain)}`}
          sub={isEmpty ? 'Nothing to measure yet' : gain >= 0 ? `You are up ${pct(gainPct)} on what you put in` : `You are down ${pct(Math.abs(gainPct))} on what you put in`}
          accent={gain >= 0 ? 'green' : 'red'}
        />
        <StatCard
          label="XIRR"
          value={isEmpty ? '—' : liveXirr != null ? pct(liveXirr * 100, 2) : snapshotXirr > 0 ? `${pct(snapshotXirr, 2)}*` : '—'}
          sub={
            liveXirr != null
              ? 'Your yearly return, from your actual investment dates'
              : snapshotXirr > 0
                ? '*Statement XIRR — upload a Detailed CAS for a live XIRR'
                : 'Your yearly return — upload a Detailed CAS to calculate it'
          }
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

      {mobileIntro && <div className="md:hidden">{mobileIntro}</div>}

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

      {/* Selected-goal amount card — the only place this number lives */}
      {goals.length > 0 && (
        <SelectedGoalCard goals={goals} holdings={holdings} allocations={allocations} selectedGoalId={selectedGoalId} />
      )}

      {/* Charts — value over time, allocation, goal rings, daily change */}
      <PortfolioCharts holdings={holdings} goals={goals} allocations={allocations} />

      {/* "What's happening" — plain-language activity feed, first screen on mobile */}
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

      {!isEmpty && (
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-900">Holdings</h2>
          <div className="flex flex-wrap items-center gap-2">
            {hasDupes && (
              <button
                type="button"
                onClick={() => setCombineHoldingsTable((v) => !v)}
                aria-pressed={combineHoldingsTable}
                className="rounded-full border px-3 py-1.5 text-xs font-semibold"
                style={
                  combineHoldingsTable
                    ? { borderColor: 'var(--accent-border)', background: 'var(--accent-soft)', color: 'var(--primary)' }
                    : { borderColor: 'var(--card-border)', color: 'var(--text-secondary)', background: 'var(--card-bg)' }
                }
              >
                {combineHoldingsTable ? '✓ Combined (Demat + Non-Demat)' : 'Combine same fund'}
              </button>
            )}
            <button onClick={onAddFund} className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white">
              + Add a fund
            </button>
          </div>
        </div>
        <p className="mt-1 text-xs text-slate-500">
          {withUnits} of {holdings.length} have units — NAV refresh can only revalue holdings with units.
        </p>
        {/* Search, filter & sort */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {([
              ['all', 'All'],
              ['equity', 'Equity'],
              ['debt', 'Debt'],
              ['gold', 'Gold'],
            ] as const).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setHoldingType(k)}
                className="rounded-full border px-2.5 py-1 text-xs font-semibold transition"
                style={
                  holdingType === k
                    ? { borderColor: 'var(--primary)', background: 'var(--primary)', color: '#fff' }
                    : { borderColor: 'var(--border)', color: 'var(--text-secondary)' }
                }
              >
                {label}
              </button>
            ))}
          </div>
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <input
              type="search"
              value={holdingSearch}
              onChange={(e) => setHoldingSearch(e.target.value)}
              placeholder="Search fund, folio, AMFI…"
              className="min-w-0 flex-1 rounded-full border px-3 py-1 text-xs sm:w-52 sm:flex-none"
            />
            <select
              value={`${holdingSort}:${holdingSortDir}`}
              onChange={(e) => {
                const [s, d] = e.target.value.split(':') as [typeof holdingSort, 'desc' | 'asc']
                setHoldingSort(s)
                setHoldingSortDir(d)
              }}
              aria-label="Sort holdings"
              className="rounded-full border px-2.5 py-1 text-xs font-medium"
            >
              <option value="current:desc">Value: High → Low</option>
              <option value="current:asc">Value: Low → High</option>
              <option value="gain:desc">Gain ₹: High → Low</option>
              <option value="gainPct:desc">Gain %: High → Low</option>
              <option value="invested:desc">Invested: High → Low</option>
              <option value="name:asc">Name: A → Z</option>
            </select>
          </div>
        </div>
        {filteredSortedHoldings.length === 0 ? (
          <p className="mt-4 rounded-xl border border-slate-200 px-4 py-6 text-center text-xs text-slate-500">
            No holdings match your search or filter.
          </p>
        ) : (
        <>
        {/* Mobile: stacked cards (no horizontal scroll) */}
        <div className="mt-4 space-y-2 md:hidden">
          {filteredSortedHoldings.map((h) => {
            const g = h.currentValue - h.invested
            return (
              <div key={h.id} className="rounded-xl border border-slate-200 p-3">
                <p className="font-medium text-slate-900">{h.name}</p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {h.source === 'snapshot' ? `Snapshot · ${fmtDate(h.snapshotDate)}` : h.source === 'cas' ? 'From CAS' : 'Added manually'}
                  {h.schemeCode ? ` · AMFI ${h.schemeCode}` : ' · NAV not linked'}
                  {h.folio ? ` · Folio ${h.folio}` : ''}
                </p>
                <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
                  <p className="text-xs text-slate-500">Invested</p><p className="text-right font-medium">{inr(h.invested)}</p>
                  <p className="text-xs text-slate-500">Current</p><p className="text-right font-semibold">{h.valuePending ? '— pending NAV' : inr(h.currentValue)}</p>
                  <p className="text-xs text-slate-500">Gain</p><p className={`text-right font-medium ${g >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>{h.valuePending ? '—' : `${g >= 0 ? '+' : ''}${inr(g)}`}</p>
                  <p className="text-xs text-slate-500">Units / NAV</p><p className="text-right">{h.units != null ? h.units.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '—'}{h.nav != null ? ` · ₹${h.nav.toLocaleString('en-IN', { maximumFractionDigits: 4 })}` : ''}</p>
                </div>
              </div>
            )
          })}
        </div>
        <div className="mt-4 hidden overflow-x-auto md:block">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                <th className="py-2 pr-3 font-semibold">
                  <button type="button" onClick={() => toggleSort('name')} className="hover:text-slate-900">
                    Fund {holdingSort === 'name' ? (holdingSortDir === 'asc' ? '↑' : '↓') : ''}
                  </button>
                </th>
                <th className="py-2 pr-3 font-semibold">Folio No.</th>
                <th className="py-2 pr-3 font-semibold">
                  <button type="button" onClick={() => toggleSort('units')} className="hover:text-slate-900">
                    Units {holdingSort === 'units' ? (holdingSortDir === 'asc' ? '↑' : '↓') : ''}
                  </button>
                </th>
                <th className="py-2 pr-3 font-semibold">
                  <button type="button" onClick={() => toggleSort('invested')} className="hover:text-slate-900">
                    Invested {holdingSort === 'invested' ? (holdingSortDir === 'asc' ? '↑' : '↓') : ''}
                  </button>
                </th>
                <th className="py-2 pr-3 font-semibold">
                  <button type="button" onClick={() => toggleSort('current')} className="hover:text-slate-900">
                    Current {holdingSort === 'current' ? (holdingSortDir === 'asc' ? '↑' : '↓') : ''}
                  </button>
                </th>
                <th className="py-2 pr-3 font-semibold">
                  <button type="button" onClick={() => toggleSort('gain')} className="hover:text-slate-900">
                    Gain {holdingSort === 'gain' ? (holdingSortDir === 'asc' ? '↑' : '↓') : ''}
                  </button>
                </th>
                <th className="py-2 font-semibold">Latest NAV</th>
              </tr>
            </thead>
            <tbody>
              {filteredSortedHoldings.map((h) => {
                const g = h.currentValue - h.invested
                return (
                  <tr key={h.id} className="border-b border-slate-100 last:border-0">
                    <td className="py-3 pr-3">
                      <p className="font-medium text-slate-900">{h.name}</p>
                      <p className="text-xs text-slate-500">
                        {h.source === 'snapshot' ? `Snapshot · ${fmtDate(h.snapshotDate)}` : h.source === 'cas' ? 'From CAS' : 'Added manually'}
                        {h.schemeCode ? ` · AMFI ${h.schemeCode}` : ' · NAV not linked'}
                      </p>
                    </td>
                    <td className="py-3 pr-3 text-xs text-slate-600">
                      {h.folio || '—'}
                    </td>
                    <td className="py-3 pr-3 text-slate-700">
                      {h.units != null ? h.units.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '—'}
                    </td>
                    <td className="py-3 pr-3 text-slate-700">{inr(h.invested)}</td>
                    <td className="py-3 pr-3 font-medium text-slate-900">{h.valuePending ? '— pending NAV' : inr(h.currentValue)}</td>
                    <td className={`py-3 pr-3 font-medium ${g >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                      {h.valuePending ? '—' : (<>{g >= 0 ? '+' : ''}{inr(g)}</>)}
                    </td>
                    <td className="py-3 text-slate-700">
                      {h.nav != null ? (
                        <>
                          ₹{h.nav.toLocaleString('en-IN', { maximumFractionDigits: 4 })}
                          <span className="block text-xs text-slate-500">{h.navDate ? fmtDate(h.navDate) : ''}</span>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        </>
        )}
      </div>
      )}

      <EngagementCards holdings={holdings} goals={goals} allocations={allocations} checkIns={checkIns} allTimeHigh={allTimeHigh} />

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
