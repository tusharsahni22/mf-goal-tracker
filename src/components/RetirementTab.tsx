import { useMemo, useState } from 'react'
import type { Allocations, Goal, Holding } from '../lib/types'
import { computeGoalStats } from '../lib/goals'
import { projectRange, projectValue, survivalPctLabel } from '../lib/analysis'
import { fmtDate, inr, inrShort, localDateString } from '../lib/format'
import {
  DEFAULT_MC_ASSUMPTIONS,
  goalMonteCarloInputs,
  runRetirementMonteCarlo,
  type MonteCarloAssumptions,
  type RetirementMonteCarloResult,
} from '../lib/montecarlo'
import { haptics } from '../lib/haptics'
import { Collapsible } from './Accordion'
import Explain from './Explain'
import { SheetSelect } from './StyledSelect'

/**
 * Retirement Planner — InvestApps' fourth app, as a dedicated tab.
 * Works off the user's retirement goal (any goal flagged as the retirement
 * goal — picked here or on the Goals tab). Current pot = value allocated to
 * that goal. Year-by-year projection at 8% / 11% / 14% on the current pot +
 * planned SIP. All illustrative.
 *
 * Hide-and-see layout: verdict first, then "What you can do", then the
 * inputs in a closed collapsible, then the year-by-year table behind its
 * own expander. The goal summary card is NOT duplicated here — the goal
 * itself lives on the Goals tab.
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
  monthlyExpenseToday,
  onUpdateMonthlyExpense,
  retireAge,
  onUpdateRetireAge,
  inflationPct,
  onUpdateInflationPct,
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
  /** Monthly spend today — lifted to App so the Expenses tab shares it. */
  monthlyExpenseToday: number
  onUpdateMonthlyExpense: (n: number) => void
  /** Age to stop working — lifted to App so the Expenses tab shares it. */
  retireAge: number
  onUpdateRetireAge: (n: number) => void
  /** Expected price rises, % a year — lifted to App so Expenses shares it. */
  inflationPct: number
  onUpdateInflationPct: (n: number) => void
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

  const [pickGoalId, setPickGoalId] = useState('')
  const [planToAge, setPlanToAge] = useState(85)
  const [inputsOpen, setInputsOpen] = useState(false)
  const [tableOpen, setTableOpen] = useState(false)
  // Bumping this re-runs the Monte Carlo below (same shared seed, so the
  // result is identical unless an input changed) — the sticky Recalculate
  // button's job.
  const [recalcKey, setRecalcKey] = useState(0)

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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holdings, allocations, goal, mcAssumptions, s?.monthsLeft, s?.current, sip, planToAge, retireAge, inflationPct, monthlyExpenseToday, recalcKey])

  if (!goal || !s) {
    return (
      <div className="card p-5">
        <h2 className="text-base font-semibold" style={{ color: 'var(--text)' }}>Retirement Planner</h2>
        {goals.length === 0 ? (
          <p className="mt-2 text-sm" style={{ color: 'var(--text-2)' }}>
            No goals exist yet — create one on the Goals tab and tick &ldquo;This is my retirement
            goal&rdquo; and this planner will appear here.
          </p>
        ) : (
          <>
            <p className="mt-2 text-sm" style={{ color: 'var(--text-2)' }}>
              No retirement goal is set yet — pick any goal below and it becomes your retirement goal.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <div className="min-w-0 flex-1">
                <SheetSelect
                  value={pickGoalId}
                  options={goals.map((g) => ({ value: g.id, label: g.name }))}
                  onChange={setPickGoalId}
                  label="Pick the retirement goal"
                  placeholder="Choose a goal…"
                />
              </div>
              <button
                type="button"
                disabled={!pickGoalId}
                onClick={() =>
                  onUpdateGoals(
                    goals.map((g) => ({ ...g, isRetirement: g.id === pickGoalId ? true : undefined })),
                  )
                }
                className="btn-primary self-end text-sm"
              >
                Set as retirement goal
              </button>
            </div>
          </>
        )}
      </div>
    )
  }

  const pathsLabel = verdict.mc.paths.toLocaleString('en-IN')
  const survival = survivalPctLabel(verdict.mc.survivalPct)

  return (
    <div className="space-y-6">
      {/* Verdict first — the one number that matters, then the detail. */}
      <div className="card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold" style={{ color: 'var(--text)' }}>
              Retire at {retireAge}
            </h2>
            <p className="mt-1 text-xs" style={{ color: 'var(--muted)' }}>
              Target {inrShort(goal.targetAmount)} by {fmtDate(goal.targetDate)} · {s.monthsLeft} months left ·
              current pot is everything allocated to {goal.name} ({s.holdingCount} holdings).
            </p>
          </div>
          <span
            className="rounded-full px-3 py-1 text-xs font-bold"
            style={{
              background:
                verdict.mc.survivalPct >= 80
                  ? 'var(--green-soft)'
                  : verdict.mc.survivalPct >= 50
                    ? 'var(--amber-soft)'
                    : 'var(--rose-soft)',
              color:
                verdict.mc.survivalPct >= 80
                  ? 'var(--green)'
                  : verdict.mc.survivalPct >= 50
                    ? 'var(--amber)'
                    : 'var(--rose)',
            }}
          >
            {survival} corpus survives to age {planToAge}
          </span>
        </div>
        <p className="mt-2 text-xs leading-relaxed" style={{ color: 'var(--text-2)' }}>
          Of {pathsLabel} simulated paths, the corpus lasts to age {planToAge} in {survival} of them.
        </p>
        <p className="mt-1 text-xs" style={{ color: 'var(--muted)' }}>
          Simulates saving until age {retireAge}, then inflation-adjusted monthly withdrawals until age{' '}
          {planToAge} with random market ups &amp; downs (sequence-of-returns risk). Uses the same
          assumptions and the same simulation seed as the Goals tab, so the median pot at retirement
          matches there.
        </p>

        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border p-3" style={{ borderColor: 'var(--border)', background: 'var(--card)' }}>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>Survival rate</p>
            <p className="mt-1 text-lg font-bold" style={{ color: 'var(--text)' }}>{survival}</p>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>paths last to age {planToAge}</p>
          </div>
          <div className="rounded-xl border p-3" style={{ borderColor: 'var(--border)', background: 'var(--card)' }}>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>Median shortfall age</p>
            <p className="mt-1 text-lg font-bold" style={{ color: 'var(--text)' }}>
              {verdict.mc.medianShortfallAge != null ? `Age ${verdict.mc.medianShortfallAge}` : 'None (100% survive)'}
            </p>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>on paths that run out</p>
          </div>
          <div className="rounded-xl border p-3" style={{ borderColor: 'var(--border)', background: 'var(--card)' }}>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>Median pot at retirement (Monte Carlo)</p>
            <p className="mt-1 text-lg font-bold" style={{ color: 'var(--text)' }}>{inrShort(verdict.mc.p50AtRetirement)}</p>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>
              10th: {inrShort(verdict.mc.p10AtRetirement)} · 90th: {inrShort(verdict.mc.p90AtRetirement)}
            </p>
          </div>
          <div className="rounded-xl border p-3" style={{ borderColor: 'var(--border)', background: 'var(--card)' }}>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>Starting withdrawal / mo</p>
            <p className="mt-1 text-lg font-bold" style={{ color: 'var(--text)' }}>{inr(verdict.monthlyWithdrawalAtRetirement)}</p>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>
              {inr(monthlyExpenseToday)}/mo today at {inflationPct}% inflation
            </p>
          </div>
        </div>
        <p className="mt-2 text-[11px]" style={{ color: 'var(--muted)' }}>
          Assumes blended {verdict.blended.returnPct.toFixed(1)}% return, {verdict.blended.volPct.toFixed(1)}% swings,{' '}
          {inflationPct}% inflation across {pathsLabel} simulated paths.
        </p>
        <Explain label="What is a Monte Carlo simulation?">
          Instead of one forecast, the tracker runs {pathsLabel} different what-if futures with random
          market ups and downs. The survival rate is simply how many of those futures still have money
          left at age {planToAge}. It is a stress test, not a promise.
        </Explain>
      </div>

      {/* What you can do — the levers, with the real numbers behind them. */}
      <div className="card p-5">
        <h3 className="text-base font-semibold" style={{ color: 'var(--text)' }}>What you can do</h3>
        <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm leading-relaxed" style={{ color: 'var(--text-2)' }}>
          {shortfall > 0 ? (
            <li>
              At a fixed 11% return your pot lands at {inrShort(range.expected)} — {inrShort(shortfall)} short
              of the {inrShort(goal.targetAmount)} target.
            </li>
          ) : (
            <li>
              At a fixed 11% return your pot lands at {inrShort(range.expected)}, covering the{' '}
              {inrShort(goal.targetAmount)} target.
            </li>
          )}
          {s.gap > 0 && (
            <li>
              Your planned SIP is {sip > 0 ? `${inr(sip)}/mo` : '₹0/mo'}; the SIP needed is{' '}
              {inr(s.sipAt10)}/mo at 10% p.a. — putting in more each month closes the gap fastest.
            </li>
          )}
          <li>
            Retire a year or two later — it adds saving years and shortens the years the money must
            last. Change the retire age in &ldquo;Your inputs&rdquo; below to see the effect.
          </li>
          <li>
            Plan to spend a little less in retirement — a lower monthly spend stretches the same pot
            further. Change the monthly spend in &ldquo;Your inputs&rdquo; below to see the effect.
          </li>
        </ul>
        <p className="mt-2 text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
          * SIP needed assumes 10% p.a. and equal monthly SIPs, on top of the current pot. Projections are
          illustrative, not predictions — and they use the planned SIP only, so a ₹0 planned SIP means the
          pot grows by returns alone.
        </p>
      </div>

      {/* Inputs — collapsed by default; the verdict above is the lead. */}
      <div className="card px-4 py-3 sm:px-5">
        <Collapsible
          open={inputsOpen}
          onToggle={() => setInputsOpen((v) => !v)}
          ariaLabel="Your inputs"
          summary={
            <span>
              <span className="block text-base font-semibold" style={{ color: 'var(--text)' }}>Your inputs</span>
              <span className="mt-0.5 block text-xs" style={{ color: 'var(--muted)' }}>
                Retire {retireAge} · plan to {planToAge} · spend {inr(monthlyExpenseToday)}/mo · inflation {inflationPct}%
              </span>
            </span>
          }
        >
          <div className="mt-3">
            <SheetSelect
              value={pickGoalId}
              options={goals.map((g) => ({ value: g.id, label: g.name }))}
              onChange={setPickGoalId}
              label="Retirement goal"
              placeholder="Choose a goal…"
            />
            <p className="mt-1 text-xs" style={{ color: 'var(--muted)' }}>
              Current retirement goal: {goal.name}. Pick another goal and set it to switch the planner over.
            </p>
            <button
              type="button"
              disabled={!pickGoalId}
              onClick={() =>
                onUpdateGoals(
                  goals.map((g) => ({ ...g, isRetirement: g.id === pickGoalId ? true : undefined })),
                )
              }
              className="btn-primary mt-2 text-sm disabled:opacity-50"
            >
              Set as retirement goal
            </button>
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <label className="text-xs" style={{ color: 'var(--muted)' }}>
              Date of birth
              <input
                type="date"
                value={dateOfBirth}
                onChange={(e) => e.target.value && onUpdateDateOfBirth(e.target.value)}
                className="mt-1 w-full rounded-lg border px-2.5 py-1.5 text-sm font-semibold"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--input-bg)', color: 'var(--text)' }}
              />
              <span className="mt-0.5 block text-[11px]" style={{ color: 'var(--muted)' }}>You are {currentAge} today.</span>
            </label>
            <label className="text-xs" style={{ color: 'var(--muted)' }}>
              Retire age
              <input
                type="number"
                min={currentAge + 1}
                max={85}
                value={retireAge}
                onChange={(e) => onUpdateRetireAge(Math.max(currentAge + 1, Number(e.target.value) || 50))}
                className="mt-1 w-full rounded-lg border px-2.5 py-1.5 text-sm font-semibold"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--input-bg)', color: 'var(--text)' }}
              />
            </label>
            <label className="text-xs" style={{ color: 'var(--muted)' }}>
              Plan until age
              <input
                type="number"
                min={retireAge + 1}
                max={105}
                value={planToAge}
                onChange={(e) => setPlanToAge(Math.max(retireAge + 1, Number(e.target.value) || 85))}
                className="mt-1 w-full rounded-lg border px-2.5 py-1.5 text-sm font-semibold"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--input-bg)', color: 'var(--text)' }}
              />
            </label>
            <label className="text-xs" style={{ color: 'var(--muted)' }}>
              Monthly spend today (₹)
              <input
                type="number"
                min={0}
                step={1000}
                value={monthlyExpenseToday}
                onChange={(e) => onUpdateMonthlyExpense(Math.max(0, Number(e.target.value) || 0))}
                className="mt-1 w-full rounded-lg border px-2.5 py-1.5 text-sm font-semibold"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--input-bg)', color: 'var(--text)' }}
              />
            </label>
            <label className="text-xs" style={{ color: 'var(--muted)' }}>
              Inflation (% p.a.)
              <input
                type="number"
                min={0}
                step={0.5}
                value={inflationPct}
                onChange={(e) => onUpdateInflationPct(Math.max(0, Number(e.target.value) || 0))}
                className="mt-1 w-full rounded-lg border px-2.5 py-1.5 text-sm font-semibold"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--input-bg)', color: 'var(--text)' }}
              />
            </label>
          </div>

          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            {(['equity', 'debt', 'gold'] as const).map((cls) => (
              <div key={cls} className="rounded-xl border p-3" style={{ borderColor: 'var(--border)', background: 'var(--card)' }}>
                <p className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: 'var(--muted)' }}>{cls} assumptions</p>
                <div className="mt-1.5 grid grid-cols-2 gap-2">
                  <label className="text-[11px]" style={{ color: 'var(--muted)' }}>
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
                      className="mt-0.5 w-full rounded border px-2 py-1 text-xs font-semibold"
                      style={{ borderColor: 'var(--border-strong)', background: 'var(--input-bg)', color: 'var(--text)' }}
                    />
                  </label>
                  <label className="text-[11px]" style={{ color: 'var(--muted)' }}>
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
                      className="mt-0.5 w-full rounded border px-2 py-1 text-xs font-semibold"
                      style={{ borderColor: 'var(--border-strong)', background: 'var(--input-bg)', color: 'var(--text)' }}
                    />
                  </label>
                </div>
              </div>
            ))}
          </div>
          <p className="mt-2 text-[11px]" style={{ color: 'var(--muted)' }}>
            <button
              type="button"
              onClick={() => onUpdateMcAssumptions(DEFAULT_MC_ASSUMPTIONS)}
              className="font-medium underline"
              style={{ color: 'var(--primary)' }}
            >
              Reset assumptions to defaults
            </button>{' '}
            — the same assumptions feed the Goals tab Monte Carlo. Ages are derived from your date of birth.
          </p>
        </Collapsible>
      </div>

      {/* Year-by-year table — behind an expander, collapsed by default. */}
      <div className="card px-4 py-3 sm:px-5">
        <Collapsible
          open={tableOpen}
          onToggle={() => setTableOpen((v) => !v)}
          ariaLabel="Year-by-year projection table"
          summary={
            <span>
              <span className="block text-base font-semibold" style={{ color: 'var(--text)' }}>
                {tableOpen ? 'Hide year-by-year table' : 'Show year-by-year table'}
              </span>
              <span className="mt-0.5 block text-xs" style={{ color: 'var(--muted)' }}>
                Value at each year-end at the planned SIP of {sip > 0 ? `${inr(sip)}/mo` : '₹0/mo'} — 8% / 11% /
                14% p.a. The target is {inrShort(goal.targetAmount)}.
              </span>
            </span>
          }
        >
          {/* Mobile: stacked cards */}
          <div className="mt-4 space-y-2 md:hidden">
            {rows.map((r) => (
              <div key={r.year} className="rounded-xl border p-3" style={{ borderColor: 'var(--border)', background: 'var(--card)' }}>
                <div className="flex items-baseline justify-between">
                  <p className="font-semibold" style={{ color: 'var(--text)' }}>{r.year} · age ~{r.age}</p>
                  <p className="text-xs" style={{ color: 'var(--muted)' }}>target {inrShort(goal.targetAmount)}</p>
                </div>
                <div className="mt-2 grid grid-cols-3 gap-2 text-center text-sm">
                  <div><p className="text-[11px]" style={{ color: 'var(--muted)' }}>8%</p><p className="font-semibold" style={{ color: 'var(--text)' }}>{inrShort(r.at8)}</p></div>
                  <div><p className="text-[11px]" style={{ color: 'var(--muted)' }}>11%</p><p className="font-semibold" style={{ color: 'var(--text)' }}>{inrShort(r.at11)}</p></div>
                  <div><p className="text-[11px]" style={{ color: 'var(--muted)' }}>14%</p><p className="font-semibold" style={{ color: 'var(--text)' }}>{inrShort(r.at14)}</p></div>
                </div>
              </div>
            ))}
          </div>

          {/* Desktop: table */}
          <div className="mt-4 hidden overflow-x-auto md:block">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b text-xs uppercase tracking-wide" style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}>
                  <th className="py-2 pr-3 font-semibold">Year</th>
                  <th className="py-2 pr-3 font-semibold">Age</th>
                  <th className="py-2 pr-3 font-semibold">At 8%</th>
                  <th className="py-2 pr-3 font-semibold">At 11%</th>
                  <th className="py-2 font-semibold">At 14%</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.year} className="border-b last:border-0" style={{ borderColor: 'var(--border)' }}>
                    <td className="py-2 pr-3 font-medium" style={{ color: 'var(--text)' }}>{r.year}</td>
                    <td className="py-2 pr-3" style={{ color: 'var(--text-2)' }}>~{r.age}</td>
                    <td className="py-2 pr-3" style={{ color: 'var(--text-2)' }}>{inr(r.at8)}</td>
                    <td className="py-2 pr-3 font-semibold" style={{ color: 'var(--text)' }}>{inr(r.at11)}</td>
                    <td className="py-2" style={{ color: 'var(--text-2)' }}>{inr(r.at14)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Collapsible>
      </div>

      {/* Mobile: re-runs the simulation with the current inputs (in-flow so it never covers cards). */}
      <div className="md:hidden">
        <button
          type="button"
          className="btn-primary w-full"
          onClick={() => {
            haptics.primary()
            setRecalcKey((k) => k + 1)
          }}
        >
          Recalculate
        </button>
      </div>
    </div>
  )
}
