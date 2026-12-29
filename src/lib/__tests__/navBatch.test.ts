import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchLatestNavBatch, navRefreshNeeded } from '../nav'
import { mergeNavUpdates } from '../dataSafety'
import type { Holding } from '../types'

// 30 Dec 2026 owner phone: "Refreshing NAV..." stuck, values stuck at
// 24–27 Dec. Measured: mfapi.in took 62s for ICICI Tech direct (client
// timeout 30s x 3 retries), updates applied only after ALL funds finished,
// /api/nav calls had no timeout at all. Fix: one AMFI batch request with
// a hard budget, partial results apply, attempt cooldown.

const jsonRes = (body: unknown, ok = true, status = 200) =>
  ({ ok, status, json: async () => body }) as Response

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('fetchLatestNavBatch', () => {
  it('one request for all codes, partial results + missing named', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      expect(url).toBe('/api/nav?codes=119091,120594,999999')
      return jsonRes({
        results: [
          { schemeCode: 119091, nav: 5680.3257, date: '2026-12-28', schemeName: 'HDFC Liquid', prevNav: null, prevDate: null },
          { schemeCode: 120594, nav: 206.43, date: '2026-12-28', schemeName: 'ICICI Tech', prevNav: null, prevDate: null },
        ],
        missing: [999999],
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('window', globalThis)
    const r = await fetchLatestNavBatch([119091, 120594, 119091, 999999])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(r.byCode.get(119091)?.date).toBe('2026-12-28')
    expect(r.byCode.get(120594)?.nav).toBe(206.43)
    expect(r.missing).toEqual([999999])
  })

  it('slow source: hard timeout rejects instead of hanging forever', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError')),
            )
          }),
      ),
    )
    const p = fetchLatestNavBatch([120594], 9000)
    const assertion = expect(p).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(9000)
    await assertion
  })

  it('server error rejects (caller ends refreshing with plain error)', async () => {
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({ error: 'x' }, false, 502)))
    await expect(fetchLatestNavBatch([119091])).rejects.toThrow('502')
  })

  it('no codes = no request', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const r = await fetchLatestNavBatch([])
    expect(fetchMock).not.toHaveBeenCalled()
    expect(r.missing).toEqual([])
  })
})

describe('owner scenario completes, persists, does not re-trigger', () => {
  const stale = [
    { id: 'h1', name: 'SBI Gold', assetType: 'mf', units: 400, schemeCode: 119788, nav: 37.9763, navDate: '2026-12-24', prevNav: 37.5329, prevNavDate: '2026-12-23', currentValue: 400 * 37.9763 },
    { id: 'h2', name: 'ICICI Tech', assetType: 'mf', units: 400, schemeCode: 120594, nav: 206.31, navDate: '2026-12-24', prevNav: 210.1, prevNavDate: '2026-12-23', currentValue: 400 * 206.31 },
  ] as unknown as Holding[]

  it('batch merge lands 28–29 Dec values, stored price becomes prev pair', () => {
    const out = mergeNavUpdates(stale, [
      { id: 'h1', schemeCode: 119788, nav: 37.8677, navDate: '2026-12-29', prevNav: null, prevNavDate: null },
      { id: 'h2', schemeCode: 120594, nav: 206.43, navDate: '2026-12-28', prevNav: null, prevNavDate: null },
    ])
    expect(out[0].navDate).toBe('2026-12-29')
    expect(out[0].currentValue).toBeCloseTo(400 * 37.8677)
    expect(out[0].prevNav).toBe(37.9763)
    expect(out[0].prevNavDate).toBe('2026-12-24')
    expect(out[1].navDate).toBe('2026-12-28')
    // Fresh dates + just refreshed => next open does NOT refresh again.
    expect(
      navRefreshNeeded({
        lastRefreshIso: '2026-12-29T18:55:00Z', // 30 Dec 00:25 IST
        lastAttemptIso: '2026-12-29T18:55:00Z',
        mfNavDates: out.map((h) => h.navDate),
        hasMissing: false,
        now: new Date('2026-12-29T19:30:00Z'),
      }),
    ).toBe(false)
  })

  it('failed attempt <15 min ago does not re-trigger on reopen', () => {
    expect(
      navRefreshNeeded({
        lastRefreshIso: '2026-12-28T00:00:00Z',
        lastAttemptIso: '2026-12-29T18:55:00Z',
        mfNavDates: ['2026-12-24', '2026-12-27'],
        hasMissing: false,
        now: new Date('2026-12-29T19:00:00Z'), // 5 min later
      }),
    ).toBe(false)
    // After cooldown, stale dates retry.
    expect(
      navRefreshNeeded({
        lastRefreshIso: '2026-12-28T00:00:00Z',
        lastAttemptIso: '2026-12-29T18:55:00Z',
        mfNavDates: ['2026-12-24', '2026-12-27'],
        hasMissing: false,
        now: new Date('2026-12-29T19:20:00Z'),
      }),
    ).toBe(true)
  })

  it('same-date re-apply keeps existing prev pair', () => {
    const out = mergeNavUpdates(
      [{ ...stale[0], nav: 37.8677, navDate: '2026-12-29', prevNav: 37.9763, prevNavDate: '2026-12-24' }],
      [{ id: 'h1', nav: 37.8677, navDate: '2026-12-29', prevNav: null, prevNavDate: null }],
    )
    expect(out[0].prevNav).toBe(37.9763)
    expect(out[0].prevNavDate).toBe('2026-12-24')
  })
})
