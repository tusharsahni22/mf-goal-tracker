import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import type { Allocations, Goal, Holding, PlannerSettings } from '../lib/types'
import {
  plannerPatchFromRetirement,
  retirementDraftFrom,
  validateRetirementDraft,
  type RetirementDraft,
} from '../lib/draftInputs'
import { goalSelectLabel } from '../lib/pickerLabels'
import { findRetirementGoal } from '../lib/goals'
import { computeGoalStats } from '../lib/goals'
import { projectRange, projectValue, survivalPctLabel } from '../lib/analysis'
import { fmtDate, inr, inrShort, localDateString, monthsUntil } from '../lib/format'
import {
  detectedMonthlySipForGoal,
  effectiveMonthlySip,
  goalPickerState,
  retirementDateFor,
  retirementVerdictLine,
} from '../lib/retirementPlanner'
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
import { goalEmoji } from '../lib/goalIcons'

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

/**
 * Disabled "Set as retirement goal" must not read as enabled: the gold
 * .btn-primary at 50% opacity still looks tappable on the phone. Muted
 * highlight surface + muted text, no gold; enabled keeps .btn-primary.
 */
const setGoalDisabledStyle: CSSProperties = {
  background: 'var(--highlight)',
  color: 'var(--muted)',
  border: '1px solid var(--border)',
  borderRadius: 9999,
  padding: '0.625rem 1.25rem',
  minHeight: 44,
  fontWeight: 600,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'not-allowed',
  boxShadow: 'none',
}

function ageOn(dob: string, on: string): number {  const [by, bm, bd] = dob.split('-').map(Number)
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
  dateOfBirth,
  monthlyExpenseToday,
  expenseIsAssumed = false,
  retireAge,
  inflationPct,
  planToAge,
  sipOverride,
  onCommitInputs,
  onUpdateGoals,
}: {
  goals: Goal[]
  holdings: Holding[]
  allocations: Allocations
  /** Shared Monte Carlo assumptions — the same state the Goals tab edits, so both views agree. */
  mcAssumptions: MonteCarloAssumptions
  /** Editable date of birth (default 22/07/2000); ages are derived from it. */
  dateOfBirth: string
  /** Monthly spend today — lifted to App so the Expenses tab shares it. */
  monthlyExpenseToday: number
  /** True when monthlyExpenseToday is the assumed default, not entered
   *  (fault 54) — assumed spend must never present as real spend. */
  expenseIsAssumed?: boolean
  /** Age to stop working — lifted to App so the Expenses tab shares it. */
  retireAge: number
  /** Expected price rises, % a year — lifted to App so Expenses shares it. */
  inflationPct: number
  /** Age the plan must last until — persisted in planner settings. */
  planToAge: number
  /** Monthly SIP override from planner settings; null = detected/planned. */
  sipOverride: number | null
  /** One explicit commit for the whole draft (fault 43). */
  onCommitInputs: (patch: Partial<PlannerSettings>, dateOfBirth: string) => void
  onUpdateGoals: (goals: Goal[]) => void
}) {
  // Any goal can be the retirement goal: flagged goal first, then the legacy
  // seed id, then a name match — never name-only.
  const goal = findRetirementGoal(goals) ?? undefined
  const stats = useMemo(() => computeGoalStats(goals, holdings, allocations), [goals, holdings, allocations])
  const s = goal ? stats.find((x) => x.goal.id === goal.id) : undefined

  const [pickGoalId, setPickGoalId] = useState('')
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
  // ONE retirement date for the whole planner: the day he turns retireAge.
  // The goal's stored target date may differ (shown plainly, never silently
  // mixed in) — months left, withdrawal start and pot-at-retirement all run
  // to this date.
  const plannerDate = retirementDateFor(dateOfBirth, retireAge)
  const monthsLeft = monthsUntil(plannerDate)
  const yearsLeft = Math.max(0, Math.ceil(monthsLeft / 12))
  // Monthly contribution assumed until retirement: his override if set,
  // else the larger of the goal's planned SIP and the SIPs actually running
  // into this goal's holdings. Before this fix only the planned field was
  // used, so a ₹0 planned SIP silently simulated no contributions at all.
  const plannedSip = goal?.monthlySip ?? 0
  const detectedSip = useMemo(
    () => (goal ? detectedMonthlySipForGoal(holdings, allocations, goal.id) : { total: 0, entries: [] }),
    [goal, holdings, allocations],
  )
  const { amount: sip, source: sipSource } = effectiveMonthlySip({
    planned: plannedSip,
    detected: detectedSip.total,
    override: sipOverride,
  })
  // Draft inputs (fault 43): fields edit text drafts and commit only on
  // Save — clearing a field never instantly commits 0 or snaps an age.
  const detectedOrPlannedSip = Math.max(plannedSip, detectedSip.total)
  const committedDraft = (): RetirementDraft =>
    retirementDraftFrom({
      dateOfBirth,
      retireAge,
      planToAge,
      monthlyExpense: monthlyExpenseToday,
      sipOverride,
      detectedOrPlannedSip,
      inflationPct,
      mcAssumptions,
    })
  const [draft, setDraft] = useState<RetirementDraft | null>(null)
  const [draftError, setDraftError] = useState('')
  const [draftSaved, setDraftSaved] = useState(false)
  const shownDraft = draft ?? committedDraft()
  const draftDirty = draft != null && JSON.stringify(draft) !== JSON.stringify(committedDraft())
  const editDraft = (patch: Partial<RetirementDraft>) => {
    setDraft({ ...shownDraft, ...patch })
    setDraftError('')
    setDraftSaved(false)
  }
  const saveDraft = () => {
    const result = validateRetirementDraft(shownDraft, {
      currentAge,
      detectedOrPlannedSip,
      todayIso: localDateString(),
    })
    if (!result.ok) {
      setDraftError(result.error)
      return
    }
    onCommitInputs(plannerPatchFromRetirement(result.value), result.value.dateOfBirth)
    setDraft(null)
    setDraftError('')
    setDraftSaved(true)
  }
  const cancelDraft = () => {
    setDraft(null)
    setDraftError('')
    setDraftSaved(false)
  }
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
    // Same shared seed and blended assumptions as the Goals tab. The planner
    // deliberately runs to the retire-age date with the effective SIP
    // (detected/override), so its median can differ from the Goals tab's
    // goal-target-date figure — the screen labels both dates and the SIP.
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
    const accMonths = monthsLeft
    const retYears = Math.max(1, planToAge - retireAge)
    const retMonths = retYears * 12
    const inf = Math.max(0, inflationPct) / 100
    const monthlyWithdrawalAtRetirement =
      monthlyExpenseToday * Math.pow(1 + inf, accMonths / 12)
    const mc = runRetirementMonteCarlo({
      current: inputs.current,
      monthlySip: sip,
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
  }, [holdings, allocations, goal, mcAssumptions, monthsLeft, s?.current, sip, planToAge, retireAge, inflationPct, monthlyExpenseToday, recalcKey])

  if (!goal || !s) {
    const picker = goalPickerState(undefined, pickGoalId)
    return (
      <div className="card p-5" style={{ marginBottom: 96 }}>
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
                  options={goals.map((g) => ({ value: g.id, label: `${goalEmoji(g)} ${goalSelectLabel(g, goals)}` }))}
                  onChange={setPickGoalId}
                  label="Pick the retirement goal"
                  placeholder="Choose a goal…"
                />
              </div>
              <button
                type="button"
                disabled={!picker.canSet}
                onClick={() =>
                  onUpdateGoals(
                    goals.map((g) => ({ ...g, isRetirement: g.id === pickGoalId ? true : undefined })),
                  )
                }
                className={picker.canSet ? 'btn-primary self-end text-sm' : 'self-end text-sm'}
                style={picker.canSet ? undefined : setGoalDisabledStyle}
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

  const verdictTone = verdict.mc.survivalPct >= 80 ? 'green' : verdict.mc.survivalPct >= 50 ? 'amber' : 'red'
  const picker = goalPickerState(goal.id, pickGoalId)
  const verdictLine = retirementVerdictLine({
    survivalPct: verdict.mc.survivalPct,
    medianShortfallAge: verdict.mc.medianShortfallAge,
    planToAge,
    retireAge,
  })
  const sipAssumption =
    sipSource === 'detected'
      ? `Includes ${inr(sip)}/mo SIPs until retirement — detected from the SIPs running into this goal.`
      : sipSource === 'planned'
        ? `Includes the planned ${inr(sip)}/mo SIP until retirement.`
        : sipSource === 'override'
          ? sip > 0
            ? `Includes ${inr(sip)}/mo SIPs until retirement — the amount you set in Your inputs.`
            : 'Includes no monthly SIP — the amount you set in Your inputs is ₹0, so the pot grows by returns alone.'
          : 'Includes no monthly SIP — none is running into this goal and none is planned, so the pot grows by returns alone. Set one in Your inputs.'
  const goalDateDiffers = goal.targetDate !== plannerDate

  return (
    <div className="space-y-4" style={{ paddingBottom: 96 }}>
      {/* Prototype Hero: Retirement pot today */}
      <div>
        <div className="gt-hero-label">Retirement pot today</div>
        <div className="gt-hero-num">{inr(s.current)}</div>
        <p className="gt-sub" style={{ marginTop: 8, overflowWrap: 'break-word' }}>
          Retire at {retireAge} on {fmtDate(plannerDate)} ({monthsLeft} months left) · target{' '}
          {inrShort(goal.targetAmount)} · {s.holdingCount} holdings
        </p>
        {goalDateDiffers && (
          <p className="gt-sub" style={{ marginTop: 4, overflowWrap: 'break-word' }}>
            Goal target date is {fmtDate(goal.targetDate)}, but you turn {retireAge} on{' '}
            {fmtDate(plannerDate)} — this planner uses {fmtDate(plannerDate)} everywhere.
          </p>
        )}
        <div className={`gt-banner ${verdictTone}`}>
          <b>{verdictLine}</b>
          <p>
            Survival rate {survival}: of {pathsLabel} simulated paths, the corpus lasts to age{' '}
            {planToAge} in {survival} of them. {sipAssumption}
            {expenseIsAssumed
              ? ` Monthly spend is an assumed ${inr(monthlyExpenseToday)}/mo — you have not entered your real spend yet, so treat this verdict as a rough guide.`
              : ''}{' '}
            Assumes blended{' '}
            {verdict.blended.returnPct.toFixed(1)}% return, {verdict.blended.volPct.toFixed(1)}% swings (volatility — how much yearly returns jump around the average),{' '}
            {inflationPct}% inflation.
          </p>
        </div>
      </div>

      <div className="gt-rows">
        <div className="gt-row">
          <span className="main"><b>Survival rate</b><span>Share of simulated futures where money is still left at age {planToAge} — higher is safer, it is not a guarantee</span></span>
          <span className="amt"><b>{survival}</b></span>
        </div>
        <div className="gt-row">
          <span className="main"><b>Median shortfall age</b><span>On paths that run out</span></span>
          <span className="amt"><b>{verdict.mc.medianShortfallAge != null ? `Age ${verdict.mc.medianShortfallAge}` : 'None (100%)'}</b></span>
        </div>
        <div className="gt-row">
          <span className="main">
            <b>Median pot at retirement</b>
            <span>At age {retireAge} on {fmtDate(plannerDate)} · 10th: {inrShort(verdict.mc.p10AtRetirement)} · 90th: {inrShort(verdict.mc.p90AtRetirement)}</span>
          </span>
          <span className="amt"><b>{inrShort(verdict.mc.p50AtRetirement)}</b></span>
        </div>
        <div className="gt-row">
          <span className="main">
            <b>Starting withdrawal / mo</b>
            <span>From {fmtDate(plannerDate)} · {expenseIsAssumed ? 'assumed ' : ''}{inr(monthlyExpenseToday)}/mo today{expenseIsAssumed ? ' (not entered yet)' : ''} at {inflationPct}% inflation</span>
          </span>
          <span className="amt"><b>{inr(verdict.monthlyWithdrawalAtRetirement)}</b></span>
        </div>
      </div>

      <Explain label="What is a Monte Carlo simulation?">
        Instead of one forecast, the tracker runs {pathsLabel} different what-if futures with random
        market ups and downs. The survival rate is simply how many of those futures still have money
        left at age {planToAge}. It is a stress test, not a promise.
      </Explain>

      {/* What you can do — the levers, with the real numbers behind them. */}
      <div className="card p-5">
        <h3 className="text-base font-semibold" style={{ color: 'var(--text)' }}>What you can do</h3>
        <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm leading-relaxed" style={{ color: 'var(--text-2)' }}>
          {shortfall > 0 ? (
            <li>
              At a fixed 11% return with {inr(sip)}/mo going in, your pot lands at {inrShort(range.expected)} by{' '}
              {fmtDate(plannerDate)} — {inrShort(shortfall)} short of the {inrShort(goal.targetAmount)} target.
            </li>
          ) : (
            <li>
              At a fixed 11% return with {inr(sip)}/mo going in, your pot lands at {inrShort(range.expected)} by{' '}
              {fmtDate(plannerDate)}, covering the {inrShort(goal.targetAmount)} target.
            </li>
          )}
          {s.gap > 0 && (
            <li>
              This planner assumes {inr(sip)}/mo until retirement
              {sipSource === 'detected'
                ? ' (your running SIPs into this goal)'
                : sipSource === 'planned'
                  ? ' (the planned SIP on the goal)'
                  : sipSource === 'override'
                    ? ' (the amount you set below)'
                    : ' (nothing running or planned)'}
              ; the SIP needed to reach {inrShort(goal.targetAmount)} by the goal date{' '}
              {fmtDate(goal.targetDate)} is {inr(s.sipNeededAssumed ?? s.sipAt10)}/mo at {Math.round((s.assumedReturn ?? 0.1) * 100)}% p.a. — putting in more each month
              closes the gap fastest.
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
          * SIP needed assumes 10% p.a. and equal monthly SIPs to the goal date, on top of the current pot.
          Projections are illustrative, not predictions. The monthly SIP above runs until {fmtDate(plannerDate)};
          change it in &ldquo;Your inputs&rdquo; to see the effect.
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
              <span className="mt-0.5 block min-w-0 text-xs leading-relaxed" style={{ color: 'var(--muted)', overflowWrap: 'break-word' }}>
                Retire {retireAge} · plan to {planToAge} · spend {expenseIsAssumed ? 'assumed ' : ''}{inr(monthlyExpenseToday)}/mo · SIP {inr(sip)}/mo · inflation {inflationPct}%
              </span>
            </span>
          }
        >
          <div className="mt-3">
            <SheetSelect
              value={picker.selectedId}
              options={goals.map((g) => ({ value: g.id, label: `${goalEmoji(g)} ${goalSelectLabel(g, goals)}` }))}
              onChange={setPickGoalId}
              label="Retirement goal"
              placeholder="Choose a goal…"
            />
            <p className="mt-1 text-xs" style={{ color: 'var(--muted)' }}>
              {picker.canSet
                ? `Current retirement goal: ${goal.name}. Tap the button to switch the planner over.`
                : `${goal.name} is your retirement goal. Pick another goal to switch the planner over.`}
            </p>
            <button
              type="button"
              disabled={!picker.canSet}
              onClick={() =>
                onUpdateGoals(
                  goals.map((g) => ({ ...g, isRetirement: g.id === pickGoalId ? true : undefined })),
                )
              }
              className={picker.canSet ? 'btn-primary mt-2 text-sm' : 'mt-2 text-sm'}
              style={picker.canSet ? undefined : setGoalDisabledStyle}
            >
              {picker.canSet ? 'Set as retirement goal' : `${goal.name} is set`}
            </button>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="block min-w-0 max-w-full text-xs" style={{ color: 'var(--muted)' }}>
              Date of birth
              <input
                type="date"
                value={shownDraft.dateOfBirth}
                onChange={(e) => editDraft({ dateOfBirth: e.target.value })}
                className="ret-dob-input mt-1 box-border block w-full min-w-0 max-w-full rounded-lg border px-2.5 py-1.5 text-left text-sm font-semibold"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--input-bg)', color: 'var(--text)' }}
              />
              <span className="mt-0.5 block text-[11px]" style={{ color: 'var(--muted)' }}>You are {currentAge} today.</span>
            </label>
            <label className="min-w-0 text-xs" style={{ color: 'var(--muted)' }}>
              Retire age
              <input
                type="number"
                min={currentAge + 1}
                max={85}
                value={shownDraft.retireAge}
                onChange={(e) => editDraft({ retireAge: e.target.value })}
                className="mt-1 box-border w-full min-w-0 max-w-full rounded-lg border px-2.5 py-1.5 text-sm font-semibold"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--input-bg)', color: 'var(--text)' }}
              />
            </label>
            <label className="min-w-0 text-xs" style={{ color: 'var(--muted)' }}>
              Plan until age
              <input
                type="number"
                min={retireAge + 1}
                max={105}
                value={shownDraft.planToAge}
                onChange={(e) => editDraft({ planToAge: e.target.value })}
                className="mt-1 box-border w-full min-w-0 max-w-full rounded-lg border px-2.5 py-1.5 text-sm font-semibold"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--input-bg)', color: 'var(--text)' }}
              />
            </label>
            <label className="min-w-0 text-xs" style={{ color: 'var(--muted)' }}>
              Monthly spend today (₹){expenseIsAssumed ? ' — assumed, enter yours' : ''}
              <input
                type="number"
                min={0}
                step={1000}
                value={shownDraft.monthlyExpense}
                onChange={(e) => editDraft({ monthlyExpense: e.target.value })}
                className="mt-1 box-border w-full min-w-0 max-w-full rounded-lg border px-2.5 py-1.5 text-sm font-semibold"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--input-bg)', color: 'var(--text)' }}
              />
            </label>
            <label className="min-w-0 text-xs" style={{ color: 'var(--muted)' }}>
              Monthly SIP until retirement (₹)
              <input
                type="number"
                min={0}
                value={shownDraft.monthlySip}
                onChange={(e) => editDraft({ monthlySip: e.target.value })}
                className="mt-1 box-border w-full min-w-0 max-w-full rounded-lg border px-2.5 py-1.5 text-sm font-semibold"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--input-bg)', color: 'var(--text)' }}
              />
              <span className="mt-0.5 block text-[11px] leading-relaxed" style={{ color: 'var(--muted)' }}>
                {sipSource === 'detected' &&
                  `Detected from the SIPs running into this goal (${detectedSip.entries.length} SIP${detectedSip.entries.length === 1 ? '' : 's'}). Edit to try a different amount.`}
                {sipSource === 'planned' &&
                  `The planned SIP on the goal${detectedSip.total > 0 ? ` (running SIPs detected: ${inr(detectedSip.total)}/mo)` : ''}. Edit to try a different amount.`}
                {sipSource === 'none' &&
                  'No SIP is running into this goal and none is planned. Type an amount to see what it would do.'}
                {sipSource === 'override' && (
                  <>
                    Your amount for this planner.{' '}
                    <button
                      type="button"
                      onClick={() => editDraft({ monthlySip: String(detectedOrPlannedSip) })}
                      className="font-medium underline"
                      style={{ color: 'var(--primary)' }}
                    >
                      Reset to {detectedSip.total > 0 ? `detected ${inr(detectedSip.total)}/mo` : plannedSip > 0 ? `planned ${inr(plannedSip)}/mo` : '₹0'}
                    </button>
                  </>
                )}
              </span>
            </label>
            <label className="min-w-0 text-xs" style={{ color: 'var(--muted)' }}>
              Inflation (% p.a.)
              <input
                type="number"
                min={0}
                step={0.5}
                value={shownDraft.inflationPct}
                onChange={(e) => editDraft({ inflationPct: e.target.value })}
                className="mt-1 box-border w-full min-w-0 max-w-full rounded-lg border px-2.5 py-1.5 text-sm font-semibold"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--input-bg)', color: 'var(--text)' }}
              />
            </label>
          </div>

          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
            {(['equity', 'debt', 'gold'] as const).map((cls) => (
              <div key={cls} className="rounded-xl border p-3" style={{ borderColor: 'var(--border)', background: 'var(--card)' }}>
                <p className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: 'var(--muted)' }}>{cls} assumptions</p>
                <div className="mt-1.5 grid grid-cols-2 gap-2">
                  <label className="text-[11px]" style={{ color: 'var(--muted)' }}>
                    Return %
                    <input
                      type="number"
                      step="0.5"
                      value={shownDraft.mc[cls].returnPct}
                      onChange={(e) =>
                        editDraft({
                          mc: { ...shownDraft.mc, [cls]: { ...shownDraft.mc[cls], returnPct: e.target.value } },
                        })
                      }
                      className="mt-0.5 box-border w-full min-w-0 max-w-full rounded border px-2 py-1 text-xs font-semibold"
                      style={{ borderColor: 'var(--border-strong)', background: 'var(--input-bg)', color: 'var(--text)' }}
                    />
                  </label>
                  <label className="text-[11px]" style={{ color: 'var(--muted)' }}>
                    Swings %
                    <input
                      type="number"
                      step="0.5"
                      min={0}
                      value={shownDraft.mc[cls].volPct}
                      onChange={(e) =>
                        editDraft({
                          mc: { ...shownDraft.mc, [cls]: { ...shownDraft.mc[cls], volPct: e.target.value } },
                        })
                      }
                      className="mt-0.5 box-border w-full min-w-0 max-w-full rounded border px-2 py-1 text-xs font-semibold"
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
              onClick={() =>
                editDraft({
                  mc: {
                    equity: { returnPct: String(DEFAULT_MC_ASSUMPTIONS.equity.returnPct), volPct: String(DEFAULT_MC_ASSUMPTIONS.equity.volPct) },
                    debt: { returnPct: String(DEFAULT_MC_ASSUMPTIONS.debt.returnPct), volPct: String(DEFAULT_MC_ASSUMPTIONS.debt.volPct) },
                    gold: { returnPct: String(DEFAULT_MC_ASSUMPTIONS.gold.returnPct), volPct: String(DEFAULT_MC_ASSUMPTIONS.gold.volPct) },
                  },
                })
              }
              className="font-medium underline"
              style={{ color: 'var(--primary)' }}
            >
              Reset assumptions to defaults
            </button>{' '}
            — the same assumptions feed the Goals tab Monte Carlo. Ages are derived from your date of birth.
          </p>
          {draftError && (
            <p role="alert" className="mt-3 text-sm font-medium" style={{ color: 'var(--red)' }}>
              {draftError}
            </p>
          )}
          {draftSaved && !draftDirty && (
            <p role="status" className="mt-3 text-sm font-medium" style={{ color: 'var(--green)' }}>
              Saved — the plan above now uses these inputs.
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-primary text-sm"
              style={{ minHeight: 44 }}
              disabled={!draftDirty}
              onClick={saveDraft}
            >
              Save inputs
            </button>
            <button
              type="button"
              className="gt-btn ghost text-sm"
              style={{ minHeight: 44 }}
              disabled={!draftDirty}
              onClick={cancelDraft}
            >
              Cancel changes
            </button>
          </div>
          <p className="mt-2 text-[11px]" style={{ color: 'var(--muted)' }}>
            Nothing changes until you tap Save inputs — clearing a field while typing is safe.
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
                Value at each year-end with {inr(sip)}/mo going in — 8% / 11% /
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
