import { useMemo, useState } from 'react'
import type { Allocations, Goal, Holding } from '../lib/types'
import { computeGoalStats, goalXirr } from '../lib/goals'
import GoalCharts from './GoalCharts'
import Explain from './Explain'
import { classifyHolding, dayChangeForHolding, finishDateISO, glideEquityPct, monthsToReach, projectRange } from '../lib/analysis'
import { fmtDate, inr, inrShort, pct, uid } from '../lib/format'
import { haptics } from '../lib/haptics'
import {
  blendAssumptions,
  DEFAULT_MC_ASSUMPTIONS,
  runGoalMonteCarlo,
  type MonteCarloAssumptions,
} from '../lib/montecarlo'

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
  onUpdateAllocations,
}: {
  goals: Goal[]
  holdings: Holding[]
  allocations: Allocations
  selectedGoalId: string | null
  onUpdateGoals: (goals: Goal[]) => void
  onUpdateAllocations?: (next: Allocations) => void
}) {
  const [editingId, setEditingId] = useState<string | null>(null)
  const [assigningGoalId, setAssigningGoalId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [draft, setDraft] = useState<Goal | null>(null)
  const [editError, setEditError] = useState('')
  const [mcAssumptions, setMcAssumptions] = useState<MonteCarloAssumptions>(DEFAULT_MC_ASSUMPTIONS)
  const [showMcSettings, setShowMcSettings] = useState(false)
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

      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          onClick={() => setShowMcSettings((v) => !v)}
          className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          {showMcSettings ? 'Hide return & swing assumptions' : 'Edit Monte Carlo assumptions'}
        </button>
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

      {showMcSettings && (
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Monte Carlo assumptions (10,000 simulated paths)</h3>
              <p className="text-xs text-slate-500">
                Runs 10,000 simulated market paths with random ups and downs to estimate how likely you are to reach each goal.
              </p>
            </div>
            <button
              onClick={() => setMcAssumptions(DEFAULT_MC_ASSUMPTIONS)}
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
                        setMcAssumptions((prev) => ({
                          ...prev,
                          [cls]: { ...prev[cls], returnPct: Number(e.target.value) || 0 },
                        }))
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
                        setMcAssumptions((prev) => ({
                          ...prev,
                          [cls]: { ...prev[cls], volPct: Math.max(0, Number(e.target.value) || 0) },
                        }))
                      }
                      className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1 text-xs font-semibold"
                    />
                  </label>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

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

      <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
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
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                        Funds feeding this goal
                      </p>
                      {onUpdateAllocations && holdings.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            haptics.tap()
                            setAssigningGoalId((cur) => (cur === g.id ? null : g.id))
                          }}
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                        >
                          {assigningGoalId === g.id ? 'Done assigning' : '+ Assign / edit funds'}
                        </button>
                      )}
                    </div>
                    {assigningGoalId === g.id && onUpdateAllocations ? (
                      <div className="mt-3 space-y-2 border-t border-slate-200 pt-3">
                        <p className="text-[11px] text-slate-500">
                          Tick a fund to assign its free %, or type any % (0–100) directly.
                        </p>
                        {holdings.map((h) => {
                          const row = allocations[h.id] ?? {}
                          const curPct = row[g.id] ?? 0
                          const otherPct = goals.reduce((s, og) => (og.id === g.id ? s : s + (row[og.id] ?? 0)), 0)
                          const freePct = Math.max(0, 100 - otherPct)
                          const setFundPct = (nextPct: number) => {
                            const clamped = Math.max(0, Math.min(100, nextPct))
                            onUpdateAllocations({
                              ...allocations,
                              [h.id]: { ...row, [g.id]: clamped },
                            })
                          }
                          return (
                            <div
                              key={h.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs"
                            >
                              <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                                <input
                                  type="checkbox"
                                  checked={curPct > 0}
                                  onChange={(e) => {
                                    haptics.selection()
                                    setFundPct(e.target.checked ? (freePct > 0 ? freePct : 100) : 0)
                                  }}
                                  className="h-4 w-4 accent-indigo-600"
                                />
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate font-medium text-slate-800">{h.name}</span>
                                  <span className="block text-[11px] text-slate-500">
                                    {inr(h.currentValue)} · {otherPct > 0 ? `${otherPct}% in other goals · ${freePct}% free` : '100% free'}
                                  </span>
                                </span>
                              </label>
                              <div className="flex items-center gap-1.5">
                                {freePct > 0 && curPct !== freePct && (
                                  <button
                                    type="button"
                                    onClick={() => setFundPct(freePct)}
                                    className="rounded border border-slate-300 px-1.5 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                                  >
                                    {freePct}%
                                  </button>
                                )}
                                <input
                                  type="number"
                                  min={0}
                                  max={100}
                                  placeholder="0"
                                  value={curPct === 0 ? '' : String(curPct)}
                                  onFocus={(e) => e.currentTarget.select()}
                                  onChange={(e) => {
                                    const cleaned = e.target.value.replace(/^0+(?=\d)/, '')
                                    setFundPct(Number(cleaned) || 0)
                                  }}
                                  className="w-14 rounded border border-slate-300 px-1.5 py-1 text-right text-xs font-semibold"
                                  aria-label={`${h.name} % for ${g.name}`}
                                />
                                <span className="text-slate-500">%</span>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    ) : (() => {
                      const feeders = holdings
                        .map((h) => ({ h, p: allocations[h.id]?.[g.id] ?? 0 }))
                        .filter(({ p }) => p > 0)
                      if (feeders.length === 0) {
                        return (
                          <p className="mt-1 text-sm text-slate-500">
                            No funds linked to this goal yet — click <strong>+ Assign / edit funds</strong> above.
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
                    {(() => {
                      const weights = { equity: 0, debt: 0, gold: 0 }
                      for (const h of holdings) {
                        const p = allocations[h.id]?.[g.id] ?? 0
                        if (p > 0) weights[classifyHolding(h)] += (h.currentValue * p) / 100
                      }
                      const blended = blendAssumptions(weights, mcAssumptions)
                      const mc = runGoalMonteCarlo({
                        current: s.current,
                        target: g.targetAmount,
                        monthlySip: sip,
                        months: s.monthsLeft,
                        annualReturn: blended.annualReturn,
                        annualVol: blended.annualVol,
                      })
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
