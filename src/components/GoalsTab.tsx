import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { PrototypeLineChart } from './charts'
import type { Allocations, Bucket, Goal, Holding } from '../lib/types'
import { computeGoalStats, goalOnTrack, goalStatusPill, goalXirr, isSafeGoal, isSafeGoalName, type GoalStats } from '../lib/goals'
import GoalCharts from './GoalCharts'
import CashOutPlanSection from './CashOutPlanSection'
import Explain from './Explain'
import { bucketValue } from '../lib/buckets'
import { dayChangeForHolding, finishDateISO, glideEquityPct, monthsToReach, projectRange } from '../lib/analysis'
import { fmtDate, inr, inrShort, pct, uid } from '../lib/format'
import { haptics } from '../lib/haptics'
import {
  DEFAULT_MC_ASSUMPTIONS,
  goalMonteCarloInputs,
  runGoalMonteCarlo,
  type MonteCarloAssumptions,
} from '../lib/montecarlo'
import ConfirmSheet from './ConfirmSheet'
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

function GoalForm({
  draft,
  setDraft,
  error,
  onSave,
  onCancel,
  saveLabel,
}: {
  draft: Goal
  setDraft: (g: Goal) => void
  error: string
  onSave: () => void
  onCancel: () => void
  saveLabel: string
}) {
  const inputCls =
    'mt-1 w-full rounded-lg border px-3 py-2 text-sm font-semibold'
  const inputStyle = {
    borderColor: 'var(--card-border)',
    background: 'var(--card-bg)',
    color: 'var(--text-primary)',
  } as React.CSSProperties
  const labelCls = 'block text-xs font-medium'
  const labelStyle = { color: 'var(--text-secondary)' } as React.CSSProperties
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={labelCls} style={labelStyle}>
          Goal name
          <input
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            placeholder="e.g. Marriage, New car, Emergency fund"
            className={inputCls}
            style={inputStyle}
            aria-label="Goal name"
          />
        </label>
        <label className={labelCls} style={labelStyle}>
          Target amount (₹)
          <input
            type="number"
            value={draft.targetAmount || ''}
            placeholder="1500000"
            onChange={(e) => setDraft({ ...draft, targetAmount: Number(e.target.value) })}
            className={inputCls}
            style={inputStyle}
          />
        </label>
        <label className={labelCls} style={labelStyle}>
          Target date
          <input
            type="date"
            value={draft.targetDate}
            onChange={(e) => setDraft({ ...draft, targetDate: e.target.value })}
            className={inputCls}
            style={inputStyle}
          />
        </label>
        <label className={labelCls} style={labelStyle}>
          Monthly SIP (₹) — used for projections &amp; finish date
          <input
            type="number"
            placeholder="0"
            value={draft.monthlySip ? String(draft.monthlySip) : ''}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              const cleaned = e.target.value.replace(/^0+(?=\d)/, '')
              setDraft({ ...draft, monthlySip: Number(cleaned) || 0 })
            }}
            className={inputCls}
            style={inputStyle}
          />
        </label>
      </div>
      <label className={labelCls} style={labelStyle}>
        Note
        <input
          value={draft.note ?? ''}
          onChange={(e) => setDraft({ ...draft, note: e.target.value })}
          className={inputCls}
          style={inputStyle}
        />
      </label>
      <label className="flex items-center gap-2 text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
        <input
          type="checkbox"
          checked={draft.isRetirement === true}
          onChange={(e) => setDraft({ ...draft, isRetirement: e.target.checked || undefined })}
          className="h-4 w-4"
          style={{ accentColor: 'var(--primary)' }}
        />
        This is my retirement goal (drives the Retirement tab)
      </label>
      <label className="flex items-start gap-2 text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
        <input
          type="checkbox"
          checked={draft.safe === true}
          onChange={(e) => setDraft({ ...draft, safe: e.target.checked || undefined })}
          className="mt-0.5 h-4 w-4 shrink-0"
          style={{ accentColor: 'var(--primary)' }}
        />
        <span>
          Safe goal — never move money into equity
          <span className="block font-normal" style={{ color: 'var(--text-secondary)' }}>
            Stays in liquid / safe funds; rebalancing never moves its money into equity.
          </span>
        </span>
      </label>
      {error && <p className="text-xs font-medium" style={{ color: 'var(--error)' }}>{error}</p>}
      <div className="flex gap-2">
        <button
          onClick={() => {
            haptics.success()
            onSave()
          }}
          className="rounded-lg px-4 py-2 text-sm font-semibold"
          style={{ background: 'var(--gradient-brand)', color: 'var(--on-primary)' }}
        >
          {saveLabel}
        </button>
        <button
          onClick={onCancel}
          className="rounded-lg border px-4 py-2 text-sm font-medium"
          style={{ borderColor: 'var(--card-border)', color: 'var(--text-secondary)', background: 'var(--card-bg)' }}
        >
          Cancel — creates nothing
        </button>
      </div>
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
}: {
  goals: Goal[]
  holdings: Holding[]
  allocations: Allocations
  buckets: Bucket[]
  selectedGoalId: string | null
  /** Shared Monte Carlo assumptions — the same state the Retirement tab edits, so both views agree. */
  mcAssumptions: MonteCarloAssumptions
  onUpdateMcAssumptions: (next: MonteCarloAssumptions) => void
  onUpdateGoals: (goals: Goal[]) => void
  /** Jump to the Analysis tab's buckets. */
  onManageBuckets?: (bucketId?: string) => void
  onOpenBreakGlass?: () => void
}) {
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
  const formRef = useRef<HTMLDivElement>(null)
  // When the form OPENS (add or edit), scroll it into view and focus the
  // name field. Only on the open transition — never while the user is typing
  // (draft changes on every keystroke).
  const formOpen = creating || editingId !== null
  const prevFormOpen = useRef(formOpen)
  useEffect(() => {
    if (formOpen && !prevFormOpen.current) {
      formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      const input = formRef.current?.querySelector('input')
      input?.focus({ preventScroll: true })
    }
    prevFormOpen.current = formOpen
  }, [formOpen])
  // Dedicated Goal Detail screen (null = show Goals list).
  const [expandedGoalId, setExpandedGoalId] = useState<string | null>(null)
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
    setExpandedGoalId((cur) => (cur === id ? null : id))
  }

  const startEdit = (g: Goal) => {
    setEditingId(g.id)
    setCreating(false)
    setDraft({ ...g })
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
          onClick={() => onUpdateMcAssumptions(DEFAULT_MC_ASSUMPTIONS)}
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
                  value={mcAssumptions[cls].returnPct}
                  onChange={(e) =>
                    onUpdateMcAssumptions({
                      ...mcAssumptions,
                      [cls]: { ...mcAssumptions[cls], returnPct: Number(e.target.value) || 0 },
                    })
                  }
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
                  value={mcAssumptions[cls].volPct}
                  onChange={(e) =>
                    onUpdateMcAssumptions({
                      ...mcAssumptions,
                      [cls]: { ...mcAssumptions[cls], volPct: Math.max(0, Number(e.target.value) || 0) },
                    })
                  }
                  className="mt-1 w-full rounded-lg border px-2 py-1 text-xs font-semibold"
                  style={{ borderColor: 'var(--card-border)', background: 'var(--card-bg)', color: 'var(--text-primary)' }}
                />
              </label>
            </div>
          </div>
        ))}
      </div>
    </div>
  )

  // The full detail for one goal — the summary rowlines first (as in the
  // design), then the buckets, Monte Carlo, glide path, editor, note,
  // Edit/Delete and its GoalCharts.
  const renderGoalDetail = (s: GoalStats) => {
    const g = s.goal
    const isEditing = editingId === g.id && draft
    if (isEditing && draft) {
      return (
        <GoalForm
          draft={draft}
          setDraft={setDraft}
          error={editError}
          onSave={saveEdit}
          onCancel={cancelForm}
          saveLabel="Save"
        />
      )
    }
    // 1-day change for this goal, from the holdings allocated to it.
    let dayChange = 0
    let dayChangeKnown = false
    for (const h of holdings) {
      const p = allocations[h.id]?.[g.id] ?? 0
      const dc = dayChangeForHolding(h)
      if (p > 0 && dc) {
        dayChange += (dc.amount * p) / 100
        dayChangeKnown = true
      }
    }
    const sip = g.monthlySip ?? 0
    const x = goalXirr(g, holdings, allocations)
    const range = projectRange(s.current, sip, s.monthsLeft)
    // Finish date uses the same 11% expected rate as the projection chart's
    // "closes in" line — one source of truth, so the two can never disagree.
    const monthsToFinish = monthsToReach(s.current, g.targetAmount, sip, 0.11)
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

    void dayChange
    void dayChangeKnown
    void x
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
          style={{ color: 'var(--primary)', minHeight: 32 }}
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
            <div className="gt-hero-label">Current value · {g.name} · {fmtDate(g.targetDate)}</div>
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
                  holdings={holdings}
                  allocations={allocations}
                  buckets={buckets}
                  onLinkFunds={onManageBuckets ? () => onManageBuckets() : undefined}
                />
              </div>
            )}
          </div>
        )}
        {/emerg/i.test(g.name) && onOpenBreakGlass && (
          <button type="button" className="gt-btn" onClick={onOpenBreakGlass}>
            Break-glass plan
          </button>
        )}

        {/* .kpi-pair: Monthly SIP + Glide path */}
        <div className="gt-kpi-pair">
          <button type="button" className="gt-kpi" onClick={() => startEdit(g)}>
            <span>Monthly SIP</span>
            <b>{sip > 0 ? inr(sip) : 'no SIP set'}</b>
            <small>Tap to edit goal</small>
          </button>
          <button type="button" className="gt-kpi" onClick={() => onManageBuckets?.()}>
            <span>Glide path</span>
            <b>{isSafeGoal(g) || s.monthsLeft <= 12 ? 'Safe (liquid / debt)' : 'Equity-heavy'}</b>
            <small>{isSafeGoal(g) ? 'Safe goal · target equity 0% · Safe = liquid/debt share' : s.monthsLeft <= 12 ? 'Safe = liquid/debt share · under 12 months out' : `Target equity ${equityTarget}% · Safe = liquid/debt share`}</small>
          </button>
        </div>

        {/* Per-goal SIP needed at 10% p.a. */}
        <div className="gt-rows" style={{ marginTop: 10 }}>
          {sip > 0 && (
            <div className="gt-row">
              <span className="main">
                <b>Planned SIP</b>
                <span>Monthly contribution</span>
              </span>
              <span className="amt"><b>{inr(sip)}/mo planned</b></span>
            </div>
          )}
          <div className="gt-row">
            <span className="main">
              <b>SIP needed (at 10% p.a.)</b>
              <span>Monthly SIP required to hit the target at 10% p.a.</span>
            </span>
            <span className="amt"><b>{inr(s.sipAt10)}/mo</b></span>
          </div>
        </div>
        <p className="gt-sub" style={{ margin: '8px 0 0' }}>
          SIP needed assumes a 10% p.a. return and equal monthly SIPs — illustrative only, not a guarantee.
        </p>

        {/* Where it lands */}
        <div>
          <div className="gt-sec-head">
            <h3>Where it lands (at 11% p.a.)</h3>
          </div>
          <div className="gt-chart">
            {(() => {
              const steps = [0, 0.18, 0.36, 0.54, 0.72, 0.88, 1]
              const projData = steps.map((f) =>
                Math.round(s.current + (range.expected - s.current) * Math.pow(f, sip > 0 ? 1.15 : 1.35)),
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
                        name: 'Projected value at 11% (no extra SIP)',
                        legend: 'Projected at 11%',
                        color: 'var(--primary)',
                        width: 3.2,
                        data: projData,
                      },
                      {
                        name: 'Target',
                        legend: `Target ${inrShort(g.targetAmount)}`,
                        color: 'var(--blue)',
                        dash: true,
                        data: targetData,
                      },
                    ]}
                    yMin={0}
                    yMax={Math.max(g.targetAmount, range.expected) * 1.08}
                    xLabels={xLabels}
                    tipLabels={tipLabels}
                    targetValue={g.targetAmount}
                    targetText={`Target ${inrShort(g.targetAmount)}`}
                    endText={inrShort(range.expected)}
                    ariaLabel={`Where ${g.name} lands: projected ${inrShort(range.expected)} against a ${inrShort(g.targetAmount)} target`}
                  />
                  <p className="gt-sub" style={{ marginTop: 12 }}>
                    At 11% with no extra SIP you land near <b style={{ color: 'var(--text)' }}>{inrShort(range.expected)}</b> against a {inrShort(g.targetAmount)} target.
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
              Simulated market paths at the current SIP ({sip > 0 ? `${inr(sip)}/mo` : '₹0/mo'}), against the {inr(g.targetAmount)} target.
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
            const growthRate = g.safe ? 0.06 : 0.12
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
                <b style={{ fontSize: 17, color: 'var(--text)' }}>Extra SIP (at {g.safe ? '6' : '12'}% p.a.): {inr(extra)}/month</b>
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
                  On top of the current {sip > 0 ? `${inr(sip)}/month SIP` : '₹0 SIP'} · assumes {g.safe ? '6' : '12'}%/yr growth.
                </p>
              </div>
            )
          })()}
        </div>

        {/* Linked funds / buckets */}
        <div>
          <div className="gt-sec-head">
            <h3>Linked funds</h3>
            {onManageBuckets && (
              <button type="button" className="link" onClick={() => onManageBuckets()}>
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
                    onClick={() => onManageBuckets?.(b.id)}
                  >
                    <span className={`ic ${i === 0 ? 'gt-ic-gold' : 'gt-ic-grey'}`} aria-hidden>
                      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                        <path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5" />
                      </svg>
                    </span>
                    <span className="main">
                      <b>{b.name}</b>
                      <span>Bucket · folio owner {b.name} · {v.count} mutual fund{v.count === 1 ? '' : 's'} linked to {g.name}</span>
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
            <button type="button" className="gt-btn ghost" onClick={() => onManageBuckets()}>
              Move money
            </button>
          )}
        </div>
        <div className="text-center">
          <button
            type="button"
            onClick={() => setConfirmDeleteId(g.id)}
            className="text-xs font-semibold"
            style={{ color: 'var(--red)', minHeight: 36 }}
          >
            Delete {g.name}
          </button>
        </div>
      </div>
    )
  }

  const GOAL_ICONS: { id: string; label: string; tone: string; path: string }[] = [
    { id: 'target', label: 'Target', tone: 'gold', path: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18Zm0-4.5a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9Zm0-3a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Z' },
    { id: 'heart', label: 'Marriage', tone: 'gold', path: 'M12 20.5S4 15.5 4 9.8A4.6 4.6 0 0 1 12 6a4.6 4.6 0 0 1 8 3.8c0 5.7-8 10.7-8 10.7Z' },
    { id: 'shield', label: 'Emergency', tone: 'green', path: 'M12 3 5 5.5V11c0 4.5 3 8.4 7 10 4-1.6 7-5.5 7-10V5.5L12 3Z' },
    { id: 'briefcase', label: 'Retirement', tone: 'blue', path: 'M4 8h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Zm5 0V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2' },
    { id: 'coin', label: 'Gold / money', tone: 'amber', path: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18Zm0-13v8m2-6.5c-.6-.8-3.4-.8-3.4.7 0 2.1 4 1.2 4 3.1 0 1.6-3 1.6-3.8.6' },
    { id: 'family', label: 'Family / child', tone: 'blue', path: 'M16 19a4 4 0 0 0-8 0m4-6a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Zm7 6a4 4 0 0 0-3-3.9M17.5 6.1a3.5 3.5 0 0 1 0 6.8' },
    { id: 'home', label: 'Home', tone: 'amber', path: 'M3 11.5 12 4l9 7.5M5.5 10v9.5h13V10M10 19.5v-5h4v5' },
    { id: 'car', label: 'Car', tone: 'blue', path: 'M5 16 6.5 9.5A2 2 0 0 1 8.4 8h7.2a2 2 0 0 1 1.9 1.5L19 16M4 16h16a1 1 0 0 1 1 1v2h-2.5M3 17v2h2.5m13 0H9m-3.5 0a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6Zm12 0a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6Z' },
    { id: 'plane', label: 'Travel', tone: 'teal', path: 'M10.5 13.5 3 11l1.5-1.5 6 .5L15 4.5a2.1 2.1 0 0 1 3 3L13.5 12l.5 6L12.5 19.5l-2-6Z' },
    { id: 'book', label: 'Education', tone: 'violet', path: 'M12 6c-1.5-1.3-3.5-2-7-2v14c3.5 0 5.5.7 7 2 1.5-1.3 3.5-2 7-2V4c-3.5 0-5.5.7-7 2Zm0 0v14' },
    { id: 'gift', label: 'Gift', tone: 'gold', path: 'M4 11h16v9H4zM12 11v9M4 7h16v4H4zM12 7a3 3 0 1 1 3-3c0 2-3 3-3 3Zm0 0a3 3 0 1 0-3-3c0 2 3 3 3 3Z' },
    { id: 'wallet', label: 'Savings', tone: 'amber', path: 'M3 7a2 2 0 0 1 2-2h13a1 1 0 0 1 1 1v2H6a3 3 0 0 0-3 3v6a2 2 0 0 0 2 2h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1H6a1 1 0 0 1-1-1V7Zm13 8h.01' },
  ]
  const goalIconMeta = (g: Goal): { tone: string; path: string } => {
    const chosen = GOAL_ICONS.find((i) => i.id === g.icon)
    if (chosen) return chosen
    const name = g.name
    if (/emerg/i.test(name)) {
      return { tone: 'green', path: 'M12 3 5 5.5V11c0 4.5 3 8.4 7 10 4-1.6 7-5.5 7-10V5.5L12 3Z' }
    }
    if (/retire|pension/i.test(name)) {
      return { tone: 'blue', path: 'M4 8h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Zm5 0V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2' }
    }
    if (/marriage|wedding|sister/i.test(name)) {
      return { tone: 'gold', path: 'M12 20.5S4 15.5 4 9.8A4.6 4.6 0 0 1 12 6a4.6 4.6 0 0 1 8 3.8c0 5.7-8 10.7-8 10.7Z' }
    }
    if (/gold/i.test(name)) {
      return { tone: 'amber', path: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18Zm0-13v8m2-6.5c-.6-.8-3.4-.8-3.4.7 0 2.1 4 1.2 4 3.1 0 1.6-3 1.6-3.8.6' }
    }
    if (/child|kid|edu/i.test(name)) {
      return { tone: 'blue', path: 'M16 19a4 4 0 0 0-8 0m4-6a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Zm7 6a4 4 0 0 0-3-3.9M17.5 6.1a3.5 3.5 0 0 1 0 6.8' }
    }
    if (/short|cash|house|home|car/i.test(name)) {
      return { tone: 'amber', path: 'M3 7a2 2 0 0 1 2-2h13a1 1 0 0 1 1 1v2H6a3 3 0 0 0-3 3v6a2 2 0 0 0 2 2h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1H6a1 1 0 0 1-1-1V7Zm13 8h.01' }
    }
    return { tone: 'gold', path: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18Zm0-4.5a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9Zm0-3a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Z' }
  }

  // One goal row: progress ring (icon + % inside) at left, name + meta in middle,
  // current value at right, and compact SIP line underneath; ⋮ is the row's only control.
  const renderGoalRow = (s: GoalStats) => {
    const g = s.goal
    const open = expandedGoalId === g.id
    const iconMeta = goalIconMeta(g)
    const p = Math.min(100, Math.round(s.progressPct))
    const ringRadius = 21
    const ringCirc = 2 * Math.PI * ringRadius
    const ringOffset = ringCirc * (1 - p / 100)
    const metaLine = `Target ${inrShort(g.targetAmount)} · by ${fmtDate(g.targetDate)}${s.monthsLeft > 0 ? ` · ${s.monthsLeft} months left` : ''}`
    const onTrack = s.gap <= 0 || (g.monthlySip ?? 0) >= s.sipAt10
    const sipLine = `${g.monthlySip != null && g.monthlySip > 0 ? `SIP ${inr(g.monthlySip)}/mo · needed ` : 'no SIP set · needed '}${inr(s.sipAt10)}/mo (10% p.a.)`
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
            <span className={`gt-goal-ring ${iconMeta.tone}`}>
              <svg width="48" height="48" viewBox="0 0 48 48" aria-hidden="true">
                <circle cx="24" cy="24" r={ringRadius} fill="none" stroke="var(--highlight)" strokeWidth="5" />
                {p > 0 && (
                  <circle
                    cx="24"
                    cy="24"
                    r={ringRadius}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="5"
                    strokeLinecap="round"
                    strokeDasharray={ringCirc.toFixed(1)}
                    strokeDashoffset={ringOffset.toFixed(1)}
                  />
                )}
              </svg>
              <span className="gr-c">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d={iconMeta.path} />
                </svg>
                <b>{p}%</b>
              </span>
            </span>
            <span className="main">
              <b>{g.name}</b>
              <span className="g-meta">{metaLine}</span>
            </span>
            <span className="amt">
              <b>{inr(s.current)}</b>
              <span>{p}% of {inrShort(g.targetAmount)}</span>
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
                setMenuUp(rect.bottom + 110 > bottomLimit)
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
    ? createPortal(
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
                  // Emergency / Gold Reserve goals default to Safe on creation.
                  setDraft({ ...draft, name, safe: creating && isSafeGoalName(name) ? true : draft.safe })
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
                    className={`gt-icon-choice ${i.tone}${draft.icon === i.id ? ' on' : ''}`}
                    onClick={() => {
                      haptics.tap()
                      setDraft({ ...draft, icon: draft.icon === i.id ? undefined : i.id })
                    }}
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d={i.path} />
                    </svg>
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
                placeholder="10,00,000"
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
                placeholder="10,000"
                value={draft.monthlySip && draft.monthlySip > 0 ? draft.monthlySip.toLocaleString('en-IN') : ''}
                onChange={(e) => {
                  const n = parseInt(e.target.value.replace(/[^0-9]/g, ''), 10) || 0
                  setDraft({ ...draft, monthlySip: n })
                }}
              />
            </div>
            <div className="gt-rows" style={{ marginTop: 8 }}>
              <div className="gt-row">
                <span className="main">
                  <b>Safe goal</b>
                  <span>Keep this goal in liquid / safe funds</span>
                </span>
                <button
                  type="button"
                  id="gfSafe"
                  className={`gt-toggle ${draft.safe ? 'on' : ''}`}
                  aria-label="Safe goal"
                  aria-pressed={Boolean(draft.safe)}
                  onClick={() => {
                    haptics.tap()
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
            <button type="button" className="gt-btn" onClick={saveEdit}>
              {creating ? 'Create goal' : 'Save changes'}
            </button>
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
      body={`${goals.find((g) => g.id === confirmDeleteId)?.name ?? 'This goal'} will be removed from your goals. Your holdings stay untouched.`}
      confirmLabel="Delete"
      danger
      onConfirm={() => deleteGoal(confirmDeleteId)}
      onCancel={() => setConfirmDeleteId(null)}
    />
  ) : null

  const toastPortal = toastMsg
    ? createPortal(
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
        <div ref={formRef} className="rounded-3xl border p-5 shadow-sm" style={{ background: 'var(--card-bg)', borderColor: 'var(--card-border)' }}>
          <b className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>Add a goal</b>
          <p className="mt-1 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
            The form comes first — nothing is created until you tap Save. No blank goals.
          </p>
          <div className="mt-4">
            {draft ? (
              <GoalForm
                draft={draft}
                setDraft={setDraft}
                error={editError}
                onSave={saveEdit}
                onCancel={cancelForm}
                saveLabel="Create goal"
              />
            ) : (
              <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
                Tap “Create your first goal” above to fill in the details.
              </p>
            )}
          </div>
        </div>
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
        const onTrackCount = stats.filter((s) => s.gap <= 0 || (s.goal.monthlySip ?? 0) >= s.sipAt10).length
        const savedPct = totalTarget > 0 ? Math.round((totalLinked / totalTarget) * 1000) / 10 : 0
        return (
          <div className="gt-summary-card">
            <div className="gt-hero-label">Goals {goals.length} · On track {onTrackCount} of {goals.length}</div>
            <div className="gt-row" style={{ borderTop: 0, padding: '4px 0' }}>
              <span className="main"><b>Total target</b></span>
              <span className="amt"><b>{inr(totalTarget)}</b></span>
            </div>
            <div className="gt-row" style={{ padding: '4px 0' }}>
              <span className="main"><b>Saved so far</b><span>{inr(totalUnlinked)} unlinked (mutual funds)</span></span>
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
          <button type="button" className="gt-btn ghost" onClick={() => onManageBuckets()}>⇄ Move money</button>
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
            <button type="button" className="link" onClick={() => onManageBuckets()}>Open in Analysis</button>
          </div>
          <p className="gt-sub" style={{ margin: '2px 0 0' }}>
            {buckets.length} bucket{buckets.length === 1 ? '' : 's'} linked to goals — tap a bucket to manage its fund slices.
          </p>
          <div className="gt-rows" style={{ marginTop: 6 }}>
            {buckets.map((b) => {
              const goalName = goals.find((g) => g.id === b.goalId)?.name ?? 'No goal'
              const members = (Array.isArray(b.members) ? b.members : []).filter((m) => m.percent > 0)
              return (
                <button key={b.id} type="button" className="gt-row" onClick={() => onManageBuckets()}>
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
        * SIP needed assumes a 10% p.a. return and equal monthly SIPs — illustrative only, not a guarantee.
        Projections use 8% / 11% / 14% p.a. on the current value plus the planned SIP; they are not
        predictions. Progress % uses current value ÷ target amount. Per-goal XIRR is allocation-weighted
        from CAS transactions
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
