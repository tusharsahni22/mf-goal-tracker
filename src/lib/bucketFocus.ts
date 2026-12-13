import { freePercentForHolding } from './buckets'
import type { Bucket, Goal, Holding } from './types'

/**
 * Scoped bucket-editor deep links (fault 35).
 *
 * "Move money" / "Edit splits" (goal detail) and "Transfer to goal"
 * (holding detail / row menu) used to dump the user at the top of
 * Analysis → Buckets with no context. A BucketFocus carries the source
 * goal / holding / bucket across the tab switch so Analysis can open
 * the promised editor scoped to that source — or, when several buckets
 * match, show only those buckets with a plain banner naming the source.
 */
export interface BucketFocus {
  goalId?: string
  holdingId?: string
  bucketId?: string
  /** True when launched from a goal/holding DETAIL screen, so Back
   *  reopens that detail; false/absent from a list, so Back returns
   *  to the list the user actually came from. */
  returnToDetail?: boolean
}

export interface BucketDraft {
  id: string | null
  name: string
  goalId: string | null
  targetAmount: string
  members: Record<string, number>
}

export function draftForBucket(bucket: Bucket): BucketDraft {
  const members: Record<string, number> = {}
  for (const m of bucket.members ?? []) {
    if (m.percent > 0) members[m.holdingId] = m.percent
  }
  return {
    id: bucket.id,
    name: bucket.name,
    goalId: bucket.goalId ?? null,
    targetAmount: bucket.targetAmount != null ? String(bucket.targetAmount) : '',
    members,
  }
}

/** Buckets that belong to the focus: the named bucket, the goal's
 *  buckets, or every bucket containing the holding. */
export function bucketsForFocus(buckets: Bucket[], focus: BucketFocus): Bucket[] {
  if (focus.bucketId) return buckets.filter((b) => b.id === focus.bucketId)
  if (focus.holdingId) {
    return buckets.filter((b) =>
      (b.members ?? []).some((m) => m.holdingId === focus.holdingId && m.percent > 0),
    )
  }
  if (focus.goalId) return buckets.filter((b) => b.goalId === focus.goalId)
  return []
}

export interface ResolvedBucketFocus {
  /** Buckets in scope (the filtered list Analysis shows). */
  scopedBuckets: Bucket[]
  /** Editor draft to open straight away, or null when the user must
   *  first pick which of several scoped buckets to edit. */
  draft: BucketDraft | null
  /** Plain-language banner naming the source, e.g. "Editing splits for Marriage". */
  scopeLabel: string
}

export function resolveBucketFocus(
  focus: BucketFocus,
  buckets: Bucket[],
  goals: Goal[],
  holdings: Holding[],
): ResolvedBucketFocus {
  const goal = focus.goalId ? goals.find((g) => g.id === focus.goalId) : undefined
  const holding = focus.holdingId ? holdings.find((h) => h.id === focus.holdingId) : undefined
  const scopedBuckets = bucketsForFocus(buckets, focus)

  const scopeLabel = holding
    ? `Transfer ${holding.name} to a goal`
    : goal
      ? `Editing splits for ${goal.name}`
      : scopedBuckets[0]
        ? `Editing bucket ${scopedBuckets[0].name}`
        : 'Editing bucket splits'

  // Exactly one bucket in scope: open its editor directly.
  if (scopedBuckets.length === 1) {
    return { scopedBuckets, draft: draftForBucket(scopedBuckets[0]), scopeLabel }
  }
  // Several buckets match: never guess which one the user meant —
  // Analysis shows the filtered list and each row opens its editor.
  if (scopedBuckets.length > 1) {
    return { scopedBuckets, draft: null, scopeLabel }
  }
  // Nothing in scope yet.
  if (holding) {
    // Transfer to goal for an unassigned holding: a new bucket holding
    // the free % of this holding, goal left for the user to pick.
    const free = freePercentForHolding(buckets, holding.id)
    return {
      scopedBuckets,
      draft: {
        id: null,
        name: holding.name,
        goalId: null,
        targetAmount: '',
        members: free > 0 ? { [holding.id]: free } : {},
      },
      scopeLabel,
    }
  }
  if (goal) {
    // Move money into a goal with no buckets yet: new bucket already
    // linked to that goal.
    return {
      scopedBuckets,
      draft: { id: null, name: goal.name, goalId: goal.id, targetAmount: '', members: {} },
      scopeLabel,
    }
  }
  return { scopedBuckets, draft: null, scopeLabel }
}
