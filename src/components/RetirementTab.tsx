import { useMemo, useState } from 'react'
import type { Allocations, Goal, Holding } from '../lib/types'
import { computeGoalStats } from '../lib/goals'
import { projectRange, projectValue } from '../lib/analysis'
import { fmtDate, inr, inrShort, localDateString, pct } from '../lib/format'
import {
  DEFAULT_MC_ASSUMPTIONS,
  goalMonteCarloInputs,
  runRetirementMonteCarlo,
  type MonteCarloAssumptions,
  type RetirementMonteCarloResult,
} from '../lib/montecarlo'

/**
 * Retirement Planner — InvestApps' fourth app, as a dedicated tab.
 * Works off the user's retirement goal (any goal flagged as the retirement
 * goal — picked here or on the Goals tab). Current pot = value allocated to
 * that goal. Year-by-year projection at 8% / 11% / 14% on the current pot +
 * planned SIP. All illustrative.
 */

function ageOn(dob: string, on: string): number {
  const [by, bm, bd] = dob.split('-').map(Number)
  const [oy, om, od] = on.split('-').map(Number)
  let age = oy - by
  if (om < bm || (om === bm && od < bd)) age -= 1
  return Math.max(0, age)
}

export default function RetirementTab({
  goals,
  holdings,
  allocations,
  mcAssumptions,
  onUpdateMcAssumptions,
  dateOfBirth,
  onUpdateDateOfBirth,
  onUpdateGoals,
}: {
  goals: Goal[]
  holdings: Holding[]
  allocations: Allocations
  /** Shared Monte Carlo assumptions — the same state the Goals tab edits, so both views agree. */
  mcAssumptions: MonteCarloAssumptions
  onUpdateMcAssumptions: (next: MonteCarloAssumptions) => void
  /** Editable date of birth (default 22/07/2000); ages are derived from it. */
  dateOfBirth: string
  onUpdateDateOfBirth: (dob: string) => void
  onUpdateGoals: (goals: Goal[]) => void
}) {
  // Any goal can be the retirement goal: flagged goal first, then the legacy
  // seed id, then a name match — never name-only.
  const goal =
    goals.find((g) => g.isRetirement) ??
    goals.find((g) => g.id === 'goal-retirement') ??
    goals.find((g) => /retire/i.test(g.name))
  const stats = useMemo(() => computeGoalStats(goals, holdings, allocations), [goals, holdings, allocations])
  const s = goal ? stats.find((x) => x.goal.id === goal.id) : undefined

  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<Goal | null>(null)
  const [pickGoalId, setPickGoalId] = useState('')
  const [retireAge, setRetireAge] = useState(50)
  const [planToAge, setPlanToAge] = useState(85)
  const [monthlyExpenseToday, setMonthlyExpenseToday] = useState(50_000)
  const [inflationPct, setInflationPct] = useState(6)

  const currentAge = ageOn(dateOfBirth, localDateString())

  // All hooks must run before the early return below (Rules of Hooks): the
  // picker can turn an undefined goal into a defined one without remounting,
  // and hooks after the return would change the hook count mid-life (React
  // error #310, Dec 2026). Derived values use safe defaults until then.
  const sip = goal?.monthlySip ?? 0
  const monthsLeft = s?.monthsLeft ?? 0
  const yearsLeft = Math.max(0, Math.ceil(monthsLeft / 12))
  const range = projectRange(s?.current ?? 0, sip, monthsLeft)
  const shortfall = goal ? Math.max(0, goal.targetAmount - range.expected) : 0
  const startYear = new Date().getFullYear()
  const birthYear = Number(dateOfBirth.slice(0, 4))

  // Year-by-year: value at the end of each year, at the planned SIP.
  const rows = useMemo(() => {
    if (!goal || !s) return []
    const out: { year: number; age: number; at8: number; at11: number; at14: number }[] = []
    for (let y = 1; y <= yearsLeft; y++) {
      const months = y * 12
      out.push({
        year: startYear + y,
        age: startYear + y - birthYear, // approx. age at year-end, from your date of birth
        at8: projectValue(s.current, sip, months, 0.08),
        at11: projectValue(s.current, sip, months, 0.11),
        at14: projectValue(s.current, sip, months, 0.14),
      })
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [yearsLeft, s?.current, sip])

  const verdict: {
    mc: RetirementMonteCarloResult
    blended: { returnPct: number; volPct: number }
    monthlyWithdrawalAtRetirement: number
    retYears: number
  } = useMemo(() => {
    // Same shared inputs (and seed) as the Goals tab, so the median pot at
    // retirement is identical in both views.
    if (!goal || !s) {
      return {
        mc: {
          paths: 10_000,
          survivalPct: 0,
          medianShortfallAge: null,
          p10AtRetirement: 0,
          p50AtRetirement: 0,
          p90AtRetirement: 0,
          p10AtEnd: 0,
          p50AtEnd: 0,
          p90AtEnd: 0,
        },
        blended: { returnPct: 0, volPct: 0 },
        monthlyWithdrawalAtRetirement: 0,
        retYears: 0,
      }
    }
    const inputs = goalMonteCarloInputs(goal, holdings, allocations, mcAssumptions)
    const accMonths = s.monthsLeft
    const retYears = Math.max(1, planToAge - retireAge)
    const retMonths = retYears * 12
    const inf = Math.max(0, inflationPct) / 100
    const monthlyWithdrawalAtRetirement =
      monthlyExpenseToday * Math.pow(1 + inf, accMonths / 12)
    const mc = runRetirementMonteCarlo({
      current: inputs.current,
      monthlySip: inputs.monthlySip,
      accumulationMonths: accMonths,
      retirementMonths: retMonths,
      monthlyWithdrawalAtRetirement,
      inflationRate: inf,
      annualReturn: inputs.annualReturn,
      annualVol: inputs.annualVol,
      retirementAge: retireAge,
    })
    return { mc, blended: { returnPct: inputs.returnPct, volPct: inputs.volPct }, monthlyWithdrawalAtRetirement, retYears }
  }, [holdings, allocations, goal, mcAssumptions, s?.monthsLeft, s?.current, sip, planToAge, retireAge, inflationPct, monthlyExpenseToday])

  if (!goal || !s) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-base font-semibold text-slate-900">Retirement Planner</h2>
        {goals.length === 0 ? (
          <p className="mt-2 text-sm text-slate-600">
            No goals exist yet — create one on the Goals tab and tick &ldquo;This is my retirement
            goal&rdquo; and this planner will appear here.
          </p>
        ) : (
          <>
            <p className="mt-2 text-sm text-slate-600">
              No retirement goal is set yet — pick any goal below and it becomes your retirement goal.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <select
                value={pickGoalId}
                onChange={(e) => setPickGoalId(e.target.value)}
                className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
                aria-label="Pick the retirement goal"
              >
                <option value="">Choose a goal…</option>
                {goals.map((g) => (
                  <option key={g.id} value={g.id}>{g.name}</option>
                ))}
              </select>
              <button
                type="button"
                disabled={!pickGoalId}
                onClick={() =>
                  onUpdateGoals(
                    goals.map((g) => ({ ...g, isRetirement: g.id === pickGoalId ? true : undefined })),
                  )
                }
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
              >
                Set as retirement goal
              </button>
            </div>
          </>
        )}
      </div>
    )
  }

  const saveEdit = () => {
    if (!draft || draft.targetAmount <= 0 || !draft.targetDate) return
    onUpdateGoals(goals.map((g) => (g.id === draft.id ? draft : g)))
    setEditing(false)
    setDraft(null)
  }

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Retirement Planner — age {retireAge}</h2>
            <p className="mt-1 text-xs text-slate-500">
              Target {inr(goal.targetAmount)} by {fmtDate(goal.targetDate)} · {s.monthsLeft} months left ·
              current pot is everything allocated to {goal.name} ({s.holdingCount} holdings).
            </p>
          </div>
          <button
            onClick={() => { setEditing((v) => !v); setDraft({ ...goal }) }}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Edit target
          </button>
        </div>

        {editing && draft && (
          <div className="mt-4 grid gap-3 rounded-xl bg-slate-50 p-3 sm:grid-cols-3">
            <label className="text-xs font-medium text-slate-500">
              Target amount (₹)
              <input type="number" value={draft.targetAmount} onChange={(e) => setDraft({ ...draft, targetAmount: Number(e.target.value) })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </label>
            <label className="text-xs font-medium text-slate-500">
              Target date (retire at age {ageOn(dateOfBirth, draft.targetDate)})
              <input type="date" value={draft.targetDate} onChange={(e) => setDraft({ ...draft, targetDate: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </label>
            <label className="text-xs font-medium text-slate-500">
              Planned monthly SIP (₹/mo)
              <input type="number" value={draft.monthlySip ?? 0} onChange={(e) => setDraft({ ...draft, monthlySip: Number(e.target.value) || 0 })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </label>
            <div className="flex gap-2 sm:col-span-3">
              <button onClick={saveEdit} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white">Save</button>
              <button onClick={() => { setEditing(false); setDraft(null) }} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700">Cancel</button>
            </div>
          </div>
        )}

        <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Current pot</p>
            <p className="mt-1 text-lg font-bold text-slate-900">{inr(s.current)}</p>
            <p className="text-xs text-slate-500">Invested {inr(s.invested)}</p>
          </div>
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Progress</p>
            <p className="mt-1 text-lg font-bold text-slate-900">{pct(s.progressPct)}</p>
            <p className="text-xs text-slate-500">of {inrShort(goal.targetAmount)} target</p>
          </div>
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Gap</p>
            <p className="mt-1 text-lg font-bold text-slate-900">{inr(s.gap)}</p>
            <p className="text-xs text-slate-500">still to fund</p>
          </div>
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs text-slate-500">SIP needed / mo*</p>
            <p className="mt-1 text-lg font-bold text-slate-900">{s.gap > 0 ? inr(s.sipAt10) : '—'}</p>
            <p className="text-xs text-slate-500">at 10% p.a. · planned {sip > 0 ? inr(sip) : '₹0'}</p>
          </div>
        </div>

        <div className="mt-4">
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200">
            <div className="h-full rounded-full bg-indigo-600" style={{ width: `${Math.min(100, Math.max(0, s.progressPct))}%` }} />
          </div>
        </div>

        <div className="mt-4 grid gap-2 text-center sm:grid-cols-3">
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Lands at 8% (conservative)</p>
            <p className="mt-1 font-bold text-slate-900">{inr(range.conservative)}</p>
          </div>
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Lands at 11% (expected)</p>
            <p className="mt-1 font-bold text-slate-900">{inr(range.expected)}</p>
            {shortfall > 0 && <p className="text-xs text-amber-600">Shortfall {inr(shortfall)} vs target</p>}
          </div>
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Lands at 14% (optimistic)</p>
            <p className="mt-1 font-bold text-slate-900">{inr(range.optimistic)}</p>
          </div>
        </div>

        {goal.note && <p className="mt-3 text-xs leading-relaxed text-slate-500">{goal.note}</p>}
        <p className="mt-2 text-xs leading-relaxed text-slate-500">
          * SIP needed assumes 10% p.a. and equal monthly SIPs, on top of the current pot. Projections are
          illustrative, not predictions — and they use the planned SIP only, so a ₹0 planned SIP means the
          pot grows by returns alone. Ages are derived from your date of birth (edit it below).
        </p>
      </div>

      {/* Retirement Verdict: Sequence-of-returns Monte Carlo (accumulation + withdrawal) */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Retirement Verdict (Monte Carlo · 10,000 paths)
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Simulates accumulation until age {retireAge}, then inflation-adjusted monthly withdrawals until age{' '}
              {planToAge} with random market ups &amp; downs (sequence-of-returns risk). Uses the same
              assumptions and the same simulation seed as the Goals tab, so the median pot at retirement
              matches there.
            </p>
          </div>
          <span
            className={`rounded-full px-3 py-1 text-xs font-bold ${
              verdict.mc.survivalPct >= 80
                ? 'bg-emerald-50 text-emerald-700'
                : verdict.mc.survivalPct >= 50
                  ? 'bg-amber-50 text-amber-700'
                  : 'bg-rose-50 text-rose-700'
            }`}
          >
            {pct(verdict.mc.survivalPct, 0)} corpus survives to age {planToAge}
          </span>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <label className="text-xs text-slate-500">
            Date of birth
            <input
              type="date"
              value={dateOfBirth}
              onChange={(e) => e.target.value && onUpdateDateOfBirth(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm font-semibold text-slate-900"
            />
            <span className="mt-0.5 block text-[11px] text-slate-500">You are {currentAge} today.</span>
          </label>
          <label className="text-xs text-slate-500">
            Retire age
            <input
              type="number"
              min={currentAge + 1}
              max={85}
              value={retireAge}
              onChange={(e) => setRetireAge(Math.max(currentAge + 1, Number(e.target.value) || 50))}
              className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm font-semibold text-slate-900"
            />
          </label>
          <label className="text-xs text-slate-500">
            Plan until age
            <input
              type="number"
              min={retireAge + 1}
              max={105}
              value={planToAge}
              onChange={(e) => setPlanToAge(Math.max(retireAge + 1, Number(e.target.value) || 85))}
              className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm font-semibold text-slate-900"
            />
          </label>
          <label className="text-xs text-slate-500">
            Monthly spend today (₹)
            <input
              type="number"
              min={0}
              step={1000}
              value={monthlyExpenseToday}
              onChange={(e) => setMonthlyExpenseToday(Math.max(0, Number(e.target.value) || 0))}
              className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm font-semibold text-slate-900"
            />
          </label>
          <label className="text-xs text-slate-500">
            Inflation (% p.a.)
            <input
              type="number"
              min={0}
              step={0.5}
              value={inflationPct}
              onChange={(e) => setInflationPct(Math.max(0, Number(e.target.value) || 0))}
              className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm font-semibold text-slate-900"
            />
          </label>
        </div>

        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          {(['equity', 'debt', 'gold'] as const).map((cls) => (
            <div key={cls} className="rounded-xl bg-slate-50 p-3">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{cls} assumptions</p>
              <div className="mt-1.5 grid grid-cols-2 gap-2">
                <label className="text-[11px] text-slate-500">
                  Return %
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
                    className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1 text-xs font-semibold"
                  />
                </label>
                <label className="text-[11px] text-slate-500">
                  Swings %
                  <input
                    type="number"
                    step="0.5"
                    min={0}
                    value={mcAssumptions[cls].volPct}
                    onChange={(e) =>
                      onUpdateMcAssumptions({
                        ...mcAssumptions,
                        [cls]: { ...mcAssumptions[cls], volPct: Math.max(0, Number(e.target.value) || 0) },
                      })
                    }
                    className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1 text-xs font-semibold"
                  />
                </label>
              </div>
            </div>
          ))}
        </div>
        <p className="mt-2 text-[11px] text-slate-500">
          <button
            type="button"
            onClick={() => onUpdateMcAssumptions(DEFAULT_MC_ASSUMPTIONS)}
            className="font-medium text-indigo-600 underline"
          >
            Reset assumptions to defaults
          </button>{' '}
          — the same assumptions feed the Goals tab Monte Carlo.
        </p>

        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Survival rate</p>
            <p className="mt-1 text-lg font-bold text-slate-900">{pct(verdict.mc.survivalPct, 1)}</p>
            <p className="text-xs text-slate-500">paths last to age {planToAge}</p>
          </div>
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Median shortfall age</p>
            <p className="mt-1 text-lg font-bold text-slate-900">
              {verdict.mc.medianShortfallAge != null ? `Age ${verdict.mc.medianShortfallAge}` : 'None (100% survive)'}
            </p>
            <p className="text-xs text-slate-500">on paths that run out</p>
          </div>
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Median pot at retirement</p>
            <p className="mt-1 text-lg font-bold text-slate-900">{inrShort(verdict.mc.p50AtRetirement)}</p>
            <p className="text-xs text-slate-500">
              10th: {inrShort(verdict.mc.p10AtRetirement)} · 90th: {inrShort(verdict.mc.p90AtRetirement)}
            </p>
          </div>
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Starting withdrawal / mo</p>
            <p className="mt-1 text-lg font-bold text-slate-900">{inr(verdict.monthlyWithdrawalAtRetirement)}</p>
            <p className="text-xs text-slate-500">
              {inr(monthlyExpenseToday)}/mo today at {inflationPct}% inflation
            </p>
          </div>
        </div>
        <p className="mt-2 text-[11px] text-slate-500">
          Assumes blended {verdict.blended.returnPct.toFixed(1)}% return, {verdict.blended.volPct.toFixed(1)}% swings,{' '}
          {inflationPct}% inflation across 10,000 simulated paths.
        </p>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h3 className="text-base font-semibold text-slate-900">Year-by-year projection</h3>
        <p className="mt-1 text-xs text-slate-500">
          Value at each year-end at the planned SIP of {sip > 0 ? `${inr(sip)}/mo` : '₹0/mo'} — 8% / 11% /
          14% p.a. The target is {inrShort(goal.targetAmount)}.
        </p>

        {/* Mobile: stacked cards */}
        <div className="mt-4 space-y-2 md:hidden">
          {rows.map((r) => (
            <div key={r.year} className="rounded-xl border border-slate-200 p-3">
              <div className="flex items-baseline justify-between">
                <p className="font-semibold text-slate-900">{r.year} · age ~{r.age}</p>
                <p className="text-xs text-slate-500">target {inrShort(goal.targetAmount)}</p>
              </div>
              <div className="mt-2 grid grid-cols-3 gap-2 text-center text-sm">
                <div><p className="text-[11px] text-slate-500">8%</p><p className="font-semibold">{inrShort(r.at8)}</p></div>
                <div><p className="text-[11px] text-slate-500">11%</p><p className="font-semibold text-slate-900">{inrShort(r.at11)}</p></div>
                <div><p className="text-[11px] text-slate-500">14%</p><p className="font-semibold">{inrShort(r.at14)}</p></div>
              </div>
            </div>
          ))}
        </div>

        {/* Desktop: table */}
        <div className="mt-4 hidden overflow-x-auto md:block">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                <th className="py-2 pr-3 font-semibold">Year</th>
                <th className="py-2 pr-3 font-semibold">Age</th>
                <th className="py-2 pr-3 font-semibold">At 8%</th>
                <th className="py-2 pr-3 font-semibold">At 11%</th>
                <th className="py-2 font-semibold">At 14%</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.year} className="border-b border-slate-100 last:border-0">
                  <td className="py-2 pr-3 font-medium">{r.year}</td>
                  <td className="py-2 pr-3">~{r.age}</td>
                  <td className="py-2 pr-3">{inr(r.at8)}</td>
                  <td className="py-2 pr-3 font-semibold text-slate-900">{inr(r.at11)}</td>
                  <td className="py-2">{inr(r.at14)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
