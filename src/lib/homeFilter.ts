/**
 * Home goal filter (fault 62 — the owner's live trap): null means
 * "All goals" and STAYS null. The old code fell back to the retirement
 * goal whenever the selection was null, so tapping × re-selected
 * Retirement instantly and the filter could never close. The filter
 * changes only on an explicit chip tap.
 */
export function resolveHomeFilter(
  selectedGoalId: string | null,
  goals: { id: string }[],
): string | null {
  return goals.some((g) => g.id === selectedGoalId) ? selectedGoalId : null
}

/** Chip tap: tapping the selected goal again clears to All goals. */
export function toggleHomeFilter(
  current: string | null,
  tappedGoalId: string | null,
): string | null {
  if (tappedGoalId == null) return null
  return current === tappedGoalId ? null : tappedGoalId
}
