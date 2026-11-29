import type { Allocations, Goal, Holding, Tx } from './types'
import { monthsUntil, sipNeeded } from './format'
import { xirr } from './xirr'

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
    for (const h of holdings) {
      const pct = allocations[h.id]?.[goal.id] ?? 0
      if (pct > 0) {
        holdingCount += 1
        invested += (h.invested * pct) / 100
        current += (h.currentValue * pct) / 100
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
  return xirr(txns, current, new Date().toISOString().slice(0, 10))
}

export function allocationTotalForHolding(
  allocations: Allocations,
  holdingId: string,
  goalIds: string[],
): number {
  return goalIds.reduce((sum, g) => sum + (allocations[holdingId]?.[g] ?? 0), 0)
}
