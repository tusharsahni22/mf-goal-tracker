import type { Allocations, Bucket, BucketMember, Goal, Holding, Tx } from './types'
import { localDateString, uid } from './format'
import { dayChangeForHolding } from './analysis'
import { xirr } from './xirr'

/**
 * Buckets — the single routing layer between holdings and goals.
 *
 * A bucket is a named group of fund slices: each member is a % of one holding.
 * The same fund CAN be in several buckets, but only as a split — its %s
 * across ALL allocation buckets must sum to ≤ 100%. The % IS the ratio.
 * Whatever is left over is "Unassigned" and always visible, so money never
 * silently disappears. Auto buckets (Equity / Debt / Gold) are computed
 * read-only VIEWS, not allocation buckets — they never count toward the cap
 * and must never be summed with each other.
 *
 * One bucket feeds exactly ONE goal (goalId, optional); a goal can have many
 * buckets. Goal values are DERIVED from buckets: allocations are computed
 * from buckets (allocationsFromBuckets) and buckets are the only write path,
 * so the two systems can never disagree again.
 */

// ---------------------------------------------------------------------------
// Value maths (all % weighted)
// ---------------------------------------------------------------------------

export interface BucketValue {
  invested: number
  /** Current value from the % slices whose NAV is known. */
  current: number
  gainPct: number
  day: number
  dayKnown: boolean
  /** Live XIRR from the % slices' CAS transactions (null when no transactions exist). */
  live: number | null
  /** Invested amount inside this bucket whose NAV is still pending. */
  pendingInvested: number
  /** Holdings with a slice > 0 in this bucket. */
  count: number
}

export function bucketValue(bucket: Bucket, holdings: Holding[]): BucketValue {
  let invested = 0
  let current = 0
  let day = 0
  let dayKnown = false
  let pendingInvested = 0
  let count = 0
  const txns: Tx[] = []
  for (const m of Array.isArray(bucket.members) ? bucket.members : []) {
    if (m.percent <= 0) continue
    const h = holdings.find((x) => x.id === m.holdingId)
    if (!h) continue
    count += 1
    const p = m.percent / 100
    invested += h.invested * p
    if (h.valuePending) {
      pendingInvested += h.invested * p
    } else {
      current += h.currentValue * p
    }
    const dc = dayChangeForHolding(h)
    if (dc) {
      day += dc.amount * p
      dayKnown = true
    }
    // NAV-pending transactions stay out of XIRR: their current value is
    // unknown, so including the flows would fake a loss (fault 17).
    if (h.valuePending) continue
    // XIRR is allocation-weighted: each transaction is scaled by the slice %.
    for (const t of h.transactions ?? []) {
      txns.push({
        ...t,
        amount: (t.amount * m.percent) / 100,
        units: t.units != null ? (t.units * m.percent) / 100 : t.units,
      })
    }
  }
  return {
    invested,
    current,
    gainPct:
      invested - pendingInvested > 0
        ? ((current - (invested - pendingInvested)) / (invested - pendingInvested)) * 100
        : 0,
    day,
    dayKnown,
    live: txns.length > 0 ? xirr(txns, current, localDateString()) : null,
    pendingInvested,
    count,
  }
}

/** Value of the holdings' slices that sit in NO bucket (the remainder). */
export function unassignedValue(
  holdings: Holding[],
  buckets: Bucket[],
): { invested: number; current: number; pendingInvested: number } {
  const totals = bucketPercentTotals(buckets)
  let invested = 0
  let current = 0
  let pendingInvested = 0
  for (const h of holdings) {
    const assigned = Math.min(100, totals[h.id] ?? 0)
    const p = (100 - assigned) / 100
    if (p <= 0) continue
    invested += h.invested * p
    if (h.valuePending) pendingInvested += h.invested * p
    else current += h.currentValue * p
  }
  return { invested, current, pendingInvested }
}

// ---------------------------------------------------------------------------
// The % cap: one fund's slices across all buckets must sum to ≤ 100
// ---------------------------------------------------------------------------

/** Total bucket % per holding id, across all allocation buckets. */
export function bucketPercentTotals(buckets: Bucket[], excludeBucketId?: string): Record<string, number> {
  const totals: Record<string, number> = {}
  for (const b of buckets) {
    if (b.id === excludeBucketId) continue
    for (const m of Array.isArray(b.members) ? b.members : []) {
      if (m.percent <= 0) continue
      totals[m.holdingId] = (totals[m.holdingId] ?? 0) + m.percent
    }
  }
  return totals
}

/** % of a holding still free (not in any bucket except `exceptBucketId`). */
export function freePercentForHolding(
  buckets: Bucket[],
  holdingId: string,
  exceptBucketId?: string,
): number {
  let used = 0
  for (const b of buckets) {
    if (b.id === exceptBucketId) continue
    for (const m of Array.isArray(b.members) ? b.members : []) {
      if (m.holdingId === holdingId) used += m.percent
    }
  }
  return Math.max(0, 100 - used)
}

export interface OverCapHolding {
  holdingId: string
  total: number
}

/** Holdings whose bucket %s add up to more than 100 (legacy data only — the editor blocks this). */
export function overCapHoldings(buckets: Bucket[]): OverCapHolding[] {
  return Object.entries(bucketPercentTotals(buckets))
    .filter(([, t]) => t > 100)
    .map(([holdingId, total]) => ({ holdingId, total }))
}

// ---------------------------------------------------------------------------
// Buckets <-> allocations: one write path
// ---------------------------------------------------------------------------

/**
 * Derive goal allocations from buckets — the single source of truth for goal
 * values. A holding's % for a goal is the sum of its slices in buckets that
 * feed that goal. Buckets with no (or a deleted) goal contribute nothing, so
 * their slices stay Unassigned.
 */
export function allocationsFromBuckets(
  buckets: Bucket[],
  holdings: Holding[],
  goals: Goal[],
): Allocations {
  const alloc: Allocations = {}
  const goalIds = new Set(goals.map((g) => g.id))
  for (const h of holdings) {
    const row: Record<string, number> = {}
    for (const b of buckets) {
      if (!b.goalId || !goalIds.has(b.goalId)) continue
      const members = Array.isArray(b.members) ? b.members : []
      const m = members.find((x) => x.holdingId === h.id)
      if (m && m.percent > 0) {
        row[b.goalId] = Math.min(100, (row[b.goalId] ?? 0) + m.percent)
      }
    }
    alloc[h.id] = row
  }
  return alloc
}

/** One bucket per goal that has allocated holdings — used for migration and demo/seed data. */
export function bucketsFromAllocations(
  allocations: Allocations,
  holdings: Holding[],
  goals: Goal[],
): Bucket[] {
  const out: Bucket[] = []
  for (const g of goals) {
    const members: BucketMember[] = holdings
      .filter((h) => (allocations[h.id]?.[g.id] ?? 0) > 0)
      .map((h) => ({ holdingId: h.id, percent: allocations[h.id][g.id] }))
    if (members.length > 0) {
      out.push({
        id: uid('bucket'),
        name: `${g.name} funds`,
        goalId: g.id,
        targetAmount: g.targetAmount,
        members,
      })
    }
  }
  return out
}

/**
 * Remap bucket members through a holdings combine (old id → merged id).
 * When two folios of one fund merge, their slices in the same bucket add up
 * (capped at 100%). If the merged slices ever exceed 100% (the two folios
 * were split differently across goals), the over-cap flag in the UI asks the
 * user to fix the split by hand — never silently reassigned.
 */
export function remapBucketHoldingIds(
  buckets: Bucket[],
  idMap: Record<string, string>,
): Bucket[] {
  return buckets.map((b) => {
    const merged = new Map<string, number>()
    for (const m of Array.isArray(b.members) ? b.members : []) {
      const nextId = idMap[m.holdingId] ?? m.holdingId
      merged.set(nextId, Math.min(100, (merged.get(nextId) ?? 0) + m.percent))
    }
    return {
      ...b,
      members: [...merged.entries()].map(([holdingId, percent]) => ({ holdingId, percent })),
    }
  })
}

/**
 * Route one holding into a goal's bucket at `percent`: adds it to the goal's
 * first bucket, or creates "<Goal> funds" when the goal has no bucket yet.
 * Used by the add-holding and CAS-import flows so they write buckets, never
 * allocations directly.
 */
export function addHoldingToGoalBucket(
  buckets: Bucket[],
  holdingId: string,
  goalId: string,
  percent: number,
  goals: Goal[],
): Bucket[] {
  const goal = goals.find((g) => g.id === goalId)
  if (!goal || percent <= 0) return buckets
  const idx = buckets.findIndex((b) => b.goalId === goalId)
  if (idx >= 0) {
    const b = buckets[idx]
    const existing = Array.isArray(b.members) ? b.members : []
    const members = existing.some((m) => m.holdingId === holdingId)
      ? existing.map((m) => (m.holdingId === holdingId ? { ...m, percent } : m))
      : [...existing, { holdingId, percent }]
    return buckets.map((x, i) => (i === idx ? { ...x, members } : x))
  }
  return [
    ...buckets,
    {
      id: uid('bucket'),
      name: `${goal.name} funds`,
      goalId: goal.id,
      targetAmount: goal.targetAmount,
      members: [{ holdingId, percent }],
    },
  ]
}

// ---------------------------------------------------------------------------
// Migration — never silently reassign, never lose data
// ---------------------------------------------------------------------------

/** Old shape (pre-Dec 2026): whole-fund membership, no %, no goal. */
export interface LegacyBucket {
  id: string
  name: string
  holdingIds: string[]
}

/** Old-shape buckets become 100% members each; over-cap funds are flagged in the UI, not reassigned. */
export function migrateBucketShapes(raw: unknown[]): Bucket[] {
  const out: Bucket[] = []
  for (const b of raw) {
    if (b == null || typeof b !== 'object') continue
    const rec = b as Partial<Bucket> & Partial<LegacyBucket>
    if (!rec.id || !rec.name) continue
    if (Array.isArray(rec.members)) {
      out.push({
        id: rec.id,
        name: rec.name,
        goalId: rec.goalId ?? null,
        targetAmount: rec.targetAmount,
        members: rec.members
          .filter((m) => m && typeof m.holdingId === 'string')
          .map((m) => ({ holdingId: m.holdingId, percent: Math.max(0, Math.min(100, m.percent || 0)) })),
      })
    } else if (Array.isArray(rec.holdingIds)) {
      out.push({
        id: rec.id,
        name: rec.name,
        goalId: null,
        members: rec.holdingIds.map((holdingId) => ({ holdingId, percent: 100 })),
      })
    }
  }
  return out
}
