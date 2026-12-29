import { describe, expect, it } from 'vitest'
import { decideSignInSync, stateFingerprint, syncDiffLines } from '../dataSafety'
import type { AppState, Holding } from '../types'

const fund = (patch: Partial<Holding> = {}): Holding =>
  ({ id: 'h1', name: 'UTI Nifty 50', assetType: 'mf', units: 200, invested: 30000,
     currentValue: 37647, nav: 178.08, navDate: '2026-12-24', schemeCode: 120716,
     transactions: [], ...patch }) as Holding
const state = (holdings: Holding[], patch: Partial<AppState> = {}): AppState =>
  ({ holdings, goals: [{ id: 'g1', name: 'Marriage' }], buckets: [], allocations: {}, ...patch }) as AppState

describe('NAV-only changes never conflict (29 Dec 2026)', () => {
  const cloud = state([fund()])
  const localNavMoved = state([fund({ nav: 178.85, navDate: '2026-12-28', prevNav: 178.08,
    prevNavDate: '2026-12-24', currentValue: 37681, valuePending: false })])
  it('fingerprints equal despite price/value/date moves', () => {
    expect(stateFingerprint(localNavMoved)).toBe(stateFingerprint(cloud))
  })
  it('sign-in decision in-sync, no sheet', () => {
    expect(decideSignInSync({ local: localNavMoved, cloudExists: true, cloud })).toBe('in-sync')
  })
  it('schemeCode resolution on fetch is not a user edit', () => {
    const unresolved = state([fund({ schemeCode: null })])
    expect(stateFingerprint(unresolved)).toBe(stateFingerprint(cloud))
  })
  it('diff lines never show price diffs', () => {
    expect(syncDiffLines(localNavMoved, cloud).some(l => l.device.includes('37,681'))).toBe(false)
  })
})

describe('genuine user divergence', () => {
  const base = state([fund()])
  const baseline = stateFingerprint(base)
  it('local user edit, cloud unchanged since sync → silent push-local', () => {
    const local = state([fund({ invested: 35000 })])
    expect(decideSignInSync({ local, cloudExists: true, cloud: base, lastSyncedFingerprint: baseline })).toBe('push-local')
  })
  it('cloud user edit, local unchanged → silent use-cloud', () => {
    const cloud = state([fund({ invested: 35000 })])
    expect(decideSignInSync({ local: base, cloudExists: true, cloud, lastSyncedFingerprint: baseline })).toBe('use-cloud')
  })
  it('both sides user-edited → prompt', () => {
    const local = state([fund({ invested: 35000 })])
    const cloud = state([fund({ invested: 32000 })])
    expect(decideSignInSync({ local, cloudExists: true, cloud, lastSyncedFingerprint: baseline })).toBe('prompt')
  })
  it('policy added counts as user data in fingerprint', () => {
    const withPolicy = state([fund()], { policies: [{ id: 'p1' } as never] })
    expect(stateFingerprint(withPolicy)).not.toBe(baseline)
  })
})
