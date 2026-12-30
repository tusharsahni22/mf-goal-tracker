import { describe, expect, it } from 'vitest'
import { decideForegroundSync, decideSignInSync, mergeNavData } from '../dataSafety'
import type { AppState, Holding } from '../types'

const fund = (patch: Partial<Holding> = {}): Holding =>
  ({ id: 'h1', name: 'SBI Midcap', assetType: 'mf', units: 347.34, invested: 80000,
     currentValue: 347.34 * 263.0451, nav: 263.0451, navDate: '2026-12-24',
     prevNav: 262.1, prevNavDate: '2026-12-23', schemeCode: 119716,
     transactions: [], ...patch }) as Holding
const state = (holdings: Holding[], patch: Partial<AppState> = {}): AppState =>
  ({ holdings, goals: [{ id: 'g1', name: 'Marriage' }], buckets: [], allocations: {}, ...patch }) as AppState

const freshLocal = state(
  [fund({ nav: 264.6142, navDate: '2026-12-29', prevNav: 264.3697, prevNavDate: '2026-12-28',
          currentValue: 347.34 * 264.6142 })],
  { navSnapshots: { '119716': { '2026-12-28': 264.3697, '2026-12-29': 264.6142 } },
    navGapCheckedThrough: '2026-12-29', lastNavRefresh: '2026-12-30T06:00:00.000Z' },
)
const staleCloud = state([fund()])

describe('stale NAV on every open (30 Dec 2026)', () => {
  it('exact cycle: fingerprints match, decision in-sync — merge keeps fresh local NAV', () => {
    expect(decideSignInSync({ local: freshLocal, cloudExists: true, cloud: staleCloud })).toBe('in-sync')
    const { state: applied, navAdvanced } = mergeNavData(staleCloud, freshLocal)
    expect(applied.holdings[0].navDate).toBe('2026-12-29')
    expect(applied.holdings[0].nav).toBe(264.6142)
    expect(applied.holdings[0].prevNavDate).toBe('2026-12-28')
    expect(applied.holdings[0].currentValue).toBeCloseTo(347.34 * 264.6142)
    expect(applied.navSnapshots?.['119716']['2026-12-28']).toBe(264.3697)
    expect(applied.navGapCheckedThrough).toBe('2026-12-29')
    // Caller pushes merged state back so cloud catches up.
    expect(navAdvanced).toBe(true)
  })

  it('foreground apply-cloud also cannot downgrade', () => {
    expect(decideForegroundSync({
      local: freshLocal, cloud: staleCloud, dirty: false,
      lastSyncedFingerprint: null, lastCloudUpdatedAt: null, cloudUpdatedAt: null,
    })).toBe('in-sync')
    expect(mergeNavData(staleCloud, freshLocal).state.holdings[0].navDate).toBe('2026-12-29')
  })

  it('stale local + fresh cloud upgrades; only snapshot seeding advances', () => {
    const { state: applied, navAdvanced } = mergeNavData(freshLocal, staleCloud)
    expect(applied.holdings[0].navDate).toBe('2026-12-29')
    expect(applied.holdings[0].nav).toBe(264.6142)
    // Stale copy's 23/24 Dec pair seeds snapshot dates fresh copy lacked;
    // pushing that back is harmless and makes both copies complete.
    expect(navAdvanced).toBe(true)
    expect(applied.navSnapshots?.['119716']['2026-12-24']).toBe(263.0451)
  })

  it('both user-edited → prompt; either choice keeps newest NAV', () => {
    const local = state([fund({ invested: 85000, nav: 264.6142, navDate: '2026-12-29',
      prevNav: 264.3697, prevNavDate: '2026-12-28' })])
    const cloud = state([fund({ invested: 82000 })])
    expect(decideSignInSync({ local, cloudExists: true, cloud })).toBe('prompt')
    // Keep device:
    expect(mergeNavData(local, cloud).state.holdings[0].navDate).toBe('2026-12-29')
    expect(mergeNavData(local, cloud).state.holdings[0].invested).toBe(85000)
    // Use cloud:
    const useCloud = mergeNavData(cloud, local).state
    expect(useCloud.holdings[0].navDate).toBe('2026-12-29')
    expect(useCloud.holdings[0].invested).toBe(82000)
  })

  it('snapshots union: gaps filled from either copy, never wiped', () => {
    const a = state([fund()], { navSnapshots: { '119716': { '2026-12-24': 263.0451 } } })
    const b = state([fund()], { navSnapshots: { '119716': { '2026-12-28': 264.3697 } } })
    const merged = mergeNavData(a, b).state
    expect(merged.navSnapshots?.['119716']).toMatchObject({
      '2026-12-24': 263.0451, '2026-12-28': 264.3697,
    })
    expect(mergeNavData(a, b).navAdvanced).toBe(true)
    expect(mergeNavData(b, a).navAdvanced).toBe(true) // a contributes 24th to b
  })

  it('older backup restore cannot downgrade NAV', () => {
    const backup = staleCloud
    const { state: restored } = mergeNavData(backup, freshLocal)
    expect(restored.holdings[0].navDate).toBe('2026-12-29')
  })

  it('prev pair derived from base when other has latest only', () => {
    const other = state([fund({ nav: 264.6142, navDate: '2026-12-29', prevNav: null, prevNavDate: null })])
    const merged = mergeNavData(staleCloud, other).state
    expect(merged.holdings[0].prevNav).toBe(263.0451)
    expect(merged.holdings[0].prevNavDate).toBe('2026-12-24')
  })
})
