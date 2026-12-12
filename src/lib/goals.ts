import type { Allocations, Goal, Holding, Tx } from './types'
import { localDateString, monthsUntil, sipNeeded } from './format'
import { monthsToReach } from './analysis'
import { xirr } from './xirr'

/** A goal is "on track" when it is already funded, or when its planned SIP
 *  at an 11% expected return reaches the target on or before the target date. */
export function goalOnTrack(s: GoalStats): boolean {
  if (s.gap <= 0) return true
  if (s.monthsLeft <= 0) return false
  const sip = s.goal.monthlySip ?? 0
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
}

export function computeGoalStats(
  goals: Goal[],
  holdings: Holding[],
  allocations: Allocations,
): GoalStats[] {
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
    const gain = current - invested
    const monthsLeft = monthsUntil(goal.targetDate)
    const gap = Math.max(0, goal.targetAmount - current)
    return {
      goal,
      invested,
      current,
      gain,
      gainPct: invested > 0 ? (gain / invested) * 100 : 0,
      progressPct: goal.targetAmount > 0 ? (current / goal.targetAmount) * 100 : 0,
      gap,
      monthsLeft,
      sipAt10: sipNeeded(gap, monthsLeft, 0.1),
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
  return xirr(txns, current, localDateString())
}

export function allocationTotalForHolding(
  allocations: Allocations,
  holdingId: string,
  goalIds: string[],
): number {
  return goalIds.reduce((sum, g) => sum + (allocations[holdingId]?.[g] ?? 0), 0)
}
