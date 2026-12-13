import { describe, expect, it } from 'vitest'
import {
  isBuyListRowBoughtFromStatement,
  march2027PlanActive,
  monthlyBuyList,
  plannedMonthlyInvesting,
  type BuyListRow,
} from '../buyList'
import { computeMoneySaver, maturityAlerts, taxCalendar } from '../moneySaver'
import { detectMissedSips } from '../sipMissed'
import { extractSipsFromHoldings, totalMonthlySip, upcomingSipsNext30Days } from '../sips'
import type { Holding, SipEntry, Tx } from '../types'

/**
 * Batch 4a — faults 19, 20, 24 (fault list 14 Dec 2026).
 * Audit examples: single systematic purchase, ₹5k+₹3k SIPs collapsing,
 * weekly ₹2,500 counted as ₹2,500/mo, Home headline vs list, past Done
 * dates, Payday "all Bought" for future SIPs, Money Saver hero
 * double-count, FD TDS ₹5,000 interest → phantom ₹500, RD ₹60,000
 * invested → ~₹7.4L maturity, ₹50k plan assumed forever, ₹100 test buy
 * marking a ₹10,000 row bought.
 */

const AS_OF = new Date('2026-12-14T12:00:00')

const holding = (patch: Partial<Holding>): Holding => ({
  id: 'h1',
  name: 'Parag Parikh Flexi Cap Fund-Direct Plan-Growth',
  assetType: 'mf',
  invested: 100_000,
  currentValue: 110_000,
  units: 1000,
  snapshotDate: '2026-12-13',
  source: 'cas',
  transactions: [],
  ...patch,
})

const tx = (date: string, amount: number, description = 'Systematic Investment'): Tx => ({
  date,
  amount,
  description,
})

describe('Fault 19 — SIP detection needs ≥2 instalments and a cadence', () => {
  it('one systematic purchase in 120 days is not an active SIP', () => {
    const h = holding({ transactions: [tx('2026-11-05', 5_000)] })
    expect(extractSipsFromHoldings([h], AS_OF)).toEqual([])
  })

  it('STP-in never counts, even repeated monthly', () => {
    const h = holding({
      transactions: [
        tx('2026-10-05', 5_000, 'Systematic Transfer Plan In'),
        tx('2026-11-05', 5_000, 'Systematic Transfer In'),
        tx('2026-12-05', 5_000, 'STP In'),
      ],
    })
    expect(extractSipsFromHoldings([h], AS_OF)).toEqual([])
  })

  it('₹5,000 + ₹3,000 SIPs on one holding are two streams, summed', () => {
    const h = holding({
      transactions: [
        tx('2026-10-05', 5_000),
        tx('2026-11-05', 5_000),
        tx('2026-12-05', 5_000),
        tx('2026-10-15', 3_000),
        tx('2026-11-15', 3_000),
        tx('2026-12-15', 3_000), // future vs asOf — ignored, stream still active
      ],
    })
    const sips = extractSipsFromHoldings([h], AS_OF)
    expect(sips).toHaveLength(2)
    expect(totalMonthlySip(sips)).toBe(8_000)
    expect(sips.map((s) => s.instalmentAmount).sort()).toEqual([3_000, 5_000])
  })

  it('weekly ₹2,500 normalises to ₹10,833/mo, not ₹2,500/mo', () => {
    const h = holding({
      transactions: [
        tx('2026-11-23', 2_500),
        tx('2026-11-30', 2_500),
        tx('2026-12-07', 2_500),
        tx('2026-12-14', 2_500),
      ],
    })
    const sips = extractSipsFromHoldings([h], AS_OF)
    expect(sips).toHaveLength(1)
    expect(sips[0].frequency).toBe('weekly')
    expect(sips[0].instalmentAmount).toBe(2_500)
    expect(sips[0].amount).toBe(Math.round((2_500 * 52) / 12)) // 10,833
    expect(totalMonthlySip(sips)).toBe(10_833)
  })

  it('fortnightly ×26/12 and quarterly /3 normalise', () => {
    const fort = holding({
      id: 'f',
      transactions: [tx('2026-11-16', 4_000), tx('2026-11-30', 4_000), tx('2026-12-14', 4_000)],
    })
    const qtr = holding({
      id: 'q',
      name: 'UTI Nifty 50 Index Fund-Direct Plan-Growth',
      transactions: [tx('2026-06-10', 15_000), tx('2026-09-10', 15_000), tx('2026-12-10', 15_000)],
    })
    const sips = extractSipsFromHoldings([fort, qtr], AS_OF)
    const byId = Object.fromEntries(sips.map((s) => [s.holdingId, s]))
    expect(byId.f.frequency).toBe('fortnightly')
    expect(byId.f.amount).toBe(Math.round((4_000 * 26) / 12)) // 8,667
    expect(byId.q.frequency).toBe('quarterly')
    expect(byId.q.amount).toBe(5_000)
  })

  it('expires ~45 days after the last expected instalment', () => {
    // Monthly, last instalment 5 Sep → expected 5 Oct → expired after 19 Nov.
    const stopped = holding({
      transactions: [tx('2026-07-05', 5_000), tx('2026-08-05', 5_000), tx('2026-09-05', 5_000)],
    })
    expect(extractSipsFromHoldings([stopped], AS_OF)).toEqual([])
    // Last instalment 5 Nov → expected 5 Dec → still active on 14 Dec
    // (within the 45-day grace; missed-SIP check reports it separately).
    const late = holding({
      transactions: [tx('2026-09-05', 5_000), tx('2026-10-05', 5_000), tx('2026-11-05', 5_000)],
    })
    const sips = extractSipsFromHoldings([late], AS_OF)
    expect(sips).toHaveLength(1)
    expect(sips[0].nextDueDate).toBe('2026-12-05')
  })
})

describe('Fault 19 — Home headline, list and See-all agree', () => {
  const holdings = [
    holding({
      id: 'a',
      transactions: [tx('2026-10-06', 2_000), tx('2026-11-06', 2_000), tx('2026-12-06', 2_000)],
    }),
    holding({
      id: 'b',
      name: 'UTI Nifty 50 Index Fund-Direct Plan-Growth',
      transactions: [tx('2026-10-20', 4_100), tx('2026-11-20', 4_100)],
    }),
    holding({
      id: 'w',
      name: 'Quant Small Cap Fund-Direct Plan-Growth',
      transactions: [tx('2026-11-30', 2_500), tx('2026-12-07', 2_500), tx('2026-12-14', 2_500)],
    }),
  ]
  const sips = extractSipsFromHoldings(holdings, AS_OF)

  it('headline sums exactly the listed instalments in the next 30 days', () => {
    const upcoming = upcomingSipsNext30Days(sips, AS_OF)
    // ₹2,000 due 6 Jan + ₹4,100 due 20 Dec + weekly ₹2,500 × 5
    // (21, 28 Dec, 4, 11 Jan — 14 Dec is today, already received, so the
    // next weekly instalments are 21/28 Dec + 4/11 Jan = 4) — assert the
    // invariant directly: every entry is within 30 days, none in the past.
    for (const u of upcoming) {
      expect(u.dueDate >= '2026-12-14').toBe(true)
      expect(u.dueDate <= '2027-01-13').toBe(true)
      expect(u.amount).toBe(u.sip.instalmentAmount)
    }
    const headline = upcoming.reduce((sum, u) => sum + u.amount, 0)
    expect(headline).toBe(2_000 + 4_100 + 4 * 2_500)
  })

  it('no past Done dates: a paid instalment rolls to the next due date', () => {
    const summary = detectMissedSips(holdings, sips, {
      asOf: '2026-12-14',
      excludedHoldingIds: [],
    })
    for (const item of summary.items) {
      if (item.status === 'done') expect(item.nextDueDate > '2026-12-14').toBe(true)
    }
    const a = summary.items.find((i) => i.sip.holdingId === 'a')
    // 6 Dec instalment received → next expected is 6 Jan, shown upcoming,
    // never as a past "Done" date.
    expect(a?.status).toBe('upcoming')
    expect(a?.nextDueDate).toBe('2027-01-06')

    // Manual monthly SIP paid this month: done, but next due rolls forward.
    const manual: SipEntry = {
      id: 'm1', holdingId: 'a', name: 'Parag', amount: 2_000,
      dayOfMonth: 6, active: true, source: 'manual',
    }
    const manualSummary = detectMissedSips(holdings, [manual], {
      asOf: '2026-12-14',
      excludedHoldingIds: [],
    })
    expect(manualSummary.items[0].status).toBe('done')
    expect(manualSummary.items[0].nextDueDate).toBe('2027-01-06')
    // Monthly commitment is normalised, matching totalMonthlySip.
    expect(summary.totalMonthlyCommitment).toBe(totalMonthlySip(sips))
  })

  it('Payday does not say Bought for a SIP due next month', () => {
    const plan = monthlyBuyList(holdings, sips, { asOf: '2026-12-14' })
    const rowA = plan.rows.find((r) => r.fund.includes('Parag'))
    expect(rowA?.nextDueDate).toBe('2027-01-06')
    // December instalment landed 6 Dec, but the upcoming (6 Jan)
    // instalment is not bought yet.
    expect(isBuyListRowBoughtFromStatement(rowA!, holdings, sips, '2026-12-14').bought).toBe(false)
  })
})

describe('Fault 20 — Money Saver hero, FD TDS, RD maturity', () => {
  const gainer = holding({
    id: 'g1',
    name: 'UTI Nifty 50 Index Fund-Direct Plan-Growth',
    units: 100,
    nav: 200,
    invested: 10_000,
    currentValue: 20_000,
    transactions: [{ date: '2024-01-01', amount: 10_000, units: 100, nav: 100 }],
  })
  const loser = holding({
    id: 'l1',
    name: 'Quant Small Cap Fund-Direct Plan-Growth',
    units: 100,
    nav: 80,
    invested: 10_000,
    currentValue: 8_000,
    transactions: [{ date: '2026-06-01', amount: 10_000, units: 100, nav: 100 }],
  })

  it('hero separates recurring leak/yr from one-off tax saving', () => {
    const r = computeMoneySaver({
      holdings: [
        holding({
          id: 'r1',
          name: 'Quant Small Cap Fund-Regular Plan-Growth',
          currentValue: 200_000,
          transactions: [],
        }),
        gainer,
      ],
      goals: [],
      allocations: {},
      asOf: '2026-12-14',
    })
    expect(r.heroRecurringPerYear).toBeCloseTo(1_500, 5) // 0.75% of ₹2L, every year
    expect(r.heroOneOffSaving).toBeCloseTo(1_300, 5) // ₹10,000 gain × 13%, once
    expect(r.heroEstSavingPerYear).toBeCloseTo(1_500, 5) // never 2,800/yr
  })

  it('loss saving does not double-count gain the harvest exempts', () => {
    // ₹10,000 LTCG fully inside the ₹1.25L exemption + ₹2,000 ST loss.
    // Old hero counted harvest ₹1,300 AND loss saving ₹260 on the same
    // ₹10,000 pool. Netted: loss saving ₹0.
    const tax = taxCalendar(
      { holdings: [gainer, loser], goals: [], allocations: {}, asOf: '2026-12-14' },
      '2026-12-14',
    )
    expect(tax.harvest.planTaxSaved).toBeCloseTo(1_300, 5)
    expect(tax.estLossBookingSaving).toBeCloseTo(0, 5)
  })

  it('loss saving still counts against gain above the exemption', () => {
    // ₹2,00,000 LTCG: ₹1,25,000 harvestable tax-free, ₹75,000 taxable
    // pool remains for the ₹2,000 ST loss → ₹260 saving.
    const bigGainer = holding({
      id: 'g2',
      name: 'UTI Nifty 50 Index Fund-Direct Plan-Growth',
      units: 1000,
      nav: 300,
      invested: 100_000,
      currentValue: 300_000,
      transactions: [{ date: '2024-01-01', amount: 100_000, units: 1000, nav: 100 }],
    })
    const tax = taxCalendar(
      { holdings: [bigGainer, loser], goals: [], allocations: {}, asOf: '2026-12-14' },
      '2026-12-14',
    )
    expect(tax.harvest.planGain).toBeCloseTo(125_000, 5)
    expect(tax.estLossBookingSaving).toBeCloseTo(260, 5)
  })

  it('FD TDS: ₹5,000 interest → ₹0, above ₹40,000 → rate on full interest', () => {
    const fdSmall = holding({
      id: 'fd1',
      name: 'Kotak FD',
      assetType: 'fd',
      invested: 100_000,
      currentValue: 102_500,
      interestRatePct: 5, // ₹5,000/yr interest
      transactions: [],
    })
    const fdBig = holding({
      id: 'fd2',
      name: 'HDFC FD',
      assetType: 'fd',
      invested: 1_000_000,
      currentValue: 1_035_000,
      interestRatePct: 7, // ₹70,000/yr interest
      transactions: [],
    })
    const tax = taxCalendar(
      { holdings: [fdSmall, fdBig], goals: [], allocations: {}, asOf: '2026-12-14' },
      '2026-12-14',
    )
    const byId = Object.fromEntries(tax.fdTds.map((r) => [r.holdingId, r]))
    expect(byId.fd1.estYearlyInterest).toBeCloseTo(5_000, 5)
    expect(byId.fd1.belowTdsThreshold).toBe(true)
    expect(byId.fd1.estTds).toBe(0) // was phantom ₹500
    expect(byId.fd2.belowTdsThreshold).toBe(false)
    expect(byId.fd2.estTds).toBeCloseTo(7_000, 5) // 10% of full ₹70,000
    expect(tax.totalEstFdTds).toBeCloseTo(7_000, 5)
  })

  it('RD maturity: ₹60,000 invested with unknown instalment is not ~₹7.4L', () => {
    const rd = holding({
      id: 'rd1',
      name: 'SBI RD',
      assetType: 'rd',
      invested: 60_000,
      currentValue: 61_500,
      interestRatePct: 6.5,
      tenureMonths: 12,
      purchaseDate: '2026-01-01',
      maturityDate: '2027-01-01',
      transactions: [],
      // monthlyContribution deliberately absent — unknown instalment
    })
    const { rows } = maturityAlerts([rd], '2026-12-14')
    expect(rows).toHaveLength(1)
    expect(rows[0].instalmentUnknown).toBe(true)
    expect(rows[0].monthlyInstalment).toBeNull()
    expect(rows[0].amountIsEstimate).toBe(false)
    expect(rows[0].interest).toBeNull()
    expect(rows[0].amount).toBe(61_500) // current value, labelled unknown
  })

  it('RD maturity with a recorded instalment still estimates', () => {
    const rd = holding({
      id: 'rd2',
      name: 'SBI RD',
      assetType: 'rd',
      invested: 55_000,
      currentValue: 56_000,
      interestRatePct: 6.5,
      tenureMonths: 12,
      monthlyContribution: 5_000,
      purchaseDate: '2026-01-01',
      maturityDate: '2027-01-01',
      transactions: [],
    })
    const { rows } = maturityAlerts([rd], '2026-12-14')
    expect(rows[0].instalmentUnknown).toBe(false)
    expect(rows[0].monthlyInstalment).toBe(5_000)
    expect(rows[0].amountIsEstimate).toBe(true)
    expect(rows[0].amount).toBeGreaterThan(60_000)
    expect(rows[0].amount).toBeLessThan(65_000)
  })
})

describe('Fault 24 — March-2027 plan window and bought matching', () => {
  const sip: SipEntry = {
    id: 's1',
    holdingId: 'h1',
    name: 'Parag Parikh Flexi Cap',
    amount: 8_000,
    instalmentAmount: 8_000,
    frequency: 'monthly',
    dayOfMonth: 5,
    active: true,
    source: 'cas',
  }

  it('₹50,000 plan applies only Mar 2027 – Feb 2029', () => {
    expect(march2027PlanActive('2027-02-28')).toBe(false)
    expect(march2027PlanActive('2027-03-01')).toBe(true)
    expect(march2027PlanActive('2029-02-28')).toBe(true)
    expect(march2027PlanActive('2029-03-01')).toBe(false)
    expect(march2027PlanActive('2030-06-01')).toBe(false)

    const inWindow = monthlyBuyList([], [sip], { asOf: '2028-06-01' })
    expect(inWindow.isPlanWindow).toBe(true)
    expect(inWindow.total).toBe(50_000)

    for (const asOf of ['2029-03-01', '2029-12-01', '2030-06-01']) {
      const after = monthlyBuyList([], [sip], { asOf })
      expect(after.isPlanWindow).toBe(false)
      expect(after.isPrePlan).toBe(false)
      expect(after.total).toBe(8_000) // detected SIPs, not ₹50,000 forever
      expect(after.note).toContain('window has ended')
    }

    expect(plannedMonthlyInvesting([sip], '2028-06-01')).toBe(50_000)
    expect(plannedMonthlyInvesting([sip], '2030-06-01')).toBe(8_000)
    expect(plannedMonthlyInvesting([sip], '2026-12-14')).toBe(8_000)
  })

  const row: BuyListRow = {
    id: 'bl-uti',
    fund: 'UTI Nifty 50 Index',
    goalTag: 'Marriage · index core',
    amount: 10_000,
    schemeCode: 120716,
  }
  const uti = (transactions: Tx[]) =>
    holding({
      id: 'uti',
      name: 'UTI Nifty 50 Index Fund-Direct Plan-Growth',
      schemeCode: 120716,
      transactions,
    })

  it('₹100 test buy does not mark a ₹10,000 row bought', () => {
    const h = uti([{ date: '2027-03-10', amount: 100, description: 'Purchase' }])
    expect(isBuyListRowBoughtFromStatement(row, [h], [], '2027-03-14').bought).toBe(false)
  })

  it('amount match within ±1% in the same calendar month marks bought', () => {
    const exact = uti([{ date: '2027-03-07', amount: 10_000, description: 'Purchase' }])
    expect(isBuyListRowBoughtFromStatement(row, [exact], [], '2027-03-14').bought).toBe(true)
    const within = uti([{ date: '2027-03-07', amount: 9_950, description: 'Purchase' }])
    expect(isBuyListRowBoughtFromStatement(row, [within], [], '2027-03-14').bought).toBe(true)
    const outside = uti([{ date: '2027-03-07', amount: 9_800, description: 'Purchase' }])
    expect(isBuyListRowBoughtFromStatement(row, [outside], [], '2027-03-14').bought).toBe(false)
  })

  it('last month’s instalment does not mark this month’s row bought', () => {
    const h = uti([{ date: '2027-02-25', amount: 10_000, description: 'Purchase' }])
    expect(isBuyListRowBoughtFromStatement(row, [h], [], '2027-03-14').bought).toBe(false)
  })

  it('STP-in does not mark a row bought', () => {
    const h = uti([{ date: '2027-03-07', amount: 10_000, description: 'Systematic Transfer In' }])
    expect(isBuyListRowBoughtFromStatement(row, [h], [], '2027-03-14').bought).toBe(false)
  })
})
