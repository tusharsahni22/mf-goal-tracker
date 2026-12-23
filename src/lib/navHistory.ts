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
  /** Bottom tab this child screen belongs to; unset on root entries. */
  parent?: string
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

/**
 * Owner navigation rule (14 Dec 2026): "Home button should drop history
 * when return back to any screen parent but if in child screen of that
 * then remember the history."
 *
 * - Tapping a bottom-nav tab button lands on that tab's parent/root
 *   screen and drops child history: detail screens (goal/holding) and
 *   sub-screens reached from a tab (buy list, holdings under More, …)
 *   are removed from the stack, so Back afterwards walks only root
 *   tabs and never resurrects a dropped child screen.
 * - While inside a child screen, Back remembers history step by step:
 *   child -> its parent list -> previous root tab.
 * - Root Back still exits as before: the first entry is replaced, and
 *   a stack reduced to one root has nothing to pop.
 *
 * A root entry is a bottom tab with no open detail, reached as a tab
 * root (parent unset or itself). Everything else is a child entry.
 * `parent` records the bottom tab a child screen belongs to.
 */
export function isRootNavEntry(entry: NavEntry, bottomTabs: string[]): boolean {
  return (
    bottomTabs.includes(entry.tab) &&
    !entry.goalId &&
    !entry.holdingId &&
    (entry.parent == null || entry.parent === entry.tab)
  )
}

export interface TapTabResult {
  stack: NavEntry[]
  index: number
  /**
   * How the root entry reaches browser history: 'push' only for a plain
   * root-to-root tab switch to a tab not already in the root chain;
   * 'replace' when the current (child or same-tab) entry becomes the
   * root, so the dropped child entry cannot be Back-ed into.
   */
  action: 'push' | 'replace'
}

export function tapTabRoot(
  stack: NavEntry[],
  index: number,
  tab: string,
  bottomTabs: string[],
): TapTabResult {
  const current = index >= 0 ? stack[index] : undefined
  const roots = stack.slice(0, index + 1).filter((e) => isRootNavEntry(e, bottomTabs))
  let last = -1
  roots.forEach((e, i) => {
    if (e.tab === tab) last = i
  })
  // Already visited this root: truncate the root chain back to it
  // (dropping every child and any roots visited after it). Otherwise
  // append it after the surviving roots.
  const next = last >= 0 ? [...roots.slice(0, last), { tab }] : [...roots, { tab }]
  const action: TapTabResult['action'] =
    current && isRootNavEntry(current, bottomTabs) && current.tab !== tab && last < 0
      ? 'push'
      : 'replace'
  return { stack: next, index: next.length - 1, action }
}

/**
 * What App should do when HoldingsTab mirrors its open detail (23 Dec
 * 2026 first-tap bug): tapping a fund in the Latest NAV change sheet
 * navigates to { tab: 'holdings', holdingId } BEFORE HoldingsTab has
 * ever mounted (keep-alive tabs mount on first visit). On that first
 * mount the mirror effect fires with its initial null detail, which
 * used to read as "detail closed" and history.back() straight to
 * Home; the second tap worked because the tab was already mounted.
 * A null report is a genuine close only when a detail was previously
 * mirrored open — a null arriving while nothing is mirrored open is
 * the mount report and must not move history.
 */
export function holdingDetailMirrorAction(
  current: NavEntry,
  mirroredOpenId: string | null,
  nextId: string | null,
): 'navigate' | 'back' | 'none' {
  if (current.tab !== 'holdings') return 'none'
  if (nextId && current.holdingId !== nextId) return 'navigate'
  if (!nextId && current.holdingId && mirroredOpenId) return 'back'
  return 'none'
}

/** Where Back lands from the current entry; null at the root (exit). */
export function backNavEntry(stack: NavEntry[], index: number): NavEntry | null {
  return index > 0 ? stack[index - 1] : null
}
