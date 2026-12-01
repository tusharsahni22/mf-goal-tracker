import { useEffect, useMemo, useRef, useState } from 'react'
import type { Allocations, Bucket, Goal, Holding } from '../lib/types'
import { computeGoalStats, goalXirr, type GoalStats } from '../lib/goals'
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
import { Collapsible } from './Accordion'
import { SegmentedSelect } from './StyledSelect'
import { ProgressRing } from './charts'

function ProgressBar({ value }: { value: number }) {
  const w = Math.min(100, Math.max(0, value))
  return (
    <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200">
      <div
        className={`animate-bar h-full rounded-full ${w >= 100 ? 'bg-emerald-500' : 'bg-indigo-600'}`}
        style={{ width: `${w}%` }}
      />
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
  return (
    <div className="space-y-3">
      <label className="block text-xs font-medium text-slate-500">
        Goal name
        <input
          value={draft.name}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          placeholder="e.g. Marriage, New car, Emergency fund"
          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold"
          aria-label="Goal name"
        />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="text-xs font-medium text-slate-500">
          Target amount (₹)
          <input
            type="number"
            value={draft.targetAmount || ''}
            placeholder="1500000"
            onChange={(e) => setDraft({ ...draft, targetAmount: Number(e.target.value) })}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </label>
        <label className="text-xs font-medium text-slate-500">
          Target date
          <input
            type="date"
            value={draft.targetDate}
            onChange={(e) => setDraft({ ...draft, targetDate: e.target.value })}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </label>
      </div>
      <label className="block text-xs font-medium text-slate-500">
        Planned monthly SIP (₹/mo) — used for projections &amp; finish date
        <input
          type="number"
          placeholder="0"
          value={draft.monthlySip ? String(draft.monthlySip) : ''}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            const cleaned = e.target.value.replace(/^0+(?=\d)/, '')
            setDraft({ ...draft, monthlySip: Number(cleaned) || 0 })
          }}
          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="block text-xs font-medium text-slate-500">
        Note
        <input
          value={draft.note ?? ''}
          onChange={(e) => setDraft({ ...draft, note: e.target.value })}
          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
        />
      </label>
      <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
        <input
          type="checkbox"
          checked={draft.isRetirement === true}
          onChange={(e) => setDraft({ ...draft, isRetirement: e.target.checked || undefined })}
          className="h-4 w-4 accent-indigo-600"
        />
        This is my retirement goal (drives the Retirement tab)
      </label>
      <label className="flex items-start gap-2 text-xs font-medium text-slate-700">
        <input
          type="checkbox"
          checked={draft.safe === true}
          onChange={(e) => setDraft({ ...draft, safe: e.target.checked || undefined })}
          className="mt-0.5 h-4 w-4 shrink-0 accent-indigo-600"
        />
        <span>
          Safe goal — never move money into equity
          <span className="block font-normal text-slate-500">
            Stays in liquid / safe funds; rebalancing never moves its money into equity.
          </span>
        </span>
      </label>
      {error && <p className="text-xs font-medium text-rose-600">{error}</p>}
      <div className="flex gap-2">
        <button
          onClick={() => {
            haptics.success()
            onSave()
          }}
          className="rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-semibold text-white"
        >
          {saveLabel}
        </button>
        <button
          onClick={onCancel}
          className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700"
        >
          Cancel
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
  onManageBuckets?: () => void
}) {
  const [editingId, setEditingId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [draft, setDraft] = useState<Goal | null>(null)
  const [editError, setEditError] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [showMcSettings, setShowMcSettings] = useState(false)
  const [goalSearch, setGoalSearch] = useState('')
  const [goalStatus, setGoalStatus] = useState<'all' | 'in_progress' | 'reached' | 'unfunded'>('all')
  const [goalSort, setGoalSort] = useState<'date' | 'progress' | 'current' | 'target' | 'name'>('date')
  // One card expanded at a time. Default at mount: the first goal (by target
  // date, matching the default sort) on desktop, none on mobile.
  const [expandedGoalId, setExpandedGoalId] = useState<string | null>(() => {
    if (typeof window === 'undefined' || window.innerWidth < 1024) return null
    if (selectedGoalId && goals.some((g) => g.id === selectedGoalId)) return selectedGoalId
    const first = [...goals].sort((a, b) => a.targetDate.localeCompare(b.targetDate))[0]
    return first?.id ?? null
  })
  // Tapping a GoalSelector chip (in App) expands that goal. Only on a real
  // change of selection — never on mount, so the mobile none-expanded
  // default above is not overridden by the initial selection.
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

  const expandedStat = filteredSortedStats.find((s) => s.goal.id === expandedGoalId) ?? null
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
    <div className="mt-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">Monte Carlo assumptions (10,000 simulated paths)</h3>
          <p className="text-xs text-slate-500">
            Runs 10,000 simulated market paths with random ups and downs to estimate how likely you are to reach each goal.
          </p>
        </div>
        <button
          onClick={() => onUpdateMcAssumptions(DEFAULT_MC_ASSUMPTIONS)}
          className="text-xs font-medium text-slate-500 underline"
        >
          Reset defaults
        </button>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        {(['equity', 'debt', 'gold'] as const).map((cls) => (
          <div key={cls} className="rounded-xl border border-slate-200 p-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">{cls}</p>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <label className="text-[11px] text-slate-500">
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
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1 text-xs font-semibold"
                />
              </label>
              <label className="text-[11px] text-slate-500">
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
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1 text-xs font-semibold"
                />
              </label>
            </div>
          </div>
        ))}
      </div>
    </div>
  )

  // The full detail for one goal — stats, buckets, 8/11/14% landing range,
  // Monte Carlo probability + P10/P50/P90, glide path, MC editor, notes,
  // Edit/Delete, and its GoalCharts. Rendered in two responsive homes (see
  // below): inside the accordion card on mobile, in the right pane at lg.
  // Only one home is visible at any viewport, so the detail — including the
  // MC editor — appears once on screen. The two homes are separate mounts,
  // so GoalCharts gets a distinct idPrefix per home to keep the extra-SIP
  // slider id unique.
  const renderGoalDetail = (s: GoalStats, idPrefix: string) => {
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

    return (
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900">{g.name}</h3>
            <p className="text-xs text-slate-500">
              Target {inr(g.targetAmount)} · by {fmtDate(g.targetDate)}
              {s.monthsLeft > 0 ? ` · ${s.monthsLeft} months left` : ' · target date reached'}
            </p>
          </div>
          <span className="rounded-full bg-indigo-50 px-2.5 py-1 text-xs font-bold text-slate-900">
            {pct(s.progressPct)} reached
          </span>
        </div>
        <div>
          <ProgressBar value={s.progressPct} />
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
          <div><dt className="text-xs text-slate-500">Current value</dt><dd className="font-semibold">{inr(s.current)}</dd></div>
          <div><dt className="text-xs text-slate-500">Invested</dt><dd className="font-semibold">{inr(s.invested)}</dd></div>
          <div><dt className="text-xs text-slate-500">1-day change</dt><dd className={`font-semibold ${!dayChangeKnown ? 'text-slate-900' : dayChange >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>{dayChangeKnown ? `${dayChange >= 0 ? '+' : ''}${inr(dayChange)}` : '— (needs NAV)'}</dd></div>
          <div><dt className="text-xs text-slate-500">Blended return</dt><dd className={`font-semibold ${s.gain >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>{pct(s.gainPct)} ({s.gain >= 0 ? '+' : ''}{inr(s.gain)})</dd></div>
          <div><dt className="text-xs text-slate-500">Per-goal XIRR</dt><dd className="font-semibold">{x != null ? pct(x * 100, 2) : '— needs CAS'}</dd></div>
          <div><dt className="text-xs text-slate-500">Remaining gap</dt><dd className="font-semibold text-slate-900">{inr(s.gap)}</dd></div>
          <div><dt className="text-xs text-slate-500">SIP needed / mo*</dt><dd className="font-semibold">{s.gap > 0 ? inr(s.sipAt10) : '—'}</dd></div>
          <div><dt className="text-xs text-slate-500">Planned SIP / mo</dt><dd className="font-semibold">{sip > 0 ? inr(sip) : 'Not set'}</dd></div>
          <div>
            <dt className="text-xs text-slate-500">Projected finish</dt>
            <dd className={`font-semibold ${ahead ? 'text-emerald-600' : ''}`}>{finish}</dd>
            {ahead && <dd className="text-xs text-emerald-600">Ahead of target — finishes early at this SIP.</dd>}
          </div>
        </dl>

        <div className="rounded-xl bg-slate-50 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Buckets feeding this goal
            </p>
            {onManageBuckets && (
              <button
                type="button"
                onClick={() => {
                  haptics.tap()
                  onManageBuckets()
                }}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                Manage buckets →
              </button>
            )}
          </div>
          {(() => {
            const goalBuckets = buckets.filter((b) => b.goalId === g.id)
            if (goalBuckets.length === 0) {
              return (
                <p className="mt-1 text-sm text-slate-500">
                  No buckets feed this goal yet — create one on the Analysis tab and link
                  it here, or add a fund and pick this goal.
                </p>
              )
            }
            return (
              <ul className="mt-2 space-y-2">
                {goalBuckets.map((b) => {
                  const v = bucketValue(b, holdings)
                  const target = b.targetAmount ?? g.targetAmount
                  const prog = target > 0 ? (v.current / target) * 100 : 0
                  return (
                    <li key={b.id} className="rounded-lg border border-slate-200 bg-white px-2.5 py-2">
                      <p className="flex items-baseline justify-between gap-2 text-sm">
                        <span className="font-medium text-slate-800">{b.name}</span>
                        <span className="shrink-0 font-semibold text-slate-900">
                          {inr(v.current)} · {pct(prog)} of {inrShort(target)}
                        </span>
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        {v.count} fund{v.count === 1 ? '' : 's'} · invested {inr(v.invested)}
                        {v.pendingInvested > 0 ? ` · ${inr(v.pendingInvested)} pending NAV` : ''}
                      </p>
                      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-200">
                        <div
                          className="h-full rounded-full bg-indigo-600"
                          style={{ width: `${Math.min(100, Math.max(0, prog))}%` }}
                        />
                      </div>
                    </li>
                  )
                })}
              </ul>
            )
          })()}
          {s.pendingInvested > 0 && (
            <p className="mt-2 text-xs text-amber-700">
              {inr(s.pendingInvested)} of this goal is pending NAV — not counted in the
              current value above until the NAV loads.
            </p>
          )}
        </div>

        <div className="rounded-xl bg-slate-50 p-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Where it lands by {fmtDate(g.targetDate)} — at {sip > 0 ? `${inr(sip)}/mo SIP` : 'no SIP'}
          </p>
          <div className="mt-2 grid grid-cols-3 gap-2 text-center text-sm">
            <div><p className="text-xs text-slate-500">Conservative · 8%</p><p className="font-semibold">{inr(range.conservative)}</p></div>
            <div><p className="text-xs text-slate-500">Expected · 11%</p><p className="font-semibold text-slate-900">{inr(range.expected)}</p></div>
            <div><p className="text-xs text-slate-500">Optimistic · 14%</p><p className="font-semibold">{inr(range.optimistic)}</p></div>
          </div>
          {(() => {
            // Same shared inputs (and seed) as the Retirement tab, so the
            // median pot for one goal is identical in both views.
            const inputs = goalMonteCarloInputs(g, holdings, allocations, mcAssumptions)
            const mc = runGoalMonteCarlo({
              current: inputs.current,
              target: inputs.target,
              monthlySip: inputs.monthlySip,
              months: inputs.months,
              annualReturn: inputs.annualReturn,
              annualVol: inputs.annualVol,
            })
            const blended = { returnPct: inputs.returnPct, volPct: inputs.volPct }
            return (
              <div className="mt-3 border-t border-slate-200 pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-slate-800">
                    Monte Carlo probability: <span className="text-slate-900">{pct(mc.probabilityPct, 0)}</span>
                  </p>
                  <span className="text-xs font-medium text-slate-600">{mc.plainWords}</span>
                </div>
                <div className="mt-2 grid grid-cols-3 gap-2 text-center text-xs">
                  <div>
                    <p className="text-slate-500">10th pct (bad luck)</p>
                    <p className="font-semibold text-slate-900">{inrShort(mc.p10)}</p>
                  </div>
                  <div>
                    <p className="text-slate-500">50th pct (median)</p>
                    <p className="font-semibold text-slate-900">{inrShort(mc.p50)}</p>
                  </div>
                  <div>
                    <p className="text-slate-500">90th pct (good luck)</p>
                    <p className="font-semibold text-slate-900">{inrShort(mc.p90)}</p>
                  </div>
                </div>
                <p className="mt-1.5 text-[11px] text-slate-500">
                  Assumes {blended.returnPct.toFixed(1)}% return, {blended.volPct.toFixed(1)}% swings across 10,000 simulated paths.
                </p>
              </div>
            )
          })()}
          <p className="mt-2 text-xs text-slate-500">
            Glide path (de-risking): target equity {equityTarget}% with {s.monthsLeft} months left —
            equity falls to 30% in the final year and 10% at the target date. See the Analysis tab for
            drift vs this glide path.
          </p>
        </div>

        <div>
          <button
            onClick={() => setShowMcSettings((v) => !v)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            {showMcSettings ? 'Hide return & swing assumptions' : 'Edit Monte Carlo assumptions'}
          </button>
          {showMcSettings && mcSettingsPanel}
        </div>

        {g.note && <p className="text-xs leading-relaxed text-slate-500">{g.note}</p>}
        <div className="flex gap-2">
          <button onClick={() => startEdit(g)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50">
            Edit target
          </button>
          <button onClick={() => setConfirmDeleteId(g.id)} className="rounded-lg border border-rose-200 px-3 py-1.5 text-sm font-medium text-rose-600 hover:bg-rose-50">
            Delete
          </button>
        </div>

        <GoalCharts goal={g} current={s.current} idPrefix={idPrefix} />
      </div>
    )
  }

  if (goals.length === 0) {
    return (
      <div className="space-y-6">
        {creating && draft ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <p className="mb-3 text-base font-semibold text-slate-900">New goal</p>
            <GoalForm
              draft={draft}
              setDraft={setDraft}
              error={editError}
              onSave={saveEdit}
              onCancel={cancelForm}
              saveLabel="Create goal"
            />
          </div>
        ) : (
          <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm">
            <p className="text-lg font-bold text-slate-900">No goals yet</p>
            <p className="mx-auto mt-1 max-w-md text-sm leading-relaxed text-slate-500">
              Create your first goal — name it, set the amount and target date, and add a monthly SIP.
              Then link holdings to it from the Holdings tab, or import a CAS first.
            </p>
            <button
              onClick={addGoal}
              className="mt-4 w-full rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white sm:w-auto"
            >
              + Create your first goal
            </button>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm leading-relaxed text-indigo-900">
        Every number on this page recalculates instantly when you add a fund or change a bucket —
        no refresh needed. Funds reach goals through buckets — manage the split on the Analysis tab.
      </div>
      <Explain label="What is a glide path?">
        A glide path is the plan to slowly move a goal&rsquo;s money from equity funds (which grow fast but
        swing) into liquid funds (steady, safe) as the target date gets closer — so a market fall just
        before you need the money hurts less. Each goal card shows its target equity % for where it is
        on that path.
      </Explain>

      {/* Sticky on mobile (header is ~56px sticky, so sit just below it);
          static on desktop, where the master-detail layout owns the top. */}
      <div className="sticky top-[64px] z-10 flex justify-end lg:static lg:z-auto">
        <button
          onClick={() => {
            haptics.primary()
            addGoal()
          }}
          className="w-full rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 sm:w-auto"
        >
          + Add goal
        </button>
      </div>

      {creating && draft && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <p className="mb-3 text-base font-semibold text-slate-900">New goal</p>
          <GoalForm
            draft={draft}
            setDraft={setDraft}
            error={editError}
            onSave={saveEdit}
            onCancel={cancelForm}
            saveLabel="Create goal"
          />
        </div>
      )}

      <div className="space-y-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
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
                    : { borderColor: 'var(--border)', color: 'var(--text-secondary)' }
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
          />
        </div>
        <SegmentedSelect
          value={goalSort}
          options={[...SORT_OPTIONS]}
          onChange={(v) => setGoalSort(v as typeof goalSort)}
          ariaLabel="Sort goals"
        />
      </div>

      {filteredSortedStats.length === 0 ? (
        <p className="rounded-2xl border border-slate-200 bg-white px-4 py-8 text-center text-sm text-slate-500">
          No goals match your search or filter.
        </p>
      ) : (
      <div className="lg:grid lg:grid-cols-5 lg:items-start lg:gap-4">
        {/* Summary list — the only goal picker on this tab is the GoalSelector
            chips rendered by App; there is no second <select> here. */}
        <div className="space-y-3 lg:col-span-2">
          {filteredSortedStats.map((s) => {
            const g = s.goal
            const open = expandedGoalId === g.id
            return (
              <div key={g.id} className="rounded-2xl border border-slate-200 bg-white px-4 py-2 shadow-sm">
                <Collapsible
                  open={open}
                  onToggle={() => toggleGoal(g.id)}
                  ariaLabel={`${g.name} — ${pct(s.progressPct)} reached`}
                  summary={
                    <span className="flex items-center gap-3">
                      <span className="shrink-0">
                        <ProgressRing pct={s.progressPct} size={56} label="" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-slate-900">
                          <span className="min-w-0 truncate">{g.name}</span>
                          {g.safe === true && (
                            <span className="shrink-0 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-700">
                              Safe
                            </span>
                          )}
                        </span>
                        <span className="mt-0.5 block truncate text-xs text-slate-500">
                          Gap {inr(s.gap)} · SIP needed {s.gap > 0 ? inr(s.sipAt10) : '—'}/mo
                        </span>
                      </span>
                    </span>
                  }
                >
                  {/* Mobile detail — hidden at lg, where the right pane shows it. */}
                  <div className="pt-2 lg:hidden">{renderGoalDetail(s, '-m')}</div>
                </Collapsible>
              </div>
            )
          })}
        </div>

        {/* Desktop detail pane — the expanded goal's full detail, charts included. */}
        <div className="hidden lg:col-span-3 lg:block">
          {expandedStat ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              {renderGoalDetail(expandedStat, '-d')}
            </div>
          ) : (
            <p className="rounded-2xl border border-slate-200 bg-white px-4 py-8 text-center text-sm text-slate-500">
              Pick a goal on the left to see its detail.
            </p>
          )}
        </div>
      </div>
      )}
      <p className="text-xs leading-relaxed text-slate-500">
        * SIP needed assumes a 10% p.a. return and equal monthly SIPs — illustrative only, not a guarantee.
        Projections use 8% / 11% / 14% p.a. on the current value plus the planned SIP; they are not
        predictions. Progress % uses current value ÷ target amount. Per-goal XIRR is allocation-weighted
        from CAS transactions — it shows "— needs CAS" until a Detailed CAS is uploaded.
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
