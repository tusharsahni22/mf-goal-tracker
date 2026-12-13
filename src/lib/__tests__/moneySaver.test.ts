import { describe, expect, it } from 'vitest'
import {
  computeMoneySaver,
  emergencyGap,
  fundHealth,
  goalRescue,
  insuranceMultiple,
  maturityAlerts,
  nomineeCheck,
  overlapGroups,
  ppfMaturityDate,
  regularDirectLeak,
  taxCalendar,
  type MoneySaverInput,
} from '../moneySaver'
import type { Goal, Holding } from '../types'

const AS_OF = '2026-12-13'

const mf = (patch: Partial<Holding>): Holding => ({
  id: 'h1',
  name: 'Parag Parikh Flexi Cap Fund-Direct Plan-Growth',
  assetType: 'mf',
  invested: 10_000,
  currentValue: 12_000,
  snapshotDate: '2026-12-01',
  source: 'cas',
  ...patch,
})

const base = (patch: Partial<MoneySaverInput>): MoneySaverInput => ({
  holdings: [],
  goals: [],
  allocations: {},
  asOf: AS_OF,
  ...patch,
})

describe('Money saver — Regular → Direct leak', () => {
  it('flags explicit Regular and no-Direct names, estimates leak at the labelled gap', () => {
    const holdings = [
      mf({ id: 'd1' }),
      mf({ id: 'r1', name: 'Quant Small Cap Fund-Regular Plan-Growth', currentValue: 200_000 }),
      mf({ id: 'u1', name: 'HDFC Liquid Fund', currentValue: 100_000 }),
      mf({ id: 'z1', name: 'Old Regular Fund', currentValue: 0 }),
    ]
    const leak = regularDirectLeak(holdings, [], {})
    expect(leak.directCount).toBe(1)
    expect(leak.rows).toHaveLength(2)
    expect(leak.rows[0].holdingId).toBe('r1')
    expect(leak.rows[0].explicitRegular).toBe(true)
    expect(leak.rows[0].estLeakPerYear).toBeCloseTo(1_500, 5) // 0.75% of ₹2L
    expect(leak.rows[1].explicitRegular).toBe(false)
    expect(leak.totalEstLeakPerYear).toBeCloseTo(2_250, 5)
  })

  it('all Direct → zero leak', () => {
    const leak = regularDirectLeak([mf({})], [], {})
    expect(leak.rows).toHaveLength(0)
    expect(leak.totalEstLeakPerYear).toBe(0)
  })
})

describe('Money saver — tax calendar + loss harvest', () => {
  const gainer = mf({
    id: 'g1',
    name: 'UTI Nifty 50 Index Fund-Direct Plan-Growth',
    units: 100,
    nav: 200,
    invested: 10_000,
    currentValue: 20_000,
    transactions: [{ date: '2024-01-01', amount: 10_000, units: 100, nav: 100 }],
  })
  const loser = mf({
    id: 'l1',
    name: 'Quant Small Cap Fund-Direct Plan-Growth',
    units: 100,
    nav: 80,
    invested: 10_000,
    currentValue: 8_000,
    transactions: [{ date: '2026-06-01', amount: 10_000, units: 100, nav: 100 }],
  })
  const fd: Holding = {
    id: 'fd1',
    name: 'Kotak FD',
    assetType: 'fd',
    invested: 100_000,
    currentValue: 103_000,
    snapshotDate: '2026-12-01',
    source: 'manual',
    interestRatePct: 7.1,
    tenureMonths: 12,
    purchaseDate: '2026-06-01',
    maturityDate: '2027-06-01',
  }

  it('exemption, unrealised split, losses, FD TDS and calendar dates', () => {
    const tax = taxCalendar(base({ holdings: [gainer, loser, fd] }), AS_OF)
    expect(tax.fyLabel).toBe('FY 2026-27')
    expect(tax.exemptionRemaining).toBe(125_000)
    expect(tax.unrealisedLtcg).toBeCloseTo(10_000, 5)
    expect(tax.unrealisedStcg).toBeCloseTo(-2_000, 5)
    expect(tax.totalStLoss).toBeCloseTo(-2_000, 5)
    expect(tax.losses).toHaveLength(1)
    // Fault 20 netting: the ₹10,000 LTCG is fully harvestable tax-free
    // under the exemption, so the ST loss has no taxable pool left to
    // offset — saving is ₹0, not the old double-counted ₹260.
    expect(tax.estLossBookingSaving).toBeCloseTo(0, 5)
    expect(tax.harvest.bestCandidate?.holdingId).toBe('g1')
    expect(tax.harvest.bestCandidate?.taxSaved).toBeCloseTo(1_300, 5) // ₹10,000 × 13% incl. cess
    expect(tax.fdTds).toHaveLength(1)
    expect(tax.fdTds[0].estYearlyInterest).toBeCloseTo(7_100, 5)
    // Fault 20: ₹7,100 interest is below the ₹40,000/yr TDS threshold.
    expect(tax.fdTds[0].belowTdsThreshold).toBe(true)
    expect(tax.totalEstFdTds).toBe(0)
    expect(tax.nextAdvanceTaxDate).toBe('2026-12-15')
    expect(tax.fyEndDate).toBe('2027-03-31')
    expect(tax.daysToFyEnd).toBeGreaterThan(100)
  })

  it('FD without a rate cannot be estimated — null, not invented', () => {
    const tax = taxCalendar(base({ holdings: [{ ...fd, interestRatePct: undefined }] }), AS_OF)
    expect(tax.fdTds[0].estTds).toBeNull()
    expect(tax.totalEstFdTds).toBe(0)
  })
})

describe('Money saver — nominee check', () => {
  it('counts MF folios and other holdings, lists only the missing', () => {
    const holdings = [
      mf({ id: 'a', folio: '111 / 0', currentValue: 50_000 }),
      mf({ id: 'b', name: 'UTI Nifty 50 Index Fund-Direct Plan-Growth', folio: '111/0', currentValue: 30_000 }),
      mf({ id: 'c', name: 'Quant Small Cap Fund-Direct Plan-Growth', folio: '222', currentValue: 40_000 }),
      {
        id: 'fd1', name: 'Kotak FD', assetType: 'fd', invested: 10_000, currentValue: 10_500,
        snapshotDate: '2026-12-01', source: 'manual',
      } as Holding,
      {
        id: 'fd2', name: 'HDFC FD', assetType: 'fd', invested: 10_000, currentValue: 10_500,
        snapshotDate: '2026-12-01', source: 'manual', nominee: 'Mother',
      } as Holding,
    ]
    const check = nomineeCheck(base({ holdings, nominees: { '111/0': 'Father' } }))
    expect(check.mfFolioTotal).toBe(2)
    expect(check.mfFolioDone).toBe(1)
    expect(check.otherTotal).toBe(2)
    expect(check.otherDone).toBe(1)
    expect(check.missing.map((m) => m.holdingId).sort()).toEqual(['c', 'fd1'])
  })
})

describe('Money saver — fund health', () => {
  it('watch when behind inflation after a year, keep when ahead, honest otherwise', () => {
    const rows = fundHealth(
      base({
        holdings: [
          mf({
            id: 'watch', name: 'ICICI Prudential Technology Fund-Direct Plan-Growth',
            units: 100, nav: 90, invested: 10_000, currentValue: 9_000,
            transactions: [{ date: '2023-01-01', amount: 10_000, units: 100, nav: 100 }],
          }),
          mf({
            id: 'keep', units: 100, nav: 200, invested: 10_000, currentValue: 20_000,
            transactions: [{ date: '2023-01-01', amount: 10_000, units: 100, nav: 100 }],
          }),
          mf({
            id: 'early', name: 'SBI Midcap Fund-Direct Plan-Growth',
            units: 100, nav: 90, invested: 10_000, currentValue: 9_000,
            transactions: [{ date: '2026-10-01', amount: 10_000, units: 100, nav: 100 }],
          }),
          mf({ id: 'none', name: 'HDFC Liquid Fund-Direct Plan-Growth', transactions: [] }),
        ],
      }),
      AS_OF,
    )
    const byId = Object.fromEntries(rows.map((r) => [r.holdingId, r]))
    expect(byId.watch.verdict).toBe('watch')
    expect(byId.watch.switchCost).not.toBeNull()
    expect(byId.keep.verdict).toBe('keep')
    expect(byId.early.verdict).toBe('too-early')
    expect(byId.none.verdict).toBe('no-history')
    expect(rows[0].holdingId).toBe('watch') // watch sorts first
  })
})

describe('Money saver — overlap detector', () => {
  it('groups same scheme across folios, distinguished by goal not folio', () => {
    const goals: Goal[] = [
      { id: 'g1', name: 'Retirement', targetAmount: 1_000_000, targetDate: '2040-01-01' },
      { id: 'g2', name: 'Marriage', targetAmount: 500_000, targetDate: '2030-01-01' },
    ]
    const groups = overlapGroups(
      base({
        goals,
        allocations: { a: { g1: 100 }, b: { g2: 100 } },
        holdings: [
          mf({ id: 'a', schemeCode: 123, folio: '111', currentValue: 60_000 }),
          mf({ id: 'b', schemeCode: 123, folio: '222', currentValue: 40_000 }),
          mf({ id: 'c', name: 'UTI Nifty 50 Index Fund-Direct Plan-Growth', schemeCode: 999 }),
        ],
      }),
    )
    expect(groups).toHaveLength(1)
    expect(groups[0].count).toBe(2)
    expect(groups[0].totalCurrent).toBe(100_000)
    expect(groups[0].rows.map((r) => r.context).sort()).toEqual(['Marriage', 'Retirement'])
  })
})

describe('Money saver — maturity alerts', () => {
  it('FD/RD amounts estimated, PPF date from opened FY rule, sorted soonest first', () => {
    expect(ppfMaturityDate('2020-04-05')).toBe('2036-03-31')
    expect(ppfMaturityDate('2020-02-05')).toBe('2035-03-31')
    expect(ppfMaturityDate('2020-04-05', 1)).toBe('2041-03-31')

    const { rows, missingDateCount } = maturityAlerts(
      [
        {
          id: 'ppf1', name: 'PPF', assetType: 'ppf', invested: 50_000, currentValue: 55_000,
          snapshotDate: '2026-12-01', source: 'manual', purchaseDate: '2020-04-05',
        },
        {
          id: 'fd1', name: 'Kotak FD', assetType: 'fd', invested: 100_000, currentValue: 103_000,
          snapshotDate: '2026-12-01', source: 'manual', interestRatePct: 7.1,
          tenureMonths: 12, purchaseDate: '2026-06-01', maturityDate: '2027-06-01',
        },
        {
          id: 'rd1', name: 'SBI RD', assetType: 'rd', invested: 5_000, currentValue: 5_100,
          snapshotDate: '2026-12-01', source: 'manual', interestRatePct: 6.5,
          tenureMonths: 12, monthlyContribution: 5_000,
          purchaseDate: '2026-01-01', maturityDate: '2027-01-01',
        },
        {
          id: 'fd2', name: 'Mystery FD', assetType: 'fd', invested: 10_000, currentValue: 10_200,
          snapshotDate: '2026-12-01', source: 'manual',
        },
      ],
      AS_OF,
    )
    expect(rows.map((r) => r.holdingId)).toEqual(['rd1', 'fd1', 'ppf1'])
    expect(rows[0].amountIsEstimate).toBe(true)
    expect(rows[0].amount).toBeGreaterThan(60_000)
    expect(rows[1].interest).toBeGreaterThan(7_000)
    expect(rows[2].maturityDate).toBe('2036-03-31')
    expect(rows[2].amountIsEstimate).toBe(false)
    expect(missingDateCount).toBe(1)
  })
})

describe('Money saver — emergency + insurance gap', () => {
  const goals: Goal[] = [
    { id: 'e1', name: 'Emergency fund', targetAmount: 1_000_000, targetDate: '2027-12-31' },
  ]
  const holdings = [
    mf({ id: 'liq', name: 'HDFC Liquid Fund-Direct Plan-Growth', invested: 290_000, currentValue: 300_000 }),
  ]

  it('months of cover only when expenses are actually set', () => {
    const withExp = emergencyGap(base({ goals, holdings, allocations: { liq: { e1: 100 } }, monthlyExpense: 50_000 }))
    expect(withExp.monthsCover).toBeCloseTo(6, 5)
    expect(withExp.gapToTargetMonths).toBe(0)

    const without = emergencyGap(base({ goals, holdings, allocations: { liq: { e1: 100 } }, monthlyExpense: null }))
    expect(without.monthsCover).toBeNull()
    expect(without.gapToTargetMonths).toBeNull()
    expect(without.progressPct).toBeCloseTo(30, 5)
  })

  it('insurance multiple needs both cover and take-home', () => {
    expect(insuranceMultiple(10_000_000, 85_000)).toBeCloseTo(9.8, 1)
    expect(insuranceMultiple(null, 85_000)).toBeNull()
    expect(insuranceMultiple(10_000_000, null)).toBeNull()
  })
})

describe('Money saver — goal rescue', () => {
  it('behind goals get extra SIP; funded goals are excluded', () => {
    const goals: Goal[] = [
      { id: 's1', name: 'Sister Marriage', targetAmount: 1_500_000, targetDate: '2027-02-28', monthlySip: 0 },
      { id: 'm1', name: 'Marriage', targetAmount: 1_500_000, targetDate: '2030-03-31', monthlySip: 1_000 },
      { id: 'done', name: 'Done goal', targetAmount: 100_000, targetDate: '2027-01-31', monthlySip: 0 },
    ]
    const holdings = [
      mf({ id: 'a', invested: 480_000, currentValue: 500_000 }),
      mf({ id: 'b', name: 'UTI Nifty 50 Index Fund-Direct Plan-Growth', invested: 70_000, currentValue: 75_000 }),
      mf({ id: 'c', name: 'HDFC Liquid Fund-Direct Plan-Growth', invested: 100_000, currentValue: 110_000 }),
    ]
    const rows = goalRescue(
      base({ goals, holdings, allocations: { a: { s1: 100 }, b: { m1: 100 }, c: { done: 100 } } }),
    )
    expect(rows.map((r) => r.goalId)).toEqual(['s1', 'm1'])
    expect(rows[0].currentSip).toBe(0)
    expect(rows[0].extraSip).toBeGreaterThan(0)
    expect(rows[0].extendMonths).toBeNull()
    expect(rows[1].extraSip).toBeGreaterThan(0)
    expect(rows[1].extendMonths).toBeGreaterThan(0)
  })
})

describe('Money saver — whole screen', () => {
  it('hero separates recurring leak/yr from one-off tax saving (fault 20)', () => {
    const r = computeMoneySaver(
      base({
        holdings: [
          mf({ id: 'r1', name: 'Quant Small Cap Fund-Regular Plan-Growth', currentValue: 200_000 }),
          mf({
            id: 'g1', name: 'UTI Nifty 50 Index Fund-Direct Plan-Growth',
            units: 100, nav: 200, invested: 10_000, currentValue: 20_000,
            transactions: [{ date: '2024-01-01', amount: 10_000, units: 100, nav: 100 }],
          }),
        ],
      }),
    )
    expect(r.heroRecurringPerYear).toBeCloseTo(1_500, 5)
    expect(r.heroOneOffSaving).toBeCloseTo(1_300, 5)
    expect(r.heroEstSavingPerYear).toBeCloseTo(1_500, 5)
    expect(r.asOf).toBe(AS_OF)
  })

  it('empty state is honest zeros, no invented figures', () => {
    const r = computeMoneySaver(base({}))
    expect(r.heroRecurringPerYear).toBe(0)
    expect(r.heroOneOffSaving).toBe(0)
    expect(r.heroEstSavingPerYear).toBe(0)
    expect(r.regularLeak.rows).toHaveLength(0)
    expect(r.nominee.missing).toHaveLength(0)
    expect(r.fundHealth).toHaveLength(0)
    expect(r.overlap).toHaveLength(0)
    expect(r.maturity.rows).toHaveLength(0)
    expect(r.rescue).toHaveLength(0)
    expect(r.emergency.monthsCover).toBeNull()
  })
})
