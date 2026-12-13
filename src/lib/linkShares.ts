import type { Bucket, Holding } from './types'

/**
 * Goal-link shares for one displayed holding, which may be a combined view
 * of several folios of the same scheme.
 *
 * A bucket member's `percent` is a % of that ONE folio holding, so the
 * percents of different folios must never be added together (two folios each
 * linked 100% to Marriage is 100% of the combined holding, not 200%).
 * Instead each slice is value-weighted: slice ₹ = percent × folio value,
 * and the share is slice ₹ ÷ combined value. Shares therefore always sum
 * to ≤ 100%, and a single folio's share is exactly its member percent.
 *
 * Display/filter maths only — goal values themselves come from
 * bucketValue()/allocationsFromBuckets() per original holding and are
 * not affected by anything here.
 */

export interface GoalLinkShare {
  /** Grouping key: goalId when the bucket feeds a goal, else the bucket id. */
  key: string
  goalId: string | null
  /** Bucket name, used as the label when the bucket feeds no goal. */
  bucketName: string
  /** Share of the combined holding's value, 0–100. */
  sharePct: number
}

export interface CombinedLinkShares {
  /** Per-goal shares, largest first. Empty when nothing is linked. */
  shares: GoalLinkShare[]
  /** Total linked share of the combined holding, 0–100. */
  assignedPct: number
}

export function combinedLinkShares(
  sourceHoldings: Holding[],
  buckets: Bucket[],
): CombinedLinkShares {
  if (sourceHoldings.length === 0) return { shares: [], assignedPct: 0 }

  // Weight basis: current value; fall back to invested, then equal weights,
  // so zero-value / pending-NAV holdings still produce sane shares.
  const weightOf = (h: Holding, basis: 'current' | 'invested' | 'equal'): number =>
    basis === 'current'
      ? Math.max(0, h.currentValue || 0)
      : basis === 'invested'
        ? Math.max(0, h.invested || 0)
        : 1
  const basis: 'current' | 'invested' | 'equal' =
    sourceHoldings.reduce((s, h) => s + weightOf(h, 'current'), 0) > 0
      ? 'current'
      : sourceHoldings.reduce((s, h) => s + weightOf(h, 'invested'), 0) > 0
        ? 'invested'
        : 'equal'
  const totalWeight = sourceHoldings.reduce((s, h) => s + weightOf(h, basis), 0)

  const byKey = new Map<string, GoalLinkShare>()
  for (const h of sourceHoldings) {
    const slices = buckets.flatMap((b) =>
      (Array.isArray(b.members) ? b.members : [])
        .filter((m) => m.holdingId === h.id && m.percent > 0)
        .map((m) => ({ bucket: b, percent: m.percent })),
    )
    if (slices.length === 0) continue
    // Legacy over-cap data (one folio's slices summing past 100%) is scaled
    // down proportionally so displayed shares can never exceed 100% total.
    const folioTotalPct = slices.reduce((s, x) => s + x.percent, 0)
    const scale = folioTotalPct > 100 ? 100 / folioTotalPct : 1
    const weight = weightOf(h, basis)
    for (const { bucket, percent } of slices) {
      const sharePct = ((percent * scale) / 100) * (weight / totalWeight) * 100
      const key = bucket.goalId ?? bucket.id
      const existing = byKey.get(key)
      if (existing) existing.sharePct += sharePct
      else
        byKey.set(key, {
          key,
          goalId: bucket.goalId ?? null,
          bucketName: bucket.name,
          sharePct,
        })
    }
  }

  const shares = [...byKey.values()]
    .filter((s) => s.sharePct > 0)
    .sort((a, b) => b.sharePct - a.sharePct)
  const rawAssignedPct = Math.min(
    100,
    shares.reduce((s, x) => s + x.sharePct, 0),
  )
  // Snap float dust (99.999999…) to exactly 100 so a fully linked holding
  // never shows a phantom "Unassigned 0%" remainder.
  const assignedPct = rawAssignedPct > 100 - 1e-9 ? 100 : rawAssignedPct
  return { shares, assignedPct }
}
