import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  PROFIT_RANGES,
  dailyProfitSeries,
  dailyProfitSummary,
  profitLegendParts,
  sliceDailyProfitRange,
  type DailyProfitPoint,
} from '../profitChart'
import type { Holding } from '../types'
import type { NavPoint } from '../nav'

const holding = (over: Partial<Holding>): Holding => ({
  id: 'h1',
  name: 'Test Fund',
  units: 1000,
  invested: 100_000,
  currentValue: 100_000,
  snapshotDate: '2026-01-01',
  source: 'cas',
  transactions: [{ date: '2025-12-31', amount: 100_000, units: 1000, nav: 100 }],
  ...over,
})

const nav = (date: string, n: number): NavPoint => ({ date, nav: n })

describe('dailyProfitSeries', () => {
  it('each point is only that day\'s profit: units × NAV change, not cumulative', () => {
    const pts = dailyProfitSeries(holding({}), [
      nav('2026-01-01', 100),
      nav('2026-01-02', 101), // +₹1 × 1000 units
      nav('2026-01-03', 103), // +₹2 × 1000 units
      nav('2026-01-04', 103), // flat day
    ])
    expect(pts.map((p) => p.profit)).toEqual([1000, 2000, 0])
    expect(pts[0].navPct).toBeCloseTo(1)
    expect(pts[1].navPct).toBeCloseTo(1.98, 2)
  })

  it('a loss day is negative', () => {
    const pts = dailyProfitSeries(holding({}), [nav('2026-01-01', 100), nav('2026-01-02', 98)])
    expect(pts).toHaveLength(1)
    expect(pts[0].profit).toBe(-2000)
    expect(pts[0].navPct).toBeCloseTo(-2)
  })

  it('SIP purchase day earns nothing; new units earn from the next NAV move', () => {
    // 1000 units held, SIP buys 500 more on 2 Jan (NAV 110 that day).
    const h = holding({
      units: 1500,
      transactions: [
        { date: '2025-12-31', amount: 100_000, units: 1000, nav: 100 },
        { date: '2026-01-02', amount: 55_000, units: 500, nav: 110 },
      ],
    })
    const pts = dailyProfitSeries(h, [
      nav('2026-01-01', 100),
      nav('2026-01-02', 110), // move earned by the original 1000 units only
      nav('2026-01-03', 111), // now all 1500 units earn
    ])
    expect(pts[0].profit).toBe(10_000) // not 15,000 — SIP units excluded
    expect(pts[1].profit).toBe(1500)
  })

  it('first purchase day has no profit point — nothing was held before it', () => {
    const h = holding({
      units: 500,
      transactions: [{ date: '2026-01-02', amount: 50_000, units: 500, nav: 100 }],
    })
    const pts = dailyProfitSeries(h, [
      nav('2026-01-01', 99),
      nav('2026-01-02', 100), // bought this day: no day profit
      nav('2026-01-03', 102), // first earning day
    ])
    expect(pts).toHaveLength(1)
    expect(pts[0].date).toBe('2026-01-03')
    expect(pts[0].profit).toBe(1000)
  })

  it('redemption day still earns the move; later days use reduced units', () => {
    const h = holding({
      units: 600,
      transactions: [
        { date: '2025-12-31', amount: 100_000, units: 1000, nav: 100 },
        { date: '2026-01-02', amount: -44_000, units: -400, nav: 110 },
      ],
    })
    const pts = dailyProfitSeries(h, [
      nav('2026-01-01', 100),
      nav('2026-01-02', 110), // all 1000 units earn up to redemption NAV
      nav('2026-01-03', 111), // only remaining 600 earn
    ])
    expect(pts[0].profit).toBe(10_000)
    expect(pts[1].profit).toBe(600)
  })

  it('a NAV glitch beyond ±50% counts as zero that day, next day is clean', () => {
    const pts = dailyProfitSeries(holding({}), [
      nav('2026-01-01', 100),
      nav('2026-01-02', 10_000), // 100x restatement, not a market move
      nav('2026-01-03', 10_100),
    ])
    expect(pts[0].profit).toBe(0)
    expect(pts[0].navPct).toBe(0)
    expect(pts[1].profit).toBe(100_000) // 1000 units × ₹100 on the new scale
  })

  it('no transactions: current units earn each day (manual holding)', () => {
    const h = holding({ units: 200, transactions: [] })
    const pts = dailyProfitSeries(h, [nav('2026-01-01', 50), nav('2026-01-02', 51)])
    expect(pts[0].profit).toBe(200)
  })

  it('empty history gives empty series', () => {
    expect(dailyProfitSeries(holding({}), [])).toEqual([])
    expect(dailyProfitSeries(holding({}), [nav('2026-01-01', 100)])).toEqual([])
  })
})

describe('sliceDailyProfitRange', () => {
  const daily = (start: string, n: number): DailyProfitPoint[] => {
    const out: DailyProfitPoint[] = []
    const t0 = Date.parse(start)
    for (let i = 0; i < n; i++) {
      const d = new Date(t0 + i * 24 * 3600 * 1000).toISOString().slice(0, 10)
      out.push({ date: d, profit: 100, navPct: 0.1, valueAtPrevDay: 100_000 })
    }
    return out
  }

  it('1W keeps only the last 7 days of daily bars, no boundary anchor', () => {
    const all = daily('2026-12-01', 21) // ends 2026-12-21
    const slice = sliceDailyProfitRange(all, '1W')
    expect(slice.sinceFirstInvestment).toBe(false)
    expect(slice.points[0].date).toBe('2026-12-15')
    expect(slice.points[slice.points.length - 1].date).toBe('2026-12-21')
    expect(slice.points).toHaveLength(7)
  })

  it('range longer than history is labelled since first investment', () => {
    const all = daily('2026-06-01', 30)
    const slice = sliceDailyProfitRange(all, '3M')
    expect(slice.sinceFirstInvestment).toBe(true)
    expect(slice.points).toHaveLength(30)
    expect(slice.points[0].date).toBe('2026-06-01')
  })

  it('reports the largest NAV gap so missing history can be labelled', () => {
    const pts: DailyProfitPoint[] = [
      { date: '2026-01-02', profit: 10, navPct: 0.1, valueAtPrevDay: 10_000 },
      { date: '2026-03-01', profit: 20, navPct: 0.2, valueAtPrevDay: 10_010 },
    ]
    const slice = sliceDailyProfitRange(pts, '3M')
    expect(slice.maxGapDays).toBeGreaterThan(50)
  })

  it('empty series slices to empty', () => {
    expect(sliceDailyProfitRange([], '1W')).toEqual({
      points: [],
      sinceFirstInvestment: false,
      maxGapDays: 0,
    })
  })
})

describe('dailyProfitSummary', () => {
  it('total is the sum of daily profits in range; latest is the last day', () => {
    const pts: DailyProfitPoint[] = [
      { date: '2026-12-15', profit: 500, navPct: 0.5, valueAtPrevDay: 100_000 },
      { date: '2026-12-16', profit: -200, navPct: -0.2, valueAtPrevDay: 100_500 },
      { date: '2026-12-17', profit: 457, navPct: 0.4, valueAtPrevDay: 100_300 },
    ]
    const s = dailyProfitSummary(pts)
    expect(s?.total).toBe(757)
    expect(s?.latest).toBe(457)
    expect(s?.latestDate).toBe('2026-12-17')
  })

  it('period aggregates: growth % vs value at period start, best/worst day, day counts', () => {
    const pts: DailyProfitPoint[] = [
      { date: '2026-12-15', profit: 500, navPct: 0.5, valueAtPrevDay: 100_000 },
      { date: '2026-12-16', profit: -200, navPct: -0.2, valueAtPrevDay: 100_500 },
      { date: '2026-12-17', profit: 0, navPct: 0, valueAtPrevDay: 100_300 },
      { date: '2026-12-18', profit: 457, navPct: 0.4, valueAtPrevDay: 100_300 },
    ]
    const s = dailyProfitSummary(pts)
    expect(s?.total).toBe(757)
    // 757 ÷ ₹1,00,000 value at period start
    expect(s?.growthPct).toBeCloseTo(0.757, 3)
    expect(s?.best).toEqual({ date: '2026-12-15', profit: 500 })
    expect(s?.worst).toEqual({ date: '2026-12-16', profit: -200 })
    expect(s?.profitDays).toBe(2)
    expect(s?.lossDays).toBe(1)
    expect(s?.flatDays).toBe(1)
  })

  it('loss period: negative total and growth %, worst day is the biggest loss', () => {
    const pts: DailyProfitPoint[] = [
      { date: '2026-12-15', profit: -800, navPct: -0.8, valueAtPrevDay: 100_000 },
      { date: '2026-12-16', profit: -224, navPct: -0.2, valueAtPrevDay: 99_200 },
    ]
    const s = dailyProfitSummary(pts)
    expect(s?.total).toBe(-1024)
    expect(s?.growthPct).toBeCloseTo(-1.024, 3)
    expect(s?.worst).toEqual({ date: '2026-12-15', profit: -800 })
    expect(s?.best).toEqual({ date: '2026-12-16', profit: -224 })
    expect(s?.profitDays).toBe(0)
    expect(s?.lossDays).toBe(2)
  })

  it('growth % is null when the period-start value is unknown', () => {
    const pts: DailyProfitPoint[] = [
      { date: '2026-12-15', profit: 100, navPct: 0.1, valueAtPrevDay: 0 },
    ]
    expect(dailyProfitSummary(pts)?.growthPct).toBeNull()
  })

  it('series carries valueAtPrevDay for the growth basis', () => {
    const pts = dailyProfitSeries(holding({}), [nav('2026-01-01', 100), nav('2026-01-02', 101)])
    expect(pts[0].valueAtPrevDay).toBe(100_000) // 1000 units × ₹100
  })

  it('null for empty', () => {
    expect(dailyProfitSummary([])).toBeNull()
  })
})

describe('round 3 — ranges, honest labels, stale-selection guard', () => {
  it('ranges are only 1W / 1M / 3M (owner, 22 Dec 2026)', () => {
    expect(PROFIT_RANGES.map((r) => r.id)).toEqual(['1W', '1M', '3M'])
    expect(PROFIT_RANGES.map((r) => r.days)).toEqual([7, 30, 90])
  })

  it('3M keeps the last 90 days', () => {
    const all: DailyProfitPoint[] = []
    const t0 = Date.parse('2026-09-01')
    for (let i = 0; i < 120; i++) {
      all.push({
        date: new Date(t0 + i * 24 * 3600 * 1000).toISOString().slice(0, 10),
        profit: 10,
        navPct: 0.1,
        valueAtPrevDay: 100_000,
      })
    }
    const slice = sliceDailyProfitRange(all, '3M')
    expect(slice.points).toHaveLength(90)
    expect(slice.sinceFirstInvestment).toBe(false)
  })

  it('all-profit period: "Lowest day", never "Worst day" for a +₹93 day', () => {
    const s = dailyProfitSummary([
      { date: '2026-12-20', profit: 199, navPct: 0.04, valueAtPrevDay: 500_000 },
      { date: '2026-12-21', profit: 93, navPct: 0.02, valueAtPrevDay: 500_199 },
    ])
    expect(s?.bestLabel).toBe('Best day')
    expect(s?.worstLabel).toBe('Lowest day')
    expect(s?.worst.profit).toBe(93)
  })

  it('all-loss period: "Highest day", never "Best day" for a loss', () => {
    const s = dailyProfitSummary([
      { date: '2026-12-20', profit: -500, navPct: -0.1, valueAtPrevDay: 500_000 },
      { date: '2026-12-21', profit: -93, navPct: -0.02, valueAtPrevDay: 499_500 },
    ])
    expect(s?.bestLabel).toBe('Highest day')
    expect(s?.worstLabel).toBe('Worst day')
  })

  it('summary recomputes per range — values update on chip switch', () => {
    const all: DailyProfitPoint[] = []
    const t0 = Date.parse('2026-11-22')
    for (let i = 0; i < 30; i++) {
      all.push({
        date: new Date(t0 + i * 24 * 3600 * 1000).toISOString().slice(0, 10),
        profit: i < 23 ? -100 : 50,
        navPct: 0.1,
        valueAtPrevDay: 100_000,
      })
    }
    const w = dailyProfitSummary(sliceDailyProfitRange(all, '1W').points)
    const m = dailyProfitSummary(sliceDailyProfitRange(all, '1M').points)
    expect(w?.total).toBe(350)
    expect(w?.profitDays).toBe(7)
    expect(m?.total).toBe(-1950)
    expect(m?.lossDays).toBe(23)
    expect(w?.latest).toBe(m?.latest)
  })

  it('stale tooltip cannot survive range/style/fund switch (source guard)', () => {
    const holding = readFileSync(
      new URL('../../components/HoldingChart.tsx', import.meta.url),
      'utf8',
    )
    const charts = readFileSync(new URL('../../components/charts.tsx', import.meta.url), 'utf8')
    // Profit chart remounts (selection cleared) on fund/range/style change.
    expect(holding).toContain('key={`${holding.id}-${range}-${chartStyle}`}')
    expect(holding).toContain("useState<ProfitRange>('1W')")
    // LineChart itself resets its selected index when the series changes.
    expect(charts).toContain('seriesSig')
    expect(charts).toContain('setSel(null)')
  })
})

describe('legend totals (owner, 22 Dec 2026 — legend must not read as stuck ₹0)', () => {
  const pt = (date: string, profit: number): DailyProfitPoint => ({
    date,
    profit,
    navPct: 0,
    valueAtPrevDay: 100_000,
  })

  it('profitTotal/lossTotal split the period total by sign and add back to it', () => {
    const s = dailyProfitSummary([
      pt('2026-12-15', -1124),
      pt('2026-12-16', 951),
      pt('2026-12-17', 154),
      pt('2026-12-18', -199),
      pt('2026-12-19', 0),
    ])
    expect(s?.profitTotal).toBe(1105)
    expect(s?.lossTotal).toBe(-1323)
    expect((s?.profitTotal ?? 0) + (s?.lossTotal ?? 0)).toBe(s?.total)
  })

  it('legend strip shows day counts + totals for the selected period', () => {
    const s = dailyProfitSummary([pt('2026-12-16', 951), pt('2026-12-17', -1124)])
    expect(s && profitLegendParts(s)).toEqual({
      positive: { words: 'Profit days', count: 1, amount: '+₹951' },
      negative: { words: 'Loss days', count: 1, amount: '−₹1,124' },
    })
  })

  it('all-profit period (liquid fund): symmetric "Loss days 0 · ₹0"', () => {
    const s = dailyProfitSummary([pt('2026-12-20', 199), pt('2026-12-21', 93)])
    expect(s?.lossTotal).toBe(0)
    expect(s && profitLegendParts(s)).toEqual({
      positive: { words: 'Profit days', count: 2, amount: '+₹292' },
      negative: { words: 'Loss days', count: 0, amount: '₹0' },
    })
  })

  it('all-loss period: symmetric "Profit days 0 · ₹0"', () => {
    const s = dailyProfitSummary([pt('2026-12-20', -500), pt('2026-12-21', -93)])
    expect(s?.profitTotal).toBe(0)
    expect(s && profitLegendParts(s)).toEqual({
      positive: { words: 'Profit days', count: 0, amount: '₹0' },
      negative: { words: 'Loss days', count: 2, amount: '−₹593' },
    })
  })

  it('legend totals recompute per range', () => {
    const all: DailyProfitPoint[] = []
    const t0 = Date.parse('2026-11-22')
    for (let i = 0; i < 30; i++) {
      all.push(pt(new Date(t0 + i * 24 * 3600 * 1000).toISOString().slice(0, 10), i < 23 ? -100 : 50))
    }
    const w = dailyProfitSummary(sliceDailyProfitRange(all, '1W').points)
    const m = dailyProfitSummary(sliceDailyProfitRange(all, '1M').points)
    expect(w && profitLegendParts(w).negative).toEqual({ words: 'Loss days', count: 0, amount: '₹0' })
    expect(m && profitLegendParts(m).negative).toEqual({ words: 'Loss days', count: 23, amount: '−₹2,300' })
    expect(m && profitLegendParts(m).positive).toEqual({ words: 'Profit days', count: 7, amount: '+₹350' })
  })
})

describe('legend strip fit at phone width', () => {
  const pt = (date: string, profit: number): DailyProfitPoint => ({
    date,
    profit,
    navPct: 0,
    valueAtPrevDay: 100_000,
  })

  it('5-digit totals go compact so both halves fit one row', () => {
    const s = dailyProfitSummary([pt('2026-12-16', 12_345), pt('2026-12-17', -10_500)])
    expect(s && profitLegendParts(s)).toEqual({
      positive: { words: 'Profit days', count: 1, amount: '+₹12.3k' },
      negative: { words: 'Loss days', count: 1, amount: '−₹10.5k' },
    })
  })
})

describe('stale history + fresh stored NAV pair (30 Dec 2026)', () => {
  // Owner scenario: mfapi history ended 27 Dec, stored AMFI pair held
  // 28 Dec (prev) + 29 Dec (latest). Chart must show 28 + 29 Dec bars.
  const staleHist = [
    nav('2026-12-24', 5675.726),
    nav('2026-12-25', 5676.8566),
    nav('2026-12-26', 5677.989),
    nav('2026-12-27', 5679.1206),
  ]
  const h = () =>
    holding({
      units: 100,
      transactions: [{ date: '2026-12-01', amount: 560_000, units: 100, nav: 5600 }],
      prevNav: 5680.33,
      prevNavDate: '2026-12-28',
      nav: 5681.26,
      navDate: '2026-12-29',
    })

  it('latest bars present from stored pair, day profit = units × NAV change', () => {
    const pts = dailyProfitSeries(h(), staleHist)
    expect(pts.map((p) => p.date)).toEqual([
      '2026-12-25',
      '2026-12-26',
      '2026-12-27',
      '2026-12-28',
      '2026-12-29',
    ])
    expect(pts[3].profit).toBeCloseTo(100 * (5680.33 - 5679.1206), 6)
    expect(pts[4].profit).toBeCloseTo(100 * (5681.26 - 5680.33), 6)
  })

  it('no duplicate dates when history already contains the stored dates', () => {
    const pts = dailyProfitSeries(h(), [
      ...staleHist,
      nav('2026-12-28', 5680.33),
      nav('2026-12-29', 5681.26),
    ])
    const dates = pts.map((p) => p.date)
    expect(new Set(dates).size).toBe(dates.length)
    expect(dates[dates.length - 1]).toBe('2026-12-29')
  })

  it('stored pair wins on a duplicate date (AMFI official over mfapi)', () => {
    const pts = dailyProfitSeries(h(), [...staleHist, nav('2026-12-28', 5600)])
    const d28 = pts.find((p) => p.date === '2026-12-28')
    expect(d28?.profit).toBeCloseTo(100 * (5680.33 - 5679.1206), 6)
  })

  it('a date nobody has is never invented', () => {
    const gap = holding({
      units: 100,
      transactions: [{ date: '2026-12-01', amount: 560_000, units: 100, nav: 5600 }],
      prevNav: null,
      prevNavDate: null,
      nav: 5681.26,
      navDate: '2026-12-29',
    })
    const pts = dailyProfitSeries(gap, staleHist)
    expect(pts.map((p) => p.date)).not.toContain('2026-12-28')
    expect(pts[pts.length - 1].date).toBe('2026-12-29')
  })

  it('SIP bought on an appended day earns nothing that day', () => {
    const sip = holding({
      units: 150,
      transactions: [
        { date: '2026-12-01', amount: 560_000, units: 100, nav: 5600 },
        { date: '2026-12-28', amount: 284_016.5, units: 50, nav: 5680.33 },
      ],
      prevNav: 5680.33,
      prevNavDate: '2026-12-28',
      nav: 5681.26,
      navDate: '2026-12-29',
    })
    const pts = dailyProfitSeries(sip, staleHist)
    // 28 Dec move earned by the original 100 units only, not 150.
    expect(pts.find((p) => p.date === '2026-12-28')?.profit).toBeCloseTo(
      100 * (5680.33 - 5679.1206),
      6,
    )
    // 29 Dec move earned by all 150.
    expect(pts.find((p) => p.date === '2026-12-29')?.profit).toBeCloseTo(
      150 * (5681.26 - 5680.33),
      6,
    )
  })
})
