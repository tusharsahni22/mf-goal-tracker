import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { PrototypeLineChart } from './charts'
import type { Allocations, Bucket, Goal, Holding } from '../lib/types'
import { assumedReturnForGoal, computeGoalStats, goalOnTrack, goalStatusPill, goalXirrDetail, isSafeGoal, isSafeGoalName, type GoalStats } from '../lib/goals'
import GoalCharts from './GoalCharts'
import GoalIcon from './GoalIcon'
import { GOAL_ICONS } from '../lib/goalIcons'
import CashOutPlanSection from './CashOutPlanSection'
import Explain from './Explain'
import { bucketValue } from '../lib/buckets'
import { glideEquityPct, monthsToReach, projectValue } from '../lib/analysis'
import { computeGoalDayChange, dayChangeScopeLabel, signedInr, signedPct } from '../lib/dayChange'
import { displayMonths, finishDateISO, fmtDate, inr, inrShort, pct, uid } from '../lib/format'
import { haptics } from '../lib/haptics'
import { menuShouldFlipUp } from '../lib/uiGuards'
import {
  DEFAULT_MC_ASSUMPTIONS,
  goalMonteCarloInputs,
  runGoalMonteCarlo,
  type MonteCarloAssumptions,
} from '../lib/montecarlo'
import ConfirmSheet from './ConfirmSheet'
import { cloneGoalDraft } from '../lib/dataSafety'
import type { BucketFocus } from '../lib/bucketFocus'
import { SegmentedSelect } from './StyledSelect'

function ProgressBar({ value }: { value: number }) {
  const w = Math.min(100, Math.max(0, value))
  return (
    <div className="h-2 w-full overflow-hidden rounded-full" style={{ background: 'var(--input-bg)' }}>
      <div
        className="animate-bar h-full rounded-full"
        style={{ width: `${w}%`, background: 'var(--gradient-brand)' }}
      />
    </div>
  )
}

function Pill({ tone, children }: { tone: 'primary' | 'rose' | 'grey' | 'mint'; children: React.ReactNode }) {
  const style: React.CSSProperties =
    tone === 'primary'
      ? { background: 'var(--gradient-brand)', color: 'var(--on-primary)' }
      : tone === 'rose'
        ? { background: 'color-mix(in srgb, var(--error) 12%, transparent)', color: 'var(--error)' }
        : tone === 'mint'
          ? { background: 'color-mix(in srgb, var(--success) 12%, transparent)', color: 'var(--success)' }
          : { background: 'var(--input-bg)', color: 'var(--text-secondary)' }
  return (
    <span className="inline-flex shrink-0 items-center rounded-full px-2.5 py-1 text-[11px] font-bold" style={style}>
      {children}
    </span>
  )
}

function Rowline({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5 text-sm">
      <span style={{ color: 'var(--text-secondary)' }}>{label}</span>
      <span className="shrink-0 text-right font-semibold" style={{ color: 'var(--text-primary)' }}>{value}</span>
    </div>
  )
}

const SORT_OPTIONS = [
  { value: 'date', label: 'Target date (soonest)' },
  { value: 'progress', label: 'Progress % ↓' },
  { value: 'current', label: 'Current value ↓' },
  { value: 'target', label: 'Target amount ↓' },
  { value: 'name', label: 'Name: A → Z' },
] as const

export default function GoalsTab({
  isActive = true,
  goals,
  holdings,
  allocations,
  buckets,
  selectedGoalId,
  mcAssumptions,
  onUpdateMcAssumptions,
  onUpdateGoals,
  onManageBuckets,
  onOpenBreakGlass,
  openGoalId,
  onOpenGoalChange,
  slabRate,
  onUpdateSlabRate,
  cashOutDone,
  onUpdateCashOutDone,
}: {
  isActive?: boolean
  goals: Goal[]
  holdings: Holding[]
  allocations: Allocations
  buckets: Bucket[]
  selectedGoalId: string | null
  /** Shared Monte Carlo assumptions — the same state the Retirement tab edits, so both views agree. */
  mcAssumptions: MonteCarloAssumptions
  onUpdateMcAssumptions: (next: MonteCarloAssumptions) => void
  onUpdateGoals: (goals: Goal[]) => void
  /** Open the Analysis bucket editor scoped to a goal/bucket (fault 35). */
  onManageBuckets?: (focus: BucketFocus) => void
  onOpenBreakGlass?: () => void
  /** Open goal detail — controlled by App so history/Back can drive it. */
  openGoalId: string | null
  onOpenGoalChange: (goalId: string | null) => void
  slabRate: number
  onUpdateSlabRate: (r: number) => void
  cashOutDone: Record<string, Record<string, boolean>>
  onUpdateCashOutDone: (next: Record<string, Record<string, boolean>>) => void
}) {
  // Keep-alive tabs (fault 47): portaled sheets hide while their tab is
  // inactive instead of floating over the tab the user moved to; the
  // draft/sheet state itself survives for the return.
  const portalIfActive = (...args: Parameters<typeof createPortal>) =>
    isActive ? createPortal(...args) : null
  const [cashOutOpenByGoal, setCashOutOpenByGoal] = useState<Record<string, boolean>>({})
  const [editingId, setEditingId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [draft, setDraft] = useState<Goal | null>(null)
  const [editError, setEditError] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [extraSipByGoal, setExtraSipByGoal] = useState<Record<string, number>>({})
  const [toastMsg, setToastMsg] = useState<string | null>(null)
  const toastTimerRef = useRef<number | null>(null)
  const showToast = (msg: string) => {
    setToastMsg(msg)
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 2600)
  }
  const [showMcSettings, setShowMcSettings] = useState(false)
  const [bucketsOpenByGoal, setBucketsOpenByGoal] = useState<Record<string, boolean>>({})
  const [landsOpenByGoal, setLandsOpenByGoal] = useState<Record<string, boolean>>({})
  const [goalSearch, setGoalSearch] = useState('')
  const [goalStatus, setGoalStatus] = useState<'all' | 'due_soon' | 'long_term' | 'not_started'>('all')
  const [goalSort, setGoalSort] = useState<'date' | 'progress' | 'current' | 'target' | 'name'>('date')
  const [openMenuId, setOpenMenuId] = useState<string | null>(null)
  const [menuUp, setMenuUp] = useState(false)
  useEffect(() => {
    if (!openMenuId) return
    const onDocClick = (ev: MouseEvent) => {
      if (!(ev.target as HTMLElement)?.closest?.('.gt-kebab-wrap')) {
        setOpenMenuId(null)
      }
    }
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setOpenMenuId(null)
    }
    document.addEventListener('click', onDocClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('click', onDocClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [openMenuId])
  // Dedicated Goal Detail screen (null = show Goals list). Controlled by
  // App (fault 47): opening pushes a history entry, Back returns here.
  const expandedGoalId = openGoalId && goals.some((g) => g.id === openGoalId) ? openGoalId : null
  const setExpandedGoalId = (id: string | null) => onOpenGoalChange(id)
  // Scroll to top when entering or leaving Goal Detail.
  const prevExpandedGoalId = useRef<string | null>(null)
  useEffect(() => {
    if (prevExpandedGoalId.current === expandedGoalId) return
    prevExpandedGoalId.current = expandedGoalId
    const raf = window.requestAnimationFrame(() => {
      const bodyEl = document.getElementById('gt-app-body')
      if (bodyEl) bodyEl.scrollTop = 0
      window.scrollTo(0, 0)
    })
    return () => window.cancelAnimationFrame(raf)
  }, [expandedGoalId])
  // Tapping a GoalSelector chip (in App) expands that goal. Only on a real
  // change of selection — never on mount.
  const prevSelectedGoalId = useRef(selectedGoalId)
  useEffect(() => {
    if (prevSelectedGoalId.current !== selectedGoalId) {
      prevSelectedGoalId.current = selectedGoalId
      if (selectedGoalId && goals.some((g) => g.id === selectedGoalId)) {
        setExpandedGoalId(selectedGoalId)
      }
    }
  }, [selectedGoalId, goals])

  const stats = computeGoalStats(goals, holdings, allocations)
  const filteredSortedStats = useMemo(() => {
    const q = goalSearch.trim().toLowerCase()
    const list = stats.filter((s) => {
      if (goalStatus === 'due_soon' && s.monthsLeft > 12) return false
      if (goalStatus === 'long_term' && s.monthsLeft <= 12) return false
      if (goalStatus === 'not_started' && s.current > 0) return false
      if (!q) return true
      return s.goal.name.toLowerCase().includes(q)
    })
    return [...list].sort((a, b) => {
      if (goalSort === 'name') return a.goal.name.localeCompare(b.goal.name)
      if (goalSort === 'progress') return b.progressPct - a.progressPct
      if (goalSort === 'current') return b.current - a.current
      if (goalSort === 'target') return b.goal.targetAmount - a.goal.targetAmount
      return a.goal.targetDate.localeCompare(b.goal.targetDate)
    })
  }, [stats, goalSearch, goalStatus, goalSort])
  // The selected goal leads the list; the rest follow the sort.
  const orderedStats = useMemo(() => {
    if (!selectedGoalId) return filteredSortedStats
    const sel = filteredSortedStats.find((s) => s.goal.id === selectedGoalId)
    if (!sel) return filteredSortedStats
    return [sel, ...filteredSortedStats.filter((s) => s.goal.id !== selectedGoalId)]
  }, [filteredSortedStats, selectedGoalId])

  const toggleGoal = (id: string) => {
    haptics.tap()
    setExpandedGoalId(expandedGoalId === id ? null : id)
  }

  // Once the user touches the Safe toggle, name-based auto-safe must never
  // override it (fault 31: explicit toggle wins over the name).
  const [safeTouched, setSafeTouched] = useState(false)
  const startEdit = (g: Goal) => {
    setEditingId(g.id)
    setCreating(false)
    // Show the effective safe state; saving writes it back explicitly.
    setDraft({ ...cloneGoalDraft(g), safe: isSafeGoal(g) })
    setSafeTouched(false)
    setEditError('')
  }
  const cancelForm = () => {
    // Creating or editing, cancelling discards the draft — nothing is added.
    setEditingId(null)
    setCreating(false)
    setDraft(null)
    setEditError('')
  }
  const saveEdit = () => {
    if (!draft) return
    if (!draft.name.trim() || draft.targetAmount <= 0 || !draft.targetDate) {
      setEditError('Fill in a name, a target amount above ₹0, and a target date.')
      return
    }
    const clean = { ...draft, name: draft.name.trim() }
    if (creating) {
      // New goal is only added to the list now that its details are filled in.
      onUpdateGoals([...goals, clean])
      showToast(`Goal created: ${clean.name}`)
    } else {
      onUpdateGoals(goals.map((g) => (g.id === clean.id ? clean : g)))
      showToast(`Goal updated: ${clean.name}`)
    }
    setEditingId(null)
    setCreating(false)
    setDraft(null)
    setEditError('')
  }
  const addGoal = () => {
    // Ask for the details FIRST — no blank goal is added to the list until
    // the user fills the form and saves. Cancelling creates nothing.
    // New goals default to NOT safe (safe is false).
    setDraft({
      id: uid('goal'),
      name: '',
      targetAmount: 0,
      targetDate: '',
      monthlySip: 0,
      safe: false,
      note: '',
    })
    setEditingId(null)
    setSafeTouched(false)
    setCreating(true)
    setEditError('')
  }
  const deleteGoal = (id: string) => {
    const g = goals.find((x) => x.id === id)
    onUpdateGoals(goals.filter((x) => x.id !== id))
    setConfirmDeleteId(null)
    if (expandedGoalId === id) setExpandedGoalId(null)
    if (g) showToast(`${g.name} deleted`)
  }

  // Shared Monte Carlo editor UI — shown once, inside the expanded goal's
  // detail. The state itself stays shared via the mcAssumptions props.
  const [mcDraft, setMcDraft] = useState<Record<'equity' | 'debt' | 'gold', { returnPct: string; volPct: string }> | null>(null)
  const [mcDraftError, setMcDraftError] = useState('')
  const shownMcDraft =
    mcDraft ??
    ({
      equity: { returnPct: String(mcAssumptions.equity.returnPct), volPct: String(mcAssumptions.equity.volPct) },
      debt: { returnPct: String(mcAssumptions.debt.returnPct), volPct: String(mcAssumptions.debt.volPct) },
      gold: { returnPct: String(mcAssumptions.gold.returnPct), volPct: String(mcAssumptions.gold.volPct) },
    } as const)
  const mcSettingsPanel = (
    <div className="mt-3 rounded-2xl border p-4" style={{ borderColor: 'var(--card-border)', background: 'var(--card-bg)' }}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Monte Carlo assumptions (10,000 simulated paths)</h3>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Runs 10,000 simulated market paths with random ups and downs to estimate how likely you are to reach each goal.
          </p>
        </div>
        <button
          onClick={() =>
            setMcDraft({
              equity: { returnPct: String(DEFAULT_MC_ASSUMPTIONS.equity.returnPct), volPct: String(DEFAULT_MC_ASSUMPTIONS.equity.volPct) },
              debt: { returnPct: String(DEFAULT_MC_ASSUMPTIONS.debt.returnPct), volPct: String(DEFAULT_MC_ASSUMPTIONS.debt.volPct) },
              gold: { returnPct: String(DEFAULT_MC_ASSUMPTIONS.gold.returnPct), volPct: String(DEFAULT_MC_ASSUMPTIONS.gold.volPct) },
            })
          }
          className="text-xs font-medium underline"
          style={{ color: 'var(--text-secondary)' }}
        >
          Reset defaults
        </button>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        {(['equity', 'debt', 'gold'] as const).map((cls) => (
          <div key={cls} className="rounded-xl border p-3" style={{ borderColor: 'var(--card-border)' }}>
            <p className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--text-secondary)' }}>{cls}</p>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <label className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                Return % p.a.
                <input
                  type="number"
                  step="0.5"
                  value={shownMcDraft[cls].returnPct}
                  onChange={(e) => {
                    setMcDraft({ ...shownMcDraft, [cls]: { ...shownMcDraft[cls], returnPct: e.target.value } })
                    setMcDraftError('')
                  }}
                  className="mt-1 w-full rounded-lg border px-2 py-1 text-xs font-semibold"
                  style={{ borderColor: 'var(--card-border)', background: 'var(--card-bg)', color: 'var(--text-primary)' }}
                />
              </label>
              <label className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                Swings (Vol %)
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  value={shownMcDraft[cls].volPct}
                  onChange={(e) => {
                    setMcDraft({ ...shownMcDraft, [cls]: { ...shownMcDraft[cls], volPct: e.target.value } })
                    setMcDraftError('')
                  }}
                  className="mt-1 w-full rounded-lg border px-2 py-1 text-xs font-semibold"
                  style={{ borderColor: 'var(--card-border)', background: 'var(--card-bg)', color: 'var(--text-primary)' }}
                />
              </label>
            </div>
          </div>
        ))}
      </div>
      {mcDraftError && (
        <p role="alert" className="mt-2 text-sm font-medium" style={{ color: 'var(--red)' }}>
          {mcDraftError}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          className="btn-primary text-sm"
          style={{ minHeight: 44 }}
          disabled={mcDraft == null}
          onClick={() => {
            const next = { ...mcAssumptions }
            for (const cls of ['equity', 'debt', 'gold'] as const) {
              const returnPct = Number(shownMcDraft[cls].returnPct)
              const volPct = Number(shownMcDraft[cls].volPct)
              if (shownMcDraft[cls].returnPct.trim() === '' || !Number.isFinite(returnPct) || returnPct < -20 || returnPct > 40) {
                setMcDraftError(`${cls} return must be between -20% and 40% a year — nothing was saved.`)
                return
              }
              if (shownMcDraft[cls].volPct.trim() === '' || !Number.isFinite(volPct) || volPct < 0 || volPct > 80) {
                setMcDraftError(`${cls} swings must be between 0% and 80% — nothing was saved.`)
                return
              }
              next[cls] = { returnPct, volPct }
            }
            onUpdateMcAssumptions(next)
            setMcDraft(null)
            setMcDraftError('')
          }}
        >
          Save assumptions
        </button>
        <button
          type="button"
          className="gt-btn ghost text-sm"
          style={{ minHeight: 44 }}
          disabled={mcDraft == null}
          onClick={() => {
            setMcDraft(null)
            setMcDraftError('')
          }}
        >
          Cancel changes
        </button>
      </div>
    </div>
  )

  // The full detail for one goal — the summary rowlines first (as in the
  // design), then the buckets, Monte Carlo, glide path, editor, note,
  // Edit/Delete and its GoalCharts.
  const renderGoalDetail = (s: GoalStats) => {
    const g = s.goal
    // 1-day change scoped to this goal's slices only, same definition and
    // NAV-date/coverage labels as Home (fault 26).
    const goalDayChange = computeGoalDayChange(holdings, allocations, g.id)
    // Effective SIP (detected running SIPs count — fault 11), same figure
    // Monte Carlo, on-track and Money Saver use for this goal.
    const sip = s.effectiveSip
    const xirrDetail = goalXirrDetail(g, holdings, allocations)
    // ONE assumed return for every figure on this screen (fault 30):
    // SIP needed, projection, finish date and extra-SIP all use it.
    const assumedReturn = s.assumedReturn ?? assumedReturnForGoal(g)
    const assumedPct = Math.round(assumedReturn * 100)
    const sipNeeded = s.sipNeededAssumed ?? s.sipAt10
    const projected = projectValue(s.current, sip, s.monthsLeft, assumedReturn)
    const monthsToFinish = monthsToReach(s.current, g.targetAmount, sip, assumedReturn)
    const finish = monthsToFinish === 0 ? 'Already funded' : monthsToFinish === Infinity ? 'Never at this SIP' : fmtDate(finishDateISO(monthsToFinish) ?? '')
    const targetDate = new Date(g.targetDate + 'T00:00:00')
    const finishDate = monthsToFinish > 0 && Number.isFinite(monthsToFinish) ? new Date(finishDateISO(monthsToFinish) ?? '') : null
    const ahead = finishDate ? finishDate < targetDate : false
    const equityTarget = glideEquityPct(s.monthsLeft)
    const goalBuckets = buckets.filter((b) => b.goalId === g.id)
    // Monte Carlo (same shared inputs and seed as the Retirement tab).
    const inputs = goalMonteCarloInputs(g, holdings, allocations, mcAssumptions)
    const mc = runGoalMonteCarlo({
      current: inputs.current,
      target: inputs.target,
      monthlySip: inputs.monthlySip,
      months: inputs.months,
      annualReturn: inputs.annualReturn,
      annualVol: inputs.annualVol,
    })

    void finish
    void ahead
    void confirmDeleteId
    void setConfirmDeleteId
    void showMcSettings
    void setShowMcSettings
    void bucketsOpenByGoal
    void setBucketsOpenByGoal
    void landsOpenByGoal
    void setLandsOpenByGoal
    void mcSettingsPanel
    void GoalCharts

    const ringPct = Math.min(100, Math.round(s.progressPct))
    const r = 50
    const circ = 2 * Math.PI * r
    const dashOff = circ * (1 - ringPct / 100)

    const mcProb = mc.probabilityPct
    const mcTone = mcProb === 0 ? 'red' : mcProb < 5 ? 'amber' : mcProb >= 99.5 ? 'green' : 'gold'
    const mcEnds = mcProb === 0 ? [92, 110, 128] : mcProb < 5 ? [58, 94, 130] : mcProb >= 99.5 ? [18, 40, 62] : [24, 68, 112]
    const mcColors = ['var(--green)', 'var(--blue)', 'var(--red)']

    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={() => setExpandedGoalId(null)}
          className="flex items-center gap-1.5 text-xs font-bold"
          style={{ color: 'var(--primary)', minHeight: 44, padding: '0 8px' }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M15 5l-7 7 7 7" />
          </svg>
          All goals
        </button>

        {/* Prototype .ring-wrap */}
        <div className="gt-ring-wrap">
          <div className="gt-ring">
            <svg width="118" height="118" viewBox="0 0 118 118">
              <circle cx="59" cy="59" r={r} fill="none" stroke="var(--row)" strokeWidth="11" />
              <circle
                cx="59"
                cy="59"
                r={r}
                fill="none"
                stroke="var(--primary)"
                strokeWidth="11"
                strokeLinecap="round"
                strokeDasharray={circ}
                strokeDashoffset={dashOff}
              />
            </svg>
            <div className="ring-c">
              <div>
                <b>{ringPct}%</b>
                <span>funded</span>
              </div>
            </div>
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2.5">
              <GoalIcon goal={g} />
              <div className="gt-hero-label">Current value · {g.name} · {fmtDate(g.targetDate)}</div>
            </div>
            <div style={{ fontSize: 27, fontWeight: 800, letterSpacing: '-0.02em', lineHeight: 1.15 }}>
              {inr(s.current)}
            </div>
            <p className="gt-sub" style={{ marginTop: 6 }}>
              Target {inr(g.targetAmount)}
              <br />
              Gap to target {inr(s.gap)} (target − current value)
            </p>
          </div>
        </div>

        {/* Primary CTA: Plan cash-out or Break-glass */}
        {s.monthsLeft <= 6 && (
          <div>
            <button
              type="button"
              className="gt-btn"
              onClick={() => setCashOutOpenByGoal((p) => ({ ...p, [g.id]: !(p[g.id] ?? false) }))}
            >
              {cashOutOpenByGoal[g.id] ? 'Hide cash-out plan' : 'Plan cash-out'}
            </button>
            {cashOutOpenByGoal[g.id] && (
              <div className="mt-3">
                <CashOutPlanSection
                  goal={g}
                  goals={goals}
                  holdings={holdings}
                  allocations={allocations}
                  buckets={buckets}
                  slabRate={slabRate}
                  onUpdateSlabRate={onUpdateSlabRate}
                  cashOutDone={cashOutDone}
                  onUpdateCashOutDone={onUpdateCashOutDone}
                  onLinkFunds={onManageBuckets ? () => onManageBuckets({ goalId: g.id, returnToDetail: true }) : undefined}
                />
              </div>
            )}
          </div>
        )}
        {g.isEmergency && onOpenBreakGlass && (
          <button type="button" className="gt-btn" onClick={onOpenBreakGlass}>
            Break-glass plan
          </button>
        )}

        {/* .kpi-pair: Monthly SIP + Glide path */}
        <div className="gt-kpi-pair">
          <button type="button" className="gt-kpi" onClick={() => startEdit(g)}>
            <span>Monthly SIP</span>
            <b>{sip > 0 ? inr(sip) : 'no SIP yet'}</b>
            <small>{s.sipSource === 'detected' ? 'Detected running · tap to edit goal' : 'Tap to edit goal'}</small>
          </button>
          <button type="button" className="gt-kpi" onClick={() => onManageBuckets?.({ goalId: g.id, returnToDetail: true })}>
            <span>Glide path</span>
            <b>{isSafeGoal(g) || s.monthsLeft <= 12 ? 'Safe 100% (liquid / debt)' : `Equity ${equityTarget}% · Safe ${100 - equityTarget}%`}</b>
            <small>
              {isSafeGoal(g)
                ? 'Safe goal · target equity 0%, safe (liquid/debt) 100%'
                : s.monthsLeft <= 12
                  ? 'Under 12 months out · target equity 0%, safe (liquid/debt) 100%'
                  : `Glide path target: equity ${equityTarget}%, safe (liquid/debt) ${100 - equityTarget}% — safe share rises as the date nears`}
            </small>
          </button>
        </div>

        {/* Per-goal SIP needed at the one assumed return for this goal */}
        <div className="gt-rows" style={{ marginTop: 10 }}>
          {sip > 0 && (
            <div className="gt-row">
              <span className="main">
                <b>Current SIP</b>
                <span>{s.sipSource === 'detected' ? 'Detected running into this goal' : 'Planned monthly contribution'}</span>
              </span>
              <span className="amt"><b>{inr(sip)}/mo {s.sipSource === 'detected' ? 'running' : 'planned'}</b></span>
            </div>
          )}
          <div className="gt-row">
            <span className="main">
              <b>SIP needed (at {assumedPct}% p.a.)</b>
              <span>
                Monthly SIP required to hit the target by {fmtDate(g.targetDate)} (
                {displayMonths(s.monthsLeft)} months left), crediting growth of money already saved
              </span>
            </span>
            <span className="amt"><b>{inr(sipNeeded)}/mo</b></span>
          </div>
          {goalDayChange?.displayChange != null && (
            <div className="gt-row">
              <span className="main">
                <b>Latest NAV change · {g.name} only</b>
                <span>{dayChangeScopeLabel(goalDayChange)} · goal slices only, not the whole portfolio</span>
              </span>
              <span className="amt">
                <b style={{ color: goalDayChange.displayChange >= 0 ? 'var(--green)' : 'var(--red)' }}>
                  {signedInr(goalDayChange.displayChange)}
                </b>
                <span>{signedPct(goalDayChange.pct)}</span>
              </span>
            </div>
          )}
          <div className="gt-row">
            <span className="main">
              <b>Goal XIRR (real, after inflation)</b>
              <span>
                {xirrDetail.included > 0
                  ? `From ${xirrDetail.included} linked holding${xirrDetail.included === 1 ? '' : 's'} with full purchase history`
                  : 'Needs a Detailed CAS with full purchase history'}
                {xirrDetail.excluded > 0
                  ? ` · ${xirrDetail.excluded} excluded (incomplete history): ${xirrDetail.excludedNames.join(', ')}`
                  : ''}
              </span>
            </span>
            <span className="amt">
              <b>{xirrDetail.xirr != null ? pct(xirrDetail.xirr * 100, 2) : '—'}</b>
            </span>
          </div>
        </div>
        <p className="gt-sub" style={{ margin: '8px 0 0' }}>
          Every projection on this screen — SIP needed, where it lands, finish date and extra SIP —
          assumes the same {assumedPct}% p.a. return{isSafeGoal(g) ? ' for a safe (liquid/debt) goal' : ''} and
          equal monthly SIPs. Illustrative only, not a guarantee.
        </p>

        {/* Where it lands */}
        <div>
          <div className="gt-sec-head">
            <h3>Where it lands (at {assumedPct}% p.a.)</h3>
          </div>
          <div className="gt-chart">
            {(() => {
              const steps = [0, 0.18, 0.36, 0.54, 0.72, 0.88, 1]
              const projData = steps.map((f) =>
                Math.round(s.current + (projected - s.current) * Math.pow(f, sip > 0 ? 1.15 : 1.35)),
              )
              const targetData = steps.map(() => g.targetAmount)
              const endLabel = fmtDate(g.targetDate)
              const midLabel =
                s.monthsLeft >= 24
                  ? `${Math.round(s.monthsLeft / 24)} yr${Math.round(s.monthsLeft / 24) === 1 ? '' : 's'}`
                  : `${Math.max(1, Math.round(s.monthsLeft / 2))} mo`
              const xLabels = ['Now', '', '', midLabel, '', '', endLabel]
              const tipLabels = steps.map((f, idx) =>
                idx === 0
                  ? 'Now'
                  : idx === steps.length - 1
                    ? endLabel
                    : `Month ${Math.max(1, Math.round(s.monthsLeft * f))}`,
              )
              return (
                <>
                  <PrototypeLineChart
                    series={[
                      {
                        name: `Projected value at ${assumedPct}% (with current SIP)`,
                        legend: `Projected at ${assumedPct}%`,
                        color: 'var(--chart-value)',
                        width: 3.2,
                        data: projData,
                      },
                      {
                        name: 'Target',
                        legend: `Target ${inrShort(g.targetAmount)}`,
                        color: 'var(--chart-benchmark)',
                        dash: true,
                        data: targetData,
                      },
                    ]}
                    yMin={0}
                    yMax={Math.max(g.targetAmount, projected) * 1.08}
                    xLabels={xLabels}
                    tipLabels={tipLabels}
                    targetValue={g.targetAmount}
                    targetText={`Target ${inrShort(g.targetAmount)}`}
                    endText={inrShort(projected)}
                    ariaLabel={`Where ${g.name} lands: projected ${inrShort(projected)} against a ${inrShort(g.targetAmount)} target`}
                  />
                  <p className="gt-sub" style={{ marginTop: 12 }}>
                    At {assumedPct}% p.a. with the current SIP you land near <b style={{ color: 'var(--text)' }}>{inrShort(projected)}</b> against a {inrShort(g.targetAmount)} target.
                  </p>
                </>
              )
            })()}
          </div>
        </div>

        {/* Monte Carlo */}
        <div>
          <div className="gt-sec-head">
            <h3>Monte Carlo</h3>
            <span className={`gt-pill gt-pill-${mcTone}`}>{pct(mcProb, mcProb > 0 && mcProb < 1 ? 1 : 0)}</span>
          </div>
          <div className="gt-mc-card">
            <b style={{ fontSize: 17, lineHeight: 1.4, display: 'block' }}>{mc.plainWords}</b>
            <p className="gt-sub" style={{ marginTop: 6 }}>
              Monte Carlo means trying 10,000 what-if market futures instead of one forecast, at
              the current SIP ({sip > 0 ? `${inr(sip)}/mo${s.sipSource === 'detected' ? ', detected running' : ', planned'}` : '₹0/mo — no SIP detected or planned'}), against the {inr(g.targetAmount)} target.
            </p>
            <p className="gt-sub" style={{ marginTop: 4 }}>
              Assumptions: equity {mcAssumptions.equity.returnPct}%/yr return with{' '}
              {mcAssumptions.equity.volPct}% swings, debt {mcAssumptions.debt.returnPct}%/yr with{' '}
              {mcAssumptions.debt.volPct}% swings, gold {mcAssumptions.gold.returnPct}%/yr with{' '}
              {mcAssumptions.gold.volPct}% swings. &ldquo;Swings&rdquo; (volatility) is how much
              yearly returns jump around the average — bigger swings, wider spread of outcomes.
            </p>
            <svg viewBox="0 0 340 150" role="img" aria-label={`Monte Carlo fan chart for ${g.name}`}>
              <line x1="12" y1="34" x2="328" y2="34" stroke="var(--muted)" strokeWidth="1.6" strokeDasharray="5 5" />
              <text x="12" y="24" fill="var(--muted)" fontSize="11" fontWeight="700">Target {inrShort(g.targetAmount)}</text>
              {mcEnds.map((y, idx) => (
                <path
                  key={idx}
                  d={`M12 128 C 110 ${(128 - (128 - y) * 0.25).toFixed(1)} 230 ${(128 - (128 - y) * 0.72).toFixed(1)} 328 ${y}`}
                  fill="none"
                  stroke={mcColors[idx]}
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  opacity="0.9"
                />
              ))}
              <circle cx="12" cy="128" r="4" fill="var(--primary)" />
            </svg>
            <div className="gt-legend">
              <span><i style={{ background: 'var(--green)' }} />Good markets</span>
              <span><i style={{ background: 'var(--blue)' }} />Median</span>
              <span><i style={{ background: 'var(--red)' }} />Poor markets</span>
            </div>
          </div>
        </div>

        {/* Extra SIP slider (prototype extraSipHtml) */}
        <div>
          <div className="gt-sec-head">
            <h3>Extra SIP</h3>
          </div>
          {s.gap <= 0 ? (
            <div className="gt-banner green" style={{ marginTop: 8 }}>
              <b>Goal already reached — no extra SIP needed.</b>
            </div>
          ) : (() => {
            const extra = extraSipByGoal[g.id] ?? 0
            const growthRate = assumedReturn
            const baseMonths = monthsToReach(s.current, g.targetAmount, sip, growthRate)
            const withExtraMonths = monthsToReach(s.current, g.targetAmount, sip + extra, growthRate)
            const soonerMonths = Number.isFinite(baseMonths) && Number.isFinite(withExtraMonths)
              ? Math.max(0, Math.round(baseMonths - withExtraMonths))
              : null
            const soonerText = extra === 0
              ? 'Slide to see how much sooner this goal finishes.'
              : !Number.isFinite(baseMonths)
                ? Number.isFinite(withExtraMonths)
                  ? `This extra SIP gets the goal started — it finishes in about ${Math.round(withExtraMonths)} months.`
                  : 'Keep sliding to reach your target.'
                : soonerMonths === 0
                  ? 'Finishes less than a month sooner at this extra SIP.'
                  : `This goal finishes ${soonerMonths} month${soonerMonths === 1 ? '' : 's'} sooner.`
            return (
              <div className="gt-mc-card">
                <b style={{ fontSize: 17, color: 'var(--text)' }}>Extra SIP (at {assumedPct}% p.a.): {inr(extra)}/month</b>
                <input
                  type="range"
                  min={0}
                  max={10000}
                  step={500}
                  value={extra}
                  onChange={(e) =>
                    setExtraSipByGoal((prev) => ({ ...prev, [g.id]: Number(e.target.value) }))
                  }
                  aria-label="Extra SIP per month"
                />
                <p className="gt-sub" style={{ margin: '4px 0 0' }}>{soonerText}</p>
                <p className="gt-sub" style={{ margin: '6px 0 0' }}>
                  On top of the current {sip > 0 ? `${inr(sip)}/month SIP` : '₹0 SIP'} · assumes {assumedPct}%/yr growth, the same rate as every projection above.
                </p>
              </div>
            )
          })()}
        </div>

        {/* Linked funds / buckets */}
        <div>
          <div className="gt-sec-head">
            <h3>Linked holdings</h3>
            {onManageBuckets && (
              <button type="button" className="link" onClick={() => onManageBuckets({ goalId: g.id, returnToDetail: true })}>
                Edit splits
              </button>
            )}
          </div>
          {goalBuckets.length === 0 ? (
            <p className="gt-sub">No buckets feeding this goal yet.</p>
          ) : (
            <div className="gt-rows">
              {goalBuckets.map((b, i) => {
                const v = bucketValue(b, holdings)
                const bTarget = b.targetAmount ?? g.targetAmount
                const prog = bTarget > 0 ? Math.round((v.current / bTarget) * 100) : 0
                return (
                  <button
                    key={b.id}
                    type="button"
                    className="gt-row"
                    onClick={() => onManageBuckets?.({ bucketId: b.id, goalId: g.id, returnToDetail: true })}
                  >
                    <span className={`ic ${i === 0 ? 'gt-ic-gold' : 'gt-ic-grey'}`} aria-hidden>
                      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                        <path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5" />
                      </svg>
                    </span>
                    <span className="main">
                      <b>{b.name}</b>
                      <span>Bucket · folio owner {b.name} · {v.count} holding{v.count === 1 ? '' : 's'} linked to {g.name}</span>
                    </span>
                    <span className="amt">
                      <b>{inr(v.current)}</b>
                      <span>Current value · {prog}% of target</span>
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
          )}
        </div>

        {/* Bottom actions: Edit goal + Move money */}
        <div className="gt-btn-row">
          <button type="button" className="gt-btn ghost" onClick={() => startEdit(g)}>
            Edit goal
          </button>
          {onManageBuckets && (
            <button type="button" className="gt-btn ghost" onClick={() => onManageBuckets({ goalId: g.id, returnToDetail: true })}>
              Move money
            </button>
          )}
        </div>
        <div className="text-center">
          <button
            type="button"
            onClick={() => setConfirmDeleteId(g.id)}
            className="text-xs font-semibold"
            style={{ color: 'var(--red)', minHeight: 44, padding: '0 8px' }}
          >
            Delete {g.name}
          </button>
        </div>
      </div>
    )
  }

  // One goal row: progress ring (icon + % inside) at left, name + meta in middle,
  // current value at right, and compact SIP line underneath; ⋮ is the row's only control.
  const renderGoalRow = (s: GoalStats) => {
    const g = s.goal
    const open = expandedGoalId === g.id
    const p = Math.min(100, Math.round(s.progressPct))
    const ringRadius = 21
    const ringCirc = 2 * Math.PI * ringRadius
    const ringOffset = ringCirc * (1 - p / 100)
    const metaLine = `Target ${inrShort(g.targetAmount)} · by ${fmtDate(g.targetDate)}${s.monthsLeft > 0 ? ` · ${displayMonths(s.monthsLeft)} months left` : ''}`
    const onTrack = goalOnTrack(s)
    const rowAssumedPct = Math.round((s.assumedReturn ?? assumedReturnForGoal(g)) * 100)
    const sipLine = `${s.effectiveSip > 0 ? `SIP ${inr(s.effectiveSip)}/mo ${s.sipSource === 'detected' ? 'running' : 'planned'} · needed ` : 'no SIP yet · needed '}${inr(s.sipNeededAssumed ?? s.sipAt10)}/mo (${rowAssumedPct}% p.a.)`
    return (
      <div key={g.id} className="gt-goal-item">
        <div className="gt-goal-row-wrap">
          <button
            type="button"
            onClick={() => toggleGoal(g.id)}
            aria-expanded={open}
            aria-label={`${g.name}, ${p}% funded, current value ${inr(s.current)} of ${inrShort(g.targetAmount)} target`}
            className="gt-row gt-goal-row"
            style={{ borderTop: 0 }}
          >
            <GoalIcon goal={g} />
            <span className="main">
              <b>{g.name}</b>
              <span className="g-meta">{metaLine}</span>
            </span>
            <span className="g-card-body">
              <span className={`gt-pill ${onTrack ? 'green' : 'red'}`}>{onTrack ? 'On track' : 'Behind'}</span>
              <span className="gt-progress"><i style={{ width: `${p}%` }} /></span>
              <span className="g-foot">
                <span>Saved {inr(s.current)} · {p}%</span>
                <span>Gap {inr(s.gap)}</span>
                <span>{sipLine}</span>
              </span>
            </span>
          </button>
          <div className="gt-kebab-wrap">
            <button
              type="button"
              className="gt-kebab-btn"
              aria-label={`More actions for ${g.name}`}
              aria-haspopup="menu"
              aria-expanded={openMenuId === g.id}
              onClick={(e) => {
                haptics.tap()
                const rect = e.currentTarget.getBoundingClientRect()
                const scroller = document.getElementById('gt-app-body')
                const bottomLimit = scroller ? scroller.getBoundingClientRect().bottom - 8 : window.innerHeight - 80
                setMenuUp(menuShouldFlipUp(rect.bottom, bottomLimit, 110))
                setOpenMenuId((cur) => (cur === g.id ? null : g.id))
              }}
            >
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <circle cx="12" cy="5" r="1.9" />
                <circle cx="12" cy="12" r="1.9" />
                <circle cx="12" cy="19" r="1.9" />
              </svg>
            </button>
            {openMenuId === g.id && (
              <div className={`gt-goal-menu${menuUp ? ' up' : ''}`} role="menu" aria-label={`${g.name} actions`}>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    haptics.tap()
                    setOpenMenuId(null)
                    startEdit(g)
                  }}
                  aria-label={`Edit ${g.name}`}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M21.2 6.8a1 1 0 0 0-4-4L3.8 16.2a2 2 0 0 0-.5.8L2 21.4a.5.5 0 0 0 .6.6l4.4-1.3a2 2 0 0 0 .8-.5L21.2 6.8Zm-6.2-1.8 4 4" />
                  </svg>
                  Edit
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="danger"
                  onClick={() => {
                    haptics.tap()
                    setOpenMenuId(null)
                    setConfirmDeleteId(g.id)
                  }}
                  aria-label={`Delete ${g.name}`}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m3 0-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6m5 5v6m4-6v6" />
                  </svg>
                  Delete
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    )
  }

  const goalFormSheet = draft
    ? portalIfActive(
        <div
          className="fixed inset-0 z-[100] flex items-end justify-center sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-label={creating ? 'Add goal' : 'Edit goal'}
        >
          <div
            className="fixed inset-0"
            style={{ background: 'rgba(4, 8, 18, 0.55)' }}
            onClick={() => {
              haptics.tap()
              cancelForm()
            }}
            aria-hidden
          />
          <div
            className="gt-sheet-panel relative z-10 w-full max-w-md rounded-t-[32px] border-t px-5 pb-6 pt-3 sm:rounded-[32px] sm:border"
            style={{
              background: 'var(--surface)',
              borderColor: 'var(--border)',
              maxHeight: '88dvh',
              overflowY: 'auto',
            }}
          >
            <div
              className="mx-auto mb-4 h-[5px] w-11 rounded-full sm:hidden"
              style={{ background: 'var(--border)' }}
              aria-hidden
            />
            <h3 className="text-[19px] font-bold tracking-tight" style={{ color: 'var(--text)' }}>
              {creating ? 'Add goal' : 'Edit goal'}
            </h3>
            <p className="gt-sub mt-1">
              {creating
                ? 'Name it, set a target — link funds to it afterwards.'
                : `Update ${draft.name || 'this goal'} — projections update everywhere.`}
            </p>
            <div className="gt-field">
              <label htmlFor="gfName">Goal name</label>
              <input
                id="gfName"
                placeholder="e.g. Home down payment"
                value={draft.name}
                onChange={(e) => {
                  const name = e.target.value
                  // Emergency / Gold goals default to Safe on creation — only
                  // until the user touches the toggle themselves (fault 31).
                  setDraft({
                    ...draft,
                    name,
                    safe: creating && !safeTouched && isSafeGoalName(name) ? true : draft.safe,
                  })
                }}
                autoComplete="off"
              />
            </div>
            <div className="gt-field">
              <label>Goal icon</label>
              <div className="gt-icon-picker" role="radiogroup" aria-label="Goal icon">
                {GOAL_ICONS.map((i) => (
                  <button
                    key={i.id}
                    type="button"
                    role="radio"
                    aria-checked={draft.icon === i.id}
                    aria-label={i.label}
                    title={i.label}
                    className={`gt-icon-choice${draft.icon === i.id ? ' on' : ''}`}
                    onClick={() => {
                      haptics.tap()
                      setDraft({ ...draft, icon: draft.icon === i.id ? undefined : i.id })
                    }}
                  >
                    <span aria-hidden="true">{i.emoji}</span>
                  </button>
                ))}
              </div>
              <p className="gt-sub" style={{ margin: '6px 0 0' }}>Tap again to go back to auto icon by name.</p>
            </div>
            <div className="gt-field">
              <label htmlFor="gfTarget">Target amount (₹)</label>
              <input
                id="gfTarget"
                inputMode="numeric"
                placeholder="e.g. 10,00,000"
                value={draft.targetAmount > 0 ? draft.targetAmount.toLocaleString('en-IN') : ''}
                onChange={(e) => {
                  const n = parseInt(e.target.value.replace(/[^0-9]/g, ''), 10) || 0
                  setDraft({ ...draft, targetAmount: n })
                }}
              />
            </div>
            <div className="gt-field">
              <label htmlFor="gfDate">Target date</label>
              <input
                id="gfDate"
                type="date"
                value={draft.targetDate}
                onChange={(e) => setDraft({ ...draft, targetDate: e.target.value })}
              />
            </div>
            <div className="gt-field">
              <label htmlFor="gfSip">Monthly SIP (₹)</label>
              <input
                id="gfSip"
                inputMode="numeric"
                placeholder="e.g. 5,000"
                value={draft.monthlySip && draft.monthlySip > 0 ? draft.monthlySip.toLocaleString('en-IN') : ''}
                onChange={(e) => {
                  const n = parseInt(e.target.value.replace(/[^0-9]/g, ''), 10) || 0
                  setDraft({ ...draft, monthlySip: n })
                }}
              />
            </div>
            <div className="gt-field">
              <label htmlFor="gfNote">Note</label>
              <input
                id="gfNote"
                placeholder="Optional note"
                value={draft.note ?? ''}
                onChange={(e) => setDraft({ ...draft, note: e.target.value })}
                autoComplete="off"
              />
            </div>
            <div className="gt-rows" style={{ marginTop: 8 }}>
              <div className="gt-row">
                <span className="main">
                  <b>Retirement goal</b>
                  <span>Drives the Retirement tab — currently {draft.isRetirement ? 'On' : 'Off'}</span>
                </span>
                <button
                  type="button"
                  className={`gt-toggle ${draft.isRetirement ? 'on' : ''}`}
                  aria-label="Retirement goal"
                  aria-pressed={Boolean(draft.isRetirement)}
                  onClick={() => {
                    haptics.tap()
                    setDraft({ ...draft, isRetirement: draft.isRetirement ? undefined : true })
                  }}
                />
              </div>
              <div className="gt-row">
                <span className="main">
                  <b>Safe goal</b>
                  <span>Keep this goal in liquid / safe funds — currently {draft.safe ? 'On' : 'Off'}</span>
                </span>
                <button
                  type="button"
                  id="gfSafe"
                  className={`gt-toggle ${draft.safe ? 'on' : ''}`}
                  aria-label="Safe goal"
                  aria-pressed={Boolean(draft.safe)}
                  onClick={() => {
                    haptics.tap()
                    setSafeTouched(true)
                    setDraft({ ...draft, safe: !draft.safe })
                  }}
                />
              </div>
            </div>
            {editError && (
              <p className="mt-3 text-xs font-semibold" style={{ color: 'var(--red)' }}>
                {editError}
              </p>
            )}
            <button
              type="button"
              className="gt-btn"
              onClick={saveEdit}
              disabled={!draft.name.trim() || draft.targetAmount <= 0 || !draft.targetDate}
            >
              {creating ? 'Create goal' : 'Save changes'}
            </button>
            {(!draft.name.trim() || draft.targetAmount <= 0 || !draft.targetDate) && (
              <p className="gt-sub" style={{ marginTop: 8 }}>
                Add {!draft.name.trim() ? 'a goal name' : draft.targetAmount <= 0 ? 'a target amount above ₹0' : 'a target date'} to turn this on.
              </p>
            )}
            <button type="button" className="gt-btn ghost" onClick={cancelForm}>
              Cancel
            </button>
          </div>
        </div>,
        document.body,
      )
    : null

  const deleteConfirmSheet = confirmDeleteId ? (
    <ConfirmSheet
      open
      title="Delete this goal?"
      body={`${goals.find((g) => g.id === confirmDeleteId)?.name ?? 'This goal'} will be removed from your goals. Your holdings stay untouched, and money linked to this goal becomes unassigned.`}
      confirmLabel="Delete"
      danger
      onConfirm={() => deleteGoal(confirmDeleteId)}
      onCancel={() => setConfirmDeleteId(null)}
    />
  ) : null

  const toastPortal = toastMsg
    ? portalIfActive(
        <div
          className="fixed bottom-24 left-1/2 z-[120] -translate-x-1/2 rounded-full px-5 py-3 text-sm font-bold shadow-lg"
          style={{ background: 'var(--text)', color: 'var(--bg)' }}
          role="status"
        >
          {toastMsg}
        </div>,
        document.body,
      )
    : null

  const activeDetailStat = expandedGoalId ? stats.find((s) => s.goal.id === expandedGoalId) ?? null : null
  if (activeDetailStat && !creating) {
    return (
      <>
        {renderGoalDetail(activeDetailStat)}
        {goalFormSheet}
        {deleteConfirmSheet}
        {toastPortal}
      </>
    )
  }

  if (goals.length === 0) {
    return (
      <div className="space-y-6">
        <div className="rounded-3xl border p-6 text-center shadow-sm" style={{ background: 'var(--card-bg)', borderColor: 'var(--card-border)' }}>
          <p className="text-lg font-bold" style={{ color: 'var(--text-primary)' }}>No goals yet</p>
          <p className="mx-auto mt-1 max-w-md text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            Create your first goal — name it, set the amount and target date, and add a monthly SIP.
            Then link holdings to it from the Holdings tab, or import a CAS first.
          </p>
          <button
            onClick={addGoal}
            className="mt-4 w-full rounded-lg px-4 py-2 text-sm font-semibold sm:w-auto"
            style={{ background: 'var(--gradient-brand)', color: 'var(--on-primary)' }}
          >
            + Create your first goal
          </button>
        </div>
        {goalFormSheet}
        {deleteConfirmSheet}
        {toastPortal}
      </div>
    )
  }

  const totalLinked = stats.reduce((sum, s) => sum + s.current, 0)
  const totalPortfolio = holdings.reduce((sum, h) => sum + (h.valuePending ? 0 : h.currentValue), 0)
  const totalUnlinked = Math.max(0, totalPortfolio - totalLinked)

  return (
    <div className="space-y-4">
      {(() => {
        const totalTarget = goals.reduce((a, g) => a + g.targetAmount, 0)
        const onTrackCount = stats.filter(goalOnTrack).length
        const savedPct = totalTarget > 0 ? Math.round((totalLinked / totalTarget) * 1000) / 10 : 0
        return (
          <div className="gt-summary-card">
            <div className="gt-hero-label">Goals {goals.length} · On track {onTrackCount} of {goals.length}</div>
            <div className="gt-row" style={{ borderTop: 0, padding: '4px 0' }}>
              <span className="main"><b>Total target</b></span>
              <span className="amt"><b>{inr(totalTarget)}</b></span>
            </div>
            <div className="gt-row" style={{ padding: '4px 0' }}>
              <span className="main"><b>Saved so far</b><span>{inr(totalUnlinked)} unlinked (all holdings)</span></span>
              <span className="amt"><b>{inr(totalLinked)}</b></span>
            </div>
            <div className="gt-progress" style={{ marginTop: 10 }}><i style={{ width: `${Math.min(100, savedPct)}%` }} /></div>
            <p className="gt-sub" style={{ margin: '8px 0 0' }}>{savedPct}% of total target saved</p>
          </div>
        )
      })()}
      <div className="gt-btn-row">
        <button type="button" className="gt-btn" onClick={() => { haptics.primary(); addGoal() }}>+ Add goal</button>
        {onManageBuckets && (
          <button type="button" className="gt-btn ghost" onClick={() => onManageBuckets({})}>⇄ Move money</button>
        )}
      </div>
      <div>
        <div className="gt-chips">
          {([
            ['all', 'All'],
            ['due_soon', 'Due soon'],
            ['long_term', 'Long term'],
            ['not_started', 'Not started'],
          ] as const).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setGoalStatus(k)}
              className={goalStatus === k ? 'on' : ''}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {filteredSortedStats.length === 0 ? (
        <div className="gt-empty">
          <b>No goals match</b>
          <p className="gt-sub">Try a different filter above.</p>
        </div>
      ) : (
        <div className="gt-goal-cards">
          {orderedStats.map((s) => renderGoalRow(s))}
        </div>
      )}

      {onManageBuckets && (
        <div className="gt-summary-card" style={{ marginTop: 18 }}>
          <div className="gt-sec-head" style={{ marginTop: 0 }}>
            <h3>Manage buckets</h3>
            <button type="button" className="link" onClick={() => onManageBuckets({})}>Open in Analysis</button>
          </div>
          <p className="gt-sub" style={{ margin: '2px 0 0' }}>
            {buckets.length} bucket{buckets.length === 1 ? '' : 's'} linked to goals — tap a bucket to manage its holding slices.
          </p>
          <div className="gt-rows" style={{ marginTop: 6 }}>
            {buckets.map((b) => {
              const goalName = goals.find((g) => g.id === b.goalId)?.name ?? 'No goal'
              const members = (Array.isArray(b.members) ? b.members : []).filter((m) => m.percent > 0)
              return (
                <button key={b.id} type="button" className="gt-row" onClick={() => onManageBuckets({ bucketId: b.id, goalId: b.goalId ?? undefined })}>
                  <span className="ic gt-ic-gold" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5" /></svg>
                  </span>
                  <span className="main">
                    <b>{b.name}</b>
                    <span>→ {goalName} · {members.length} fund{members.length === 1 ? '' : 's'}</span>
                  </span>
                  <span className="amt">
                    <span className="gt-amt-label">Current value</span>
                    <b>{inr(bucketValue(b, holdings).current)}</b>
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      )}

      <Explain label="What is a glide path?">
        A glide path is the plan to slowly move a goal&rsquo;s money from equity funds (which grow fast but
        swing) into liquid funds (steady, safe) as the target date gets closer — so a market fall just
        before you need the money hurts less. Each goal card shows its target equity % for where it is
        on that path.
      </Explain>

      <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
        * SIP needed and every goal projection assume one labelled return — 11% p.a. for equity
        goals, 6% p.a. for safe goals — and equal monthly SIPs; illustrative only, not a guarantee.
        Months left is rounded up for display; the maths uses exact fractional months. Progress %
        uses current value ÷ target amount. Per-goal XIRR is allocation-weighted from CAS transactions
        with complete purchase history (incomplete holdings are excluded and named in the goal detail)
        {holdings.some((h) => (h.transactions ?? []).length > 0)
          ? '.'
          : ' — it shows “—” until a Detailed CAS is uploaded.'}
      </p>

      {goalFormSheet}
      {deleteConfirmSheet}
      {toastPortal}
    </div>
  )
}
