import { classifyHolding } from './analysis'
import { metalCurrentValue } from './assets'
import {
  addHoldingToGoalBucket,
  allocationsFromBuckets,
  bucketPercentTotals,
} from './buckets'
import type { Allocations, AppState, Bucket, Goal, Holding } from './types'
import { findEmergencyGoal, findGoldGoal, findRetirementGoal } from './goals'

/**
 * Data-safety primitives for sync, CAS replace, NAV refresh and deletes.
 *
 * These helpers are deliberately pure: App.tsx owns effects and prompts, while
 * the decisions that can destroy or preserve a portfolio are unit-tested here.
 */

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key]
      if (v !== undefined) out[key] = canonical(v)
    }
    return out
  }
  return value
}

function fingerprintHolding(h: Holding): Record<string, unknown> {
  const {
    nav: _nav,
    navDate: _navDate,
    prevNav: _prevNav,
    prevNavDate: _prevNavDate,
    metalPricePerGram: _metalPricePerGram,
    // Auto-derived during NAV refresh, never a user edit: scheme-code
    // resolution and the pending-value flag flip on fetch.
    schemeCode: _schemeCode,
    valuePending: _valuePending,
    ...rest
  } = h
  // For an MF with units, currentValue is derived from units × NAV. A routine
  // NAV refresh must not look like a divergent portfolio edit. For every
  // other asset the entered current value is real user data and stays in.
  if (
    ((h.assetType ?? 'mf') === 'mf' && h.units != null) ||
    ((h.assetType === 'gold' || h.assetType === 'silver') && (h.metalGrams ?? 0) > 0)
  ) {
    const { currentValue: _currentValue, ...withoutDerivedValue } = rest
    return withoutDerivedValue
  }
  return rest
}

/** Stable fingerprint of the user data that sync must never silently replace. */
export function stateFingerprint(state: AppState): string {
  return JSON.stringify(
    canonical({
      holdings: (state.holdings ?? []).map(fingerprintHolding),
      goals: state.goals ?? [],
      allocations: state.allocations ?? {},
      buckets: state.buckets ?? [],
      bucketsInitialized: state.bucketsInitialized === true,
      expenses: state.expenses ?? [],
      goalEvents: state.goalEvents ?? [],
      nominees: state.nominees ?? {},
      dateOfBirth: state.dateOfBirth,
      interestRates: state.interestRates,
      fdTdsPref: state.fdTdsPref,
      planner: state.planner ?? {},
      windfallSplits: state.windfallSplits,
      excludedSipIds: state.excludedSipIds,
      investLinks: state.investLinks,
      preferredBroker: state.preferredBroker,
      buyListDone: state.buyListDone,
      policies: state.policies ?? [],
      cashOutDone: state.cashOutDone,
    }),
  )
}

export function hasMeaningfulState(state: AppState | null | undefined): boolean {
  if (!state) return false
  return (
    (state.holdings?.length ?? 0) > 0 ||
    (state.goals?.length ?? 0) > 0 ||
    (state.buckets?.length ?? 0) > 0 ||
    (state.expenses?.length ?? 0) > 0 ||
    Object.keys(state.nominees ?? {}).length > 0
  )
}

export function canPushCloud(input: {
  signedIn: boolean
  cloudReady: boolean
  demoMode: boolean
  conflict: boolean
}): boolean {
  return input.signedIn && input.cloudReady && !input.demoMode && !input.conflict
}

export type SignInSyncDecision = 'use-cloud' | 'push-local' | 'prompt' | 'in-sync'

export function decideSignInSync(input: {
  local: AppState
  cloudExists: boolean
  cloud: AppState | null
  /** Fingerprint at last successful sync on this device, if known. */
  lastSyncedFingerprint?: string | null
}): SignInSyncDecision {
  if (!input.cloudExists || !input.cloud) {
    return hasMeaningfulState(input.local) ? 'push-local' : 'in-sync'
  }
  const localFp = stateFingerprint(input.local)
  const cloudFp = stateFingerprint(input.cloud)
  if (localFp === cloudFp) return 'in-sync'
  if (!hasMeaningfulState(input.local)) return 'use-cloud'
  // One side unchanged since last sync → the other side simply wins,
  // silently. The sheet is only for genuine both-sides user edits.
  if (input.lastSyncedFingerprint && cloudFp === input.lastSyncedFingerprint) return 'push-local'
  if (input.lastSyncedFingerprint && localFp === input.lastSyncedFingerprint) return 'use-cloud'
  return 'prompt'
}

export type ForegroundSyncDecision = 'apply-cloud' | 'push-local' | 'prompt' | 'in-sync'

export function decideForegroundSync(input: {
  local: AppState
  cloud: AppState
  dirty: boolean
  lastSyncedFingerprint: string | null
  lastCloudUpdatedAt: string | null
  cloudUpdatedAt: string | null
}): ForegroundSyncDecision {
  const localFp = stateFingerprint(input.local)
  const cloudFp = stateFingerprint(input.cloud)
  if (localFp === cloudFp) return 'in-sync'
  if (!input.dirty) return 'apply-cloud'
  if (input.lastSyncedFingerprint && cloudFp === input.lastSyncedFingerprint) return 'push-local'
  if (
    input.lastCloudUpdatedAt &&
    input.cloudUpdatedAt &&
    input.cloudUpdatedAt === input.lastCloudUpdatedAt
  ) {
    return 'push-local'
  }
  return 'prompt'
}

/** Clone a goal for editing; cancelling must be a pure no-op on the list. */
export function cloneGoalDraft(goal: Goal): Goal {
  return { ...goal }
}

export function cancelGoalEdit(goals: Goal[]): Goal[] {
  return goals
}

// ---------------------------------------------------------------------------
// CAS replace: replace CAS mutual funds only, preserve everything else
// ---------------------------------------------------------------------------

export interface CasReplaceResult {
  holdings: Holding[]
  buckets: Bucket[]
  allocations: Allocations
  preservedCount: number
  matchedCount: number
  routedNewCount: number
  unroutedNames: string[]
  removedCasCount: number
}

const normFolio = (f?: string | null) =>
  (f ?? '').replace(/\s+/g, '').replace(/\/0+$/, '').toLowerCase()
const normName = (n: string) =>
  n.toLowerCase().replace(/\s*\(non\s*demat\)\s*/gi, '').replace(/[^a-z0-9]/g, '')
const normIsin = (i?: string | null) => (i ?? '').trim().toLowerCase()

function casMatchScore(existing: Holding, incoming: Holding): number {
  const sameFolio = Boolean(normFolio(existing.folio) && normFolio(existing.folio) === normFolio(incoming.folio))
  const sameIsin = Boolean(normIsin(existing.isin) && normIsin(existing.isin) === normIsin(incoming.isin))
  const sameScheme =
    existing.schemeCode != null && incoming.schemeCode != null && existing.schemeCode === incoming.schemeCode
  const sameName = normName(existing.name) === normName(incoming.name)
  if (sameFolio && (sameIsin || sameScheme || sameName)) return 100
  if (!existing.folio && !incoming.folio && sameIsin && sameName) return 80
  if (!existing.folio && !incoming.folio && sameScheme && sameName) return 70
  return 0
}

/**
 * Which goal a newly imported CAS fund links to (fault 44): resolved by
 * flag / seed id first, name only as a last resort — a renamed or
 * recreated goal (new id, no seed id) still receives its funds via the
 * isRetirement / isEmergency flags, instead of silently landing
 * Unassigned because routing keyed on literal seed ids.
 */
export function routeGoalForCasHolding(holding: Holding, goals: Goal[]): Goal | null {
  const cls = classifyHolding(holding)
  if (cls === 'equity') return findRetirementGoal(goals)
  if (cls === 'debt') return findEmergencyGoal(goals)
  return findGoldGoal(goals)
}

export interface CasMergeRouting {
  buckets: Bucket[]
  routedNames: string[]
  /** New funds no goal could take — the result notice must name them. */
  unroutedNames: string[]
}

/**
 * Route the NEW holdings from a CAS merge (fault 44). Existing holdings
 * keep their slices untouched; each new fund links 100% to its routed
 * goal, or is reported unrouted so the notice can say so plainly instead
 * of the fund silently sitting Unassigned.
 */
export function routeCasMerge(input: {
  before: Holding[]
  after: Holding[]
  buckets: Bucket[]
  goals: Goal[]
}): CasMergeRouting {
  const beforeIds = new Set(input.before.map((h) => h.id))
  let buckets = input.buckets
  const routedNames: string[] = []
  const unroutedNames: string[] = []
  for (const h of input.after) {
    if (beforeIds.has(h.id)) continue
    const goal = routeGoalForCasHolding(h, input.goals)
    const used = bucketPercentTotals(buckets)[h.id] ?? 0
    const free = Math.max(0, 100 - used)
    if (!goal || free <= 0) {
      unroutedNames.push(h.name)
      continue
    }
    buckets = addHoldingToGoalBucket(buckets, h.id, goal.id, Math.min(100, free), input.goals)
    routedNames.push(h.name)
  }
  return { buckets, routedNames, unroutedNames }
}

/** Excluded-SIP ids that still point at a live holding (fault 48). */
export function pruneExcludedSipIds(
  excludedSipIds: string[] | undefined,
  holdings: Holding[],
): string[] {
  const ids = new Set(holdings.map((h) => h.id))
  return (excludedSipIds ?? []).filter((id) => ids.has(id))
}

export function replaceCasHoldings(input: {
  holdings: Holding[]
  buckets: Bucket[]
  goals: Goal[]
  incoming: Holding[]
}): CasReplaceResult {
  const { holdings, buckets, goals, incoming } = input
  const isPreserved = (h: Holding) => (h.assetType ?? 'mf') !== 'mf' || h.source === 'manual'
  const replaceable = holdings.filter((h) => !isPreserved(h))
  const preserved = holdings.filter(isPreserved)

  const candidates: { existing: Holding; incoming: Holding; score: number }[] = []
  for (const existing of replaceable) {
    for (const inc of incoming) {
      const score = casMatchScore(existing, inc)
      if (score > 0) candidates.push({ existing, incoming: inc, score })
    }
  }
  candidates.sort((a, b) => b.score - a.score)
  const matchedExisting = new Map<string, Holding>()
  const matchedIncoming = new Set<string>()
  for (const c of candidates) {
    if (matchedExisting.has(c.existing.id) || matchedIncoming.has(c.incoming.id)) continue
    matchedExisting.set(c.existing.id, c.incoming)
    matchedIncoming.add(c.incoming.id)
  }

  const nextHoldings: Holding[] = []
  for (const existing of holdings) {
    if (isPreserved(existing)) {
      nextHoldings.push(existing)
      continue
    }
    const inc = matchedExisting.get(existing.id)
    if (!inc) continue // CAS fund no longer in the statement: replaced away.
    nextHoldings.push({
      ...inc,
      // Reusing the existing id is what preserves every bucket slice exactly.
      id: existing.id,
      broker: inc.broker ?? existing.broker,
      nominee: existing.nominee,
      hidden: existing.hidden,
      memberId: existing.memberId,
      schemeCode: inc.schemeCode ?? existing.schemeCode,
      valuePending: inc.units != null ? false : inc.valuePending,
    })
  }

  const fresh = incoming.filter((h) => !matchedIncoming.has(h.id))
  nextHoldings.push(...fresh)

  const survivingIds = new Set(nextHoldings.map((h) => h.id))
  const goalIds = new Set(goals.map((g) => g.id))
  let nextBuckets: Bucket[] = buckets.map((b) => ({
    ...b,
    goalId: b.goalId && goalIds.has(b.goalId) ? b.goalId : null,
    members: (Array.isArray(b.members) ? b.members : []).filter((m) => survivingIds.has(m.holdingId)),
  }))

  let routedNewCount = 0
  const unroutedNames: string[] = []
  for (const h of fresh) {
    const goal = routeGoalForCasHolding(h, goals)
    const used = bucketPercentTotals(nextBuckets)[h.id] ?? 0
    const free = Math.max(0, 100 - used)
    if (!goal || free <= 0) {
      unroutedNames.push(h.name)
      continue
    }
    nextBuckets = addHoldingToGoalBucket(nextBuckets, h.id, goal.id, Math.min(100, free), goals)
    routedNewCount += 1
  }

  return {
    holdings: nextHoldings,
    buckets: nextBuckets,
    allocations: allocationsFromBuckets(nextBuckets, nextHoldings, goals),
    preservedCount: preserved.length,
    matchedCount: matchedExisting.size,
    routedNewCount,
    unroutedNames,
    removedCasCount: replaceable.length - matchedExisting.size,
  }
}

// ---------------------------------------------------------------------------
// NAV refresh merge: update prices by id into CURRENT holdings
// ---------------------------------------------------------------------------

export interface NavUpdate {
  id: string
  schemeCode?: number | null
  nav?: number
  navDate?: string
  prevNav?: number | null
  prevNavDate?: string | null
  /** Backfilled historical points (AMFI history) for gap dates. */
  points?: { date: string; nav: number }[]
  metalPricePerGram?: number
}

export function mergeNavUpdates(current: Holding[], updates: NavUpdate[]): Holding[] {
  const byId = new Map(updates.map((u) => [u.id, u]))
  return current.map((h) => {
    const u = byId.get(h.id)
    if (!u) return h
    const at = h.assetType ?? 'mf'
    if ((at === 'gold' || at === 'silver') && u.metalPricePerGram != null) {
      return {
        ...h,
        metalPricePerGram: u.metalPricePerGram,
        currentValue:
          (h.metalGrams ?? 0) > 0
            ? metalCurrentValue(h.metalGrams!, u.metalPricePerGram, at, h.metalPurity)
            : h.currentValue,
      }
    }
    if (at !== 'mf') return h
    const next: Holding = { ...h }
    if (u.schemeCode != null && (h.schemeCode == null || h.schemeCode === u.schemeCode)) {
      next.schemeCode = u.schemeCode
    }
    // Never downgrade: an older-dated NAV (stale source, old cloud copy
    // applied after a refresh) must not overwrite a newer stored price.
    if (u.nav != null && !(u.navDate && h.navDate && u.navDate < h.navDate)) {
      next.nav = u.nav
      next.navDate = u.navDate ?? h.navDate
      // Backfilled points: the newest point before the latest NAV is the
      // true previous day — it beats deriving prev from a stale stored
      // price, which silently turned a multi-day move into a "day" move
      // (SBI Midcap 24→29 Dec +₹545 shown as one day, 30 Dec 2026).
      const backfillPrev = (u.points ?? [])
        .filter((pt) => pt.date < (next.navDate ?? '') && Number.isFinite(pt.nav) && pt.nav > 0)
        .sort((a, b) => a.date.localeCompare(b.date))
        .pop()
      if (backfillPrev && (!u.prevNavDate || backfillPrev.date > u.prevNavDate)) {
        next.prevNav = backfillPrev.nav
        next.prevNavDate = backfillPrev.date
      } else if (u.prevNav != null) {
        next.prevNav = u.prevNav
        next.prevNavDate = u.prevNavDate ?? null
      } else if (u.navDate && h.navDate && u.navDate > h.navDate && h.nav != null) {
        // AMFI batch carries only the latest NAV: the previously stored
        // price becomes the previous-day pair for day-change maths.
        next.prevNav = h.nav
        next.prevNavDate = h.navDate
      } else if (u.navDate && h.navDate && u.navDate === h.navDate) {
        next.prevNav = h.prevNav ?? null
        next.prevNavDate = h.prevNavDate ?? null
      } else {
        next.prevNav = null
        next.prevNavDate = null
      }
      if (h.units != null) {
        // Use the CURRENT units: an edit made during the refresh survives.
        next.currentValue = h.units * u.nav
        next.valuePending = false
      }
    }
    return next
  })
}

// ---------------------------------------------------------------------------
// Field-aware NAV merge across sync copies
// ---------------------------------------------------------------------------

export interface NavMergeResult {
  state: AppState
  /** True when `other` contributed NAV data newer than `base` had — the
   *  merged state should be pushed back so the stale copy catches up. */
  navAdvanced: boolean
}

/**
 * Merge NAV data from `other` into `base`, newer date always wins,
 * regardless of which copy was chosen for user entries.
 *
 * Why (30 Dec 2026, owner: stale NAV on every app open): NAV fields are
 * excluded from the sync fingerprint, so a local NAV refresh never marks
 * the state dirty and never pushes — the cloud copy stays stale forever.
 * On open, local and cloud fingerprints match ("in-sync") and the cloud
 * copy was applied wholesale, downgrading fresh 29 Dec NAVs (and wiping
 * navSnapshots) back to 24–27 Dec, then refresh re-fetched. Every open
 * repeated the cycle. NAV is derived data with a date: merge it by date
 * on every apply path (sign-in, foreground, conflict choice, restore)
 * so an older price can never overwrite a newer one anywhere.
 */
export function mergeNavData(base: AppState, other: AppState): NavMergeResult {
  let navAdvanced = false
  const otherById = new Map((other.holdings ?? []).map((h) => [h.id, h]))
  const holdings = (base.holdings ?? []).map((h) => {
    const o = otherById.get(h.id)
    if (!o || (h.assetType ?? 'mf') !== 'mf') return h
    const next: Holding = { ...h }
    if (next.schemeCode == null && o.schemeCode != null) next.schemeCode = o.schemeCode
    const otherNewer =
      o.nav != null && o.navDate != null && (h.navDate == null || o.navDate > h.navDate)
    if (otherNewer) {
      navAdvanced = true
      next.nav = o.nav
      next.navDate = o.navDate
      if (o.prevNav != null && o.prevNavDate && o.prevNavDate < o.navDate!) {
        next.prevNav = o.prevNav
        next.prevNavDate = o.prevNavDate
      } else if (h.nav != null && h.navDate && h.navDate < o.navDate!) {
        next.prevNav = h.nav
        next.prevNavDate = h.navDate
      } else {
        next.prevNav = null
        next.prevNavDate = null
      }
      if (next.units != null) {
        next.currentValue = next.units * o.nav!
        next.valuePending = false
      }
    } else if (h.nav != null && h.navDate && o.navDate === h.navDate) {
      // Same latest date: keep base price, but take the better prev pair.
      if (
        o.prevNav != null &&
        o.prevNavDate &&
        o.prevNavDate < h.navDate &&
        (h.prevNavDate == null || o.prevNavDate > h.prevNavDate)
      ) {
        next.prevNav = o.prevNav
        next.prevNavDate = o.prevNavDate
        navAdvanced = true
      }
    }
    return next
  })

  // Snapshots: union by scheme+date. Base wins a same-date conflict
  // (same date should carry the same official NAV); other fills gaps.
  const snapshots: Record<string, Record<string, number>> = {}
  const addSnap = (code: string, date: string, nav: number, overwrite: boolean) => {
    if (!date || !Number.isFinite(nav) || nav <= 0) return
    const byDate = (snapshots[code] ??= {})
    if (overwrite || byDate[date] == null) byDate[date] = nav
  }
  for (const [code, byDate] of Object.entries(other.navSnapshots ?? {}))
    for (const [date, nav] of Object.entries(byDate)) addSnap(code, date, nav, false)
  for (const [code, byDate] of Object.entries(base.navSnapshots ?? {}))
    for (const [date, nav] of Object.entries(byDate)) addSnap(code, date, nav, true)
  // Seed from both copies' stored pairs so a copy without snapshots
  // still contributes its latest/prev points.
  for (const h of [...(other.holdings ?? []), ...(base.holdings ?? [])]) {
    if (h.schemeCode == null) continue
    if (h.nav != null && h.navDate) addSnap(String(h.schemeCode), h.navDate, h.nav, false)
    if (h.prevNav != null && h.prevNavDate)
      addSnap(String(h.schemeCode), h.prevNavDate, h.prevNav, false)
  }
  for (const [code, byDate] of Object.entries(snapshots)) {
    const dates = Object.keys(byDate).sort()
    for (const d of dates.slice(0, Math.max(0, dates.length - 400))) delete byDate[d]
    if (Object.keys(byDate).length === 0) delete snapshots[code]
    else if (
      Object.keys(byDate).some((d) => base.navSnapshots?.[code]?.[d] == null)
    ) {
      navAdvanced = true
    }
  }

  const maxStr = (a?: string | null, b?: string | null) =>
    !a ? (b ?? a) : !b ? a : a >= b ? a : b
  const state: AppState = {
    ...base,
    holdings,
    navSnapshots: Object.keys(snapshots).length > 0 ? snapshots : base.navSnapshots,
    navGapCheckedThrough: maxStr(base.navGapCheckedThrough, other.navGapCheckedThrough),
    lastNavRefresh: maxStr(base.lastNavRefresh, other.lastNavRefresh) ?? null,
  }
  return { state, navAdvanced }
}

// ---------------------------------------------------------------------------
// Delete cascades
// ---------------------------------------------------------------------------

export function deleteGoalCascade(input: {
  goals: Goal[]
  buckets: Bucket[]
  holdings: Holding[]
  goalId: string
}): { goals: Goal[]; buckets: Bucket[]; allocations: Allocations } {
  const goals = input.goals.filter((g) => g.id !== input.goalId)
  const buckets = input.buckets.map((b) =>
    b.goalId === input.goalId ? { ...b, goalId: null, members: [] } : b,
  )
  return {
    goals,
    buckets,
    allocations: allocationsFromBuckets(buckets, input.holdings, goals),
  }
}

export function deleteAllGoalsCascade(input: {
  buckets: Bucket[]
  holdings: Holding[]
}): { goals: Goal[]; buckets: Bucket[]; allocations: Allocations } {
  const buckets = input.buckets.map((b) => (b.goalId ? { ...b, goalId: null, members: [] } : b))
  return { goals: [], buckets, allocations: {} }
}

export function deleteBucketCascade(input: {
  buckets: Bucket[]
  holdings: Holding[]
  goals: Goal[]
  bucketId: string
}): { buckets: Bucket[]; allocations: Allocations } {
  const buckets = input.buckets.filter((b) => b.id !== input.bucketId)
  return {
    buckets,
    allocations: allocationsFromBuckets(buckets, input.holdings, input.goals),
  }
}

export function deleteAllBucketsCascade(): { buckets: Bucket[]; allocations: Allocations } {
  return { buckets: [], allocations: {} }
}

export function removeHoldingsCascade(input: {
  holdings: Holding[]
  buckets: Bucket[]
  goals: Goal[]
  removedIds: Set<string>
}): { holdings: Holding[]; buckets: Bucket[]; allocations: Allocations } {
  const holdings = input.holdings.filter((h) => !input.removedIds.has(h.id))
  const buckets = input.buckets.map((b) => ({
    ...b,
    members: (Array.isArray(b.members) ? b.members : []).filter(
      (m) => !input.removedIds.has(m.holdingId),
    ),
  }))
  return {
    holdings,
    buckets,
    allocations: allocationsFromBuckets(buckets, holdings, input.goals),
  }
}

export interface SyncDiffLine { label: string; device: string; cloud: string }
const inr = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN')
/** Human diff for sync-conflict banner: what actually differs, max 4 lines. */
export function syncDiffLines(local: AppState, cloud: AppState): SyncDiffLine[] {
  const lines: SyncDiffLine[] = []
  const lIds = new Set((local.holdings ?? []).map(h => h.id))
  const cIds = new Set((cloud.holdings ?? []).map(h => h.id))
  const added = (local.holdings ?? []).filter(h => !cIds.has(h.id))
  const removed = (cloud.holdings ?? []).filter(h => !lIds.has(h.id))
  for (const h of added.slice(0, 2)) lines.push({ label: h.name, device: inr(h.currentValue ?? 0), cloud: 'not present' })
  for (const h of removed.slice(0, 1)) lines.push({ label: h.name, device: 'not present', cloud: inr(h.currentValue ?? 0) })
  const cById = new Map((cloud.holdings ?? []).map(h => [h.id, h]))
  for (const h of local.holdings ?? []) {
    const c = cById.get(h.id)
    if (!c || lines.length >= 4) continue
    // User-entered figures only — NAV-driven currentValue diffs are noise.
    if (Math.abs((h.invested ?? 0) - (c.invested ?? 0)) >= 1)
      lines.push({ label: h.name + ' invested', device: inr(h.invested ?? 0), cloud: inr(c.invested ?? 0) })
    else if ((h.units ?? null) !== (c.units ?? null))
      lines.push({ label: h.name + ' units', device: String(h.units ?? '—'), cloud: String(c.units ?? '—') })
    else if ((h.transactions?.length ?? 0) !== (c.transactions?.length ?? 0))
      lines.push({ label: h.name + ' transactions', device: String(h.transactions?.length ?? 0), cloud: String(c.transactions?.length ?? 0) })
  }
  if ((local.policies?.length ?? 0) !== (cloud.policies?.length ?? 0) && lines.length < 4)
    lines.push({ label: 'Insurance policies', device: String(local.policies?.length ?? 0), cloud: String(cloud.policies?.length ?? 0) })
  const cGoals = new Map((cloud.goals ?? []).map(g => [g.id, g]))
  const lGoalIds = new Set((local.goals ?? []).map(g => g.id))
  for (const g of local.goals ?? []) {
    const c = cGoals.get(g.id)
    if (!c) {
      if (lines.length < 4) lines.push({ label: g.name + ' goal', device: 'present', cloud: 'not present' })
      continue
    }
    if ((g.monthlySip ?? 0) !== (c.monthlySip ?? 0) && lines.length < 4)
      lines.push({ label: g.name + ' SIP', device: inr(g.monthlySip ?? 0) + '/mo', cloud: inr(c.monthlySip ?? 0) + '/mo' })
    if (g.targetDate !== c.targetDate && lines.length < 4)
      lines.push({ label: g.name + ' target', device: g.targetDate, cloud: c.targetDate })
  }
  for (const g of cloud.goals ?? []) {
    if (!lGoalIds.has(g.id) && lines.length < 4)
      lines.push({ label: g.name + ' goal', device: 'not present', cloud: 'present' })
  }
  if (!lines.length) lines.push({ label: 'Holdings / goals', device: `${local.holdings?.length ?? 0} / ${local.goals?.length ?? 0}`, cloud: `${cloud.holdings?.length ?? 0} / ${cloud.goals?.length ?? 0}` })
  return lines.slice(0, 4)
}
