import type { Allocations, Goal, GoalEvent, Holding, Tx } from './types'
import { inr, uid } from './format'
import { dayChangeForHolding } from './analysis'

/** "Parag Parikh Flexi Cap Fund — Direct Plan — Growth" → "Parag Parikh Flexi Cap Fund" */
export function shortHoldingName(name: string): string {
  return name.split(' — ')[0].trim()
}

export function fmtUnits(u: number): string {
  return u.toLocaleString('en-IN', { maximumFractionDigits: 2 })
}

/** One CAS transaction in plain words. Never invents — uses only the txn's own fields. */
export function describeTx(tx: Tx, holdingName: string): string {
  const fund = shortHoldingName(holdingName)
  const desc = (tx.description ?? '').toLowerCase()
  const unitsBit = tx.units != null && tx.units > 0 ? ` ${fmtUnits(tx.units)} units` : ''
  if (desc.includes('dividend'))
    return `Dividend of ${inr(Math.abs(tx.amount))} from ${fund}${unitsBit ? `, reinvested as${unitsBit}` : ''}`
  if (desc.includes('switch'))
    return `Switched ${inr(Math.abs(tx.amount))} ${tx.amount > 0 ? 'into' : 'out of'} ${fund}${unitsBit ? ` (${fmtUnits(tx.units ?? 0)} units)` : ''}`
  if (tx.amount < 0) return `Redeemed ${inr(Math.abs(tx.amount))} — sold${unitsBit} of ${fund}`
  if (desc.includes('sip') || desc.includes('systematic'))
    return `SIP of ${inr(tx.amount)} bought${unitsBit} of ${fund}`
  return `Invested ${inr(tx.amount)} — bought${unitsBit} of ${fund}`
}

export interface ActivityItem {
  date: string
  text: string
  holdingName: string
  amount: number
  /** Raw broker string from the transaction (or its holding) — display via brokerDisplayName. */
  broker?: string | null
}

/** All CAS transactions across holdings, newest first. */
export function recentActivity(holdings: Holding[], n = 10): ActivityItem[] {
  const all: ActivityItem[] = []
  for (const h of holdings) {
    for (const tx of h.transactions ?? []) {
      all.push({
        date: tx.date,
        text: describeTx(tx, h.name),
        holdingName: h.name,
        amount: tx.amount,
        broker: tx.broker ?? h.broker ?? null,
      })
    }
  }
  all.sort((a, b) => b.date.localeCompare(a.date))
  return all.slice(0, n)
}

export function hasCasTransactions(holdings: Holding[]): boolean {
  return holdings.some((h) => (h.transactions ?? []).length > 0)
}

/** Per-goal: today's ₹ move from NAV changes, and SIP/buy inflows in the last 30 days. */
export function goalMoves(
  goals: Goal[],
  holdings: Holding[],
  allocations: Allocations,
): { goal: Goal; dayChange: number | null; inflow30d: number }[] {
  const today = new Date()
  const thirtyDaysAgo = new Date(today.getTime() - 30 * 24 * 3600 * 1000).toISOString().slice(0, 10)
  return goals.map((goal) => {
    let dayChange = 0
    let dayKnown = false
    let inflow30d = 0
    for (const h of holdings) {
      const pct = (allocations[h.id]?.[goal.id] ?? 0) / 100
      if (pct <= 0) continue
      const dc = dayChangeForHolding(h)
      if (dc) {
        dayChange += dc.amount * pct
        dayKnown = true
      }
      for (const tx of h.transactions ?? []) {
        if (tx.amount > 0 && tx.date >= thirtyDaysAgo) inflow30d += tx.amount * pct
      }
    }
    return { goal, dayChange: dayKnown ? dayChange : null, inflow30d }
  })
}

/** Diff old vs new allocations and describe what moved between goals, in plain words. */
export function allocationMoveEvents(
  oldAlloc: Allocations,
  nextAlloc: Allocations,
  holdings: Holding[],
  goals: Goal[],
): GoalEvent[] {
  const events: GoalEvent[] = []
  const today = new Date().toISOString().slice(0, 10)
  for (const [hid, perGoal] of Object.entries(nextAlloc)) {
    const old = oldAlloc[hid] ?? {}
    const holding = holdings.find((h) => h.id === hid)
    if (!holding) continue
    for (const [gid, pctNew] of Object.entries(perGoal)) {
      const pctOld = old[gid] ?? 0
      const diff = pctNew - pctOld
      if (Math.abs(diff) < 0.5) continue
      const goal = goals.find((g) => g.id === gid)
      if (!goal) continue
      events.push({
        id: uid('ge'),
        date: today,
        text:
          diff > 0
            ? `Moved ${Math.round(diff)}% of ${shortHoldingName(holding.name)} into ${goal.name}`
            : `Moved ${Math.round(-diff)}% of ${shortHoldingName(holding.name)} out of ${goal.name}`,
      })
    }
  }
  return events
}
