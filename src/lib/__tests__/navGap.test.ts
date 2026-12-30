import { describe, expect, it } from 'vitest'
import {
  missingNavWeekdays,
  recordNavSnapshots,
  snapshotNavPoints,
  weekdayDatesBetween,
} from '../nav'
import { mergeNavUpdates } from '../dataSafety'
import { dailyProfitSeries, dailyProfitSummary } from '../profitChart'
import type { Holding } from '../types'

const holding = (over: Partial<Holding>): Holding => ({
  id: 'h1',
  name: 'SBI Midcap Fund-Direct Plan-Growth',
  units: 347.34,
  invested: 81_496,
  currentValue: 91_911,
  snapshotDate: '2026-12-29',
  source: 'cas',
  schemeCode: 119716,
  transactions: [{ date: '2026-12-01', amount: 81_496, units: 347.34, nav: 234.6 }],
  ...over,
})

describe('missing 28 Dec bar (owner scenario, 30 Dec 2026)', () => {
  // mfapi history ended 24 Dec; AMFI batch gave latest 29 Dec only;
  // prev derived from stored 24 Dec. 28 Dec existed nowhere.
  const staleHist = [
    { date: '2026-12-23', nav: 265.091 },
    { date: '2026-12-24', nav: 263.0451 },
  ]
  const gapHolding = holding({ nav: 264.6142, navDate: '2026-12-29', prevNav: 263.0451, prevNavDate: '2026-12-24' })

  it('+₹545 was the 24→29 Dec multi-day move, labelled since 24 Dec', () => {
    const pts = dailyProfitSeries(gapHolding, staleHist)
    const last = pts[pts.length - 1]
    expect(last.date).toBe('2026-12-29')
    expect(last.profit).toBeCloseTo(545, 0)
    expect(last.prevDate).toBe('2026-12-24')
    expect(last.missingWeekdays).toEqual(['2026-12-25', '2026-12-28'])
    expect(dailyProfitSummary(pts)?.latestSinceDate).toBe('2026-12-24')
  })

  it('backfilled 28 Dec splits it into +₹460 (28th) and +₹85 (29th)', () => {
    const snapshots = recordNavSnapshots(undefined, [
      [119716, [{ date: '2026-12-28', nav: 264.3697 }, { date: '2026-12-29', nav: 264.6142 }]],
    ])
    const pts = dailyProfitSeries(gapHolding, [
      ...staleHist,
      ...snapshotNavPoints(snapshots, 119716),
    ])
    const d28 = pts.find((p) => p.date === '2026-12-28')
    const d29 = pts.find((p) => p.date === '2026-12-29')
    expect(d28?.profit).toBeCloseTo(460, 0)
    expect(d29?.profit).toBeCloseTo(85, 0)
    expect((d28?.profit ?? 0) + (d29?.profit ?? 0)).toBeCloseTo(545, 0)
    expect(d29?.missingWeekdays).toEqual([])
  })

  it('mergeNavUpdates takes prev from backfill, not the stale stored price', () => {
    const out = mergeNavUpdates([gapHolding], [
      {
        id: 'h1',
        schemeCode: 119716,
        nav: 264.6142,
        navDate: '2026-12-29',
        prevNav: null,
        prevNavDate: null,
        points: [{ date: '2026-12-28', nav: 264.3697 }],
      },
    ])
    expect(out[0].prevNav).toBe(264.3697)
    expect(out[0].prevNavDate).toBe('2026-12-28')
  })

  it('gap detection finds 28 Dec (and holiday 25th) between 24 and 29', () => {
    expect(weekdayDatesBetween('2026-12-24', '2026-12-29')).toEqual([
      '2026-12-25',
      '2026-12-28',
    ])
    expect(
      missingNavWeekdays(['2026-12-24', '2026-12-29'], '2026-12-15'),
    ).toEqual(['2026-12-25', '2026-12-28'])
    // Normal Fri→Mon weekend is not a gap.
    expect(weekdayDatesBetween('2026-12-24', '2026-12-28')).toEqual(['2026-12-25'])
    expect(weekdayDatesBetween('2026-12-18', '2026-12-21')).toEqual([])
  })
})

describe('NAV snapshots', () => {
  it('records, dedupes by date and caps at 400 per scheme', () => {
    const many = Array.from({ length: 450 }, (_, i) => ({
      date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10),
      nav: 100 + i,
    }))
    const snaps = recordNavSnapshots(undefined, [[119716, many]])
    const pts = snapshotNavPoints(snaps, 119716)
    expect(pts).toHaveLength(400)
    expect(pts[pts.length - 1].nav).toBe(549)
    const again = recordNavSnapshots(snaps, [[119716, [{ date: pts[399].date, nav: 999 }]]])
    expect(snapshotNavPoints(again, 119716)).toHaveLength(400)
    expect(snapshotNavPoints(again, 119716)[399].nav).toBe(999)
  })
})

describe('HDFC Liquid holiday NAVs are real calendar-day publications', () => {
  it('25/26/27 Dec bars kept; 29th labelled since 27th until 28 backfilled', () => {
    const liquid = holding({
      name: 'HDFC Liquid Fund-Direct Plan-Growth Option',
      schemeCode: 119091,
      units: 91.13,
      transactions: [{ date: '2026-12-01', amount: 510_000, units: 91.13, nav: 5596 }],
      nav: 5681.26,
      navDate: '2026-12-29',
      prevNav: 5679.1206,
      prevNavDate: '2026-12-27',
    })
    const hist = [
      { date: '2026-12-24', nav: 5675.726 },
      { date: '2026-12-25', nav: 5676.8566 },
      { date: '2026-12-26', nav: 5677.989 },
      { date: '2026-12-27', nav: 5679.1206 },
    ]
    const pts = dailyProfitSeries(liquid, hist)
    expect(pts.map((p) => p.date)).toEqual([
      '2026-12-25',
      '2026-12-26',
      '2026-12-27',
      '2026-12-29',
    ])
    const last = pts[pts.length - 1]
    expect(last.profit).toBeCloseTo(195, 0)
    expect(last.missingWeekdays).toEqual(['2026-12-28'])
    expect(dailyProfitSummary(pts)?.latestSinceDate).toBe('2026-12-27')
  })
})
