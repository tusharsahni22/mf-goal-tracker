import { describe, expect, it } from 'vitest'
import {
  profitDayDifference,
  profitRangeSummary,
  profitSeries,
  sliceProfitRange,
} from '../profitChart'
import type { ValuePoint } from '../charts'

const vp = (date: string, value: number, invested: number | null): ValuePoint => ({
  date,
  value,
  invested,
})

describe('profitSeries', () => {
  it('profit is value minus invested, with % of invested', () => {
    const pts = profitSeries([vp('2026-01-01', 110_000, 100_000), vp('2026-01-02', 95_000, 100_000)])
    expect(pts[0].profit).toBe(10_000)
    expect(pts[0].pct).toBeCloseTo(10)
    expect(pts[1].profit).toBe(-5_000)
    expect(pts[1].pct).toBeCloseTo(-5)
  })

  it('a SIP addition does not fake a profit jump', () => {
    // Day 2: ₹50,000 SIP lands at NAV — value and invested both rise ₹50k.
    const pts = profitSeries([
      vp('2026-01-01', 110_000, 100_000),
      vp('2026-01-02', 160_000, 150_000),
      vp('2026-01-03', 161_600, 150_000), // market +1% on the whole holding
    ])
    expect(pts[0].profit).toBe(10_000)
    expect(pts[1].profit).toBe(10_000) // unchanged by the SIP itself
    expect(pts[2].profit).toBe(11_600)
  })

  it('drops points with no invested basis and nulls % at zero invested', () => {
    const pts = profitSeries([vp('2026-01-01', 100, null), vp('2026-01-02', 0, 0)])
    expect(pts).toHaveLength(1)
    expect(pts[0].pct).toBeNull()
  })
})

describe('sliceProfitRange', () => {
  const daily = (start: string, n: number) => {
    const out: ValuePoint[] = []
    const t0 = Date.parse(start)
    for (let i = 0; i < n; i++) {
      const d = new Date(t0 + i * 24 * 3600 * 1000).toISOString().slice(0, 10)
      out.push(vp(d, 100_000 + i * 100, 100_000))
    }
    return profitSeries(out)
  }

  it('1W keeps the last 7 days plus the boundary anchor point', () => {
    const all = daily('2026-12-01', 21) // ends 2026-12-21
    const slice = sliceProfitRange(all, '1W')
    expect(slice.sinceFirstInvestment).toBe(false)
    // Anchor = last point on/before 14 Dec, then 15..21 Dec.
    expect(slice.points[0].date).toBe('2026-12-14')
    expect(slice.points[slice.points.length - 1].date).toBe('2026-12-21')
    expect(slice.points).toHaveLength(8)
  })

  it('range longer than history is labelled since first investment', () => {
    const all = daily('2026-06-01', 30)
    const slice = sliceProfitRange(all, '5Y')
    expect(slice.sinceFirstInvestment).toBe(true)
    expect(slice.points).toHaveLength(30)
    expect(slice.points[0].date).toBe('2026-06-01')
  })

  it('reports the largest NAV gap so missing history can be labelled', () => {
    const all = profitSeries([
      vp('2026-01-01', 100_000, 100_000),
      vp('2026-01-02', 100_100, 100_000),
      vp('2026-03-01', 101_000, 100_000),
    ])
    const slice = sliceProfitRange(all, '1Y')
    expect(slice.maxGapDays).toBeGreaterThan(50)
  })

  it('empty series slices to empty', () => {
    expect(sliceProfitRange([], '1Y')).toEqual({
      points: [],
      sinceFirstInvestment: false,
      maxGapDays: 0,
    })
  })
})

describe('profitRangeSummary', () => {
  it('change is last minus first profit; current carries latest %', () => {
    const pts = profitSeries([
      vp('2025-12-22', 105_000, 100_000),
      vp('2026-12-22', 130_000, 110_000),
    ])
    const s = profitRangeSummary(pts)
    expect(s?.change).toBe(15_000)
    expect(s?.current).toBe(20_000)
    expect(s?.currentPct).toBeCloseTo((20_000 / 110_000) * 100)
  })

  it('null for empty', () => {
    expect(profitRangeSummary([])).toBeNull()
  })
})

describe('profitDayDifference', () => {
  const pts = profitSeries([
    vp('2026-12-05', 106_500, 100_000), // profit +6,500
    vp('2026-12-07', 106_805, 100_000), // profit +6,805 (weekend gap)
    vp('2026-12-08', 106_805, 100_000), // flat
    vp('2026-12-09', 105_000, 100_000), // profit +5,000
  ])

  it('difference is vs previous available day, across gaps', () => {
    expect(profitDayDifference(pts, '2026-12-07')).toBe(305)
    expect(profitDayDifference(pts, '2026-12-09')).toBe(-1_805)
  })

  it('flat day is zero', () => {
    expect(profitDayDifference(pts, '2026-12-08')).toBe(0)
  })

  it('null for first day and unknown date — line omitted honestly', () => {
    expect(profitDayDifference(pts, '2026-12-05')).toBeNull()
    expect(profitDayDifference(pts, '2026-12-06')).toBeNull()
    expect(profitDayDifference([], '2026-12-07')).toBeNull()
  })
})
