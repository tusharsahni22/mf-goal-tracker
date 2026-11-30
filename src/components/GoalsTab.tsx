import { useState } from 'react'
import type { Allocations, Goal, Holding } from '../lib/types'
import { computeGoalStats, goalXirr } from '../lib/goals'
import GoalCharts from './GoalCharts'
import Explain from './Explain'
import { dayChangeForHolding, finishDateISO, glideEquityPct, monthsToReach, projectRange } from '../lib/analysis'
import { fmtDate, inr, pct, uid } from '../lib/format'
import { haptics } from '../lib/haptics'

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
          value={draft.monthlySip ?? 0}
          onChange={(e) => setDraft({ ...draft, monthlySip: Number(e.target.value) || 0 })}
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

export default function GoalsTab({
  goals,
  holdings,
  allocations,
  selectedGoalId,
  onUpdateGoals,
}: {
  goals: Goal[]
  holdings: Holding[]
  allocations: Allocations
  selectedGoalId: string | null
  onUpdateGoals: (goals: Goal[]) => void
}) {
  const [editingId, setEditingId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [draft, setDraft] = useState<Goal | null>(null)
  const [editError, setEditError] = useState('')
  const stats = computeGoalStats(goals, holdings, allocations)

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
    if (!window.confirm('Delete this goal? Holdings linked to it will become unallocated.')) return
    onUpdateGoals(goals.filter((g) => g.id !== id))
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
        Every number on this page recalculates instantly when you add a fund or move money between
        goals — no refresh needed. Link holdings to goals on the Holdings tab.
      </div>
      <Explain label="What is a glide path?">
        A glide path is the plan to slowly move a goal&rsquo;s money from equity funds (which grow fast but
        swing) into liquid funds (steady, safe) as the target date gets closer — so a market fall just
        before you need the money hurts less. Each goal card shows its target equity % for where it is
        on that path.
      </Explain>

      <div className="flex justify-end">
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

      <div className="grid gap-4 lg:grid-cols-2">
        {stats.map((s) => {
          const g = s.goal
          const isEditing = editingId === g.id && draft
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
          const monthsToFinish = monthsToReach(s.current, g.targetAmount, sip, 0.1)
          const finish = monthsToFinish === 0 ? 'Already funded' : monthsToFinish === Infinity ? 'Never at this SIP' : fmtDate(finishDateISO(monthsToFinish) ?? '')
          const targetDate = new Date(g.targetDate + 'T00:00:00')
          const finishDate = monthsToFinish > 0 && Number.isFinite(monthsToFinish) ? new Date(finishDateISO(monthsToFinish) ?? '') : null
          const ahead = finishDate ? finishDate < targetDate : false
          const equityTarget = glideEquityPct(s.monthsLeft)

          return (
            <div key={g.id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              {isEditing && draft ? (
                <GoalForm
                  draft={draft}
                  setDraft={setDraft}
                  error={editError}
                  onSave={saveEdit}
                  onCancel={cancelForm}
                  saveLabel="Save"
                />
              ) : (
                <>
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
                  <div className="mt-3">
                    <ProgressBar value={s.progressPct} />
                  </div>
                  <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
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

                  <div className="mt-4 rounded-xl bg-slate-50 p-3">
                    <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Funds feeding this goal
                    </p>
                    {(() => {
                      const feeders = holdings
                        .map((h) => ({ h, p: allocations[h.id]?.[g.id] ?? 0 }))
                        .filter(({ p }) => p > 0)
                      if (feeders.length === 0) {
                        return (
                          <p className="mt-1 text-sm text-slate-500">
                            No funds linked to this goal yet — link holdings on the Holdings tab.
                          </p>
                        )
                      }
                      return (
                        <ul className="mt-2 space-y-1">
                          {feeders.map(({ h, p }) => (
                            <li key={h.id} className="flex items-start justify-between gap-2 text-sm">
                              <span className="min-w-0 flex-1 leading-snug text-slate-700">{h.name}</span>
                              <span className="shrink-0 font-semibold text-slate-900">
                                {p}% · {inr((h.currentValue * p) / 100)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )
                    })()}
                  </div>

                  <div className="mt-4 rounded-xl bg-slate-50 p-3">
                    <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Where it lands by {fmtDate(g.targetDate)} — at {sip > 0 ? `${inr(sip)}/mo SIP` : 'no SIP'}
                    </p>
                    <div className="mt-2 grid grid-cols-3 gap-2 text-center text-sm">
                      <div><p className="text-xs text-slate-500">Conservative · 8%</p><p className="font-semibold">{inr(range.conservative)}</p></div>
                      <div><p className="text-xs text-slate-500">Expected · 11%</p><p className="font-semibold text-slate-900">{inr(range.expected)}</p></div>
                      <div><p className="text-xs text-slate-500">Optimistic · 14%</p><p className="font-semibold">{inr(range.optimistic)}</p></div>
                    </div>
                    <p className="mt-2 text-xs text-slate-500">
                      Glide path (de-risking): target equity {equityTarget}% with {s.monthsLeft} months left —
                      equity falls to 30% in the final year and 10% at the target date. See the Analysis tab for
                      drift vs this glide path.
                    </p>
                  </div>

                  {g.note && <p className="mt-3 text-xs leading-relaxed text-slate-500">{g.note}</p>}
                  <div className="mt-4 flex gap-2">
                    <button onClick={() => startEdit(g)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50">
                      Edit target
                    </button>
                    <button onClick={() => deleteGoal(g.id)} className="rounded-lg border border-rose-200 px-3 py-1.5 text-sm font-medium text-rose-600 hover:bg-rose-50">
                      Delete
                    </button>
                  </div>
                </>
              )}
            </div>
          )
        })}
      </div>
      <p className="text-xs leading-relaxed text-slate-500">
        * SIP needed assumes a 10% p.a. return and equal monthly SIPs — illustrative only, not a guarantee.
        Projections use 8% / 11% / 14% p.a. on the current value plus the planned SIP; they are not
        predictions. Progress % uses current value ÷ target amount. Per-goal XIRR is allocation-weighted
        from CAS transactions — it shows "— needs CAS" until a Detailed CAS is uploaded.
      </p>

      {/* Per-goal visuals for the selected goal (picked with the chips above) */}
      {(() => {
        const sel = stats.find((s) => s.goal.id === selectedGoalId) ?? stats[0]
        if (!sel) return null
        return <GoalCharts goal={sel.goal} current={sel.current} />
      })()}
    </div>
  )
}
