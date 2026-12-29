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
