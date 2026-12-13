import { inrShort, monthsUntil } from './format'
import type { Allocations, Goal, Holding } from './types'
import { classifyHolding, knownCurrentValue } from './analysis'
import { detectedMonthlySipForGoal, effectiveMonthlySip, type SipSource } from './retirementPlanner'

/**
 * ONE seed for every Monte Carlo view of the same goal. The Goals tab and the
 * Retirement tab ran with different seeds (20261130 vs 20261131), so the same
 * Retirement goal showed a ₹3.87 Cr median on one tab and ₹3.85 Cr on the
 * other (Dec 2026 bug). With the same seed AND the same inputs, the
 * accumulation phase is bit-identical in both simulations.
 */
export const GOAL_MC_SEED = 20261130

/**
 * The shared Monte Carlo inputs for one goal — used by BOTH the Goals tab
 * (runGoalMonteCarlo) and the Retirement tab (runRetirementMonteCarlo), so
 * the two views can never disagree about the same goal. The assumptions must
 * come from the same (lifted, shared) state in the app, not per-tab copies.
 */
export function goalMonteCarloInputs(
  goal: Goal,
  holdings: Holding[],
  allocations: Allocations,
  assumptions: MonteCarloAssumptions = DEFAULT_MC_ASSUMPTIONS,
): {
  current: number
  target: number
  monthlySip: number
  sipSource: SipSource
  months: number
  annualReturn: number
  annualVol: number
  returnPct: number
  volPct: number
} {
  let current = 0
  const weights = { equity: 0, debt: 0, gold: 0 }
  for (const h of holdings) {
    const p = allocations[h.id]?.[goal.id] ?? 0
    if (p <= 0) continue
    // NAV-pending placeholder is not corpus (fault 17).
    const v = (knownCurrentValue(h) * p) / 100
    current += v
    weights[classifyHolding(h)] += v
  }
  const blended = blendAssumptions(weights, assumptions)
  const months = monthsUntil(goal.targetDate)
  // Effective SIP, same rule as Retirement (fault 11): larger of planned
  // field and detected running SIPs — never the planned ₹0 alone.
  const eff = effectiveMonthlySip({
    planned: goal.monthlySip ?? 0,
    detected: detectedMonthlySipForGoal(holdings, allocations, goal.id).total,
    override: null,
  })
  return {
    current,
    target: goal.targetAmount,
    monthlySip: eff.amount,
    sipSource: eff.source,
    months,
    annualReturn: blended.annualReturn,
    annualVol: blended.annualVol,
    returnPct: blended.returnPct,
    volPct: blended.volPct,
  }
}

export interface AssetClassAssumption {
  /** Annual expected return in % (e.g. 11 for 11%). */
  returnPct: number
  /** Annual volatility (standard deviation) in % (e.g. 15 for 15%). */
  volPct: number
}

export interface MonteCarloAssumptions {
  equity: AssetClassAssumption
  debt: AssetClassAssumption
  gold: AssetClassAssumption
}

export const DEFAULT_MC_ASSUMPTIONS: MonteCarloAssumptions = {
  equity: { returnPct: 11, volPct: 15 },
  debt: { returnPct: 6, volPct: 3 },
  gold: { returnPct: 8, volPct: 12 },
}

/** Fast deterministic seeded PRNG (Mulberry32). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return function () {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Standard normal variate via Box-Muller transform. */
function nextNormal(rand: () => number): number {
  let u1 = rand()
  if (u1 < 1e-12) u1 = 1e-12
  const u2 = rand()
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
}

export function blendAssumptions(
  weights: { equity: number; debt: number; gold: number },
  assumptions: MonteCarloAssumptions = DEFAULT_MC_ASSUMPTIONS,
): { annualReturn: number; annualVol: number; returnPct: number; volPct: number } {
  const total = weights.equity + weights.debt + weights.gold
  if (total <= 0) {
    return {
      annualReturn: assumptions.equity.returnPct / 100,
      annualVol: assumptions.equity.volPct / 100,
      returnPct: assumptions.equity.returnPct,
      volPct: assumptions.equity.volPct,
    }
  }
  const we = weights.equity / total
  const wd = weights.debt / total
  const wg = weights.gold / total
  const returnPct =
    we * assumptions.equity.returnPct +
    wd * assumptions.debt.returnPct +
    wg * assumptions.gold.returnPct
  const volPct =
    we * assumptions.equity.volPct +
    wd * assumptions.debt.volPct +
    wg * assumptions.gold.volPct
  return {
    annualReturn: returnPct / 100,
    annualVol: volPct / 100,
    returnPct,
    volPct,
  }
}

export interface GoalMonteCarloResult {
  paths: number
  months: number
  probabilityPct: number
  p10: number
  p50: number
  p90: number
  plainWords: string
}

/**
 * Monte Carlo simulation for a single goal using monthly steps and a typed array.
 * When `annualVol === 0`, the simulation is deterministic and matches `projectValue`
 * (`(corpus + monthlySip) * (1 + annualReturn / 12)` each month) exactly.
 */
export function runGoalMonteCarlo({
  current,
  target,
  monthlySip,
  months,
  annualReturn,
  annualVol,
  paths = 10_000,
  seed = GOAL_MC_SEED,
}: {
  current: number
  target: number
  monthlySip: number
  months: number
  annualReturn: number
  annualVol: number
  paths?: number
  seed?: number
}): GoalMonteCarloResult {
  if (target <= 0) {
    return {
      paths,
      months,
      probabilityPct: 100,
      p10: current,
      p50: current,
      p90: current,
      plainWords: 'No target set yet',
    }
  }

  if (current >= target) {
    // Even if already funded today, still project percentiles if months > 0,
    // or return 100% immediately when months <= 0.
    if (months <= 0) {
      return {
        paths,
        months: 0,
        probabilityPct: 100,
        p10: current,
        p50: current,
        p90: current,
        plainWords: `10 in 10 chance — already funded (${inrShort(current)} ≥ ${inrShort(target)})`,
      }
    }
  }

  if (months <= 0) {
    const reached = current >= target
    return {
      paths,
      months: 0,
      probabilityPct: reached ? 100 : 0,
      p10: current,
      p50: current,
      p90: current,
      plainWords: reached
        ? `10 in 10 chance — already reached ${inrShort(target)}`
        : `0 in 10 chance — target date reached with ${inrShort(current)} vs ${inrShort(target)}`,
    }
  }

  const rMonthly = annualReturn / 12
  const sigmaMonthly = annualVol / Math.sqrt(12)
  const drift = Math.log(1 + rMonthly) - 0.5 * sigmaMonthly * sigmaMonthly
  const finals = new Float64Array(paths)
  const rand = mulberry32(seed)
  let hits = 0

  for (let p = 0; p < paths; p++) {
    let c = current
    if (sigmaMonthly === 0) {
      for (let m = 0; m < months; m++) {
        c = (c + monthlySip) * (1 + rMonthly)
      }
    } else {
      for (let m = 0; m < months; m++) {
        const z = nextNormal(rand)
        const factor = Math.exp(drift + sigmaMonthly * z)
        c = (c + monthlySip) * factor
      }
    }
    finals[p] = c
    if (c + 1e-6 >= target) hits++
  }

  finals.sort()
  const p10 = finals[Math.min(paths - 1, Math.floor(paths * 0.1))]
  const p50 = finals[Math.min(paths - 1, Math.floor(paths * 0.5))]
  const p90 = finals[Math.min(paths - 1, Math.floor(paths * 0.9))]
  const probabilityPct = current >= target && annualVol === 0 ? 100 : (hits / paths) * 100
  const inTen = Math.round(probabilityPct / 10)

  const plainWords =
    probabilityPct >= 99.5
      ? `10 in 10 chance of reaching ${inrShort(target)}`
      : probabilityPct <= 0
        ? `0% chance of reaching ${inrShort(target)} at this SIP`
        : probabilityPct < 1
          ? `Less than 1 in 100 chance of reaching ${inrShort(target)}`
          : probabilityPct < 5
            ? `Less than 1 in 20 chance of reaching ${inrShort(target)}`
            : `${inTen} in 10 chance of reaching ${inrShort(target)}`

  return {
    paths,
    months,
    probabilityPct,
    p10,
    p50,
    p90,
    plainWords,
  }
}

export interface RetirementMonteCarloResult {
  paths: number
  survivalPct: number
  medianShortfallAge: number | null
  p10AtRetirement: number
  p50AtRetirement: number
  p90AtRetirement: number
  p10AtEnd: number
  p50AtEnd: number
  p90AtEnd: number
}

/**
 * Sequence-of-returns Monte Carlo for Retirement: accumulation phase followed by
 * inflation-adjusted monthly withdrawals until target end age.
 */
export function runRetirementMonteCarlo({
  current,
  monthlySip,
  accumulationMonths,
  retirementMonths,
  monthlyWithdrawalAtRetirement,
  inflationRate = 0.06,
  annualReturn,
  annualVol,
  retirementAge,
  paths = 10_000,
  seed = GOAL_MC_SEED,
}: {
  current: number
  monthlySip: number
  accumulationMonths: number
  retirementMonths: number
  monthlyWithdrawalAtRetirement: number
  inflationRate?: number
  annualReturn: number
  annualVol: number
  retirementAge: number
  paths?: number
  seed?: number
}): RetirementMonteCarloResult {
  const rMonthly = annualReturn / 12
  const sigmaMonthly = annualVol / Math.sqrt(12)
  const drift = Math.log(1 + rMonthly) - 0.5 * sigmaMonthly * sigmaMonthly
  const infMonthly = inflationRate / 12

  const atRetire = new Float64Array(paths)
  const atEnd = new Float64Array(paths)
  const shortfallAges: number[] = []
  const rand = mulberry32(seed)
  // The withdrawal phase draws from a SEPARATE stream: if it shared `rand`,
  // each path's withdrawal draws would shift the next path's accumulation
  // sequence, and p50AtRetirement would drift from the Goals tab's p50 for
  // the same goal (Dec 2026 bug: ₹3.87 Cr vs ₹3.85 Cr). With its own stream,
  // the accumulation phase here consumes exactly the same draws as
  // runGoalMonteCarlo, so the medians are bit-identical.
  const randWithdraw = mulberry32((seed ^ 0x9e3779b9) >>> 0)
  let survived = 0

  for (let p = 0; p < paths; p++) {
    let c = current
    // Phase 1: accumulation
    for (let m = 0; m < accumulationMonths; m++) {
      const factor =
        sigmaMonthly === 0 ? 1 + rMonthly : Math.exp(drift + sigmaMonthly * nextNormal(rand))
      c = (c + monthlySip) * factor
    }
    atRetire[p] = c

    // Phase 2: withdrawal
    let depletedMonth = -1
    let w = monthlyWithdrawalAtRetirement
    for (let m = 0; m < retirementMonths; m++) {
      c = c - w
      if (c <= 0) {
        c = 0
        if (depletedMonth === -1) depletedMonth = m
        break
      }
      const factor =
        sigmaMonthly === 0 ? 1 + rMonthly : Math.exp(drift + sigmaMonthly * nextNormal(randWithdraw))
      c = c * factor
      w = w * (1 + infMonthly)
    }

    atEnd[p] = c
    if (depletedMonth === -1) {
      survived++
    } else {
      shortfallAges.push(retirementAge + depletedMonth / 12)
    }
  }

  atRetire.sort()
  atEnd.sort()
  shortfallAges.sort((a, b) => a - b)

  const q = (arr: Float64Array, pct: number) => arr[Math.min(paths - 1, Math.floor(paths * pct))]
  const medianShortfallAge =
    shortfallAges.length > 0
      ? Math.round(shortfallAges[Math.floor(shortfallAges.length / 2)] * 10) / 10
      : null

  return {
    paths,
    survivalPct: (survived / paths) * 100,
    medianShortfallAge,
    p10AtRetirement: q(atRetire, 0.1),
    p50AtRetirement: q(atRetire, 0.5),
    p90AtRetirement: q(atRetire, 0.9),
    p10AtEnd: q(atEnd, 0.1),
    p50AtEnd: q(atEnd, 0.5),
    p90AtEnd: q(atEnd, 0.9),
  }
}
