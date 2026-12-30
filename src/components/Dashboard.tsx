import { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { brokerDisplayName } from '../lib/broker'
import { haptics } from '../lib/haptics'
import type { Allocations, Goal, Holding, InsurancePolicy } from '../lib/types'
import { coverShort, policyTypeLabel, urgentPolicies } from '../lib/protection'
import { fmtDate, inr, inrShort, localDateString, pct } from '../lib/format'
import { computeGoalStats, goalOnTrack, goalXirrDetail } from '../lib/goals'
import { analyzeRefreshReminder, extractSipsFromHoldings, sipFrequencyLabel, totalMonthlySip, upcomingSipsNext30Days } from '../lib/sips'
import { isBuyListRowBoughtFromStatement, monthlyBuyList, plannedMonthlyInvesting, type BuyListRow } from '../lib/buyList'
import { capHomeRows, combineHomeRows, shortFundName, splitBought, type CombinedHomeRow } from '../lib/homeCompact'
import { harvestOpportunity } from '../lib/harvest'
import { computeSafeToSpend } from '../lib/safeToSpend'
import { detectMissedSips } from '../lib/sipMissed'
import type { EffectivePlanner } from '../lib/plannerSettings'
import { monthsUntil } from '../lib/format'
import { computeDayChange, computeGoalDayChange, dayChangeScopeLabel } from '../lib/dayChange'
import { allInsights, streak } from '../lib/insights'
import { countFolios, stripFolioFromTag } from '../lib/folios'
import { MASKED_AMOUNT, MASKED_PCT, maskAmountsInText } from '../lib/masking'
import GoalSelector from './GoalSelector'

export interface DashboardUser {
  displayName?: string | null
  email?: string | null
  photoURL?: string | null
}

export default function Dashboard({
  isActive = true,
  holdings,
  goals,
  allocations,
  selectedGoalId,
  checkIns,
  snapshotXirr,
  liveXirr,
  liveXirrScope,
  lastNavRefresh,
  dayChange,
  onImportCas,
  onAddFund,
  onCreateGoal,
  onRestoreBackup,
  onRefreshNav,
  refreshing,
  onGoGoals,
  onGoFunds,
  onSelectGoal,
  onOpenDaySheet,
  onOpenBuyList,
  onOpenSips,
  onOpenExpenses,
  onOpenTaxHarvest,
  onOpenYearReview,
  onOpenKpiSheet,
  planner,
  excludedSipIds,
  buyListDone,
  onUpdateBuyListDone,
  onOpenHolding,
  onOpenGoal,
  policies = [],
  onOpenPolicy,
}: {
  isActive?: boolean
  holdings: Holding[]
  goals: Goal[]
  allocations: Allocations
  selectedGoalId: string | null
  checkIns: string[]
  snapshotXirr: number
  liveXirr: number | null
  /** Holdings included/excluded in the headline real XIRR — honest scope label. */
  liveXirrScope?: { included: number; excluded: number; nominal?: number | null }
  lastNavRefresh?: string | null
  /** Total 1-day change across holdings (null when unknown). */
  dayChange: number | null
  onRefreshNav: () => void
  refreshing: boolean
  onImportCas: () => void
  onAddFund: () => void
  onCreateGoal: () => void
  onRestoreBackup?: () => void
  onGoGoals?: () => void
  onGoFunds?: () => void
  onSelectGoal: (id: string | null) => void
  onOpenDaySheet: () => void
  onOpenBuyList?: () => void
  onOpenSips?: () => void
  onOpenExpenses?: () => void
  onOpenTaxHarvest?: () => void
  onOpenYearReview?: () => void
  onOpenKpiSheet?: (kind: 'xirr' | 'invested') => void
  planner: EffectivePlanner
  excludedSipIds: string[]
  buyListDone: Record<string, Record<string, boolean>>
  onUpdateBuyListDone: (next: Record<string, Record<string, boolean>>) => void
  /** Open the tapped holding's detail (fault 48). */
  onOpenHolding?: (holdingId: string) => void
  /** Open the tapped goal's detail (fault 48). */
  onOpenGoal?: (goalId: string) => void
  /** Protection policies — Home shows a line only when renewal is due. */
  policies?: InsurancePolicy[]
  onOpenPolicy?: (policyId: string) => void
}) {
  // Keep-alive tabs (fault 47): portaled sheets hide while their tab is
  // inactive instead of floating over the tab the user moved to; the
  // draft/sheet state itself survives for the return.
  const portalIfActive = (...args: Parameters<typeof createPortal>) =>
    isActive ? createPortal(...args) : null
  const invested = holdings.reduce((s, h) => s + h.invested, 0)
  const pendingInvested = holdings.filter((h) => h.valuePending).reduce((s, h) => s + h.invested, 0)
  const knownInvested = invested - pendingInvested
  const current = holdings.filter((h) => !h.valuePending).reduce((s, h) => s + h.currentValue, 0)
  const gain = current - knownInvested
  const gainPct = knownInvested > 0 ? (gain / knownInvested) * 100 : 0
  const isEmpty = holdings.length === 0
  const [buyDoneRev, setBuyDoneRev] = useState(0)
  // Home compaction (owner, 14 Dec 2026): bought buy-list rows collapse
  // under one summary line; combined same-fund rows expand on click.
  const [boughtExpanded, setBoughtExpanded] = useState(false)
  const [expandedBuyGroups, setExpandedBuyGroups] = useState<Record<string, boolean>>({})
  const [investHandoff, setInvestHandoff] = useState<{
    fund: string
    broker: string
    via?: 'bank'
    rowId?: string
    monthKey?: string
  } | null>(null)
  // ONE folio-count rule everywhere (fault 52): lib/folios countFolios.
  const folioCount = useMemo(() => countFolios(holdings), [holdings])

  const assetBreakdown = useMemo(() => {
    let mf = 0
    let mfInvested = 0
    let other = 0
    const byType: Record<string, number> = {}
    for (const h of holdings) {
      if (h.hidden || h.valuePending) continue
      const t = h.assetType ?? 'mf'
      if (t === 'mf') {
        mf += h.currentValue
        mfInvested += h.invested
      } else {
        other += h.currentValue
        byType[t] = (byType[t] ?? 0) + h.currentValue
      }
    }
    const labels: Record<string, string> = {
      ppf: 'PPF',
      gold: 'Gold',
      fd: 'Bank FD',
      rd: 'RD',
      epf: 'EPF',
      stock: 'Stocks',
      silver: 'Silver',
      nps: 'NPS',
      bond: 'Bonds',
      bank: 'Bank',
    }
    const parts = Object.entries(byType)
      .filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => ({ label: labels[k] ?? k.toUpperCase(), value: v }))
    const mfGainPct = mfInvested > 0 ? ((mf - mfInvested) / mfInvested) * 100 : 0
    return { mf, mfInvested, mfGainPct, other, parts }
  }, [holdings])

  const stats = useMemo(() => computeGoalStats(goals, holdings, allocations), [goals, holdings, allocations])
  const totalTarget = stats.reduce((s, x) => s + x.goal.targetAmount, 0)
  const totalCurrent = stats.reduce((s, x) => s + x.current, 0)
  const allProgress = totalTarget > 0 ? (totalCurrent / totalTarget) * 100 : 0
  const selectedStat = selectedGoalId ? stats.find((s) => s.goal.id === selectedGoalId) ?? null : null
  // Goal-selected scope counts (fault 52): holdings/folios linked to the
  // selected goal, not the whole portfolio under a goal label.
  const goalHoldings = useMemo(
    () =>
      selectedStat
        ? holdings.filter((h) => (allocations[h.id]?.[selectedStat.goal.id] ?? 0) > 0)
        : holdings,
    [holdings, allocations, selectedStat],
  )
  const goalFolioCount = useMemo(() => countFolios(goalHoldings), [goalHoldings])
  const onTrackCount = stats.filter(goalOnTrack).length

  const hasTxns = holdings.some((h) => (h.transactions ?? []).length > 0)
  const [hideHome, setHideHome] = useState(false)
  // Hide amounts (fault 51): mask every ₹ amount and money-derived % on
  // Home before it reaches the DOM (never blur — blur stays in the
  // accessibility tree). Counts, names and dates stay.
  const amt = (n: number) => (hideHome ? MASKED_AMOUNT : inr(n))
  const amtSigned = (n: number) =>
    hideHome ? MASKED_AMOUNT : `${n >= 0 ? '+' : '−'}${inr(Math.abs(n))}`
  const pctShown = (formatted: string) => (hideHome ? MASKED_PCT : formatted)
  const txt = (t: string) => (hideHome ? maskAmountsInText(t) : t)
  // Pill shows the actual NAV date (newest navDate held), not the fetch
  // date — "NAV updated · 29 Dec" while NAVs were dated 24 Dec misled.
  const latestNavDate = holdings.reduce<string | null>(
    (max, h) => (h.navDate && (!max || h.navDate > max) ? h.navDate : max),
    null,
  )
  const refreshReminder = useMemo(
    () => analyzeRefreshReminder(holdings, lastNavRefresh),
    [holdings, lastNavRefresh],
  )
  const [dismissedReminderDate, setDismissedReminderDate] = useState<string>(() => {
    try {
      return localStorage.getItem('mf-goal-tracker-refresh-reminder-dismissed') ?? ''
    } catch {
      return ''
    }
  })
  const dismissReminderToday = () => {
    const today = localDateString()
    setDismissedReminderDate(today)
    try {
      localStorage.setItem('mf-goal-tracker-refresh-reminder-dismissed', today)
    } catch {
      // ignore
    }
  }

  const st = streak(checkIns)
  const [insightOpen, setInsightOpen] = useState(false)
  const [insightIdx, setInsightIdx] = useState(() => Math.floor(Math.random() * 1000))
  const insightList = useMemo(() => allInsights(holdings, goals, allocations), [holdings, goals, allocations])
  const insightItems = useMemo(() => {
    const list: { text: string; explain: string; cta?: string; onCta?: () => void }[] = []
    const nearestDue = [...stats]
      .filter((s) => s.progressPct < 100 && s.monthsLeft > 0)
      .sort((a, b) => a.monthsLeft - b.monthsLeft)[0]
    if (nearestDue) {
      const dueMon = new Date(nearestDue.goal.targetDate + 'T00:00:00').toLocaleDateString('en-IN', { month: 'long' })
      list.push({
        text: `${nearestDue.goal.name} is due in ${dueMon} — Gap to target ${inr(nearestDue.gap)} (target − current value)`,
        explain: `Current value ${inr(nearestDue.current)} of ${inr(nearestDue.goal.targetAmount)} target (${pct(nearestDue.progressPct, 0)} funded).`,
        cta: 'Open goal',
        onCta: () => (onOpenGoal ? onOpenGoal(nearestDue.goal.id) : onGoGoals?.()),
      })
    }
    for (const text of insightList) {
      list.push({
        text,
        explain: 'Calculated live from your holdings, transactions, and latest NAVs on this device.',
        cta: 'Open today’s break-up',
        onCta: onOpenDaySheet,
      })
    }
    return list
  }, [stats, insightList, onOpenGoal, onGoGoals, onOpenDaySheet])
  const activeInsight = insightItems.length > 0 ? insightItems[insightIdx % insightItems.length] : null
  const progressById = useMemo(
    () => Object.fromEntries(stats.map((s) => [s.goal.id, s.progressPct])),
    [stats],
  )

  const mfInvested = useMemo(
    () => holdings.filter((h) => !h.assetType || h.assetType === 'mf').reduce((s, h) => s + h.invested, 0),
    [holdings],
  )
  const otherInvested = useMemo(
    () => holdings.filter((h) => h.assetType && h.assetType !== 'mf').reduce((s, h) => s + h.invested, 0),
    [holdings],
  )

  const kpiSub = {
    invested:
      (folioCount > 0
        ? `${holdings.length} holding${holdings.length === 1 ? '' : 's'} · ${folioCount} folio${folioCount === 1 ? '' : 's'}`
        : `${holdings.length} holding${holdings.length === 1 ? '' : 's'}`) +
      (otherInvested > 0 ? ` · MF ${inr(mfInvested)} · Other ${inr(otherInvested)}` : ''),
    current:
      dayChange != null
        ? `${dayChange >= 0 ? '▲' : '▼'} ${inr(Math.abs(dayChange))} · ${dayChangeScopeLabel(computeDayChange(holdings) ?? { navDateLabel: 'NAV date unknown', coverageLabel: '' } as never)}`
        : 'No 1-day change yet',
    gain: `${gainPct >= 0 ? '+' : ''}${pct(gainPct, 1)} on invested`,
    xirr: 'Money-weighted nominal XIRR; real after inflation in parentheses',
  }

  // KPIs follow the selected chip: "All goals" shows the portfolio totals,
  // a goal chip shows that goal's own slice (its invested / current / gain /
  // per-goal XIRR / 1-day change). The whole dashboard switches, not just the chart.
  const kpi = useMemo(() => {
    if (!selectedStat) {
      return {
        invested,
        current,
        gain,
        gainPct,
        dayChange,
        xirr: liveXirrScope?.nominal != null ? liveXirrScope.nominal * 100 : liveXirr != null ? liveXirr * 100 : snapshotXirr > 0 ? snapshotXirr : null,
        xirrReal: liveXirr != null ? liveXirr * 100 : null,
        xirrStar: liveXirr == null && snapshotXirr > 0,
        investedSub: kpiSub.invested,
        currentSub: kpiSub.current,
        gainSub: kpiSub.gain,
        xirrSub:
          liveXirr != null
            ? `Nominal XIRR p.a. · real after inflation (CPI, ${planner.inflationPct}% p.a. assumed ahead) · ${liveXirrScope?.included ?? holdings.length} of ${holdings.length} holdings with full history`
            : snapshotXirr > 0
              ? 'From CAS snapshot, as reported there'
              : hasTxns
                ? 'Needs since-inception CAS'
                : 'Needs Detailed CAS',
      }
    }
    const s = selectedStat
    const gxDetail = goalXirrDetail(s.goal, holdings, allocations, planner.inflationPct)
    const gx = gxDetail.nominalXirr
    const goalDay = computeGoalDayChange(holdings, allocations, s.goal.id)
    const gDay = goalDay?.displayChange ?? 0
    const gDayKnown = goalDay?.displayChange != null
    return {
      invested: s.invested,
      current: s.current,
      gain: s.gain,
      gainPct: s.gainPct,
      dayChange: gDayKnown ? gDay : null,
      xirr: gx != null ? gx * 100 : null,
      xirrReal: gxDetail.xirr != null ? gxDetail.xirr * 100 : null,
      xirrStar: false,
      investedSub: `${s.holdingCount} holding${s.holdingCount === 1 ? '' : 's'} · ${goalFolioCount} folio${goalFolioCount === 1 ? '' : 's'} linked to this goal · ${pct(s.progressPct, 0)} of ${inrShort(s.goal.targetAmount)}`,
      currentSub: gDayKnown
        ? `${gDay >= 0 ? '▲' : '▼'} ${inr(Math.abs(gDay))} · ${dayChangeScopeLabel(goalDay as never)}`
        : 'No 1-day change yet',
      gainSub: `${s.gainPct >= 0 ? '+' : ''}${pct(s.gainPct, 1)} on invested`,
      xirrSub: gx != null ? `Nominal Goal XIRR p.a. — ${s.goal.name} slices only, money-weighted; real after inflation (CPI, ${planner.inflationPct}% p.a. assumed ahead)` : 'Needs CAS',
    }
  }, [selectedStat, invested, current, gain, gainPct, dayChange, goalFolioCount, liveXirr, liveXirrScope, snapshotXirr, holdings, allocations, kpiSub, planner.inflationPct])

  const refreshReminderBanner =
    !isEmpty &&
    refreshReminder.shouldShow &&
    dismissedReminderDate !== localDateString() ? (
      <div
        role="region"
        aria-label="Holding refresh reminder"
        className="flex flex-col gap-3 rounded-2xl border px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
        style={{
          borderColor: 'color-mix(in srgb, var(--warning) 45%, transparent)',
          background: 'color-mix(in srgb, var(--warning) 9%, var(--card-bg))',
        }}
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="rounded-full px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide"
              style={{
                background: 'color-mix(in srgb, var(--warning) 20%, transparent)',
                color: 'var(--warning)',
              }}
            >
              {refreshReminder.frequency !== 'none'
                ? `${refreshReminder.frequencyLabel} order cadence`
                : 'Live prices'}
            </span>
            <p className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
              {refreshReminder.navStale
                ? 'Refresh holdings for live prices'
                : `Time to update your ${refreshReminder.frequencyLabel} holdings`}
            </p>
          </div>
          <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            {refreshReminder.frequency !== 'none' && refreshReminder.orderPossiblyDue ? (
              <>
                Your order history shows <strong>{refreshReminder.frequencyLabel}</strong> purchases
                {refreshReminder.latestOrderDate ? ` (last order ${fmtDate(refreshReminder.latestOrderDate)})` : ''}.
                A new order may have settled — refresh live NAV prices or import your latest CAS.
              </>
            ) : refreshReminder.frequency !== 'none' ? (
              <>
                Based on your <strong>{refreshReminder.frequencyLabel}</strong> order frequency
                {refreshReminder.latestOrderDate ? ` (last order ${fmtDate(refreshReminder.latestOrderDate)})` : ''},
                refresh your holdings to fetch today&rsquo;s live NAV &amp; spot prices.
              </>
            ) : (
              <>
                Your holding prices haven&rsquo;t been refreshed today. Refresh now to fetch the latest live NAV &amp; spot prices.
              </>
            )}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={refreshing}
            onClick={onRefreshNav}
            className="min-h-0 rounded-full px-3.5 py-1.5 text-xs font-semibold transition"
            style={{ background: 'var(--gradient-brand)', color: 'var(--on-primary)' }}
          >
            {refreshing ? 'Refreshing…' : 'Refresh live prices'}
          </button>
          {refreshReminder.orderPossiblyDue && (
            <button
              type="button"
              onClick={onImportCas}
              className="min-h-0 rounded-full border px-3 py-1.5 text-xs font-semibold transition hover:bg-[var(--input-bg)]"
              style={{ borderColor: 'var(--card-border)', color: 'var(--text-primary)' }}
            >
              Import CAS
            </button>
          )}
          <button
            type="button"
            onClick={dismissReminderToday}
            aria-label="Dismiss reminder for today"
            title="Dismiss for today"
            className="min-h-0 rounded-full px-2 py-1 text-xs font-semibold transition hover:bg-[var(--input-bg)]"
            style={{ color: 'var(--text-muted)' }}
          >
            ✕
          </button>
        </div>
      </div>
    ) : null

  return (
    <div className="space-y-4">
      {isEmpty ? (
        <div className="gt-empty">
          <div
            className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full text-2xl"
            style={{ background: 'var(--primary-soft)', color: 'var(--primary)' }}
            aria-hidden
          >
            ↑
          </div>
          <b>Start your tracker</b>
          <p className="gt-sub mx-auto mt-1 max-w-md">
            Upload your Detailed CAS or add a fund to start — nothing is pre-filled. Your holdings,
            goals and returns will appear here once you add them.
          </p>
          <button type="button" onClick={onImportCas} className="gt-btn">
            Import CAS
          </button>
          <p className="mt-3 text-sm" style={{ color: 'var(--muted)' }}>
            or{' '}
            <button onClick={onAddFund} className="font-semibold underline" style={{ color: 'var(--primary)' }}>
              add a fund manually
            </button>
            {' '}·{' '}
            <button onClick={onCreateGoal} className="font-semibold underline" style={{ color: 'var(--primary)' }}>
              create a goal first
            </button>
            {onRestoreBackup && (
              <>
                {' '}·{' '}
                <button onClick={onRestoreBackup} className="font-semibold underline" style={{ color: 'var(--primary)' }}>
                  restore from a backup
                </button>
              </>
            )}
          </p>
        </div>
      ) : (
        <>
          {/* Prototype: Today-insight card */}
          {activeInsight && (
            <div className="gt-insight">
              <span className="gt-pill gold">Today</span>
              <div className="insight-main">
                <button
                  type="button"
                  className="insight-toggle"
                  aria-expanded={insightOpen}
                  aria-label="Today insight — click for explanation"
                  onClick={() => {
                    haptics.tap()
                    setInsightOpen((v) => !v)
                  }}
                >
                  <b>{txt(activeInsight.text)}</b>
                </button>
                {insightOpen && (
                  <>
                    <p className="gt-sub" style={{ margin: '6px 0 0' }}>
                      {txt(activeInsight.explain)}
                    </p>
                    {activeInsight.cta && activeInsight.onCta && (
                      <button
                        type="button"
                        className="gt-btn small"
                        style={{ marginTop: 12 }}
                        onClick={() => {
                          haptics.tap()
                          activeInsight.onCta?.()
                        }}
                      >
                        {activeInsight.cta}
                      </button>
                    )}
                  </>
                )}
              </div>
              {insightItems.length > 1 && (
                <span className="insight-nav">
                  <span className="gt-sub" aria-live="polite">
                    {(insightIdx % insightItems.length) + 1} of {insightItems.length}
                  </span>
                  <button
                    type="button"
                    className="gt-icon-btn"
                    aria-label="Next insight"
                    onClick={() => {
                      haptics.tap()
                      setInsightOpen(false)
                      setInsightIdx((i) => (i + 1) % insightItems.length)
                    }}
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      <path d="m9 5 7 7-7 7" />
                    </svg>
                  </button>
                </span>
              )}
            </div>
          )}

          {/* Goal filter chips (fault 62): the ONLY way the Home filter is
              set — explicit click; All goals or the × chip clears it. */}
          {goals.length > 0 && (
            <div>
              <p className="gt-sub" style={{ margin: '0 0 6px' }}>
                Home shows: <b style={{ color: 'var(--text)' }}>{selectedStat ? selectedStat.goal.name : 'All goals'}</b>
                {selectedStat ? ' — click All goals to see everything again.' : ' — click a goal to see only that goal.'}
              </p>
              <GoalSelector
                goals={goals}
                selectedId={selectedGoalId}
                progressById={progressById}
                onSelect={onSelectGoal}
                showAll
                allProgress={allProgress}
                allTarget={totalTarget}
                hideAmounts={hideHome}
              />
            </div>
          )}

          {/* Prototype Hero (tapping opens Today's change) */}
          <div>
            <span className="gt-hero-label" style={{ display: 'block' }}>
              {selectedStat ? `${selectedStat.goal.name} · ` : ''}Current value · {goalHoldings.length} holding{goalHoldings.length === 1 ? '' : 's'} · {goalFolioCount} folio{goalFolioCount === 1 ? '' : 's'}{selectedStat ? ' linked to this goal' : ''}
            </span>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={onOpenDaySheet}
                style={{ display: 'block', textAlign: 'left', padding: 0 }}
                aria-label="Current value — open today's change"
              >
                <span className="gt-hero-num" style={{ display: 'block' }}>
                  {amt(kpi.current)}
                </span>
              </button>
              <button
                type="button"
                className="gt-icon-btn"
                onClick={() => {
                  haptics.tap()
                  setHideHome((v) => !v)
                }}
                aria-label={hideHome ? 'Show amounts' : 'Hide amounts'}
                aria-pressed={hideHome}
                title={hideHome ? 'Show amounts' : 'Hide amounts'}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path
                    d={
                      hideHome
                        ? 'M3 3l18 18M10.6 6.1A9.8 9.8 0 0 1 12 6c6.5 0 10 6 10 6a17.6 17.6 0 0 1-3.2 3.7M6.6 7.3A16.9 16.9 0 0 0 2 12s3.5 6 10 6c1.5 0 2.9-.3 4.1-.9M9.9 9.9a2.8 2.8 0 0 0 4.2 4.2'
                        : 'M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Zm10 2.8a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6Z'
                    }
                  />
                </svg>
              </button>
            </div>
            {!selectedStat && (
              <>
                <p className="gt-sub" style={{ marginTop: 6 }}>
                  Mutual funds <b style={{ color: 'var(--text)' }}>{amt(assetBreakdown.mf)}</b> · Other assets{' '}
                  <b style={{ color: 'var(--text)' }}>{amt(assetBreakdown.other)}</b>
                </p>
                {assetBreakdown.parts.length > 0 && (
                  <p className="gt-sub" style={{ marginTop: 2 }}>
                    {assetBreakdown.parts.map((p) => `${p.label} ${amt(p.value)}`).join(' · ')}
                  </p>
                )}
              </>
            )}
            <p className="gt-sub" style={{ marginTop: 6 }}>
              Invested <span>{amt(kpi.invested)}</span> · Gain{' '}
              <span style={{ color: kpi.gain >= 0 ? 'var(--green)' : 'var(--red)', fontWeight: 700 }}>
                {amtSigned(kpi.gain)} ({pctShown(`${kpi.gainPct >= 0 ? '+' : ''}${pct(kpi.gainPct, 1)}`)} on {assetBreakdown.other > 0 && !selectedStat ? 'all invested' : 'invested'}
                {!hideHome && !selectedStat && assetBreakdown.other > 0 && assetBreakdown.mfInvested > 0
                  ? `; MF ${assetBreakdown.mfGainPct >= 0 ? '+' : ''}${pct(assetBreakdown.mfGainPct, 1)}`
                  : ''})
              </span>{' '}
              · {selectedStat ? 'Goal XIRR' : 'Portfolio XIRR'} {kpi.xirr != null ? `${pctShown(pct(kpi.xirr, 2))} p.a.` : '—'}{kpi.xirrReal != null ? ` (real ${pctShown(pct(kpi.xirrReal, 2))} after inflation${selectedStat ? ', goal slices only' : ''})` : ''}
            </p>
            <div className="gt-chips">
              <button type="button" onClick={onRefreshNav} disabled={refreshing}>
                {refreshing
                  ? 'Refreshing NAV…'
                  : latestNavDate
                    ? `NAV dated · ${new Date(latestNavDate + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`
                    : 'Refresh NAV'}
              </button>
              <span className="gt-pill gt-pill-gold" style={{ alignSelf: 'center' }}>
                {st.days > 0 ? `Check-in streak · Day ${st.days}` : 'Check-in streak · Day 1'}
              </span>
              {selectedStat && (
                <button type="button" className="on" onClick={() => onSelectGoal(null)}>
                  {selectedStat.goal.name} ×
                </button>
              )}
            </div>
          </div>

          {/* 2×2 KPI Grid (prototype .kpi-pair — all 4 clickable) */}
          <div className="gt-kpi-pair">
            <button type="button" className="gt-kpi" onClick={onOpenDaySheet}>
              <span>Today&rsquo;s change</span>
              <b
                style={{ color: kpi.dayChange != null ? (kpi.dayChange >= 0 ? 'var(--green)' : 'var(--red)') : 'var(--text)' }}
              >
                {kpi.dayChange != null ? amtSigned(kpi.dayChange) : '—'}
              </b>
              <small>{txt(kpi.currentSub)} · click for break-up</small>
            </button>
            <button type="button" className="gt-kpi" onClick={() => onOpenKpiSheet?.('xirr')}>
              <span>{selectedStat ? 'Goal XIRR' : 'Portfolio XIRR'}</span>
              <b>{kpi.xirr != null ? `${pctShown(pct(kpi.xirr, 2))} p.a.` : '—'}{kpi.xirrReal != null && <sub style={{ fontSize: 11, fontWeight: 800, marginLeft: 5, padding: '2px 7px', borderRadius: 999, background: 'var(--highlight)', color: 'var(--muted)', verticalAlign: 'baseline' }}>real {pctShown(pct(kpi.xirrReal, 2))} after inflation</sub>}</b>
              <small>{txt(kpi.xirrSub)} · click to compare</small>
            </button>
            <button type="button" className="gt-kpi" onClick={() => onOpenKpiSheet?.('invested')}>
              <span>Invested</span>
              <b>{amt(kpi.invested)}</b>
              <small>{txt(kpi.investedSub)}</small>
            </button>
            <button type="button" className="gt-kpi" onClick={onGoGoals}>
              <span>Goals on track</span>
              <b>{onTrackCount} of {goals.length}</b>
              <small>On track = projected to reach its target at the current SIP</small>
            </button>
          </div>

          {/* Needs attention feed */}
          {(() => {
            const dueSoonGoal = goals.find((g) => monthsUntil(g.targetDate) > 0 && monthsUntil(g.targetDate) <= 6)
            const now = new Date()
            const monthNum = now.getMonth() + 1
            const reviewYear = now.getFullYear() - 1
            let yearReviewPending = false
            try {
              yearReviewPending =
                now.getMonth() === 0 &&
                localStorage.getItem(`mf-goal-tracker-year-review-${reviewYear}`) !== '1'
            } catch {
              yearReviewPending = false
            }
            const harvest = monthNum >= 1 && monthNum <= 3 ? harvestOpportunity(holdings) : null
            const urgentPolicy = urgentPolicies(policies)[0]
            if (!dueSoonGoal && !harvest?.hasWorthwhileHarvest && !yearReviewPending && !refreshReminderBanner && !urgentPolicy) return null
            return (
              <div>
                <div className="gt-sec-head">
                  <h3>Needs attention</h3>
                  <span className="gt-sub">Newest first</span>
                </div>
                <div className="space-y-2">
                  {urgentPolicy && (
                    <button
                      type="button"
                      className={`gt-feed-card ${urgentPolicy.status === 'expired' ? 'red' : 'gold'}`}
                      onClick={() => onOpenPolicy?.(urgentPolicy.policy.id)}
                    >
                      <b>
                        {policyTypeLabel(urgentPolicy.policy.type)}{' '}
                        {urgentPolicy.status === 'expired'
                          ? `expired ${Math.abs(urgentPolicy.days)} days ago`
                          : urgentPolicy.days === 0
                            ? 'renews today'
                            : `renews in ${urgentPolicy.days} days`}
                      </b>
                      <p>
                        {urgentPolicy.policy.insurer} · cover {hideHome ? MASKED_AMOUNT : coverShort(urgentPolicy.policy.cover)}
                        {urgentPolicy.policy.renewalDate ? ` · ${fmtDate(urgentPolicy.policy.renewalDate)}` : ''} — open policy →
                      </p>
                    </button>
                  )}
                  {dueSoonGoal && (
                    <button
                      type="button"
                      className="gt-feed-card blue"
                      onClick={() => {
                        if (onOpenGoal) onOpenGoal(dueSoonGoal.id)
                        else {
                          onSelectGoal(dueSoonGoal.id)
                          onGoGoals?.()
                        }
                      }}
                    >
                      <b>{dueSoonGoal.name} is due in {monthsUntil(dueSoonGoal.targetDate)} months</b>
                      <p>Review your ordered cash-out plan →</p>
                    </button>
                  )}
                  {harvest?.hasWorthwhileHarvest && (
                    <button type="button" className="gt-feed-card gold" onClick={onOpenTaxHarvest}>
                      <b>{amt(harvest.harvestableGain)} tax-free LTCG can be booked</b>
                      <p>Harvest before 31 Mar — {harvest.bestCandidate?.name} →</p>
                    </button>
                  )}
                  {yearReviewPending && (
                    <button
                      type="button"
                      className="gt-feed-card green"
                      onClick={() => {
                        try {
                          localStorage.setItem(`mf-goal-tracker-year-review-${reviewYear}`, '1')
                        } catch {
                          // ignore storage errors
                        }
                        onOpenYearReview?.()
                      }}
                    >
                      <b>Your {reviewYear} money year in review</b>
                      <p>See what you invested, saved &amp; grew →</p>
                    </button>
                  )}
                  {refreshReminderBanner}
                </div>
              </div>
            )
          })()}

          {/* Safe to spend */}
          {(() => {
            const excluded = excludedSipIds
            const sips = extractSipsFromHoldings(holdings).filter((s) => !s.holdingId || !excluded.includes(s.holdingId))
            // ₹50,000 only inside the Mar 2027 – Feb 2029 plan window;
            // detected SIPs outside it (fault 24).
            const monthlyInv = plannedMonthlyInvesting(sips)
            const takeHome: number = planner.takeHome
            const fixed: number | null = planner.fixedOutflows
            const safe = computeSafeToSpend({ takeHome, monthlyInvesting: monthlyInv, fixedOutflows: fixed })
            return (
              <div>
                <div className="gt-sec-head">
                  <h3>Safe to spend</h3>
                  <button type="button" className="link" onClick={onOpenExpenses}>
                    Break-up
                  </button>
                </div>
                <div className="gt-rows">
                  <button type="button" onClick={onOpenExpenses} className="gt-row">
                    <span className="ic gt-ic-green" aria-hidden>
                      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M3 7a2 2 0 0 1 2-2h13a1 1 0 0 1 1 1v2H6a3 3 0 0 0-3 3v6a2 2 0 0 0 2 2h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1H6a1 1 0 0 1-1-1V7Zm13 8h.01" />
                      </svg>
                    </span>
                    <span className="main">
                      <b>Left this month</b>
                      <span>
                        {safe.isConfigured
                          ? safe.isOverCommitted
                            ? `${amt(safe.over)} over committed`
                            : 'After SIPs, rent & card bills'
                          : 'Set your rent + card bills to see what\'s safe to spend'}
                      </span>
                    </span>
                    <span className="amt">
                      <b style={{ color: safe.isOverCommitted ? 'var(--red)' : 'var(--text)' }}>
                        {safe.isConfigured ? amt(safe.safe) : '—'}
                      </b>
                      {safe.isConfigured && <span>of {amt(takeHome)}{planner.takeHomeIsAssumed ? ' assumed' : ''}</span>}
                    </span>
                    <span className="chev" aria-hidden>
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                        <path d="m9 5 7 7-7 7" />
                      </svg>
                    </span>
                  </button>
                </div>
              </div>
            )
          })()}

          {/* SIPs · next 30 days — headline sums exactly the listed
              instalments (fault 19); no past Done dates. */}
          {(() => {
            const excluded = excludedSipIds
            const sips = extractSipsFromHoldings(holdings).filter((s) => !s.holdingId || !excluded.includes(s.holdingId))
            const summary = detectMissedSips(holdings, sips, { excludedHoldingIds: excluded })
            const upcoming = upcomingSipsNext30Days(sips)
            const upcomingTotal = upcoming.reduce((sum, u) => sum + u.amount, 0)
            if (sips.length === 0) return null
            return (
              <div>
                <div className="gt-sec-head">
                  <h3>SIPs · next 30 days · {amt(upcomingTotal)} due</h3>
                  <button type="button" className="link" onClick={onOpenSips}>
                    See all
                  </button>
                </div>
                <p className="gt-sub" style={{ margin: 0 }}>
                  {upcoming.length} instalment{upcoming.length === 1 ? '' : 's'} due in 30 days · monthly commitment {amt(totalMonthlySip(sips))}/mo
                </p>
                {summary.missed.length > 0 && (
                  <button
                    type="button"
                    className="gt-banner amber"
                    style={{ marginTop: 8, marginBottom: 4 }}
                    onClick={onOpenSips}
                  >
                    <b>{summary.missed.length} SIP{summary.missed.length === 1 ? '' : 's'} missed</b>
                    <p>{txt(summary.missed[0].sip.name)} ({amt(summary.missed[0].catchUpLumpSum)}) — click for catch-up plan →</p>
                  </button>
                )}
                {(() => {
                  // Home compaction: same scheme + platform combines into
                  // one row; only the next few dues show here — the full
                  // list lives behind See all. Headline total above still
                  // sums every instalment (fault 19).
                  const combined = combineHomeRows(
                    upcoming.map((u) => ({
                      id: `${u.sip.id}-${u.dueDate}`,
                      name: u.sip.name,
                      platform: brokerDisplayName(holdings.find((h) => h.id === u.sip.holdingId)?.broker) ?? '',
                      amount: u.amount,
                      done: false,
                      dueDate: u.dueDate,
                      daysAway: u.daysAway,
                      frequency: u.sip.frequency,
                    })),
                  )
                  const shown = combined.slice(0, 3)
                  const hiddenCount = upcoming.length - shown.reduce((n, g) => n + g.members.length, 0)
                  return (
                    <>
                      <div className="gt-rows">
                        {shown.map((g) => {
                          const first = g.members[0]
                          return (
                            <button key={g.key} type="button" className="gt-row" onClick={onOpenSips}>
                              <span className="ic gt-ic-blue" aria-hidden>
                                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                                  <path d="M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Zm-1 5h16M8 3v4m8-4v4" />
                                </svg>
                              </span>
                              <span className="main">
                                <b className="truncate">{g.shortName}{g.members.length > 1 ? ` · ${g.members.length} SIPs` : ''}</b>
                                <span>Due {fmtDate(first.dueDate)}{first.daysAway === 0 ? ' · today' : ` · in ${first.daysAway}d`} · {sipFrequencyLabel(first.frequency)}{g.platform ? ` · ${g.platform}` : ''}</span>
                              </span>
                              <span className="amt">
                                <b>{amt(g.amount)}</b>
                                <span>
                                  <span className="gt-pill gt-pill-grey">Upcoming</span>
                                </span>
                              </span>
                              <span className="chev" aria-hidden>
                                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                                  <path d="m9 5 7 7-7 7" />
                                </svg>
                              </span>
                            </button>
                          )
                        })}
                      </div>
                      {hiddenCount > 0 && (
                        <button type="button" className="link" style={{ marginTop: 6 }} onClick={onOpenSips}>
                          + {hiddenCount} more instalment{hiddenCount === 1 ? '' : 's'} in the next 30 days — See all
                        </button>
                      )}
                    </>
                  )
                })()}
              </div>
            )
          })()}

          {/* Payday buy list */}
          {(() => {
            const excluded = excludedSipIds
            const sips = extractSipsFromHoldings(holdings).filter((s) => !s.holdingId || !excluded.includes(s.holdingId))
            const plan = monthlyBuyList(holdings, sips)
            const doneMap: Record<string, boolean> = buyListDone[plan.monthKey] ?? {}
            void buyDoneRev
            const doneAmt = plan.rows.reduce((s, r) => {
              const stmt = isBuyListRowBoughtFromStatement(r, holdings, sips)
              return s + (doneMap[r.id] || stmt.bought ? r.amount : 0)
            }, 0)
            const pctDone = plan.total > 0 ? Math.min(100, (doneAmt / plan.total) * 100) : 0
            return (
              <div>
                <div className="gt-sec-head">
                  <h3>Payday buy list</h3>
                  <button type="button" className="link" onClick={onOpenBuyList}>
                    Open list
                  </button>
                </div>
                <p className="gt-sub" style={{ margin: 0 }}>
                  {plan.monthLabel} plan · Left to invest {amt(Math.max(0, plan.total - doneAmt))} of {amt(plan.total)} this month
                </p>
                {(() => {
                  // Home compaction (owner, 14 Dec 2026): same scheme +
                  // platform combines into one row ("· 2 SIPs", click to
                  // expand); bought rows collapse under one summary line
                  // so a completed month is one line, not a full list
                  // repeating the SIPs section above.
                  type Enriched = {
                    id: string
                    name: string
                    platform: string
                    amount: number
                    done: boolean
                    row: BuyListRow
                    stmt: ReturnType<typeof isBuyListRowBoughtFromStatement>
                    cleanGoalTag: string
                  }
                  const enriched: Enriched[] = plan.rows.map((row) => {
                    const stmt = isBuyListRowBoughtFromStatement(row, holdings, sips)
                    const matched = holdings.find(
                      (h) =>
                        (row.schemeCode != null && h.schemeCode === row.schemeCode) ||
                        h.name.toLowerCase().includes(row.fund.toLowerCase()),
                    )
                    return {
                      id: row.id,
                      name: row.fund,
                      platform: brokerDisplayName(matched?.broker) ?? '',
                      amount: row.amount,
                      done: !!doneMap[row.id] || stmt.bought,
                      row,
                      stmt,
                      cleanGoalTag: stripFolioFromTag(row.goalTag),
                    }
                  })
                  const combined = combineHomeRows(enriched)
                  const { remaining, bought, boughtAmount, allBought } = splitBought(combined)
                  const monthName = plan.monthLabel.split(' ')[0]

                  const investButton = (e: Enriched) => (
                    <button
                      type="button"
                      className={`gt-btn small ${e.done ? 'done' : ''}`}
                      aria-label={`Invest in ${e.name}`}
                      onClick={() => {
                        haptics.tap()
                        setInvestHandoff({
                          fund: e.name,
                          broker: e.platform,
                          via: e.row.isManualRd ? 'bank' : undefined,
                          rowId: e.row.id,
                          monthKey: plan.monthKey,
                        })
                      }}
                    >
                      {e.done ? 'Bought' : 'Invest'}
                    </button>
                  )

                  const memberRow = (e: Enriched, sub: boolean) => (
                    <div key={e.id} className="gt-row" style={sub ? { paddingLeft: 18 } : undefined}>
                      <span className={`ic ${e.done ? 'gt-ic-green' : 'gt-ic-gold'}`} aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                          <path d={e.done ? 'm4.5 12.5 5 5 10-11' : 'm12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5'} />
                        </svg>
                      </span>
                      <span className="main">
                        <b>{shortFundName(e.name)}</b>
                        <span>
                          {e.platform && <><span className="gt-broker-pill">{e.platform}</span>{' '}</>}
                          {e.cleanGoalTag}
                          {e.row.nextDueDate && e.row.nextDueDate > localDateString() ? ` · next due ${fmtDate(e.row.nextDueDate)}` : ''}
                          {e.stmt.bought && e.stmt.matchedDate ? ` · CAS ${fmtDate(e.stmt.matchedDate)}` : ''}
                          {!e.stmt.bought && e.stmt.weekendShifted ? ' · next working day (weekend off)' : ''}
                        </span>
                      </span>
                      <span className="amt">
                        <span className="gt-amt-label">This month</span>
                        <b>{amt(e.amount)}</b>
                      </span>
                      {investButton(e)}
                    </div>
                  )

                  const groupRow = (g: CombinedHomeRow<Enriched>) => {
                    if (g.members.length === 1) return memberRow(g.members[0], false)
                    const expanded = !!expandedBuyGroups[g.key]
                    const first = g.members[0]
                    return (
                      <div key={g.key}>
                        <div className="gt-row">
                          <span className={`ic ${g.done ? 'gt-ic-green' : 'gt-ic-gold'}`} aria-hidden="true">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                              <path d={g.done ? 'm4.5 12.5 5 5 10-11' : 'm12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5'} />
                            </svg>
                          </span>
                          <button
                            type="button"
                            className="main"
                            style={{ textAlign: 'left', background: 'none', border: 0, padding: 0, color: 'inherit', font: 'inherit', cursor: 'pointer' }}
                            aria-expanded={expanded}
                            aria-label={`${g.shortName}, ${g.members.length} SIPs — ${expanded ? 'collapse' : 'expand'}`}
                            onClick={() => setExpandedBuyGroups((prev) => ({ ...prev, [g.key]: !prev[g.key] }))}
                          >
                            <b>{g.shortName} · {g.members.length} SIPs</b>
                            <span>
                              {g.platform && <><span className="gt-broker-pill">{g.platform}</span>{' '}</>}
                              {first.cleanGoalTag} · click to {expanded ? 'collapse' : 'see each SIP'}
                            </span>
                          </button>
                          <span className="amt">
                            <span className="gt-amt-label">This month</span>
                            <b>{amt(g.amount)}</b>
                          </span>
                          <span className={`gt-pill ${g.done ? 'gt-pill-green' : 'gt-pill-grey'}`}>{g.done ? 'Bought' : g.members.some((m) => m.done) ? 'Partly' : 'To invest'}</span>
                        </div>
                        {expanded && g.members.map((m) => memberRow(m, true))}
                      </div>
                    )
                  }

                  const boughtSummary = bought.length > 0 && (
                    <button
                      type="button"
                      className="gt-row"
                      style={{ width: '100%', textAlign: 'left' }}
                      aria-expanded={boughtExpanded}
                      onClick={() => setBoughtExpanded((v) => !v)}
                    >
                      <span className="ic gt-ic-green" aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                          <path d="m4.5 12.5 5 5 10-11" />
                        </svg>
                      </span>
                      <span className="main">
                        <b>{allBought ? `${monthName} plan complete` : `${bought.length} bought`} · {amt(boughtAmount)} invested</b>
                        <span>Click to {boughtExpanded ? 'collapse' : 'see bought items'}</span>
                      </span>
                      <span className="chev" aria-hidden style={{ transform: boughtExpanded ? 'rotate(90deg)' : undefined }}>
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                          <path d="m9 5 7 7-7 7" />
                        </svg>
                      </span>
                    </button>
                  )

                  // Cap remaining rows on Home too (owner refinement,
                  // 14 Dec 2026): max 3 combined rows, rest behind
                  // Open list. Totals above cover the full list.
                  const capped = capHomeRows(remaining, 3)
                  return (
                    <>
                      <div className="gt-rows gt-payday-rows">
                        {capped.shown.map(groupRow)}
                        {boughtSummary}
                        {boughtExpanded && bought.map(groupRow)}
                      </div>
                      {capped.hiddenCount > 0 && (
                        <button type="button" className="link" style={{ marginTop: 6 }} onClick={onOpenBuyList}>
                          + {capped.hiddenCount} more to invest · {amt(capped.hiddenAmount)} — Open list
                        </button>
                      )}
                    </>
                  )
                })()}
                <div className="gt-progress">
                  <i className="green" style={{ width: hideHome ? '0%' : `${pctDone}%` }} />
                </div>
                <p className="gt-sub" style={{ marginTop: 8 }}>
                  {amt(doneAmt)} invested from this list so far.
                </p>
              </div>
            )
          })()}

          {/* Top holdings */}
          {holdings.length > 0 && (
            <div>
              <div className="gt-sec-head">
                <h3>Top holdings</h3>
                <button type="button" className="link" onClick={onGoFunds}>
                  All {holdings.length}
                </button>
              </div>
              <div className="gt-rows">
                {holdings
                  .slice()
                  .sort((a, b) => b.currentValue - a.currentValue)
                  .slice(0, 3)
                  .map((h) => {
                    const g = h.currentValue - h.invested
                    const gp = h.invested > 0 ? (g / h.invested) * 100 : 0
                    const via = brokerDisplayName(h.broker)
                    return (
                      <button key={h.id} type="button" className="gt-row" onClick={() => (onOpenHolding ? onOpenHolding(h.id) : onGoFunds?.())}>
                        <span className="ic gt-ic-gold" aria-hidden>
                          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M21.2 15.9A10 10 0 1 1 8 2.8M22 12A10 10 0 0 0 12 2v10h10Z" />
                          </svg>
                        </span>
                        <span className="main">
                          <b className="truncate">{shortFundName(h.name)}</b>
                          <span>{via ? `${via} · ` : ''}{h.assetType && h.assetType !== 'mf' ? 'Other asset' : 'Mutual fund'}</span>
                        </span>
                        <span className="amt">
                          <b>{amt(h.currentValue)}</b>
                          <span style={{ color: g >= 0 ? 'var(--green)' : 'var(--red)' }}>
                            Gain {amtSigned(g)}{h.invested > 0 ? ` (${pctShown(`${g >= 0 ? '+' : ''}${pct(gp, 1)}`)})` : ''}
                          </span>
                        </span>
                        <span className="chev" aria-hidden>
                          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                            <path d="m9 5 7 7-7 7" />
                          </svg>
                        </span>
                      </button>
                    )
                  })}
              </div>
            </div>
          )}

          {/* Keep it current */}
          <button type="button" className="gt-banner gold" onClick={onImportCas}>
            <b>Keep it current</b>
            <p>Import the latest CAS so NAVs, SIPs and gains stay exact.</p>
          </button>
        </>
      )}

      {investHandoff &&
        portalIfActive(
          <div
            className="fixed inset-0 z-[100] flex items-end justify-center sm:items-center"
            role="dialog"
            aria-modal="true"
            aria-label={`Opening ${investHandoff.broker || (investHandoff.via === 'bank' ? 'your bank' : 'your broker')}`}
          >
            <div
              className="fixed inset-0"
              style={{ background: 'rgba(4, 8, 18, 0.55)' }}
              onClick={() => {
                haptics.tap()
                setInvestHandoff(null)
              }}
            />
            <div
              className="gt-sheet-panel gt-sheet-px22 relative z-10 w-full max-w-[430px] overflow-y-auto px-[22px] pt-3"
              style={{
                background: 'var(--surface)',
                borderTop: '1px solid var(--border)',
                borderRadius: '32px 32px 0 0',
                maxHeight: '65vh',
                paddingBottom: 'calc(24px + env(safe-area-inset-bottom, 0px))',
                color: 'var(--text)',
              }}
            >
              <div style={{ width: 44, height: 5, borderRadius: 999, background: 'var(--border)', margin: '2px auto 16px' }} aria-hidden />
              <h3 style={{ margin: '0 0 6px', fontSize: 19, fontWeight: 800 }}>
                Opening {investHandoff.broker || (investHandoff.via === 'bank' ? 'your bank' : 'your broker')} — {investHandoff.fund}
              </h3>
              <p className="gt-sub" style={{ margin: 0 }}>
                Type the amount in {investHandoff.broker ? `the ${investHandoff.broker} app` : investHandoff.via === 'bank' ? 'your bank app' : 'your broker app'} and pay there — this app never touches your money or login.
              </p>
              <div className="gt-sheet-actions">
              <button
                type="button"
                className="gt-btn"
                onClick={() => {
                  haptics.tap()
                  setInvestHandoff(null)
                }}
              >
                Done
              </button>
              {investHandoff.rowId && investHandoff.monthKey && (
                <button
                  type="button"
                  className="gt-btn ghost"
                  style={{ marginTop: 10 }}
                  onClick={() => {
                    haptics.success()
                    onUpdateBuyListDone({
                      ...buyListDone,
                      [investHandoff.monthKey!]: {
                        ...(buyListDone[investHandoff.monthKey!] ?? {}),
                        [investHandoff.rowId!]: true,
                      },
                    })
                    setBuyDoneRev((v) => v + 1)
                    setInvestHandoff(null)
                  }}
                >
                  I bought it
                </button>
              )}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  )
}
