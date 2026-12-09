import { useMemo, useState } from 'react'
import type { Allocations, Goal, GoalEvent, Holding } from '../lib/types'
import { fmtDate, inr, inrShort, localDateString, pct } from '../lib/format'
import { computeGoalStats, goalOnTrack, goalStatusPill, goalXirr, type GoalStats, type GoalStatusTone } from '../lib/goals'
import { CPI_META, realGain, realXirr } from '../lib/cpi'
import { completeCashflowsForXirr } from '../lib/xirr'
import { analyzeRefreshReminder, extractSipsFromHoldings, totalMonthlySip, upcomingSipsNext30Days } from '../lib/sips'
import {
  classifyHolding,
  dayChangeForHolding,
} from '../lib/analysis'
import { CHART_COLORS, monthlyCashflowSeries, portfolioValueSeries, toMs } from '../lib/charts'
import { milestones, streak, todayInsight } from '../lib/insights'
import { shortHoldingName } from '../lib/activity'
import { useNavHistories } from '../lib/useNavHistory'
import ActivityFeed from './ActivityFeed'
import Explain from './Explain'
import GoalSelector from './GoalSelector'
import { GroupedBars, LineChart } from './charts'

type PillTone = GoalStatusTone
function pillStyle(tone: PillTone): React.CSSProperties {
  switch (tone) {
    case 'primary':
      return { background: 'var(--gradient-brand)', color: 'var(--on-primary)' }
    case 'rose':
      return { background: 'color-mix(in srgb, var(--error) 12%, transparent)', color: 'var(--error)' }
    case 'mint':
      return { background: 'color-mix(in srgb, var(--success) 12%, transparent)', color: 'var(--success)' }
    case 'amber':
      return { background: 'color-mix(in srgb, var(--amber) 14%, transparent)', color: 'var(--amber)' }
    default:
      return { background: 'var(--input-bg)', color: 'var(--text-secondary)' }
  }
}
function Pill({ tone, children }: { tone: PillTone; children: React.ReactNode }) {
  return (
    <span
      className="inline-flex shrink-0 items-center rounded-full px-2.5 py-1 text-[11px] font-bold"
      style={pillStyle(tone)}
    >
      {children}
    </span>
  )
}

const THRESHOLDS: { v: number; label: string }[] = [
  { v: 100000, label: '₹1L' },
  { v: 500000, label: '₹5L' },
  { v: 1000000, label: '₹10L' },
  { v: 2500000, label: '₹25L' },
  { v: 5000000, label: '₹50L' },
  { v: 10000000, label: '₹1 Cr' },
]
function largestCrossed(current: number): { v: number; label: string } | null {
  let hit: { v: number; label: string } | null = null
  for (const t of THRESHOLDS) if (current >= t.v) hit = t
  return hit
}

function greeting(): string {
  const h = new Date().getHours()
  if (h < 12) return 'Good morning'
  if (h < 17) return 'Good afternoon'
  return 'Good evening'
}

function shortDate(ms: number): string {
  return new Date(ms).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' })
}

function Card({
  children,
  className = '',
}: {
  children: React.ReactNode
  className?: string
}) {
  return (
    <section
      className={`rounded-3xl border p-5 shadow-sm ${className}`}
      style={{ background: 'var(--card-bg)', borderColor: 'var(--card-border)' }}
    >
      {children}
    </section>
  )
}

function CardHead({
  title,
  right,
}: {
  title: string
  right?: React.ReactNode
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <h3 className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>{title}</h3>
      {right}
    </div>
  )
}

function KpiCard({
  label,
  value,
  sub,
  extra,
  accent,
  updating,
}: {
  label: string
  value: string
  sub: React.ReactNode
  extra?: React.ReactNode
  accent?: 'green' | 'red'
  updating?: boolean
}) {
  return (
    <div
      className="rounded-2xl border p-4 shadow-sm"
      style={{ background: 'var(--card-bg)', borderColor: 'var(--card-border)' }}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
          {label}
        </p>
        {updating && (
          <span className="text-[10px] font-semibold" style={{ color: 'var(--primary)' }}>
            Refreshing…
          </span>
        )}
      </div>
      <p
        className={`mt-1.5 break-words text-xl font-bold sm:text-2xl ${updating ? 'opacity-60' : ''}`}
        style={{ color: accent === 'green' ? 'var(--success)' : accent === 'red' ? 'var(--error)' : 'var(--text-primary)' }}
      >
        {value}
      </p>
      <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>{sub}</p>
      {extra}
    </div>
  )
}

/** Allocation donut BY TYPE — Equity / Liquid-Debt / Gold — as in the design. */
function TypeDonut({
  equity,
  debt,
  gold,
}: {
  equity: number
  debt: number
  gold: number
}) {
  const total = equity + debt + gold
  const segs = [
    { label: 'Equity', value: equity, color: 'var(--primary)' },
    { label: 'Liquid / Debt', value: debt, color: 'var(--amber)' },
    { label: 'Gold', value: gold, color: 'var(--success)' },
  ].filter((s) => s.value > 0)
  // Largest-remainder rounding so integer slice percentages always sum to 100%.
  const roundedPcts = (() => {
    if (total <= 0 || segs.length === 0) return segs.map(() => 0)
    const raw = segs.map((s) => (s.value / total) * 100)
    const floors = raw.map((p) => Math.floor(p))
    let rem = 100 - floors.reduce((a, b) => a + b, 0)
    const order = raw
      .map((p, i) => ({ i, frac: p - floors[i] }))
      .sort((a, b) => b.frac - a.frac)
    const out = [...floors]
    for (let k = 0; k < order.length && rem > 0; k++, rem--) out[order[k].i] += 1
    return out
  })()
  const biggestIdx = segs.reduce((best, s, i) => (s.value > (segs[best]?.value ?? -1) ? i : best), 0)
  const biggest = segs[biggestIdx]
  const R = 46
  const C = 2 * Math.PI * R
  let offset = 0
  return (
    <div>
      <div className="flex items-center gap-4">
        <svg width="130" height="130" viewBox="0 0 120 120" role="img" aria-label="Allocation donut by type" className="shrink-0">
          <circle cx="60" cy="60" r={R} fill="none" stroke="var(--input-bg)" strokeWidth="16" />
          {segs.map((s) => {
            const frac = total > 0 ? s.value / total : 0
            const len = Math.max(0, frac * C - (frac > 0 ? 2 : 0))
            const el = (
              <circle
                key={s.label}
                cx="60"
                cy="60"
                r={R}
                fill="none"
                stroke={s.color}
                strokeWidth="16"
                strokeDasharray={`${len} ${C - len}`}
                strokeDashoffset={-offset}
                transform="rotate(-90 60 60)"
              />
            )
            offset += frac * C
            return el
          })}
          <text x="60" y="58" textAnchor="middle" fontSize="15" fontWeight="700" fill="var(--text-primary)">
            {biggest ? `${roundedPcts[biggestIdx]}%` : '—'}
          </text>
          <text x="60" y="74" textAnchor="middle" fontSize="10" fill="var(--text-secondary)">
            {biggest ? biggest.label : ''}
          </text>
        </svg>
        <ul className="min-w-0 flex-1 space-y-2">
          {segs.map((s, idx) => (
            <li key={s.label} className="flex items-center justify-between gap-2 text-sm">
              <span className="flex min-w-0 items-center gap-2">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: s.color }} />
                <span className="truncate" style={{ color: 'var(--text-primary)' }}>{s.label}</span>
              </span>
              <b style={{ color: 'var(--text-primary)' }}>{roundedPcts[idx]}%</b>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

function ringName(name: string): string {
  return name.replace(' (age 50)', '').replace(' — Marriage', '').replace(' / Short-Term', '')
}

function GoalRing({ name, progressPct, color }: { name: string; progressPct: number; color: string }) {
  const C = 2 * Math.PI * 15.5
  const p = Math.min(100, Math.max(0, progressPct))
  return (
    <span className="w-[88px] text-center text-xs sm:w-[96px]">
      <svg width="52" height="52" viewBox="0 0 36 36" className="mx-auto">
        <circle cx="18" cy="18" r="15.5" fill="none" stroke="var(--input-bg)" strokeWidth="4" />
        <circle
          cx="18"
          cy="18"
          r="15.5"
          fill="none"
          stroke={color}
          strokeWidth="4"
          strokeLinecap="round"
          strokeDasharray={`${C}`}
          strokeDashoffset={C * (1 - p / 100)}
          transform="rotate(-90 18 18)"
        />
        <text x="18" y="21" textAnchor="middle" fontSize="8" fontWeight="700" fill="var(--text-primary)">
          {pct(p, 0)}
        </text>
      </svg>
      <span className="mt-1 block line-clamp-2 break-words leading-tight" style={{ color: 'var(--text-secondary)' }}>{name}</span>
    </span>
  )
}

interface FeedItem {
  date: string
  text: React.ReactNode
  dot: 'primary' | 'mint' | 'amber' | 'rose'
}
function dotColor(dot: FeedItem['dot']): string {
  return dot === 'primary'
    ? 'var(--primary)'
    : dot === 'mint'
      ? 'var(--success)'
      : dot === 'amber'
        ? 'var(--amber)'
        : 'var(--error)'
}

type Range = '1M' | '6M' | '1Y' | 'All'
const RANGE_DAYS: Record<Range, number> = { '1M': 30, '6M': 182, '1Y': 365, All: 36500 }

export interface DashboardUser {
  displayName?: string | null
  email?: string | null
  photoURL?: string | null
}

function getUserFirstName(user: DashboardUser | null | undefined): string {
  const name = user?.displayName?.trim()
  if (name) return name.split(/\s+/)[0]
  const email = user?.email?.trim()
  if (email) {
    const local = email.split('@')[0]
    if (local) return local
  }
  return ''
}

function getUserInitials(user: DashboardUser | null | undefined): string {
  const name = user?.displayName?.trim()
  if (name) {
    const parts = name.split(/\s+/).filter(Boolean)
    if (parts.length >= 2) return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
    return name.slice(0, 2).toUpperCase()
  }
  const email = user?.email?.trim()
  if (email) return email.slice(0, 2).toUpperCase()
  return 'GT'
}

export default function Dashboard({
  user,
  holdings,
  allHoldings,
  goals,
  allocations,
  selectedGoalId,
  goalEvents,
  checkIns,
  snapshotXirr,
  liveXirr,
  lastNavRefresh,
  navFailedFunds,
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
}: {
  user?: DashboardUser | null
  holdings: Holding[]
  /** Unfiltered holdings (including ₹0-value exited funds) for historical cashflow charts. */
  allHoldings?: Holding[]
  goals: Goal[]
  allocations: Allocations
  selectedGoalId: string | null
  goalEvents: GoalEvent[]
  checkIns: string[]
  snapshotXirr: number
  liveXirr: number | null
  lastNavRefresh?: string | null
  navFailedFunds?: string[]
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
}) {
  const invested = holdings.reduce((s, h) => s + h.invested, 0)
  const pendingInvested = holdings.filter((h) => h.valuePending).reduce((s, h) => s + h.invested, 0)
  const knownInvested = invested - pendingInvested
  const current = holdings.filter((h) => !h.valuePending).reduce((s, h) => s + h.currentValue, 0)
  const gain = current - knownInvested
  const gainPct = knownInvested > 0 ? (gain / knownInvested) * 100 : 0
  const isEmpty = holdings.length === 0
  const folioCount = useMemo(() => {
    const set = new Set<string>()
    for (const h of holdings) {
      if (!h.folio) continue
      for (const part of h.folio.split(',')) {
        const trimmed = part.trim()
        if (trimmed) set.add(trimmed)
      }
    }
    return set.size
  }, [holdings])

  const codes = useMemo(
    () => holdings.filter((h) => h.units != null && h.units > 0 && h.schemeCode != null).map((h) => h.schemeCode as number),
    [holdings],
  )
  const { data: hist, loading: histLoading, failed: histFailed } = useNavHistories(codes)
  const hasUnits = codes.length > 0

  const stats = useMemo(() => computeGoalStats(goals, holdings, allocations), [goals, holdings, allocations])
  const totalTarget = stats.reduce((s, x) => s + x.goal.targetAmount, 0)
  const totalCurrent = stats.reduce((s, x) => s + x.current, 0)
  const allProgress = totalTarget > 0 ? (totalCurrent / totalTarget) * 100 : 0
  const selectedStat = selectedGoalId ? stats.find((s) => s.goal.id === selectedGoalId) ?? null : null
  const onTrackCount = stats.filter(goalOnTrack).length

  // Value series — the whole portfolio for "All goals", the goal's own slice
  // (each holding's units/transactions scaled by its allocation %) otherwise.
  const chartHoldings = useMemo(() => {
    if (!selectedStat) return holdings
    const gid = selectedStat.goal.id
    return holdings
      .filter((h) => (allocations[h.id]?.[gid] ?? 0) > 0)
      .map((h) => {
        const p = (allocations[h.id]?.[gid] ?? 0) / 100
        return {
          ...h,
          units: (h.units ?? 0) * p,
          invested: h.invested * p,
          currentValue: h.currentValue * p,
          transactions: (h.transactions ?? []).map((t) => ({
            ...t,
            amount: t.amount * p,
            units: t.units != null ? t.units * p : undefined,
          })),
        }
      })
  }, [holdings, allocations, selectedStat])
  const valueSeries = useMemo(() => portfolioValueSeries(chartHoldings, hist), [chartHoldings, hist])
  const hasHistory = valueSeries.length > 1
  const hasTxns = holdings.some((h) => (h.transactions ?? []).length > 0)
  const [range, setRange] = useState<Range>('All')
  const [showInvested, setShowInvested] = useState(false)
  type FlowRange = '3M' | '6M' | '1Y' | '3Y' | '5Y' | 'All'
  const FLOW_MONTHS: Record<FlowRange, number | 'all'> = {
    '3M': 3,
    '6M': 6,
    '1Y': 13,
    '3Y': 36,
    '5Y': 60,
    All: 'all',
  }
  const [flowRange, setFlowRange] = useState<FlowRange>('1Y')
  const [flowChartType, setFlowChartType] = useState<'bar' | 'line'>('bar')
  const [showFlowInvested, setShowFlowInvested] = useState(true)
  const [showFlowWithdrawn, setShowFlowWithdrawn] = useState(true)
  const [showFlowTable, setShowFlowTable] = useState(false)
  const cashflowHoldings = useMemo(() => {
    const base = allHoldings ?? holdings
    if (!selectedStat) return base
    const gid = selectedStat.goal.id
    return base
      .filter((h) => (allocations[h.id]?.[gid] ?? 0) > 0)
      .map((h) => {
        const p = (allocations[h.id]?.[gid] ?? 0) / 100
        return {
          ...h,
          units: (h.units ?? 0) * p,
          invested: h.invested * p,
          currentValue: h.currentValue * p,
          transactions: (h.transactions ?? []).map((t) => ({
            ...t,
            amount: t.amount * p,
            units: t.units != null ? t.units * p : undefined,
          })),
        }
      })
  }, [allHoldings, holdings, allocations, selectedStat])
  const cashflowSeries = useMemo(
    () => monthlyCashflowSeries(cashflowHoldings, FLOW_MONTHS[flowRange]),
    [cashflowHoldings, flowRange],
  )
  const cashflowTotals = useMemo(
    () =>
      cashflowSeries.reduce(
        (acc, r) => ({ invested: acc.invested + r.invested, withdrawn: acc.withdrawn + r.withdrawn }),
        { invested: 0, withdrawn: 0 },
      ),
    [cashflowSeries],
  )
  const ranged = useMemo(() => {
    const cutoff = Date.now() - RANGE_DAYS[range] * 24 * 3600 * 1000
    return valueSeries.filter((p) => toMs(p.date) >= cutoff || range === 'All')
  }, [valueSeries, range])
  const allTimeHigh = useMemo(
    () => (valueSeries.length > 0 ? Math.max(...valueSeries.map((p) => p.value)) : null),
    [valueSeries],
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
  const threshold = largestCrossed(current)
  const typeSums = useMemo(() => {
    const sums = { equity: 0, debt: 0, gold: 0 }
    for (const h of holdings) if (!h.valuePending) sums[classifyHolding(h)] += h.currentValue
    return sums
  }, [holdings])

  const holdingsByValue = useMemo(
    () => [...holdings].sort((a, b) => b.currentValue - a.currentValue),
    [holdings],
  )
  const [showAllHoldings, setShowAllHoldings] = useState(false)
  const visibleHoldings = showAllHoldings ? holdingsByValue : holdingsByValue.slice(0, 3)

  const goalsByValue = useMemo(() => [...stats].sort((a, b) => b.current - a.current), [stats])
  const first3Goals = goalsByValue.slice(0, 3)

  // Compact "What's happening" feed — newest first: NAV refresh, portfolio
  // milestones (first date the value crossed a round threshold, from real NAV
  // history), goal events, and the CAS import. Full detail lives in the
  // ActivityFeed shown when the feed is expanded.
  const feedItems = useMemo((): FeedItem[] => {
    const items: FeedItem[] = []
    if (lastNavRefresh) {
      items.push({
        date: lastNavRefresh.slice(0, 10),
        text: (
          <>
            NAV refreshed — {dayChange != null ? (dayChange >= 0 ? 'up ' : 'down ') : ''}
            {dayChange != null && (
              <b>
                {dayChange >= 0 ? '+' : '−'}
                {inr(Math.abs(dayChange))}
              </b>
            )}{' '}
            today. Streak: Day {st.days}.
          </>
        ),
        dot: 'primary',
      })
    }
    if (threshold) {
      const first = valueSeries.find((p) => p.value >= threshold.v)
      if (first) {
        items.push({
          date: first.date,
          text: (
            <>
              <b>Milestone:</b> portfolio crossed {threshold.label} for the first time.
            </>
          ),
          dot: 'mint',
        })
      }
    }
    if (allTimeHigh != null && current > 0 && current >= allTimeHigh && allTimeHigh > 0) {
      items.push({
        date: localDateString(),
        text: (
          <>
            <b>All-time high</b> — your portfolio is worth {inr(current)}, the most it has ever been.
          </>
        ),
        dot: 'amber',
      })
    }
    const totalTxns = holdings.reduce((s, h) => s + (h.transactions ?? []).length, 0)
    if (totalTxns > 0) {
      const snap = holdings.map((h) => h.snapshotDate).sort().pop()
      items.push({
        date: snap ?? localDateString(),
        text: (
          <>
            CAS imported — {holdings.length} schemes, {totalTxns} transactions merged.
          </>
        ),
        dot: 'amber',
      })
    }
    for (const e of goalEvents) items.push({ date: e.date, text: e.text, dot: 'primary' })
    return items.sort((a, b) => b.date.localeCompare(a.date))
  }, [lastNavRefresh, dayChange, st.days, threshold, valueSeries, allTimeHigh, current, holdings, goalEvents])
  const [feedExpanded, setFeedExpanded] = useState(false)
  const visibleFeed = feedExpanded ? feedItems : feedItems.slice(0, 3)

  const insight = todayInsight(holdings, goals, allocations)
  const miles = milestones(holdings, goals, allocations, current, allTimeHigh)

  const chipLabel = selectedStat ? selectedStat.goal.name : 'All goals'
  const caption = selectedStat
    ? goalOnTrack(selectedStat)
      ? `${selectedStat.goal.name} is on its projected path · SIP needed ${inr(selectedStat.sipAt10)}/mo · tap a chip to switch the whole dashboard.`
      : `${selectedStat.goal.name} needs ${inr(selectedStat.sipAt10)}/mo to reach ${inrShort(selectedStat.goal.targetAmount)} by ${fmtDate(selectedStat.goal.targetDate)} · tap a chip to switch the whole dashboard.`
    : `All ${stats.length} goals · ${inr(totalCurrent)} of ${inrShort(totalTarget)} · tap a chip to switch the whole dashboard.`

  const lastNavTime = lastNavRefresh
    ? new Date(lastNavRefresh).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
    : null
  const todayStr = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' })

  const progressById = useMemo(
    () => Object.fromEntries(stats.map((s) => [s.goal.id, s.progressPct])),
    [stats],
  )

  const kpiSub = {
    invested: folioCount > 0 ? `${holdings.length} funds · ${folioCount} folios` : `${holdings.length} funds`,
    current:
      dayChange != null
        ? `${dayChange >= 0 ? '▲' : '▼'} ${inr(Math.abs(dayChange))} today`
        : 'No 1-day change yet',
    gain: `${gainPct >= 0 ? '+' : ''}${pct(gainPct, 1)} overall`,
    xirr: 'Per year',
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
        xirr: liveXirr != null ? liveXirr * 100 : snapshotXirr > 0 ? snapshotXirr : null,
        xirrStar: liveXirr == null && snapshotXirr > 0,
        investedSub: kpiSub.invested,
        currentSub: kpiSub.current,
        gainSub: kpiSub.gain,
        xirrSub:
          liveXirr != null || snapshotXirr > 0
            ? 'Per year'
            : hasTxns
              ? 'Needs since-inception CAS'
              : 'Needs Detailed CAS',
      }
    }
    const s = selectedStat
    const gx = goalXirr(s.goal, holdings, allocations)
    let gDay = 0
    let gDayKnown = false
    for (const h of holdings) {
      const p = allocations[h.id]?.[s.goal.id] ?? 0
      const dc = dayChangeForHolding(h)
      if (p > 0 && dc) {
        gDay += (dc.amount * p) / 100
        gDayKnown = true
      }
    }
    return {
      invested: s.invested,
      current: s.current,
      gain: s.gain,
      gainPct: s.gainPct,
      xirr: gx != null ? gx * 100 : null,
      xirrStar: false,
      investedSub: `${s.holdingCount} fund${s.holdingCount === 1 ? '' : 's'} · ${pct(s.progressPct, 0)} of ${inrShort(s.goal.targetAmount)}`,
      currentSub: gDayKnown
        ? `${gDay >= 0 ? '▲' : '▼'} ${inr(Math.abs(gDay))} today`
        : 'No 1-day change yet',
      gainSub: `${s.gainPct >= 0 ? '+' : ''}${pct(s.gainPct, 1)} overall`,
      xirrSub: gx != null ? 'Per year' : 'Needs CAS',
    }
  }, [selectedStat, invested, current, gain, gainPct, liveXirr, snapshotXirr, holdings, allocations, kpiSub])

  // ---- shared cards (rendered once per flow: mobile stack + desktop columns) ----
  const chartCard = (
    <Card>
      <CardHead title="Portfolio value" right={<Pill tone="primary">{chipLabel}</Pill>} />
      {isEmpty ? (
        <p className="mt-4 rounded-2xl border px-4 py-3 text-sm leading-relaxed" style={{ borderColor: 'var(--card-border)', background: 'var(--input-bg)', color: 'var(--text-secondary)' }}>
          No chart yet — import your Detailed CAS so we can draw your portfolio&rsquo;s history from real
          NAVs. We never draw made-up numbers.
        </p>
      ) : histLoading ? (
        <p className="mt-4 text-sm" style={{ color: 'var(--text-secondary)' }}>Loading NAV history…</p>
      ) : !hasHistory ? (
        <p className="mt-4 rounded-2xl border px-4 py-3 text-sm leading-relaxed" style={{ borderColor: 'var(--card-border)', background: 'var(--input-bg)', color: 'var(--text-secondary)' }}>
          {histFailed.length > 0
            ? `NAV history failed to load for ${histFailed.length} fund${histFailed.length === 1 ? '' : 's'} — check your connection and tap Refresh NAV.`
            : 'Not enough NAV history yet to draw a line — try again after a NAV refresh.'}
        </p>
      ) : (
        <>
          <div className="mt-4">
            <LineChart
              height={220}
              yFmt={(n) => inrShort(n)}
              tooltipYFmt={(n) => inr(n)}
              xFmt={shortDate}
              showDiff={showInvested && hasTxns}
              series={[
                {
                  label: 'Value',
                  color: 'var(--primary)',
                  area: true,
                  points: ranged.map((p) => ({ x: toMs(p.date), y: p.value })),
                },
                ...(showInvested && hasTxns
                  ? [
                      {
                        label: 'You put in',
                        color: '#9ca3af',
                        dashed: true,
                        points: ranged
                          .filter((p) => p.invested != null)
                          .map((p) => ({ x: toMs(p.date), y: p.invested as number })),
                      },
                    ]
                  : []),
              ]}
            />
          </div>
          <p className="mt-2 text-[13px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>{caption}</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {(['1M', '6M', '1Y', 'All'] as Range[]).map((r) => (
              <button
                key={r}
                onClick={() => setRange(r)}
                aria-pressed={range === r}
                className="rounded-full px-3 py-1 text-xs font-semibold"
                style={
                  range === r
                    ? { background: 'var(--gradient-brand)', color: 'var(--on-primary)' }
                    : { border: '1px solid var(--card-border)', color: 'var(--text-secondary)', background: 'var(--card-bg)' }
                }
              >
                {r}
              </button>
            ))}
            {hasTxns && (
              <button
                onClick={() => setShowInvested((v) => !v)}
                aria-pressed={showInvested}
                className="rounded-full border px-3 py-1 text-xs font-semibold"
                style={
                  showInvested
                    ? { borderColor: 'var(--primary)', background: 'var(--accent-soft)', color: 'var(--primary)' }
                    : { borderColor: 'var(--card-border)', color: 'var(--text-secondary)', background: 'var(--card-bg)' }
                }
              >
                {showInvested ? '✓ You put in' : 'Show what I put in'}
              </button>
            )}
          </div>
        </>
      )}
    </Card>
  )

  const hasFlowTxns = cashflowHoldings.some((h) => (h.transactions ?? []).length > 0)
  const cashflowCard = hasFlowTxns && (
    <Card>
      <CardHead
        title="Investments & withdrawals"
        right={
          <div className="flex rounded-full border p-0.5" role="group" aria-label="Chart type" style={{ borderColor: 'var(--card-border)' }}>
            {(['bar', 'line'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setFlowChartType(t)}
                aria-pressed={flowChartType === t}
                className="min-h-0 rounded-full px-2.5 py-1 text-xs font-semibold"
                style={
                  flowChartType === t
                    ? { background: 'var(--gradient-brand)', color: 'var(--on-primary)' }
                    : { color: 'var(--text-secondary)' }
                }
              >
                {t === 'bar' ? 'Bar' : 'Line'}
              </button>
            ))}
          </div>
        }
      />
      <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
        Invested <strong style={{ color: 'var(--success)' }}>{inr(cashflowTotals.invested)}</strong> · Withdrawn{' '}
        <strong style={{ color: 'var(--error)' }}>{inr(cashflowTotals.withdrawn)}</strong>
      </p>
      {cashflowSeries.length === 0 ? (
        <p className="mt-4 text-sm" style={{ color: 'var(--text-secondary)' }}>
          No transactions in this period.
        </p>
      ) : (
        <div className="mt-4 min-w-0">
          {flowChartType === 'bar' ? (
            <GroupedBars
              height={200}
              hideLegend
              yFmt={(n) => inrShort(n)}
              tooltipYFmt={(n) => inr(n)}
              groups={cashflowSeries.map((r) => ({
                label: r.label,
                bars: [
                  ...(showFlowInvested ? [{ label: 'Invested', value: r.invested, color: 'var(--success)' }] : []),
                  ...(showFlowWithdrawn ? [{ label: 'Withdrawn', value: r.withdrawn, color: 'var(--error)' }] : []),
                ],
              }))}
            />
          ) : (
            <LineChart
              height={200}
              yZero
              yFmt={(n) => inrShort(n)}
              tooltipYFmt={(n) => inr(n)}
              xFmt={(idx) => cashflowSeries[Math.round(idx)]?.label ?? ''}
              series={[
                ...(showFlowInvested
                  ? [
                      {
                        label: 'Invested',
                        color: 'var(--success)',
                        points: cashflowSeries.map((r, i) => ({ x: i, y: r.invested })),
                      },
                    ]
                  : []),
                ...(showFlowWithdrawn
                  ? [
                      {
                        label: 'Withdrawn',
                        color: 'var(--error)',
                        points: cashflowSeries.map((r, i) => ({ x: i, y: r.withdrawn })),
                      },
                    ]
                  : []),
              ]}
            />
          )}
          <div className="mt-2 flex flex-wrap justify-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (showFlowInvested && !showFlowWithdrawn) {
                  setShowFlowWithdrawn(true)
                } else {
                  setShowFlowInvested((v) => !v)
                }
              }}
              aria-pressed={showFlowInvested}
              className="min-h-0 flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition"
              style={
                showFlowInvested
                  ? { borderColor: 'var(--success)', background: 'color-mix(in srgb, var(--success) 12%, transparent)', color: 'var(--text-primary)' }
                  : { borderColor: 'var(--card-border)', color: 'var(--text-muted)', opacity: 0.6 }
              }
            >
              <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: 'var(--success)' }} />
              Invested
            </button>
            <button
              type="button"
              onClick={() => {
                if (showFlowWithdrawn && !showFlowInvested) {
                  setShowFlowInvested(true)
                } else {
                  setShowFlowWithdrawn((v) => !v)
                }
              }}
              aria-pressed={showFlowWithdrawn}
              className="min-h-0 flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition"
              style={
                showFlowWithdrawn
                  ? { borderColor: 'var(--error)', background: 'color-mix(in srgb, var(--error) 12%, transparent)', color: 'var(--text-primary)' }
                  : { borderColor: 'var(--card-border)', color: 'var(--text-muted)', opacity: 0.6 }
              }
            >
              <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: 'var(--error)' }} />
              Withdrawn
            </button>
          </div>
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {(['3M', '6M', '1Y', '3Y', '5Y', 'All'] as FlowRange[]).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setFlowRange(r)}
              aria-pressed={flowRange === r}
              className="min-h-0 rounded-full px-2.5 py-1 text-xs font-semibold"
              style={
                flowRange === r
                  ? { background: 'var(--gradient-brand)', color: 'var(--on-primary)' }
                  : { border: '1px solid var(--card-border)', color: 'var(--text-secondary)', background: 'var(--card-bg)' }
              }
            >
              {r}
            </button>
          ))}
        </div>
        {cashflowSeries.length > 0 && (
          <button
            type="button"
            onClick={() => setShowFlowTable((v) => !v)}
            className="min-h-0 text-xs font-semibold underline"
            style={{ color: 'var(--primary)' }}
          >
            {showFlowTable ? 'Hide monthly list' : 'Monthly list'}
          </button>
        )}
      </div>
      {showFlowTable && cashflowSeries.length > 0 && (
        <div className="mt-3 max-h-56 overflow-y-auto rounded-xl border" style={{ borderColor: 'var(--card-border)', background: 'var(--input-bg)' }}>
          <div className="divide-y" style={{ borderColor: 'var(--card-border)' }}>
            {[...cashflowSeries].reverse().map((r) => (
              <div key={r.ym} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>{r.label}</span>
                <span className="flex items-center gap-3 tabular-nums">
                  <span style={{ color: 'var(--success)' }}>+{inr(r.invested)}</span>
                  <span style={{ color: r.withdrawn > 0 ? 'var(--error)' : 'var(--text-muted)' }}>−{inr(r.withdrawn)}</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </Card>
  )

  const holdingsCard = (
    <Card>
      <CardHead
        title="Holdings"
        right={
          holdings.length > 3 ? (
            <button
              type="button"
              onClick={() => setShowAllHoldings((v) => !v)}
              className="text-sm font-semibold underline"
              style={{ color: 'var(--primary)' }}
            >
              {showAllHoldings ? 'Show less' : `Show all ${holdings.length}`}
            </button>
          ) : undefined
        }
      />
      {holdings.length === 0 ? (
        <p className="mt-4 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          No funds yet — import a CAS or add a fund manually.
        </p>
      ) : (
        <>
          {/* Desktop table */}
          <table className="mt-4 hidden w-full text-sm md:table" style={{ color: 'var(--text-primary)' }}>
            <thead>
              <tr className="text-left text-xs" style={{ color: 'var(--text-muted)' }}>
                <th className="pb-2 pr-2 font-semibold">Fund</th>
                <th className="pb-2 pr-2 text-right font-semibold">Invested</th>
                <th className="pb-2 pr-2 text-right font-semibold">Current</th>
                <th className="pb-2 pr-2 text-right font-semibold">Gain</th>
                <th className="pb-2 text-right font-semibold">1-day</th>
              </tr>
            </thead>
            <tbody>
              {visibleHoldings.map((h) => {
                const g = h.currentValue - h.invested
                const gpct = h.invested > 0 ? (g / h.invested) * 100 : 0
                const dc = dayChangeForHolding(h)
                return (
                  <tr key={h.id} className="border-t" style={{ borderColor: 'var(--card-border)' }}>
                    <td className="py-2.5 pr-2 font-semibold">{shortHoldingName(h.name)}</td>
                    <td className="py-2.5 pr-2 text-right">{inr(h.invested)}</td>
                    <td className="py-2.5 pr-2 text-right">{inr(h.currentValue)}</td>
                    <td className="py-2.5 pr-2 text-right" style={{ color: g >= 0 ? 'var(--success)' : 'var(--error)' }}>
                      {g >= 0 ? '+' : ''}
                      {pct(gpct, 1)}
                    </td>
                    <td className="py-2.5 text-right" style={{ color: dc == null ? 'var(--text-secondary)' : dc.amount >= 0 ? 'var(--success)' : 'var(--error)' }}>
                      {dc == null ? '—' : `${dc.amount >= 0 ? '+' : '−'}${inr(Math.abs(dc.amount))}`}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {/* Mobile rows */}
          <ul className="mt-4 space-y-3 md:hidden">
            {visibleHoldings.map((h) => {
              const g = h.currentValue - h.invested
              const gpct = h.invested > 0 ? (g / h.invested) * 100 : 0
              const bucketNames = Object.keys(allocations[h.id] ?? {})
                .map((gid) => goals.find((x) => x.id === gid)?.name)
                .filter(Boolean)
              return (
                <li key={h.id} className="flex items-center justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {shortHoldingName(h.name)}
                    </span>
                    <span className="block truncate text-xs" style={{ color: 'var(--text-secondary)' }}>
                      {bucketNames.length > 0 ? bucketNames.join(', ') : 'Unassigned'} · {classifyHolding(h) === 'equity' ? 'Equity' : classifyHolding(h) === 'debt' ? 'Liquid / Debt' : 'Gold'}
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="block text-sm font-bold" style={{ color: 'var(--text-primary)' }}>{inr(h.currentValue)}</span>
                    <span className="block text-xs font-semibold" style={{ color: g >= 0 ? 'var(--success)' : 'var(--error)' }}>
                      {g >= 0 ? '+' : ''}
                      {pct(gpct, 1)}
                    </span>
                  </span>
                </li>
              )
            })}
          </ul>
          {holdings.length > 3 && (
            <button
              type="button"
              onClick={() => setShowAllHoldings((v) => !v)}
              className="mt-3 text-sm font-semibold underline md:hidden"
              style={{ color: 'var(--primary)' }}
            >
              {showAllHoldings ? 'Show less' : `Show all ${holdings.length}`}
            </button>
          )}
        </>
      )}
    </Card>
  )

  const sipsCard = !isEmpty
    ? (() => {
        const detectedSips = extractSipsFromHoldings(holdings)
        if (detectedSips.length === 0) return null
        const totalSip = totalMonthlySip(detectedSips)
        const upcoming = upcomingSipsNext30Days(detectedSips)
        return (
          <Card>
            <h3 className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>
              Active &amp; Upcoming SIPs (Next 30 Days)
            </h3>
            <p className="mt-0.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
              Detected from your CAS systematic rows · Total monthly SIP commitment:{' '}
              <strong style={{ color: 'var(--text-primary)' }}>{inr(totalSip)}/mo</strong>
            </p>
            {upcoming.length > 0 && (
              <ul className="mt-3 divide-y text-sm" style={{ borderColor: 'var(--card-border)' }}>
                {upcoming.map((u) => {
                  const h = holdings.find((x) => x.id === u.sip.holdingId)
                  const nameCount = holdings.filter((x) => x.name === u.sip.name).length
                  const folioSuffix =
                    nameCount > 1 && h?.folio
                      ? ` · Folio …${h.folio.replace(/\s+/g, '').slice(-4)}`
                      : ''
                  return (
                    <li key={u.sip.id} className="flex items-center justify-between gap-2 py-2">
                      <span className="min-w-0 truncate" style={{ color: 'var(--text-secondary)' }}>
                        {u.sip.name}
                        {folioSuffix && (
                          <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                            {folioSuffix}
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 text-xs" style={{ color: 'var(--text-secondary)' }}>
                        {fmtDate(u.dueDate)} ({u.daysAway === 0 ? 'today' : `in ${u.daysAway}d`}) ·{' '}
                        <strong style={{ color: 'var(--text-primary)' }}>{inr(u.sip.amount)}</strong>
                      </span>
                    </li>
                  )
                })}
              </ul>
            )}
          </Card>
        )
      })()
    : null

  const donutCard = (
    <Card>
      <CardHead title="Allocation" right={<Pill tone="grey">Donut</Pill>} />
      {current <= 0 ? (
        <p className="mt-4 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          Add a fund or import a CAS and your allocation will show up here.
        </p>
      ) : (
        <div className="mt-4">
          <TypeDonut equity={typeSums.equity} debt={typeSums.debt} gold={typeSums.gold} />
        </div>
      )}
    </Card>
  )

  const ringsCard = (
    <Card>
      <CardHead title="Goal rings" right={<Pill tone="mint">{onTrackCount} on track</Pill>} />
      {stats.length === 0 ? (
        <p className="mt-4 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          No goals yet — create one to see its ring here.
        </p>
      ) : (
        <div className="mt-4 flex flex-wrap gap-3">
          {stats.map((s, i) => (
            <GoalRing
              key={s.goal.id}
              name={ringName(s.goal.name)}
              progressPct={s.progressPct}
              color={CHART_COLORS[i % CHART_COLORS.length]}
            />
          ))}
        </div>
      )}
    </Card>
  )

  const feedCard = (
    <Card>
      <CardHead
        title="What&rsquo;s happening"
        right={
          feedItems.length > 3 ? (
            <button
              type="button"
              onClick={() => setFeedExpanded((v) => !v)}
              aria-expanded={feedExpanded}
              className="text-sm font-semibold underline"
              style={{ color: 'var(--primary)' }}
            >
              {feedExpanded ? 'Show less' : 'Show all'}
            </button>
          ) : undefined
        }
      />
      {visibleFeed.length === 0 ? (
        <p className="mt-4 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          Nothing yet — import a CAS and refresh your NAV and your activity will show up here.
        </p>
      ) : (
        <ul className="mt-4 space-y-3">
          {visibleFeed.map((f, i) => (
            <li key={`${f.date}-${i}`} className="flex items-start gap-3 text-sm leading-relaxed">
              <span
                className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ background: dotColor(f.dot) }}
                aria-hidden
              />
              <span className="min-w-0">
                <span style={{ color: 'var(--text-primary)' }}>{f.text}</span>
                <span className="block text-xs" style={{ color: 'var(--text-muted)' }}>{fmtDate(f.date)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {feedExpanded && (
        <div className="mt-4 border-t pt-4" style={{ borderColor: 'var(--card-border)' }}>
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
        </div>
      )}
    </Card>
  )

  const insightCard = insight ? (
    <Card>
      <CardHead title="Today" />
      <p className="mt-3 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>{insight}</p>
    </Card>
  ) : null

  const streakBanner = (
    <div
      className="flex flex-col gap-3 rounded-3xl border p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between"
      style={{ background: 'var(--card-bg)', borderColor: 'var(--card-border)' }}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <Pill tone="primary">{st.days > 0 ? `Check-in streak · Day ${st.days}` : 'Check-in streak'}</Pill>
        <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
          {st.days > 0
            ? `${st.days} day${st.days === 1 ? '' : 's'} in a row. Refresh NAV daily to keep it alive.`
            : 'No streak yet — refresh your NAV today to start day 1.'}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {threshold && <Pill tone="mint">Milestone: {threshold.label} crossed</Pill>}
        {allTimeHigh != null && current > 0 && current >= allTimeHigh && allTimeHigh > 0 && (
          <Pill tone="amber">All-time high</Pill>
        )}
      </div>
    </div>
  )

  const kpiGrid = (
    <div className="grid grid-cols-2 gap-2.5 sm:gap-4 lg:grid-cols-4">
      <KpiCard label="Invested" value={isEmpty ? '—' : inr(kpi.invested)} sub={kpi.investedSub} />
      <KpiCard
        label="Current value"
        value={isEmpty ? '—' : inr(kpi.current)}
        sub={
          isEmpty ? (
            kpi.currentSub
          ) : (
            <button
              type="button"
              onClick={dayChange != null ? onOpenDaySheet : onRefreshNav}
              className="flex w-full min-h-0 items-center justify-between gap-1.5 text-left transition hover:opacity-80"
            >
              <span className="truncate">
                {dayChange != null ? (
                  <>
                    <span style={{ color: dayChange >= 0 ? 'var(--success)' : 'var(--error)' }}>
                      {dayChange >= 0 ? '▲' : '▼'} {dayChange >= 0 ? '+' : '−'}
                      {inr(Math.abs(dayChange))}
                    </span>{' '}
                    today
                  </>
                ) : (
                  kpi.currentSub
                )}
              </span>
              <span className="shrink-0 text-[11px] font-semibold" style={{ color: 'var(--primary)' }}>
                {dayChange != null ? 'Details ▾' : 'Refresh ↻'}
              </span>
            </button>
          )
        }
        updating={refreshing && !isEmpty}
      />
      <KpiCard
        label="Gain / loss"
        value={isEmpty ? '—' : `${kpi.gain >= 0 ? '+' : '−'}${inr(Math.abs(kpi.gain))}`}
        sub={kpi.gainSub}
        accent={isEmpty ? undefined : kpi.gain >= 0 ? 'green' : 'red'}
        updating={refreshing && !isEmpty}
      />
      <KpiCard
        label="XIRR"
        value={isEmpty || kpi.xirr == null ? '—' : `${pct(kpi.xirr, 2)}${kpi.xirrStar ? '*' : ''}`}
        sub={kpi.xirrSub}
        accent={isEmpty || kpi.xirr == null ? undefined : kpi.xirr > 0 ? 'green' : kpi.xirr < 0 ? 'red' : undefined}
        updating={refreshing && !isEmpty}
      />
    </div>
  )

  const chipsRow = (
    <GoalSelector
      goals={goals}
      selectedId={selectedGoalId}
      progressById={progressById}
      onSelect={onSelectGoal}
      showAll
      allProgress={allProgress}
      allTarget={totalTarget}
    />
  )

  const goalsMobileCard = (
    <Card>
      <CardHead
        title="Your goals"
        right={
          <button
            type="button"
            onClick={onCreateGoal}
            className="text-sm font-semibold underline"
            style={{ color: 'var(--primary)' }}
          >
            + Add
          </button>
        }
      />
      {stats.length === 0 ? (
        <p className="mt-4 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          No goals yet — create one to track progress.
        </p>
      ) : (
        <>
          <ul className="mt-4 space-y-4">
            {first3Goals.map((s) => {
              const pill = goalStatusPill(s)
              return (
                <li key={s.goal.id}>
                  <button
                    type="button"
                    onClick={() => {
                      onSelectGoal(s.goal.id)
                      onGoGoals?.()
                    }}
                    className="block w-full text-left"
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                        {s.goal.name}
                      </span>
                      <span className="flex shrink-0 items-center gap-2">
                        <Pill tone={pill.tone}>{pill.label}</Pill>
                        <span className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>{inr(s.current)}</span>
                      </span>
                    </span>
                    <span className="mt-2 block h-2 overflow-hidden rounded-full" style={{ background: 'var(--input-bg)' }}>
                      <span
                        className="block h-full rounded-full"
                        style={{ width: `${Math.min(100, s.progressPct)}%`, background: 'var(--gradient-brand)' }}
                      />
                    </span>
                    <span className="mt-1.5 block text-xs" style={{ color: 'var(--text-secondary)' }}>
                      SIP needed {inr(s.sipAt10)}/mo · {pct(s.progressPct, 0)} of {inrShort(s.goal.targetAmount)}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
          {stats.length > 3 && (
            <button
              type="button"
              onClick={onGoGoals}
              className="mt-3 text-sm font-semibold underline"
              style={{ color: 'var(--primary)' }}
            >
              + {stats.length - 3} more goals in the full list
            </button>
          )}
        </>
      )}
    </Card>
  )

  const fundsMobileCard = (
    <Card>
      <CardHead
        title="Funds"
        right={
          holdings.length > 3 ? (
            <button
              type="button"
              onClick={onGoFunds}
              className="text-sm font-semibold underline"
              style={{ color: 'var(--primary)' }}
            >
              Show all {holdings.length}
            </button>
          ) : undefined
        }
      />
      {holdings.length === 0 ? (
        <p className="mt-4 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          No funds yet — import a CAS or add a fund manually.
        </p>
      ) : (
        <ul className="mt-4 space-y-3">
          {holdingsByValue.slice(0, 3).map((h) => {
            const g = h.currentValue - h.invested
            const gpct = h.invested > 0 ? (g / h.invested) * 100 : 0
            const bucketNames = Object.keys(allocations[h.id] ?? {})
              .map((gid) => goals.find((x) => x.id === gid)?.name)
              .filter(Boolean)
            return (
              <li key={h.id} className="flex items-center justify-between gap-3">
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {shortHoldingName(h.name)}
                  </span>
                  <span className="block truncate text-xs" style={{ color: 'var(--text-secondary)' }}>
                    {bucketNames.length > 0 ? bucketNames.join(', ') : 'Unassigned'} · {classifyHolding(h) === 'equity' ? 'Equity' : classifyHolding(h) === 'debt' ? 'Liquid / Debt' : 'Gold'}
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  <span className="block text-sm font-bold" style={{ color: 'var(--text-primary)' }}>{inr(h.currentValue)}</span>
                  <span className="block text-xs font-semibold" style={{ color: g >= 0 ? 'var(--success)' : 'var(--error)' }}>
                    {g >= 0 ? '+' : ''}
                    {pct(gpct, 1)}
                  </span>
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )

  const firstName = getUserFirstName(user)

  const greetingHeader = (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <p className="truncate text-lg font-bold tracking-tight sm:text-2xl" style={{ color: 'var(--text-primary)' }}>
          {greeting()}{firstName ? `, ${firstName}` : ''}
        </p>
        <p className="mt-0.5 text-xs sm:text-sm" style={{ color: 'var(--text-secondary)' }}>
          {todayStr}
          {lastNavTime ? ` · NAV updated ${lastNavTime}` : ' · NAV not refreshed yet'}
        </p>
      </div>
    </div>
  )

  const inflationStrip = !isEmpty && (() => {
    const { txns: allTxns, total: realTotal } = completeCashflowsForXirr(holdings)
    if (allTxns.length === 0 || realTotal <= 0) return null
    const today = localDateString()
    const rXirr = realXirr(allTxns, realTotal, today)
    const rGain = realGain(allTxns, realTotal, today)
    return (
      <div
        className="rounded-2xl border px-4 py-3 text-xs"
        style={{ background: 'var(--card-bg)', borderColor: 'var(--card-border)', color: 'var(--text-secondary)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
            <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>Inflation-adjusted (Real):</span>
            <span>
              Real gain:{' '}
              <strong style={{ color: rGain >= 0 ? 'var(--success)' : 'var(--error)' }}>
                {rGain >= 0 ? '+' : '−'}
                {inr(Math.abs(rGain))}
              </strong>
            </span>
            <span>
              Real XIRR:{' '}
              <strong style={{ color: rXirr != null && rXirr >= 0 ? 'var(--success)' : 'var(--error)' }}>
                {rXirr != null ? pct(rXirr * 100, 2) : '—'}
              </strong>
            </span>
          </div>
          <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            CPI source: {CPI_META.source} (as of {CPI_META.asOf})
          </span>
        </div>
      </div>
    )
  })()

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
            className="min-h-0 rounded-full px-3.5 py-1.5 text-xs font-semibold transition disabled:opacity-60"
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
    <div className="space-y-6">
      {isEmpty && (
        <div
          className="rounded-3xl border p-6 text-center shadow-sm sm:p-8"
          style={{ background: 'var(--card-bg)', borderColor: 'var(--card-border)' }}
        >
          <div
            className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full text-2xl"
            style={{ background: 'var(--accent-soft)', color: 'var(--primary)' }}
            aria-hidden
          >
            ↑
          </div>
          <p className="text-lg font-bold" style={{ color: 'var(--text-primary)' }}>Start your tracker</p>
          <p className="mx-auto mt-1 max-w-md text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            Upload your Detailed CAS or add a fund to start — nothing is pre-filled. Your holdings,
            goals and returns will appear here once you add them.
          </p>
          <div className="mt-4">
            <button
              onClick={onImportCas}
              className="w-full rounded-lg px-4 py-2 text-sm font-semibold sm:w-auto"
              style={{ background: 'var(--gradient-brand)', color: 'var(--on-primary)' }}
            >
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
        </div>
      )}

      {/* Responsive greeting (mobile + web). */}
      {greetingHeader}

      {/* Smart refresh reminder based on order history frequency & NAV freshness. */}
      {refreshReminderBanner}

      {/* Mobile: Today insight at top; Desktop: Streak banner at top. */}
      <div className="lg:hidden">{insightCard}</div>
      <div className="hidden lg:block">{streakBanner}</div>

      {/* Goal-filter indicator — only when a goal chip is active. The KPIs
          below show that goal's slice only, so say so at the top (with the
          linked amount, or plainly that nothing is linked yet) and offer
          one tap back to All goals. Without this the ₹0 KPIs read as lost data. */}
      {selectedStat && (
        <button
          type="button"
          onClick={() => onSelectGoal(null)}
          className="flex w-full items-center justify-between gap-3 rounded-xl border px-4 py-3 text-left text-sm"
          style={{ borderColor: 'var(--accent-border)', background: 'var(--accent-soft)', color: 'var(--text)' }}
          aria-label={`Showing ${selectedStat.goal.name} only — tap to show all goals`}
        >
          <span className="flex min-w-0 flex-col gap-0.5 leading-snug">
            <span className="truncate font-semibold" style={{ color: 'var(--primary)' }}>
              Showing {selectedStat.goal.name} only
            </span>
            <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              {selectedStat.invested > 0
                ? `${inr(selectedStat.invested)} linked to this goal`
                : '₹0 linked to this goal yet — no funds assigned'}
            </span>
          </span>
          <span className="shrink-0 whitespace-nowrap text-xs font-semibold underline sm:text-sm" style={{ color: 'var(--primary)' }}>
            Show all goals
          </span>
        </button>
      )}

      {/* KPI row — 2×2 on mobile, 4 across on desktop. */}
      {kpiGrid}

      {/* Inflation strip + plain-words explainers at the top, right under the KPIs. */}
      {inflationStrip}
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

      {/* Goal chips — "All goals" first; switches the whole dashboard. */}
      {goals.length > 0 && chipsRow}

      {/* Mobile-only cards (the draft's mobile Home order). */}
      <div className="space-y-6 lg:hidden">
        {goalsMobileCard}
        {fundsMobileCard}
        {feedCard}
        {chartCard}
        {cashflowCard}
        {holdingsCard}
        {sipsCard}
        {donutCard}
        {ringsCard}
        {streakBanner}
      </div>

      {/* Desktop two columns: chart + cashflow + holdings | donut + rings + SIPs + feed + insight. */}
      <div className="hidden gap-6 lg:grid lg:grid-cols-2">
        <div className="min-w-0 space-y-6">
          {chartCard}
          {cashflowCard}
          {holdingsCard}
        </div>
        <div className="min-w-0 space-y-6">
          {donutCard}
          {ringsCard}
          {sipsCard}
          {feedCard}
          {insightCard}
        </div>
      </div>

      {/* Standing disclaimer. */}
      {!isEmpty && (
        <p
          className="rounded-xl border px-4 py-3 text-xs leading-relaxed"
          style={{ borderColor: 'var(--warning)', background: 'color-mix(in srgb, var(--warning) 8%, transparent)', color: 'var(--text-secondary)' }}
        >
          {!hasUnits && !hasTxns
            ? 'Upload a Detailed CAS (Import tab) to get real units and transactions — then the NAV refresh revalues each holding every day and the XIRR becomes live. '
            : ''}
          This is a tracking tool, not investment advice. Past returns do not guarantee future returns.
        </p>
      )}
    </div>
  )
}
