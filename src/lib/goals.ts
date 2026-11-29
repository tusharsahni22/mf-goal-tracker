import type { Allocations, Goal, Holding } from './types'
import { monthsUntil, sipNeeded } from './format'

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

export function allocationTotalForHolding(
  allocations: Allocations,
  holdingId: string,
  goalIds: string[],
): number {
  return goalIds.reduce((sum, g) => sum + (allocations[holdingId]?.[g] ?? 0), 0)
}
