import { describe, expect, it } from 'vitest'
import {
  classifyHolding,
  riskFromNavHistory,
  rollingReturnRows,
  vsNiftyHeadline,
  windowReturnPct,
} from '../analysis'
import { cleanNavHistory, type NavPoint } from '../nav'
import { simulateFundGroup } from '../groups'
import { drawdownSeries, twrSeries } from '../charts'
import { simulateWithdrawalPlan } from '../withdrawal'
import { buildYearReview, lastCompletedReviewYear } from '../yearReview'
import { taxTypeOf } from '../tax'
import type { Holding } from '../types'

function mf(partial: Partial<Holding>): Holding {
  return {
    id: 'h1',
    name: 'Test Fund',
    assetType: 'mf',
    invested: 100_000,
    currentValue: 110_000,
    snapshotDate: '2026-12-14',
    source: 'cas',
    ...partial,
  }
}

/** Daily NAV points from a start date, applying a per-day growth factor. */
function dailyNavs(start: string, count: number, nav0: number, dailyFactor = 1.0002): NavPoint[] {
  const out: NavPoint[] = []
  let nav = nav0
  const d0 = new Date(`${start}T00:00:00`).getTime()
  for (let i = 0; i < count; i++) {
    out.push({ date: new Date(d0 + i * 86400000).toISOString().slice(0, 10), nav })
    nav *= dailyFactor
  }
  return out
}

describe('fault 22 — Year Review XIRR uses flows and value as of 31 Dec', () => {
  it('review year is the last completed calendar year, labelled', () => {
    expect(lastCompletedReviewYear(new Date(2026, 11, 14))).toBe(2025)
    expect(lastCompletedReviewYear(new Date(2027, 0, 2))).toBe(2026)
    const rev = buildYearReview([], [], {}, [], { today: new Date(2026, 11, 14) })
    expect(rev.year).toBe(2025)
    expect(rev.valuationDate).toBe('2025-12-31')
    expect(rev.slides[0].label).toContain('2025 (last completed year)')
  })

  it('post-year flows and today’s value never enter the review XIRR', () => {
    // Bought 1000 units @ ₹100 in Jan 2024; NAV ₹110 on 31 Dec 2025, so the
    // honest value then is ₹1,10,000. A huge 2026 purchase and a much
    // larger today-value must not change the 2025 XIRR.
    const h = mf({
      schemeCode: 111,
      units: 11_000,
      invested: 1_100_000,
      currentValue: 2_000_000,
      transactions: [
        { date: '2024-01-01', amount: 100_000, units: 1000, nav: 100 },
        { date: '2026-06-01', amount: 1_000_000, units: 10_000, nav: 100 },
      ],
    })
    const histories = {
      111: [
        { date: '2024-01-01', nav: 100 },
        { date: '2025-12-31', nav: 110 },
        { date: '2026-12-14', nav: 200 },
      ],
    }
    const rev = buildYearReview([h], [], {}, [], { year: 2025, histories })
    expect(rev.valueAtValuation).toBeCloseTo(110_000, 6)
    expect(rev.investedInYear).toBe(0) // 2026 purchase is not 2025 investing
    // 100k -> 110k over exactly 2 years = sqrt(1.1)-1 ≈ 4.88% p.a.
    expect(rev.portfolioXirrPct).toBeCloseTo((Math.sqrt(1.1) - 1) * 100, 1)
    expect(rev.xirrBasis).toContain('31 Dec 2025')
    const slide = rev.slides.find((s) => s.id === 'xirr')!
    expect(slide.label).toContain('XIRR')
    expect(slide.body).toContain('units × NAV')
  })

  it('without NAV history for 31 Dec the XIRR is labelled unavailable, not faked from today', () => {
    const h = mf({
      schemeCode: 222,
      units: 1000,
      currentValue: 500_000, // today's value — must not pair with 2025
      transactions: [{ date: '2025-03-01', amount: 100_000, units: 1000, nav: 100 }],
    })
    const rev = buildYearReview([h], [], {}, [], { year: 2025 })
    expect(rev.portfolioXirrPct).toBeNull()
    expect(rev.xirrExcluded).toBe(1)
    expect(rev.xirrBasis).toContain('Unavailable')
    const slide = rev.slides.find((s) => s.id === 'xirr')!
    expect(slide.big).toBe('XIRR unavailable')
  })

  it('every % slide carries its basis', () => {
    const h = mf({
      schemeCode: 111,
      units: 1000,
      transactions: [{ date: '2024-01-01', amount: 100_000, units: 1000, nav: 100 }],
    })
    const histories = { 111: [{ date: '2025-12-31', nav: 120 }] }
    const goal = { id: 'g', name: 'Car', targetAmount: 200_000, targetDate: '2028-01-01' }
    const rev = buildYearReview([h], [goal], { h1: { g: 100 } }, [], { year: 2025, histories })
    for (const s of rev.slides) {
      if (s.big.includes('%')) {
        expect(`${s.label} ${s.body}`).toMatch(/XIRR|today|funded today/)
      }
    }
    expect(rev.bestFundName).toBe('Test Fund')
    expect(rev.slides.find((s) => s.id === 'best')!.body).toContain('31 Dec 2025')
  })
})

describe('fault 23 — debt classification', () => {
  const debtNames = [
    'HDFC Treasury Advantage Fund - Direct Growth', // audit example
    'Aditya Birla Sun Life Savings Fund - Direct Growth', // audit example
    'ICICI Prudential Floating Interest Fund - Direct Growth', // audit example
    'Kotak Floating Rate Fund - Direct Growth',
    'Nippon India Arbitrage Fund - Direct Growth', // audit example
    'SBI Conservative Hybrid Fund - Direct Growth', // audit example
    'HDFC Money Market Fund - Direct Growth',
    'Axis Overnight Fund - Direct Growth',
    'Parag Parikh Liquid Fund - Direct Growth',
    'ICICI Prudential Ultra Short Term Fund - Direct Growth',
    'HDFC Low Duration Fund - Direct Growth',
    'Axis Corporate Bond Fund - Direct Growth',
    'SBI Magnum Gilt Fund - Direct Growth',
    'Kotak Banking & PSU Debt Fund - Direct Growth',
    'ICICI Prudential Credit Risk Fund - Direct Growth',
    'HDFC Dynamic Bond Fund - Direct Growth',
    'Aditya Birla Sun Life Floater Fund - Direct Growth',
    'UTI Short Duration Fund - Direct Growth',
  ]
  it.each(debtNames)('%s is debt, never equity', (name) => {
    expect(classifyHolding(mf({ name }))).toBe('debt')
  })

  it('arbitrage and treasury get debt tax treatment, not equity rules', () => {
    expect(taxTypeOf(mf({ name: 'Nippon India Arbitrage Fund' }))).toBe('debt')
    expect(taxTypeOf(mf({ name: 'HDFC Treasury Advantage Fund' }))).toBe('debt')
    expect(taxTypeOf(mf({ name: 'SBI Conservative Hybrid Fund' }))).toBe('hybrid35')
  })

  it('Equity Savings stays equity (not filed as a debt Savings Fund)', () => {
    expect(classifyHolding(mf({ name: 'HDFC Equity Savings Fund - Direct Growth' }))).toBe('equity')
    expect(classifyHolding(mf({ name: 'ICICI Prudential Equity Savings Fund' }))).toBe('equity')
  })

  it('equity and gold names are unchanged', () => {
    expect(classifyHolding(mf({ name: 'UTI Nifty 50 Index Fund - Direct Growth' }))).toBe('equity')
    expect(classifyHolding(mf({ name: 'Quant Small Cap Fund - Direct Growth' }))).toBe('equity')
    expect(classifyHolding(mf({ name: 'ICICI Prudential Aggressive Hybrid Fund' }))).toBe('equity')
    expect(classifyHolding(mf({ name: 'SBI Gold Fund - Direct Growth' }))).toBe('gold')
    expect(classifyHolding(mf({ name: 'Sovereign Gold Bond Fund' }))).toBe('gold')
    expect(classifyHolding(mf({ name: 'ICICI Prudential Silver ETF Fund of Fund' }))).toBe('gold')
  })

  it('scheme category field, when present, wins over the name', () => {
    const byCategory = (name: string, schemeCategory: string) =>
      classifyHolding({ ...mf({ name }), schemeCategory } as Holding)
    expect(byCategory('Some Advantage Fund', 'Debt Scheme - Money Market Fund')).toBe('debt')
    expect(byCategory('Some Hybrid Fund', 'Hybrid Scheme - Conservative Hybrid Fund')).toBe('debt')
    expect(byCategory('Some Hybrid Fund', 'Hybrid Scheme - Arbitrage Fund')).toBe('debt')
    expect(byCategory('Some Savings Fund', 'Hybrid Scheme - Equity Savings Fund')).toBe('equity')
    expect(byCategory('Some Liquid Fund', 'Equity Scheme - Large Cap Fund')).toBe('equity')
  })
})

describe('fault 25 — withdrawal taxPaid is the embedded drag, honestly computed', () => {
  const base = {
    strategy: 'three-bucket' as const,
    initialCorpus: 10_000_000, // ₹1Cr — the audit example
    retirementAge: 60,
    planToAge: 85,
    annualLivingExpense: 0,
    annualHealthcareExpense: 0,
    livingInflationPct: 0,
    healthcareInflationPct: 0,
    growthReturnPct: 11,
    incomeReturnPct: 7,
    safetyReturnPct: 5,
    growthTaxDragPct: 10,
    incomeTaxDragPct: 20,
    safetyTaxDragPct: 20,
  }

  it('year-1 tax = Σ bucket × gross return × drag (not the fabricated ~₹10k)', () => {
    const res = simulateWithdrawalPlan(base)
    // No expenses: safety 0, income 30% of ₹1Cr, growth 70%.
    const expected = 3_000_000 * 0.07 * 0.2 + 7_000_000 * 0.11 * 0.1
    expect(expected).toBe(119_000) // ~₹1.1L embedded, as the audit said
    expect(res.rows[0].taxPaid).toBeCloseTo(expected, 6)
    expect(res.taxBasis).toContain('already netted')
  })

  it('zero drag means zero tax; tax reconciles gross vs net growth', () => {
    const noDrag = simulateWithdrawalPlan({
      ...base,
      growthTaxDragPct: 0,
      incomeTaxDragPct: 0,
      safetyTaxDragPct: 0,
    })
    expect(noDrag.rows.every((r) => r.taxPaid === 0)).toBe(true)

    // With no withdrawals, corpus growth + taxPaid = gross growth.
    const res = simulateWithdrawalPlan({ ...base, planToAge: 61 })
    const grossGrowth = 3_000_000 * 0.07 + 7_000_000 * 0.11
    expect(res.rows[0].totalCorpus - base.initialCorpus + res.rows[0].taxPaid).toBeCloseTo(
      grossGrowth,
      4,
    )
  })

  it('five-bucket blended buckets also reconcile', () => {
    const res = simulateWithdrawalPlan({ ...base, strategy: 'five-bucket', planToAge: 61 })
    const part = base.initialCorpus / 5
    const grossGrowth = part * (0.05 + 0.06 + 0.07 + 0.09 + 0.11)
    expect(res.rows[0].totalCorpus - base.initialCorpus + res.rows[0].taxPaid).toBeCloseTo(
      grossGrowth,
      4,
    )
    expect(res.rows[0].taxPaid).toBeGreaterThan(0)
  })
})

describe('fault 29 — NAV glitches cleaned once for vol, drawdown, period returns, groups', () => {
  // Liquid-fund-like series with a permanent 100x restatement in the middle.
  function restatedHistory(): NavPoint[] {
    const hist = dailyNavs('2024-01-01', 400, 28.56, 1.0002)
    for (let i = 200; i < hist.length; i++) hist[i] = { ...hist[i], nav: hist[i].nav * 100 }
    return hist
  }

  it('cleanNavHistory chain-links a 100x restatement and a one-day spike', () => {
    const cleaned = cleanNavHistory(restatedHistory())
    const moves = cleaned.slice(1).map((p, i) => p.nav / cleaned[i].nav - 1)
    expect(Math.max(...moves.map(Math.abs))).toBeLessThan(0.01)
    // End level stays on the original scale, grown by the genuine moves.
    expect(cleaned[cleaned.length - 1].nav).toBeCloseTo(28.56 * Math.pow(1.0002, 398), 4)

    const spike = dailyNavs('2024-01-01', 100, 100, 1.001)
    spike[50] = { ...spike[50], nav: spike[50].nav * 100 }
    const cleanedSpike = cleanNavHistory(spike)
    expect(cleanedSpike[99].nav).toBeCloseTo(100 * Math.pow(1.001, 97), 4)
  })

  it('drawdown and period returns never show -99% from a restatement', () => {
    const stats = riskFromNavHistory(restatedHistory())
    expect(stats.maxDrawdownPct).not.toBeNull()
    expect(stats.maxDrawdownPct!).toBeGreaterThan(-1)
    expect(stats.volatilityPct!).toBeLessThan(5)
    expect(stats.return1y!).toBeGreaterThan(0)
    expect(stats.return1y!).toBeLessThan(20)

    // Reverse restatement (100x down) — the -99% case.
    const down = dailyNavs('2024-01-01', 400, 2856, 1.0002)
    for (let i = 200; i < down.length; i++) down[i] = { ...down[i], nav: down[i].nav / 100 }
    const downStats = riskFromNavHistory(down)
    expect(downStats.maxDrawdownPct!).toBeGreaterThan(-1)
    expect(windowReturnPct(down, 252)!).toBeGreaterThan(0)
    expect(windowReturnPct(down, 252)!).toBeLessThan(20)
  })

  it('group simulation and TWR drawdown are glitch-proof', () => {
    const group = simulateFundGroup(
      [{ name: 'Liquid', weightPct: 100, history: restatedHistory() }],
      'yearly',
    )
    expect(group.worstDrawdownPct!).toBeGreaterThan(-1)
    expect(group.volatilityPct!).toBeLessThan(5)
    expect(group.cagrPct!).toBeGreaterThan(0)
    expect(group.cagrPct!).toBeLessThan(20)

    const h = mf({
      schemeCode: 333,
      units: 1000,
      transactions: [{ date: '2024-01-01', amount: 28_560, units: 1000, nav: 28.56 }],
    })
    const twr = twrSeries([h], { 333: restatedHistory() })
    const dd = drawdownSeries(twr)
    expect(Math.min(...dd.map((p) => p.y))).toBeGreaterThan(-1)
  })
})

describe('fault 32 — vs Nifty labels and history-gated rolling rows', () => {
  it('headline says portfolio vs benchmark explicitly', () => {
    expect(vsNiftyHeadline(3.9, 5.1)).toBe(
      'Your portfolio 1Y +3.9% · Nifty 50 benchmark 1Y +5.1%',
    )
    expect(vsNiftyHeadline(null, 5.1)).toContain('Your portfolio 1Y unavailable')
    expect(vsNiftyHeadline(3.9, null)).toContain('Nifty 50 benchmark unavailable')
    expect(vsNiftyHeadline(null, null)).toContain('unavailable (short history)')
  })

  it('~1 year of recorded history: 1Y shows, 3Y/5Y unavailable with actual span', () => {
    // TWR points Dec 2025 – Dec 2026, index 100 -> 110.
    const start = new Date('2025-12-01T00:00:00').getTime()
    const points = Array.from({ length: 54 }, (_, i) => ({
      x: start + i * 7 * 86400000,
      y: 100 + (10 * i) / 53,
    }))
    const rows = rollingReturnRows(points, { historyStart: '2025-12-01' })
    expect(rows.map((r) => r.period)).toEqual([
      '1Y · last 12 months',
      '3Y · last 3 years',
      '5Y · last 5 years',
    ])
    expect(rows[0].available).toBe(true)
    expect(rows[0].returnPct).toBeCloseTo(10, 0)
    expect(rows[0].reading).toContain('Your portfolio')
    for (const row of rows.slice(1)) {
      expect(row.available).toBe(false)
      expect(row.returnPct).toBeNull()
      expect(row.reading).toContain('Unavailable')
      expect(row.reading).toContain('Dec 2025')
      expect(row.reading).toContain('Dec 2026')
    }
  })

  it('pre-ownership points never manufacture a 3Y/5Y history', () => {
    // Fund/TWR points exist from 2021, but the user only started Dec 2025.
    const start = new Date('2021-01-01T00:00:00').getTime()
    const points = Array.from({ length: 312 }, (_, i) => ({
      x: start + i * 7 * 86400000,
      y: 100 * Math.pow(1.002, i),
    }))
    const rows = rollingReturnRows(points, { historyStart: '2025-12-01' })
    expect(rows[1].available).toBe(false)
    expect(rows[2].available).toBe(false)
    expect(rows[1].reading).toContain('Dec 2025')
  })

  it('full history unlocks 3Y/5Y with cumulative returns', () => {
    const start = new Date('2020-01-01T00:00:00').getTime()
    const points = Array.from({ length: 365 }, (_, i) => ({
      x: start + i * 7 * 86400000,
      y: 100 * Math.pow(1.0015, i),
    }))
    const rows = rollingReturnRows(points, { historyStart: '2020-01-01' })
    expect(rows.every((r) => r.available)).toBe(true)
    expect(rows[2].returnPct!).toBeGreaterThan(rows[0].returnPct!)
  })
})
