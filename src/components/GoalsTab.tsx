import { useEffect, useMemo, useRef, useState } from 'react'
import type { Allocations, Bucket, Goal, Holding } from '../lib/types'
import { computeGoalStats, goalOnTrack, goalStatusPill, goalXirr, type GoalStats } from '../lib/goals'
import GoalCharts from './GoalCharts'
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
}) {
  const [editingId, setEditingId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [draft, setDraft] = useState<Goal | null>(null)
  const [editError, setEditError] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [showMcSettings, setShowMcSettings] = useState(false)
  const [bucketsOpenByGoal, setBucketsOpenByGoal] = useState<Record<string, boolean>>({})
  const [landsOpenByGoal, setLandsOpenByGoal] = useState<Record<string, boolean>>({})
  const [goalSearch, setGoalSearch] = useState('')
  const [goalStatus, setGoalStatus] = useState<'all' | 'in_progress' | 'reached' | 'unfunded'>('all')
  const [goalSort, setGoalSort] = useState<'date' | 'progress' | 'current' | 'target' | 'name'>('date')
  const [groupOpen, setGroupOpen] = useState(false)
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
  // One row expanded at a time. Default: the selected goal (Retirement when
  // nothing is picked), else the first goal by target date.
  const [expandedGoalId, setExpandedGoalId] = useState<string | null>(() => {
    if (selectedGoalId && goals.some((g) => g.id === selectedGoalId)) return selectedGoalId
    const first = [...goals].sort((a, b) => a.targetDate.localeCompare(b.targetDate))[0]
    return first?.id ?? null
  })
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
      if (goalStatus === 'reached' && s.gap > 0) return false
      if (goalStatus === 'in_progress' && (s.gap <= 0 || s.current <= 0)) return false
      if (goalStatus === 'unfunded' && s.current > 0) return false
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
  // "Lists stop at 3": with the default view (no search, all statuses) the
  // first 3 goals are rows and the rest sit in one grouped row. Any search or
  // filter shows every match as its own row.
  const isDefaultView = goalSearch.trim() === '' && goalStatus === 'all'
  const showGrouped = isDefaultView && orderedStats.length > 3
  const topStats = showGrouped ? orderedStats.slice(0, 3) : orderedStats
  const groupedStats = showGrouped ? orderedStats.slice(3) : []
  const groupedCurrent = groupedStats.reduce((s, x) => s + x.current, 0)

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
    if (creating) {
      // New goal is only added to the list now that its details are filled in.
      onUpdateGoals([...goals, draft])
    } else {
      onUpdateGoals(goals.map((g) => (g.id === draft.id ? draft : g)))
    }
    setEditingId(null)
    setCreating(false)
    setDraft(null)
    setEditError('')
  }
  const addGoal = () => {
    // Ask for the details FIRST — no blank goal is added to the list until
    // the user fills the form and saves. Cancelling creates nothing.
    // New goals default to NOT safe (safe is left unset).
    setDraft({
      id: uid('goal'),
      name: '',
      targetAmount: 0,
      targetDate: '',
      monthlySip: 0,
      note: '',
    })
    setEditingId(null)
    setCreating(true)
    setEditError('')
  }
  const deleteGoal = (id: string) => {
    onUpdateGoals(goals.filter((g) => g.id !== id))
    setConfirmDeleteId(null)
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

    return (
      <div className="space-y-4 pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => startEdit(g)}
            className="min-h-0 rounded-lg border px-3 py-1.5 text-xs font-semibold"
            style={{ borderColor: 'var(--card-border)', color: 'var(--text-primary)', background: 'var(--card-bg)' }}
          >
            Edit target
          </button>
          <button
            type="button"
            onClick={() => setConfirmDeleteId(g.id)}
            className="min-h-0 rounded-lg border px-3 py-1.5 text-xs font-semibold"
            style={{ borderColor: 'var(--error)', color: 'var(--error)' }}
          >
            Delete
          </button>
        </div>
        <div className="divide-y" style={{ borderColor: 'var(--card-border)' }}>
          <Rowline
            label="Per-goal XIRR · 1-day change"
            value={
              <>
                <span style={{ color: x == null ? 'var(--text-primary)' : x >= 0 ? 'var(--success)' : 'var(--error)' }}>{x != null ? pct(x * 100, 1) : '—'}</span>
                {' · '}
                <span style={{ color: !dayChangeKnown ? 'var(--text-primary)' : dayChange >= 0 ? 'var(--success)' : 'var(--error)' }}>
                  {dayChangeKnown ? `${dayChange >= 0 ? '+' : '−'}${inr(Math.abs(dayChange))}` : '—'}
                </span>
              </>
            }
          />
          <Rowline label="Invested · Gain" value={`${inr(s.invested)} · ${s.gain >= 0 ? '+' : '−'}${pct(Math.abs(s.gainPct), 1)}`} />
          <Rowline
            label="SIP needed · Planned SIP"
            value={`${s.gap > 0 ? `Needs ${inr(s.sipAt10)}/mo` : 'On target'} · ${sip > 0 ? `${inr(sip)}/mo` : 'Not set'}`}
          />
          <Rowline
            label="Projected finish"
            value={
              <span style={{ color: ahead ? 'var(--success)' : 'var(--text-primary)' }}>
                {finish}
                {ahead ? ' — ahead of target' : ''}
              </span>
            }
          />
          <Rowline
            label="Buckets"
            value={
              goalBuckets.length === 0
                ? 'No buckets yet'
                : goalBuckets.map((b) => `${b.name} (${b.members.length} fund${b.members.length === 1 ? '' : 's'})`).join(' · ')
            }
          />
        </div>

        <div className="rounded-xl border p-3" style={{ borderColor: 'var(--card-border)', background: 'var(--input-bg)' }}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                haptics.tap()
                setBucketsOpenByGoal((prev) => ({ ...prev, [g.id]: !(prev[g.id] ?? true) }))
              }}
              aria-expanded={bucketsOpenByGoal[g.id] ?? true}
              className="flex min-h-0 items-center gap-1.5 text-left text-xs font-semibold uppercase tracking-wide"
              style={{ color: 'var(--text-secondary)' }}
            >
              <span>Buckets feeding this goal ({goalBuckets.length})</span>
              <span aria-hidden>{(bucketsOpenByGoal[g.id] ?? true) ? '▴' : '▾'}</span>
            </button>
            {onManageBuckets && (
              <button
                type="button"
                onClick={() => {
                  haptics.tap()
                  onManageBuckets()
                }}
                className="min-h-0 rounded-lg border px-2.5 py-1 text-xs font-semibold"
                style={{ borderColor: 'var(--card-border)', background: 'var(--card-bg)', color: 'var(--text-primary)' }}
              >
                Manage buckets →
              </button>
            )}
          </div>
          {(bucketsOpenByGoal[g.id] ?? true) && (
            goalBuckets.length === 0 ? (
              <p className="mt-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
                No buckets feed this goal yet — create one on the Analysis tab and link
                it here, or add a fund and pick this goal.
              </p>
            ) : (
              <ul className="mt-2 space-y-2">
                {goalBuckets.map((b) => {
                  const v = bucketValue(b, holdings)
                  const target = b.targetAmount ?? g.targetAmount
                  const prog = target > 0 ? (v.current / target) * 100 : 0
                  const memberNames = (b.members ?? [])
                    .filter((m) => m.percent > 0)
                    .map((m) => {
                      const h = holdings.find((x) => x.id === m.holdingId)
                      return h ? `${h.name} (${m.percent}%)` : null
                    })
                    .filter(Boolean)
                  return (
                    <li key={b.id}>
                      <button
                        type="button"
                        onClick={() => {
                          haptics.tap()
                          onManageBuckets?.(b.id)
                        }}
                        className="block w-full rounded-lg border px-2.5 py-2 text-left transition hover:opacity-85"
                        style={{ borderColor: 'var(--card-border)', background: 'var(--card-bg)' }}
                      >
                        <p className="flex items-baseline justify-between gap-2 text-sm">
                          <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                            {b.name} →
                          </span>
                          <span className="shrink-0 font-semibold" style={{ color: 'var(--text-primary)' }}>
                            {inr(v.current)} · {pct(prog)} of {inrShort(target)}
                          </span>
                        </p>
                        <p className="mt-0.5 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                          {v.count} fund{v.count === 1 ? '' : 's'} · invested {inr(v.invested)}
                          {v.pendingInvested > 0 ? ` · ${inr(v.pendingInvested)} pending NAV` : ''}
                        </p>
                        {memberNames.length > 0 && (
                          <p className="mt-0.5 truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            {memberNames.join(' · ')}
                          </p>
                        )}
                        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full" style={{ background: 'var(--input-bg)' }}>
                          <div
                            className="h-full rounded-full"
                            style={{ width: `${Math.min(100, Math.max(0, prog))}%`, background: 'var(--gradient-brand)' }}
                          />
                        </div>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )
          )}
          {s.pendingInvested > 0 && (
            <p className="mt-2 text-xs" style={{ color: 'var(--amber)' }}>
              {inr(s.pendingInvested)} of this goal is pending NAV — not counted in the
              current value above until the NAV loads.
            </p>
          )}
        </div>

        <div className="rounded-xl border p-3" style={{ borderColor: 'var(--card-border)', background: 'var(--input-bg)' }}>
          <button
            type="button"
            onClick={() => {
              haptics.tap()
              setLandsOpenByGoal((prev) => ({ ...prev, [g.id]: !prev[g.id] }))
            }}
            aria-expanded={Boolean(landsOpenByGoal[g.id])}
            className="flex w-full min-h-0 items-center justify-between gap-2 text-left text-xs font-semibold uppercase tracking-wide"
            style={{ color: 'var(--text-secondary)' }}
          >
            <span>Where it lands by {fmtDate(g.targetDate)} — at {sip > 0 ? `${inr(sip)}/mo SIP` : 'no SIP'}</span>
            <span aria-hidden className="shrink-0">{landsOpenByGoal[g.id] ? '▴' : '▾'}</span>
          </button>
          {landsOpenByGoal[g.id] && (
            <>
              <div className="mt-2 grid grid-cols-3 gap-2 text-center text-sm">
                <div><p className="text-xs" style={{ color: 'var(--text-secondary)' }}>Conservative · 8%</p><p className="font-semibold" style={{ color: 'var(--text-primary)' }}>{inrShort(range.conservative)}</p></div>
                <div><p className="text-xs" style={{ color: 'var(--text-secondary)' }}>Expected · 11%</p><p className="font-semibold" style={{ color: 'var(--text-primary)' }}>{inrShort(range.expected)}</p></div>
                <div><p className="text-xs" style={{ color: 'var(--text-secondary)' }}>Optimistic · 14%</p><p className="font-semibold" style={{ color: 'var(--text-primary)' }}>{inrShort(range.optimistic)}</p></div>
              </div>
              <div className="mt-3 border-t pt-3" style={{ borderColor: 'var(--card-border)' }}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                    Monte Carlo probability: <span>{pct(mc.probabilityPct, mc.probabilityPct > 0 && mc.probabilityPct < 1 ? 1 : 0)}</span>
                  </p>
                  <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>{mc.plainWords}</span>
                </div>
                <div className="mt-2 grid grid-cols-3 gap-2 text-center text-xs">
                  <div>
                    <p style={{ color: 'var(--text-secondary)' }}>10th pct (bad luck)</p>
                    <p className="font-semibold" style={{ color: 'var(--text-primary)' }}>{inrShort(mc.p10)}</p>
                  </div>
                  <div>
                    <p style={{ color: 'var(--text-secondary)' }}>50th pct (median)</p>
                    <p className="font-semibold" style={{ color: 'var(--text-primary)' }}>{inrShort(mc.p50)}</p>
                  </div>
                  <div>
                    <p style={{ color: 'var(--text-secondary)' }}>90th pct (good luck)</p>
                    <p className="font-semibold" style={{ color: 'var(--text-primary)' }}>{inrShort(mc.p90)}</p>
                  </div>
                </div>
                <p className="mt-1.5 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                  Assumes {inputs.returnPct.toFixed(1)}% return, {inputs.volPct.toFixed(1)}% swings across 10,000 simulated paths.
                </p>
              </div>
              <p className="mt-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
                Glide path (de-risking): target equity {equityTarget}% with {s.monthsLeft} months left —
                equity falls to 30% in the final year and 10% at the target date. See the Analysis tab for
                drift vs this glide path.
              </p>
            </>
          )}
        </div>

        <div>
          <button
            onClick={() => setShowMcSettings((v) => !v)}
            className="rounded-lg border px-3 py-2 text-xs font-semibold"
            style={{ borderColor: 'var(--card-border)', color: 'var(--text-primary)', background: 'var(--card-bg)' }}
          >
            {showMcSettings ? 'Hide return & swing assumptions' : 'Edit Monte Carlo assumptions'}
          </button>
          {showMcSettings && mcSettingsPanel}
        </div>

        {g.note && <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>{g.note}</p>}

        <GoalCharts goal={g} current={s.current} idPrefix="-inline" />
      </div>
    )
  }

  // One goal row: name + status pill + amount, progress bar, expandable detail.
  const renderGoalRow = (s: GoalStats) => {
    const g = s.goal
    const open = expandedGoalId === g.id
    const pill = goalStatusPill(s)
    return (
      <div
        key={g.id}
        className="rounded-3xl border px-4 py-3.5 shadow-sm transition-colors"
        style={{
          background: 'var(--card-bg)',
          borderColor: open ? 'var(--primary)' : 'var(--card-border)',
        }}
      >
        <button
          type="button"
          onClick={() => toggleGoal(g.id)}
          aria-expanded={open}
          className="block w-full text-left"
        >
          <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <b className="min-w-0 flex-1 text-sm" style={{ color: 'var(--text-primary)' }}>{g.name}</b>
            <Pill tone={pill.tone === 'amber' ? 'grey' : pill.tone}>{pill.label}</Pill>
            <span className="shrink-0 text-sm" style={{ color: 'var(--text-secondary)' }}>
              <b style={{ color: 'var(--text-primary)' }}>{inr(s.current)}</b>
              {' · '}gap {inrShort(s.gap)}
              {g.monthlySip != null && g.monthlySip > 0 ? ` · SIP ${inr(g.monthlySip)}/mo` : ''}
            </span>
          </span>
          <span className="mt-2 block"><ProgressBar value={s.progressPct} /></span>
        </button>
        {open && renderGoalDetail(s)}
      </div>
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

  return (
    <div className="space-y-4">
      {/* Header: title + hint + add. */}
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-lg font-bold" style={{ color: 'var(--text-primary)' }}>Goals · {goals.length}</h3>
        <Pill tone="primary">Tap a row to expand — one open at a time</Pill>
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => {
            haptics.primary()
            addGoal()
          }}
          className="hidden rounded-lg px-4 py-2 text-sm font-semibold sm:block"
          style={{ background: 'var(--gradient-brand)', color: 'var(--on-primary)' }}
        >
          + Add goal
        </button>
      </div>
      <p className="text-[13px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
        Every number on this page recalculates instantly when you add a fund or change a bucket —
        no refresh needed. Funds reach goals through buckets — manage the split on the Analysis tab.
      </p>

      {/* Search / filter / sort (kept from the app; slim, under the header). */}
      <div className="flex flex-wrap items-center gap-2 rounded-2xl border px-3 py-2.5" style={{ background: 'var(--card-bg)', borderColor: 'var(--card-border)' }}>
        <div className="flex flex-wrap items-center gap-1.5">
          {([
            ['all', 'All'],
            ['in_progress', 'In progress'],
            ['reached', 'Reached'],
            ['unfunded', 'Unfunded'],
          ] as const).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setGoalStatus(k)}
              className="rounded-full border px-2.5 py-1 text-xs font-semibold transition"
              style={
                goalStatus === k
                  ? { borderColor: 'var(--primary)', background: 'var(--primary)', color: 'var(--on-primary)' }
                  : { borderColor: 'var(--card-border)', color: 'var(--text-secondary)' }
              }
            >
              {label}
            </button>
          ))}
        </div>
        <input
          type="search"
          value={goalSearch}
          onChange={(e) => setGoalSearch(e.target.value)}
          placeholder="Search goals…"
          className="min-w-0 flex-1 rounded-full border px-3 py-1 text-xs sm:w-48 sm:flex-none"
          style={{ borderColor: 'var(--card-border)', background: 'var(--card-bg)', color: 'var(--text-primary)' }}
        />
        <SegmentedSelect
          value={goalSort}
          options={[...SORT_OPTIONS]}
          onChange={(v) => setGoalSort(v as typeof goalSort)}
          ariaLabel="Sort goals"
        />
      </div>

      {filteredSortedStats.length === 0 ? (
        <p className="rounded-3xl border px-4 py-8 text-center text-sm" style={{ background: 'var(--card-bg)', borderColor: 'var(--card-border)', color: 'var(--text-secondary)' }}>
          No goals match your search or filter.
        </p>
      ) : (
        <div className="space-y-3">
          {topStats.map((s) => renderGoalRow(s))}
          {showGrouped && (
            groupedStats.length === 1 ? (
              renderGoalRow(groupedStats[0])
            ) : (
              <div
                className="rounded-3xl border px-4 py-3.5 shadow-sm"
                style={{ background: 'var(--card-bg)', borderColor: 'var(--card-border)' }}
              >
                <button
                  type="button"
                  onClick={() => {
                    haptics.tap()
                    setGroupOpen((v) => !v)
                  }}
                  aria-expanded={groupOpen}
                  className="block w-full text-left"
                >
                  <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <b className="min-w-0 flex-1 text-sm" style={{ color: 'var(--text-primary)' }}>
                      {groupedStats.map((s) => s.goal.name).join(' · ')}
                    </b>
                    <span className="shrink-0 text-sm" style={{ color: 'var(--text-secondary)' }}>
                      <b style={{ color: 'var(--text-primary)' }}>{inr(groupedCurrent)}</b>
                      {` across ${groupedStats.length} goals · tap to expand`}
                    </span>
                  </span>
                </button>
                {groupOpen && (
                  <div className="mt-3 space-y-3 border-l-2 pl-3" style={{ borderColor: 'var(--card-border)' }}>
                    {groupedStats.map((s) => renderGoalRow(s))}
                  </div>
                )}
              </div>
            )
          )}
        </div>
      )}

      {/* Mobile add button (full width, below the list). */}
      <button
        type="button"
        onClick={() => {
          haptics.primary()
          addGoal()
        }}
        className="w-full rounded-lg px-4 py-2 text-sm font-semibold sm:hidden"
        style={{ background: 'var(--gradient-brand)', color: 'var(--on-primary)' }}
      >
        + Add goal
      </button>

      <Explain label="What is a glide path?">
        A glide path is the plan to slowly move a goal&rsquo;s money from equity funds (which grow fast but
        swing) into liquid funds (steady, safe) as the target date gets closer — so a market fall just
        before you need the money hurts less. Each goal card shows its target equity % for where it is
        on that path.
      </Explain>

      {/* Add-goal form — always visible below the list; nothing is created
          until Save is tapped. */}
      <div ref={formRef} className="scroll-mt-20 rounded-3xl border p-5 shadow-sm" style={{ background: 'var(--card-bg)', borderColor: 'var(--card-border)' }}>
        <b className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>
          {editingId ? 'Edit goal' : 'Add a goal'}
        </b>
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
              saveLabel={creating ? 'Save goal' : 'Save'}
            />
          ) : (
            <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
              Tap “+ Add goal” above to fill in the details.
            </p>
          )}
        </div>
      </div>

      <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
        * SIP needed assumes a 10% p.a. return and equal monthly SIPs — illustrative only, not a guarantee.
        Projections use 8% / 11% / 14% p.a. on the current value plus the planned SIP; they are not
        predictions. Progress % uses current value ÷ target amount. Per-goal XIRR is allocation-weighted
        from CAS transactions
        {holdings.some((h) => (h.transactions ?? []).length > 0)
          ? '.'
          : ' — it shows “—” until a Detailed CAS is uploaded.'}
      </p>

      {confirmDeleteId && (
        <ConfirmSheet
          open
          title="Delete this goal?"
          body="Buckets feeding this goal will lose their goal link (their funds stay in the buckets, unassigned). Holdings linked to it will become unallocated."
          confirmLabel="Delete goal"
          danger
          onConfirm={() => deleteGoal(confirmDeleteId)}
          onCancel={() => setConfirmDeleteId(null)}
        />
      )}
    </div>
  )
}
