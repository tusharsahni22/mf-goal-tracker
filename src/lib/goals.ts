import type { Allocations, Goal, Holding, Tx } from './types'
import { localDateString, monthsUntil, sipNeeded } from './format'
import { monthsToReach } from './analysis'
import { realXirr } from './cpi'
import { extractSipsFromHoldings } from './sips'
import { effectiveMonthlySip, type SipSource } from './retirementPlanner'

/** A goal is "on track" when it is already funded, or when its effective SIP
 *  (detected running SIPs or planned, whichever is larger — fault 11)
 *  at an 11% expected return reaches the target on or before the target date. */
export function goalOnTrack(s: GoalStats): boolean {
  if (s.gap <= 0) return true
  if (s.monthsLeft <= 0) return false
  const sip = s.effectiveSip
  if (sip <= 0) return false
  const months = monthsToReach(s.current, s.goal.targetAmount, sip, 0.11)
  return Number.isFinite(months) && months <= s.monthsLeft
}

/** Goal names that must always stay in liquid/safe funds. Emergency money and
 *  a gold reserve are never equity money, whatever the glide path says. */
export function isSafeGoalName(name: string): boolean {
  return /\bemergency\b/i.test(name) || /gold reserve/i.test(name)
}

/** Effective safe flag: explicit toggle, or a safe-by-name goal whose flag was
 *  never set (new goals defaulted to not-safe, so an "Emergency fund" created
 *  in the UI was told to move money into equity — Dec 2026 bug). */
export function isSafeGoal(goal: Goal): boolean {
  return goal.safe === true || isSafeGoalName(goal.name)
}

/** Migration: persist safe=true on safe-by-name goals so the flag is explicit
 *  in saved/cloud data from now on. Idempotent. */
export function withSafeGoalDefaults(goals: Goal[]): Goal[] {
  return goals.map((g) => (g.safe !== true && isSafeGoalName(g.name) ? { ...g, safe: true } : g))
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
  monthsLeft: number
  /** Monthly SIP to close the gap by target date at an assumed 10% p.a. — illustrative. */
  sipAt10: number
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
    const monthsLeft = monthsUntil(goal.targetDate)
    const gap = Math.max(0, goal.targetAmount - current)
    // SIP needed credits growth of money already saved at the same assumed
    // 10% p.a. (fault 10): only the shortfall after the current corpus has
    // grown to the target date needs fresh SIPs.
    const grownCurrent = current * Math.pow(1 + 0.1 / 12, monthsLeft)
    const sipGap = Math.max(0, goal.targetAmount - grownCurrent)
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
      effectiveSip: eff.amount,
      sipSource: eff.source,
      detectedSip,
      sipPlain: monthsLeft > 0 ? gap / monthsLeft : gap,
      holdingCount,
      pendingInvested,
    }
  })
}

/**
 * Per-goal XIRR: every holding's CAS transactions scaled by the % allocated to
 * this goal, with the goal's current value as the final flow. Allocation-weighted,
 * so it is an approximation — and null (needs CAS) when no transactions exist.
 */
export function goalXirr(goal: Goal, holdings: Holding[], allocations: Allocations): number | null {
  const txns: Tx[] = []
  let current = 0
  for (const h of holdings) {
    const p = allocations[h.id]?.[goal.id] ?? 0
    if (p <= 0) continue
    // NAV-pending placeholder is not corpus (fault 17) — exclude the holding
    // entirely so its transactions never inflate/deflate the goal XIRR.
    if (h.valuePending) continue
    current += (h.currentValue * p) / 100
    for (const t of h.transactions ?? []) {
      txns.push({
        ...t,
        amount: (t.amount * p) / 100,
        units: t.units != null ? (t.units * p) / 100 : t.units,
      })
    }
  }
  if (txns.length === 0) return null
  // Real (inflation-adjusted) XIRR — the same basis as fund detail and the
  // headline, which is what every label claiming "real" must mean (fault 12).
  return realXirr(txns, current, localDateString())
}

export function allocationTotalForHolding(
  allocations: Allocations,
  holdingId: string,
  goalIds: string[],
): number {
  return goalIds.reduce((sum, g) => sum + (allocations[holdingId]?.[g] ?? 0), 0)
}
