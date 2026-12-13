/**
 * URL/history state for tabs and detail screens (fault 47).
 *
 * The URL never changed and there was no popstate handling, so the PWA /
 * browser Back button exited the app instead of returning from a detail
 * screen to its list, or from a tab to the previous tab. Navigation now
 * pushes a history entry per tab/detail; Back pops one entry at a time
 * and the app renders exactly what the entry names. The first entry is
 * replaced (never pushed), so Back at the root still leaves the app the
 * way the user expects — it never traps them.
 */

export interface NavEntry {
  tab: string
  /** Open goal detail id (Goals tab), if any. */
  goalId?: string | null
  /** Open holding detail id (Holdings tab), if any. */
  holdingId?: string | null
}

export function navEntryToSearch(entry: NavEntry): string {
  const params = new URLSearchParams()
  params.set('tab', entry.tab)
  if (entry.goalId) params.set('goal', entry.goalId)
  if (entry.holdingId) params.set('holding', entry.holdingId)
  return `?${params.toString()}`
}

export function navEntryFromSearch(search: string, validTabs: string[]): NavEntry | null {
  try {
    const params = new URLSearchParams(search)
    const tab = params.get('tab')
    if (!tab || !validTabs.includes(tab)) return null
    return {
      tab,
      goalId: params.get('goal'),
      holdingId: params.get('holding'),
    }
  } catch {
    return null
  }
}

export function sameNavEntry(a: NavEntry, b: NavEntry): boolean {
  return a.tab === b.tab && (a.goalId ?? null) === (b.goalId ?? null) && (a.holdingId ?? null) === (b.holdingId ?? null)
}

/**
 * Decide what a navigation should do to browser history:
 * - 'replace' for the very first entry and for re-selecting the same
 *   place (no duplicate entries for Back to chew through),
 * - 'push' for every real move (new tab, opening a detail),
 * - 'none' when the move came FROM popstate (Back already moved).
 */
export function historyActionFor(
  current: NavEntry | null,
  next: NavEntry,
  opts: { fromPopState?: boolean; replace?: boolean } = {},
): 'push' | 'replace' | 'none' {
  if (opts.fromPopState) return 'none'
  if (!current || opts.replace) return 'replace'
  if (sameNavEntry(current, next)) return 'replace'
  return 'push'
}
