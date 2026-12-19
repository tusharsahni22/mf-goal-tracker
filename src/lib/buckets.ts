import type { Allocations, Bucket, BucketMember, Goal, Holding, Tx } from './types'
import { localDateString, uid } from './format'
import { dayChangeForHolding } from './analysis'
import { completeFlowsForHolding, holdingCashflowStatus, xirr } from './xirr'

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
  /** Live XIRR from the % slices' CAS transactions (null when no complete history exists). */
  live: number | null
  /** Slices included in `live` / excluded for incomplete history (fault 27) — label the scope. */
  liveIncluded: number
  liveExcluded: number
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
  // XIRR corpus is only the included slices' current value — an excluded
  // slice's value must not be counted against other slices' flows.
  let xirrCurrent = 0
  let liveIncluded = 0
  let liveExcluded = 0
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
    // Same completeness guard as portfolio/goal XIRR (fault 27): a slice
    // whose holding has an opening-balance gap or no purchase history is
    // excluded entirely — its value is not pure gain. NAV-pending slices
    // stay out too (fault 17).
    const status = holdingCashflowStatus(h)
    if (status === 'pending' || status === 'zero') continue
    const flows = completeFlowsForHolding(h)
    if (!flows) {
      liveExcluded += 1
      continue
    }
    liveIncluded += 1
    xirrCurrent += h.currentValue * p
    // XIRR is allocation-weighted: each transaction is scaled by the slice %.
    for (const t of flows) {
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
    live: txns.length > 0 && xirrCurrent > 0 ? xirr(txns, xirrCurrent, localDateString()) : null,
    liveIncluded,
    liveExcluded,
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
 * Remap bucket members through a holdings combine (old id → merged id),
 * VALUE-WEIGHTED like linkShares (fault 28). A member percent is a % of ONE
 * folio, so percents of different folios must never be added: folio A
 * (₹1,00,000) 100% in Goal 1's bucket + folio B (₹1,00,000) 100% in Goal 2's
 * bucket is 50% of the combined ₹2,00,000 in each goal — not 100% in both.
 * Slice ₹ = percent × folio value; new percent = slice ₹ ÷ combined value.
 * Weight basis: current value, then invested, then equal weights (same
 * fallback as combinedLinkShares). Pass the pre-combine holdings for true
 * weights; without them equal weights are assumed — still never a sum.
 */
export function remapBucketHoldingIds(
  buckets: Bucket[],
  idMap: Record<string, string>,
  holdings: Holding[] = [],
): Bucket[] {
  const byId = new Map(holdings.map((h) => [h.id, h]))
  // Combined weight per merged id, over every source folio mapping to it.
  const weightOf = (h: Holding | undefined, basis: 'current' | 'invested' | 'equal'): number =>
    !h || basis === 'equal'
      ? 1
      : basis === 'current'
        ? Math.max(0, h.currentValue || 0)
        : Math.max(0, h.invested || 0)
  const sourcesByMerged = new Map<string, string[]>()
  for (const [oldId, mergedId] of Object.entries(idMap)) {
    const list = sourcesByMerged.get(mergedId) ?? []
    list.push(oldId)
    sourcesByMerged.set(mergedId, list)
  }
  const combinedWeight = (mergedId: string): { total: number; weight: (oldId: string) => number } => {
    const sources = sourcesByMerged.get(mergedId) ?? [mergedId]
    const basis: 'current' | 'invested' | 'equal' =
      sources.reduce((sum, id) => sum + weightOf(byId.get(id), 'current'), 0) > 0 &&
      sources.every((id) => byId.has(id))
        ? 'current'
        : sources.reduce((sum, id) => sum + weightOf(byId.get(id), 'invested'), 0) > 0 &&
            sources.every((id) => byId.has(id))
          ? 'invested'
          : 'equal'
    const total = sources.reduce((sum, id) => sum + weightOf(byId.get(id), basis), 0)
    return { total, weight: (oldId) => weightOf(byId.get(oldId), basis) }
  }
  return buckets.map((b) => {
    const sliceRupees = new Map<string, number>()
    for (const m of Array.isArray(b.members) ? b.members : []) {
      const nextId = idMap[m.holdingId] ?? m.holdingId
      // The merged holding keeps the primary folio's id, so identity alone
      // does not mean unmerged — only a group of one is truly unmerged.
      if ((sourcesByMerged.get(nextId)?.length ?? 0) <= 1) {
        // Unmerged holding: its percent is already a % of itself.
        sliceRupees.set(nextId, (sliceRupees.get(nextId) ?? 0) + m.percent)
        continue
      }
      const { total, weight } = combinedWeight(nextId)
      const sharePct = total > 0 ? (m.percent * weight(m.holdingId)) / total : 0
      sliceRupees.set(nextId, (sliceRupees.get(nextId) ?? 0) + sharePct)
    }
    return {
      ...b,
      members: [...sliceRupees.entries()].map(([holdingId, percent]) => ({
        holdingId,
        percent: Math.min(100, Math.round(percent * 10) / 10),
      })),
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

/**
 * Point one holding at a goal (or unlink it) at 100% — the EPF import
 * Goal-link choice. A bucket whose ONLY member is this holding is reused
 * (its goalId is updated, bucket kept). If the holding sits in a shared
 * bucket, only this holding moves into a dedicated bucket so the other
 * funds in that bucket never change goals as a side effect. Splits across
 * several buckets collapse to the single chosen routing (100% total).
 * goalId null unlinks: the bucket is kept with goalId null.
 */
export function linkHoldingToGoal(
  buckets: Bucket[],
  holdingId: string,
  goalId: string | null,
  bucketName = 'EPF',
): Bucket[] {
  const membersOf = (b: Bucket) => (Array.isArray(b.members) ? b.members : [])
  const containing = buckets.filter((b) => membersOf(b).some((m) => m.holdingId === holdingId))
  const sole = containing.find((b) => membersOf(b).every((m) => m.holdingId === holdingId))
  if (sole) {
    return buckets
      .map((b) => {
        if (b.id === sole.id) {
          return { ...b, goalId, members: [{ holdingId, percent: 100 }] }
        }
        // Collapse any split slices elsewhere so the total stays 100%.
        if (membersOf(b).some((m) => m.holdingId === holdingId)) {
          return { ...b, members: membersOf(b).filter((m) => m.holdingId !== holdingId) }
        }
        return b
      })
      .filter((b) => b.id === sole.id || membersOf(b).length > 0 || !containing.some((c) => c.id === b.id))
  }
  // No bucket, or only shared buckets: strip this holding from shared
  // buckets (others untouched) and give it a dedicated bucket. With no
  // goal chosen and nothing containing it, there is nothing to unlink.
  if (!goalId && containing.length === 0) return buckets
  const stripped = buckets.map((b) =>
    membersOf(b).some((m) => m.holdingId === holdingId)
      ? { ...b, members: membersOf(b).filter((m) => m.holdingId !== holdingId) }
      : b,
  )
  return [
    ...stripped,
    {
      id: uid('bucket'),
      name: bucketName,
      goalId,
      members: [{ holdingId, percent: 100 }],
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
