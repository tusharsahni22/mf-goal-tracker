import { describe, expect, it } from 'vitest'
import { expectedLatestNavDate, pickNewerNav } from '../nav'

describe('expectedLatestNavDate (IST, 23:00 publish)', () => {
  it('Tue 29 Dec 17:11 IST expects Mon 28 Dec NAV', () => {
    expect(expectedLatestNavDate(new Date('2026-12-29T11:41:00Z'))).toBe('2026-12-28')
  })
  it('after 23:00 IST expects same-day NAV', () => {
    expect(expectedLatestNavDate(new Date('2026-12-29T18:00:00Z'))).toBe('2026-12-29')
  })
  it('Sunday rolls back to Friday', () => {
    expect(expectedLatestNavDate(new Date('2026-12-27T10:00:00Z'))).toBe('2026-12-25')
  })
})

describe('pickNewerNav (mfapi stale-success, 29 Dec 2026)', () => {
  const mfapi = { nav: 307.4702, date: '2026-12-24', schemeName: 'Quant', prevNav: 308.1896, prevDate: '2026-12-23' }
  const amfi = { nav: 306.2773, date: '2026-12-28', schemeName: 'Quant', prevNav: null, prevDate: null }
  it('AMFI newer wins, mfapi latest becomes prev', () => {
    const r = pickNewerNav(mfapi, amfi)
    expect(r.date).toBe('2026-12-28')
    expect(r.nav).toBe(306.2773)
    expect(r.prevNav).toBe(307.4702)
    expect(r.prevDate).toBe('2026-12-24')
  })
  it('older/equal/null AMFI keeps mfapi', () => {
    expect(pickNewerNav(amfi, mfapi).date).toBe('2026-12-28')
    expect(pickNewerNav(mfapi, null).date).toBe('2026-12-24')
  })
})

import { navRefreshNeeded } from '../nav'
import { mergeNavUpdates } from '../dataSafety'
import type { Holding } from '../types'

describe('navRefreshNeeded — refreshed today but prices stale (29 Dec 2026 owner phone)', () => {
  // Owner: refreshed 29 Dec daytime (mfapi stale 24/27 Dec), fix deployed
  // 17:21, opened 22:53 IST — old gate said "refreshed since last publish"
  // and never refetched, sheet still showed 24–27 Dec.
  const now = new Date('2026-12-29T17:23:00Z') // 22:53 IST
  it('stale stored NAV dates force refetch despite today refresh', () => {
    expect(
      navRefreshNeeded({
        lastRefreshIso: '2026-12-29T11:41:00Z', // 17:11 IST
        mfNavDates: ['2026-12-24', '2026-12-27', '2026-12-24'],
        hasMissing: false,
        now,
      }),
    ).toBe(true)
  })
  it('fresh NAV dates + today refresh = no refetch', () => {
    expect(
      navRefreshNeeded({
        lastRefreshIso: '2026-12-29T11:41:00Z',
        mfNavDates: ['2026-12-28', '2026-12-28'],
        hasMissing: false,
        now,
      }),
    ).toBe(false)
  })
  it('holiday tolerance: expected Fri 25, actual Thu 24, no refetch loop', () => {
    expect(
      navRefreshNeeded({
        lastRefreshIso: '2026-12-26T04:30:00Z', // Sat 10:00 IST
        mfNavDates: ['2026-12-24'],
        hasMissing: false,
        now: new Date('2026-12-26T06:30:00Z'), // Sat 12:00 IST
      }),
    ).toBe(false)
  })
  it('stale dates but refreshed <15 min ago = cooldown, no fetch storm', () => {
    expect(
      navRefreshNeeded({
        lastRefreshIso: '2026-12-29T17:15:00Z',
        mfNavDates: ['2026-12-24'],
        hasMissing: false,
        now,
      }),
    ).toBe(false)
  })
  it('missing NAV/date always refreshes', () => {
    expect(
      navRefreshNeeded({ lastRefreshIso: '2026-12-29T17:15:00Z', mfNavDates: [null], hasMissing: false, now }),
    ).toBe(true)
  })
})

describe('mergeNavUpdates never downgrades NAV date', () => {
  const h = {
    id: 'h1', name: 'SBI Gold', assetType: 'mf', units: 400,
    nav: 37.8677, navDate: '2026-12-29', currentValue: 400 * 37.8677,
  } as unknown as Holding
  it('older-dated update ignored', () => {
    const out = mergeNavUpdates([h], [{ id: 'h1', nav: 37.9763, navDate: '2026-12-24' }])
    expect(out[0].nav).toBe(37.8677)
    expect(out[0].navDate).toBe('2026-12-29')
  })
  it('newer-dated update applied', () => {
    const out = mergeNavUpdates([{ ...h, nav: 37.9763, navDate: '2026-12-24' }], [
      { id: 'h1', nav: 37.8677, navDate: '2026-12-29' },
    ])
    expect(out[0].navDate).toBe('2026-12-29')
    expect(out[0].currentValue).toBeCloseTo(400 * 37.8677)
  })
})
