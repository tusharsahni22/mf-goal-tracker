import type { Allocations, Goal, Holding, Tx } from './types'
import { localDateString, monthsUntilFractional, sipNeeded } from './format'
import { completeFlowsForHolding, holdingCashflowStatus, xirr as nominalXirr } from './xirr'
import { monthsToReach } from './analysis'
import { realXirr } from './cpi'
import { extractSipsFromHoldings } from './sips'
import { effectiveMonthlySip, type SipSource } from './retirementPlanner'

/** A goal is "on track" when it is already funded, or when its effective SIP
 *  (detected running SIPs or planned, whichever is larger — fault 11)
 *  at an 11% expected return reaches the target on or before the target date. */
/**
 * THE assumed return for goal projections (fault 30). Goal detail used to
 * show three rates on one screen — SIP needed at 10%, projection/finish at
 * 11%, extra-SIP at 12% — so the same goal finished in different months
 * depending on which card you read. One labelled rate now drives SIP
 * needed, projection, finish date, extra-SIP and on-track: 11% p.a. for
 * equity goals, 6% p.a. for safe (liquid/debt) goals.
 */
export const ASSUMED_GOAL_RETURN = 0.11
export const ASSUMED_SAFE_GOAL_RETURN = 0.06

export function assumedReturnForGoal(goal: Goal): number {
  return isSafeGoal(goal) ? ASSUMED_SAFE_GOAL_RETURN : ASSUMED_GOAL_RETURN
}

export function goalOnTrack(s: GoalStats): boolean {
  if (s.gap <= 0) return true
  if (s.monthsLeft <= 0) return false
  const sip = s.effectiveSip
  if (sip <= 0) return false
  const months = monthsToReach(s.current, s.goal.targetAmount, sip, assumedReturnForGoal(s.goal))
  return Number.isFinite(months) && months <= s.monthsLeft
}

/** Goal names that must always stay in liquid/safe funds. Emergency money and
 *  a gold reserve are never equity money, whatever the glide path says. */
export function isSafeGoalName(name: string): boolean {
  // Emergency money, a gold reserve, or a goal named just "Gold" (or
  // starting "Gold …") — fault 31: "Gold" alone used to miss.
  return /\bemergency\b/i.test(name) || /^\s*gold\b/i.test(name) || /gold reserve/i.test(name)
}

/**
 * Effective safe flag (fault 31): an explicit Safe toggle ALWAYS wins over
 * the name — an "Emergency" goal the user deliberately un-safed stays
 * un-safed. The name only supplies the default when the toggle was never
 * set (safe === undefined, e.g. goals created before the toggle existed).
 */
export function isSafeGoal(goal: Goal): boolean {
  return goal.safe !== undefined ? goal.safe : isSafeGoalName(goal.name)
}

/** Migration: persist safe=true on safe-by-name goals whose toggle was never
 *  set, so the flag is explicit in saved/cloud data from now on. An explicit
 *  safe=false is the user's choice and is never overwritten. Idempotent. */
export function withSafeGoalDefaults(goals: Goal[]): Goal[] {
  const safe = goals.map((g) => (g.safe === undefined && isSafeGoalName(g.name) ? { ...g, safe: true } : g))
  return withEmergencyGoalDefault(safe)
}

/**
 * Emergency-goal flag migration (fault 45): resolution used to be "first
 * goal whose name matches /emerg/", so a renamed or duplicate goal could
 * silently become (or stop being) the emergency fund. The flag is now
 * explicit: when no goal carries it, the seed-id goal — else the first
 * emergency-named goal — gains it once, and every reader resolves by
 * flag/id from then on. An explicit flag is never moved. Idempotent.
 */
export function withEmergencyGoalDefault(goals: Goal[]): Goal[] {
  if (goals.some((g) => g.isEmergency)) {
    // At most one: keep the first flagged, clear any duplicates.
    let seen = false
    return goals.map((g) => {
      if (!g.isEmergency) return g
      if (seen) return { ...g, isEmergency: undefined }
      seen = true
      return g
    })
  }
  const target =
    goals.find((g) => g.id === 'goal-emergency') ??
    goals.find((g) => isEmergencyGoalName(g.name))
  if (!target) return goals
  return goals.map((g) => (g.id === target.id ? { ...g, isEmergency: true } : g))
}

/** True only for an emergency goal by name — never a gold/safe goal. */
export function isEmergencyGoalName(name: string): boolean {
  return /\bemergency\b/i.test(name)
}

/**
 * The emergency goal, for months-of-cover maths (fault 31): emergency cover
 * may only come from an emergency goal. The old fallback to any safe-by-name
 * goal let a Gold Reserve pose as the emergency fund. No emergency goal →
 * null, and the UI must say so instead of borrowing another goal's money.
 */
export function findEmergencyGoal(goals: Goal[]): Goal | null {
  // By flag first, then the seed id — never first name match (fault 45).
  // The name fallback only covers goals that never passed through
  // normalize (freshly created in-session before the next save).
  return (
    goals.find((g) => g.isEmergency) ??
    goals.find((g) => g.id === 'goal-emergency') ??
    goals.find((g) => isEmergencyGoalName(g.name)) ??
    null
  )
}

/** Same rule over goal stats rows (Money Saver's shape). */
export function pickEmergencyStat<T extends { goal: Goal }>(stats: T[]): T | null {
  const goal = findEmergencyGoal(stats.map((s) => s.goal))
  return goal ? (stats.find((s) => s.goal.id === goal.id) ?? null) : null
}

/** The gold-reserve goal, by seed id then safe+gold name (fault 44). */
export function findGoldGoal(goals: Goal[]): Goal | null {
  return (
    goals.find((g) => g.id === 'goal-gold') ??
    goals.find((g) => isSafeGoal(g) && /gold/i.test(g.name)) ??
    goals.find((g) => /gold/i.test(g.name)) ??
    null
  )
}

/** The retirement goal, by flag then seed id then name (fault 44). */
export function findRetirementGoal(goals: Goal[]): Goal | null {
  return (
    goals.find((g) => g.isRetirement) ??
    goals.find((g) => g.id === 'goal-retirement') ??
    goals.find((g) => /retire/i.test(g.name)) ??
    null
  )
}

const MONTH_RE = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+20(\d\d)\b/
/** "Mar '27" from a goal note like "…from Mar 2027…", else null. */
export function startsFromNote(note?: string | null): string | null {
  if (!note) return null
  const m = note.match(MONTH_RE)
  return m ? `${m[1]} '${m[2]}` : null
}

export type GoalStatusTone = 'primary' | 'rose' | 'grey' | 'mint' | 'amber'
/** Status pill for a goal row: On track / Building / Starts {Mon 'yy} / Not started. */
export function goalStatusPill(s: GoalStats): { label: string; tone: GoalStatusTone } {
  if (goalOnTrack(s)) return { label: 'On track', tone: 'primary' }
  if (s.current > 0) return { label: 'Building', tone: 'grey' }
  const starts = startsFromNote(s.goal.note)
  if (starts) return { label: `Starts ${starts}`, tone: 'rose' }
  return { label: 'Not started', tone: 'rose' }
}

export interface GoalStats {
  goal: Goal
  invested: number
  current: number
  gain: number
  gainPct: number
  progressPct: number
  gap: number
  /** Fractional months to the target date — for maths; ceil for display (fault 30). */
  monthsLeft: number
  /** Monthly SIP to close the gap by target date at an assumed 10% p.a. — illustrative. */
  sipAt10: number
  /** Monthly SIP needed at THE assumed goal return (11% equity / 6% safe, fault 30). */
  sipNeededAssumed?: number
  /** The assumed return behind sipNeededAssumed, as a decimal (0.11 = 11% p.a.). */
  assumedReturn?: number
  /** Plain gap ÷ months, no return assumed. */
  sipPlain: number
  holdingCount: number
  /**
   * Invested amount allocated to this goal whose NAV is still pending — excluded
   * from `current` (and from the gain) until a NAV arrives. Shown as a note.
   */
  pendingInvested: number
  /** Monthly SIP actually assumed for this goal everywhere: larger of the
   *  planned field and SIPs detected running into its holdings (fault 11). */
  effectiveSip: number
  /** Where effectiveSip came from, for labelling. */
  sipSource: SipSource
  /** Allocation-weighted detected running SIPs into this goal (₹/mo). */
  detectedSip: number
}

export function computeGoalStats(
  goals: Goal[],
  holdings: Holding[],
  allocations: Allocations,
): GoalStats[] {
  // Detected running SIPs per goal, extracted once (same source as the SIPs
  // list and the Retirement planner), allocation-weighted per holding.
  const detectedByGoal = new Map<string, number>()
  for (const sip of extractSipsFromHoldings(holdings)) {
    if (!sip.active || !sip.holdingId || sip.amount <= 0) continue
    for (const [goalId, pct] of Object.entries(allocations[sip.holdingId] ?? {})) {
      if (pct > 0) detectedByGoal.set(goalId, (detectedByGoal.get(goalId) ?? 0) + (sip.amount * pct) / 100)
    }
  }
  return goals.map((goal) => {
    let invested = 0
    let current = 0
    let holdingCount = 0
    let pendingInvested = 0
    for (const h of holdings) {
      const pct = allocations[h.id]?.[goal.id] ?? 0
      if (pct > 0) {
        holdingCount += 1
        invested += (h.invested * pct) / 100
        if (h.valuePending) {
          // Never count the invested-as-current placeholder as value.
          pendingInvested += (h.invested * pct) / 100
        } else {
          current += (h.currentValue * pct) / 100
        }
      }
    }
    // Gain excludes NAV-pending invested: its value is unknown, not zero —
    // a pending-only goal must not read as -100% (fault 17).
    const knownInvested = invested - pendingInvested
    const gain = current - knownInvested
    // Fractional months for maths (fault 30): whole-month rounding made a
    // goal 15 days away read "0 months" and halved SIP needed overnight at
    // the 44→46-day boundary. Display sites ceil this value.
    const monthsLeft = monthsUntilFractional(goal.targetDate)
    const gap = Math.max(0, goal.targetAmount - current)
    // SIP needed credits growth of money already saved at the same assumed
    // rate (fault 10): only the shortfall after the current corpus has
    // grown to the target date needs fresh SIPs.
    const grownCurrent = current * Math.pow(1 + 0.1 / 12, monthsLeft)
    const sipGap = Math.max(0, goal.targetAmount - grownCurrent)
    const assumedReturn = assumedReturnForGoal(goal)
    const grownAtAssumed = current * Math.pow(1 + assumedReturn / 12, monthsLeft)
    const sipGapAssumed = Math.max(0, goal.targetAmount - grownAtAssumed)
    const detectedSip = Math.round(detectedByGoal.get(goal.id) ?? 0)
    const eff = effectiveMonthlySip({
      planned: goal.monthlySip ?? 0,
      detected: detectedSip,
      override: null,
    })
    return {
      goal,
      invested,
      current,
      gain,
      gainPct: knownInvested > 0 ? (gain / knownInvested) * 100 : 0,
      progressPct: goal.targetAmount > 0 ? (current / goal.targetAmount) * 100 : 0,
      gap,
      monthsLeft,
      sipAt10: sipNeeded(sipGap, monthsLeft, 0.1),
      sipNeededAssumed: sipNeeded(sipGapAssumed, monthsLeft, assumedReturn),
      assumedReturn,
      effectiveSip: eff.amount,
      sipSource: eff.source,
      detectedSip,
      sipPlain: monthsLeft > 0 ? Math.min(gap, gap / monthsLeft) : gap,
      holdingCount,
      pendingInvested,
    }
  })
}

export interface GoalXirrDetail {
  /** Real (inflation-adjusted) XIRR as a decimal, or null when it cannot be computed honestly. */
  xirr: number | null
  /** Normal (nominal, before inflation) XIRR as a decimal. */
  nominalXirr: number | null
  /** Linked holdings whose cashflows are included. */
  included: number
  /** Linked holdings excluded for incomplete history (opening gap / no history) — label these. */
  excluded: number
  /** Names of the excluded holdings, for the scope label. */
  excludedNames: string[]
}

/**
 * Per-goal XIRR with the SAME opening-balance guard as portfolio XIRR
 * (fault 27): a linked holding whose units exceed its transaction history
 * (mid-life import) is excluded entirely — value and flows — instead of
 * treating its opening balance as pure gain. Included holdings' flows and
 * current value are scaled by the % allocated to this goal.
 */
export function goalXirrDetail(goal: Goal, holdings: Holding[], allocations: Allocations, inflationPct = 6): GoalXirrDetail {
  const txns: Tx[] = []
  let current = 0
  let included = 0
  const excludedNames: string[] = []
  for (const h of holdings) {
    const p = allocations[h.id]?.[goal.id] ?? 0
    if (p <= 0) continue
    const status = holdingCashflowStatus(h)
    // NAV-pending placeholder is not corpus (fault 17); settled ₹0 is not either.
    if (status === 'pending' || status === 'zero') continue
    const flows = completeFlowsForHolding(h)
    if (!flows) {
      excludedNames.push(h.name)
      continue
    }
    included += 1
    current += (h.currentValue * p) / 100
    for (const t of flows) {
      txns.push({
        ...t,
        amount: (t.amount * p) / 100,
        units: t.units != null ? (t.units * p) / 100 : t.units,
      })
    }
  }
  return {
    // Real (inflation-adjusted) XIRR — the same basis as fund detail and the
    // headline, which is what every label claiming "real" must mean (fault 12).
    xirr: txns.length > 0 && current > 0 ? realXirr(txns, current, localDateString(), inflationPct) : null,
    nominalXirr: txns.length > 0 && current > 0 ? nominalXirr(txns, current, localDateString()) : null,
    included,
    excluded: excludedNames.length,
    excludedNames,
  }
}

/** Per-goal XIRR (decimal) or null — see goalXirrDetail for the scope counts. */
export function goalXirr(goal: Goal, holdings: Holding[], allocations: Allocations, inflationPct = 6): number | null {
  return goalXirrDetail(goal, holdings, allocations, inflationPct).xirr
}

export function allocationTotalForHolding(
  allocations: Allocations,
  holdingId: string,
  goalIds: string[],
): number {
  return goalIds.reduce((sum, g) => sum + (allocations[holdingId]?.[g] ?? 0), 0)
}
