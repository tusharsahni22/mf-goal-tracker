import { describe, expect, it } from 'vitest'
import type { AppState, Bucket, Goal, Holding } from '../types'
import {
  canPushCloud,
  cancelGoalEdit,
  cloneGoalDraft,
  decideForegroundSync,
  decideSignInSync,
  deleteAllBucketsCascade,
  deleteAllGoalsCascade,
  deleteBucketCascade,
  deleteGoalCascade,
  mergeNavUpdates,
  removeHoldingsCascade,
  replaceCasHoldings,
  stateFingerprint,
} from '../dataSafety'
import { loadStateResult, normalizeAppState, saveStateResult, type StorageLike } from '../store'

const holding = (partial: Partial<Holding> & { id: string; name: string }): Holding => ({
  invested: 10_000,
  currentValue: 12_000,
  source: 'cas',
  snapshotDate: '2026-12-13',
  ...partial,
})

const goal = (partial: Partial<Goal> & { id: string; name: string }): Goal => ({
  targetAmount: 1_500_000,
  targetDate: '2030-03-31',
  ...partial,
})

const bucket = (id: string, goalId: string | null, members: Bucket['members']): Bucket => ({
  id,
  name: `${id} bucket`,
  goalId,
  members,
})

const state = (partial: Partial<AppState> = {}): AppState => ({
  version: 1,
  holdings: [],
  goals: [],
  allocations: {},
  snapshotXirr: 0,
  buckets: [],
  bucketsInitialized: true,
  ...partial,
})

const memoryStorage = (initial: Record<string, string> = {}): StorageLike & { data: Map<string, string> } => {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  }
}

describe('fault 1 — demo/reset can never push to cloud', () => {
  it('canPushCloud suppresses demo, conflict, not-ready and signed-out pushes', () => {
    const base = { signedIn: true, cloudReady: true, demoMode: false, conflict: false }
    expect(canPushCloud(base)).toBe(true)
    expect(canPushCloud({ ...base, demoMode: true })).toBe(false)
    expect(canPushCloud({ ...base, conflict: true })).toBe(false)
    expect(canPushCloud({ ...base, cloudReady: false })).toBe(false)
    expect(canPushCloud({ ...base, signedIn: false })).toBe(false)
  })
})

describe('fault 2 — Edit goal Cancel changes nothing', () => {
  it('cloning a draft and cancelling preserves the ₹10,000 SIP', () => {
    const sister = goal({ id: 'sister', name: 'Sister Marriage', monthlySip: 10_000 })
    const goals = [sister]
    const draft = cloneGoalDraft(sister)
    draft.monthlySip = 0
    draft.name = 'Changed in the form'
    const afterCancel = cancelGoalEdit(goals)
    expect(afterCancel).toBe(goals)
    expect(afterCancel[0].monthlySip).toBe(10_000)
    expect(afterCancel[0].name).toBe('Sister Marriage')
  })
})

describe('fault 3 — sign-in divergence never silently replaces either copy', () => {
  const local = state({ holdings: [holding({ id: 'local', name: 'Local Fund' })] })
  const cloud = state({ holdings: [holding({ id: 'cloud', name: 'Cloud Fund' })] })

  it('prompts when local and cloud both have different meaningful data', () => {
    expect(decideSignInSync({ local, cloudExists: true, cloud })).toBe('prompt')
  })

  it('prompts instead of pushing meaningful local over an empty cloud', () => {
    expect(decideSignInSync({ local, cloudExists: true, cloud: state() })).toBe('prompt')
  })

  it('uses cloud only when this device has nothing meaningful', () => {
    expect(decideSignInSync({ local: state(), cloudExists: true, cloud })).toBe('use-cloud')
  })

  it('pushes local when no cloud copy exists yet', () => {
    expect(decideSignInSync({ local, cloudExists: false, cloud: null })).toBe('push-local')
  })

  it('is in-sync when fingerprints match, ignoring routine NAV movement', () => {
    const refreshed = state({
      holdings: [holding({ id: 'local', name: 'Local Fund', units: 100, nav: 130, currentValue: 13_000 })],
    })
    const before = state({
      holdings: [holding({ id: 'local', name: 'Local Fund', units: 100, nav: 120, currentValue: 12_000 })],
    })
    expect(stateFingerprint(refreshed)).toBe(stateFingerprint(before))
    expect(decideSignInSync({ local: refreshed, cloudExists: true, cloud: before })).toBe('in-sync')
  })
})

describe('fault 4 — foreground pull never overwrites unsynced edits', () => {
  const synced = state({ holdings: [holding({ id: 'a', name: 'Fund A' })] })
  const edited = state({ holdings: [holding({ id: 'a', name: 'Fund A', invested: 20_000 })] })
  const otherDevice = state({ holdings: [holding({ id: 'b', name: 'Fund B' })] })

  it('prompts when dirty local meets a cloud copy changed elsewhere', () => {
    expect(
      decideForegroundSync({
        local: edited,
        cloud: otherDevice,
        dirty: true,
        lastSyncedFingerprint: stateFingerprint(synced),
        lastCloudUpdatedAt: '2026-12-13T10:00:00Z',
        cloudUpdatedAt: '2026-12-13T11:00:00Z',
      }),
    ).toBe('prompt')
  })

  it('pushes dirty local when the cloud copy is unchanged since last sync', () => {
    expect(
      decideForegroundSync({
        local: edited,
        cloud: synced,
        dirty: true,
        lastSyncedFingerprint: stateFingerprint(synced),
        lastCloudUpdatedAt: '2026-12-13T10:00:00Z',
        cloudUpdatedAt: '2026-12-13T10:00:00Z',
      }),
    ).toBe('push-local')
  })

  it('applies cloud when local is clean', () => {
    expect(
      decideForegroundSync({
        local: synced,
        cloud: otherDevice,
        dirty: false,
        lastSyncedFingerprint: stateFingerprint(synced),
        lastCloudUpdatedAt: null,
        cloudUpdatedAt: null,
      }),
    ).toBe('apply-cloud')
  })
})

describe('fault 5 — CAS Replace preserves non-CAS assets and goal routing', () => {
  const retirement = goal({ id: 'ret', name: 'Retirement Fund', isRetirement: true })
  const emergency = goal({ id: 'emg', name: 'Emergency' })
  const existing = [
    holding({ id: 'cas-parag', name: 'Parag Parikh Flexi Cap Fund Direct Growth', folio: '12856834', units: 100 }),
    holding({ id: 'cas-old', name: 'Exited Fund Direct Growth', folio: '999', units: 10 }),
    holding({ id: 'ppf', name: 'PPF', assetType: 'ppf', source: 'manual' }),
    holding({ id: 'fd', name: 'Bank FD', assetType: 'fd', source: 'manual' }),
    holding({ id: 'gold-asset', name: 'Gold', assetType: 'gold', source: 'manual' }),
    holding({ id: 'manual-mf', name: 'Manual Fund Direct Growth', source: 'manual' }),
  ]
  const buckets = [
    bucket('b-ret', 'ret', [{ holdingId: 'cas-parag', percent: 100 }]),
    bucket('b-emg', 'emg', [{ holdingId: 'ppf', percent: 100 }]),
  ]
  const incoming = [
    holding({ id: 'fresh-parag', name: 'Parag Parikh Flexi Cap Fund Direct Growth', folio: '12856834', units: 120 }),
    holding({ id: 'fresh-liquid', name: 'HDFC Liquid Fund Direct Growth', folio: '42771993', units: 50 }),
  ]

  it('keeps PPF/FD/gold/manual, reuses matched id + bucket slice, drops exited CAS fund', () => {
    const result = replaceCasHoldings({ holdings: existing, buckets, goals: [retirement, emergency], incoming })
    const ids = result.holdings.map((h) => h.id)
    expect(ids).toContain('ppf')
    expect(ids).toContain('fd')
    expect(ids).toContain('gold-asset')
    expect(ids).toContain('manual-mf')
    expect(ids).toContain('cas-parag') // matched: existing id reused
    expect(ids).not.toContain('fresh-parag')
    expect(ids).not.toContain('cas-old')
    expect(result.preservedCount).toBe(4)
    expect(result.matchedCount).toBe(1)
    expect(result.removedCasCount).toBe(1)
    const parag = result.holdings.find((h) => h.id === 'cas-parag')
    expect(parag?.units).toBe(120)
    const retBucket = result.buckets.find((b) => b.id === 'b-ret')
    expect(retBucket?.members).toEqual([{ holdingId: 'cas-parag', percent: 100 }])
    expect(result.allocations['cas-parag']?.ret).toBe(100)
  })

  it('routes a genuinely new liquid fund to Emergency and reports unrouted funds', () => {
    const result = replaceCasHoldings({ holdings: existing, buckets, goals: [retirement, emergency], incoming })
    expect(result.routedNewCount).toBe(1)
    expect(result.allocations['fresh-liquid']?.emg).toBe(100)
    expect(result.unroutedNames).toEqual([])

    const noGoals = replaceCasHoldings({ holdings: existing, buckets, goals: [], incoming })
    expect(noGoals.routedNewCount).toBe(0)
    expect(noGoals.unroutedNames).toEqual(['HDFC Liquid Fund Direct Growth'])
  })
})

describe('fault 6 — corrupt local save is quarantined, never overwritten', () => {
  it('quarantines unparseable JSON and leaves the original key untouched', () => {
    const storage = memoryStorage({ 'mf-goal-tracker-v2': '{broken json' })
    const result = loadStateResult(storage)
    expect(result.recoveryMessage).toContain('could not be read')
    expect(result.corruptRaw).toBe('{broken json')
    expect(result.quarantinedKey).toBeTruthy()
    expect(storage.data.get(result.quarantinedKey!)).toBe('{broken json')
    expect(storage.data.get('mf-goal-tracker-v2')).toBe('{broken json')
    expect(result.state.holdings).toEqual([])
  })

  it('quarantines a valid-JSON payload with the wrong shape', () => {
    const storage = memoryStorage({ 'mf-goal-tracker-v2': JSON.stringify({ version: 9 }) })
    const result = loadStateResult(storage)
    expect(result.quarantinedKey).toBeTruthy()
    expect(storage.data.get('mf-goal-tracker-v2')).toBe(JSON.stringify({ version: 9 }))
  })

  it('surfaces quota failures as a plain-language error', () => {
    const full: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError: storage full')
      },
      removeItem: () => undefined,
    }
    const result = saveStateResult(state(), full)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('out of storage space')
  })
})

describe('fault 7 — stale pre-combine snapshot is stripped on load', () => {
  it('normalizeAppState drops preCombine so it can never be restored', () => {
    const normalized = normalizeAppState({
      ...state({ holdings: [holding({ id: 'a', name: 'Fund A' })] }),
      preCombine: { holdings: [], allocations: {} },
    })
    expect(normalized?.preCombine).toBeNull()
    expect(normalized?.holdings).toHaveLength(1)
  })
})

describe('fault 8 — NAV refresh merges into current state', () => {
  it('keeps concurrent edits, does not resurrect deletes, uses current units', () => {
    const current = [
      holding({ id: 'edited', name: 'Edited Fund', units: 200, currentValue: 24_000, hidden: true }),
      holding({ id: 'kept', name: 'Kept Fund', units: 10 }),
    ]
    const merged = mergeNavUpdates(current, [
      { id: 'edited', nav: 130, navDate: '2026-12-13' },
      { id: 'deleted-during-refresh', nav: 50, navDate: '2026-12-13' },
    ])
    expect(merged.map((h) => h.id)).toEqual(['edited', 'kept'])
    expect(merged[0].hidden).toBe(true)
    expect(merged[0].units).toBe(200)
    expect(merged[0].currentValue).toBe(26_000) // 200 current units × new NAV
    expect(merged[1].nav).toBeUndefined()
  })

  it('clears pending only when units exist to value the holding', () => {
    const merged = mergeNavUpdates(
      [
        holding({ id: 'pending', name: 'New Fund', units: 100, valuePending: true }),
        holding({ id: 'no-units', name: 'Snapshot Fund', units: null, valuePending: true }),
      ],
      [
        { id: 'pending', nav: 10 },
        { id: 'no-units', nav: 10 },
      ],
    )
    expect(merged[0].valuePending).toBe(false)
    expect(merged[0].currentValue).toBe(1_000)
    expect(merged[1].valuePending).toBe(true)
  })
})

describe('fault 9 — deletes cascade and deleted buckets stay deleted', () => {
  const ret = goal({ id: 'ret', name: 'Retirement Fund' })
  const mar = goal({ id: 'mar', name: 'Marriage' })
  const holdings = [holding({ id: 'a', name: 'Fund A' }), holding({ id: 'b', name: 'Fund B' })]
  const buckets = [
    bucket('b-ret', 'ret', [{ holdingId: 'a', percent: 100 }]),
    bucket('b-mar', 'mar', [{ holdingId: 'b', percent: 100 }]),
  ]

  it('goal delete unlinks its buckets and clears its allocations', () => {
    const result = deleteGoalCascade({ goals: [ret, mar], buckets, holdings, goalId: 'ret' })
    expect(result.goals.map((g) => g.id)).toEqual(['mar'])
    const retBucket = result.buckets.find((b) => b.id === 'b-ret')
    expect(retBucket?.goalId).toBeNull()
    expect(retBucket?.members).toEqual([])
    expect(result.allocations.a?.ret).toBeUndefined()
    expect(result.allocations.b?.mar).toBe(100)
  })

  it('delete-all-goals and delete-all-buckets leave no dangling allocations', () => {
    const noGoals = deleteAllGoalsCascade({ buckets, holdings })
    expect(noGoals.goals).toEqual([])
    expect(noGoals.allocations).toEqual({})
    expect(noGoals.buckets.every((b) => b.goalId === null && b.members.length === 0)).toBe(true)

    const noBuckets = deleteAllBucketsCascade()
    expect(noBuckets).toEqual({ buckets: [], allocations: {} })
  })

  it('bucket delete and holding removal clean routing', () => {
    const noBucket = deleteBucketCascade({ buckets, holdings, goals: [ret, mar], bucketId: 'b-ret' })
    expect(noBucket.buckets.map((b) => b.id)).toEqual(['b-mar'])
    expect(noBucket.allocations.a?.ret).toBeUndefined()

    const removed = removeHoldingsCascade({
      holdings,
      buckets,
      goals: [ret, mar],
      removedIds: new Set(['a']),
    })
    expect(removed.holdings.map((h) => h.id)).toEqual(['b'])
    expect(removed.buckets.find((b) => b.id === 'b-ret')?.members).toEqual([])
    expect(removed.allocations.a).toBeUndefined()
  })

  it('explicit empty buckets stay empty after reload; legacy saves rebuild once', () => {
    const explicit = normalizeAppState(
      state({ holdings, goals: [ret], buckets: [], bucketsInitialized: true, allocations: { a: { ret: 100 } } }),
    )
    expect(explicit?.buckets).toEqual([])
    // No positive routing survives (empty per-holding rows are unrouted).
    expect(
      Object.values(explicit?.allocations ?? {}).every((row) =>
        Object.values(row).every((pct) => pct === 0),
      ),
    ).toBe(true)

    const legacy = normalizeAppState({
      ...state({ holdings, goals: [ret], buckets: [], allocations: { a: { ret: 100 } } }),
      bucketsInitialized: undefined,
    })
    expect(legacy?.buckets?.length).toBeGreaterThan(0)
    expect(legacy?.allocations.a?.ret).toBe(100)
    expect(legacy?.bucketsInitialized).toBe(true)
  })
})

import { syncDiffLines } from '../dataSafety'
describe('syncDiffLines', () => {
  it('shows added holding and SIP diff', () => {
    const local: any = { holdings: [{ id: 'a', name: 'EPF Account', currentValue: 314373 }], goals: [{ id: 'g', name: 'Sister Marriage', monthlySip: 53998, targetDate: '2027-02-28' }] }
    const cloud: any = { holdings: [], goals: [{ id: 'g', name: 'Sister Marriage', monthlySip: 50000, targetDate: '2027-02-28' }] }
    const lines = syncDiffLines(local, cloud)
    expect(lines[0]).toEqual({ label: 'EPF Account', device: '₹3,14,373', cloud: 'not present' })
    expect(lines.some(l => l.label.includes('SIP'))).toBe(true)
  })
})

describe('syncDiffLines goal-only diffs', () => {
  it('shows added goal and both SIP + target changes', () => {
    const local: any = { holdings: [], goals: [
      { id: 'g', name: 'Marriage', monthlySip: 53998, targetDate: '2027-02-28' },
      { id: 'h', name: 'Car', monthlySip: 5000, targetDate: '2028-01-31' },
    ] }
    const cloud: any = { holdings: [], goals: [
      { id: 'g', name: 'Marriage', monthlySip: 50000, targetDate: '2027-03-31' },
    ] }
    const lines = syncDiffLines(local, cloud)
    expect(lines.some(l => l.label === 'Marriage SIP')).toBe(true)
    expect(lines.some(l => l.label === 'Marriage target')).toBe(true)
    expect(lines.some(l => l.label === 'Car goal' && l.cloud === 'not present')).toBe(true)
  })
})
