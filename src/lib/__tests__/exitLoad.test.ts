import { describe, expect, it } from 'vitest'
import { parseExitLoadText, rateForDaysHeld } from '../exitLoad'
import { redeemPreview, redeemTaxSplitPlan } from '../tax'
import type { Holding } from '../types'

describe('parseExitLoadText', () => {
  it('parses Parag Parikh tiered exit load without confusing 10% free allowance with 10% load', () => {
    const rule = parseExitLoadText(
      'For units above 10% of the investment, exit load of 2% if redeemed within 365 days and 1% if redeemed after 365 days but on or before 730 days.',
    )
    expect(rule.freePct).toBe(10)
    expect(rule.tiers).toEqual([
      { pct: 2, minDays: 0, maxDays: 365 },
      { pct: 1, minDays: 365, maxDays: 730 },
    ])
    expect(rateForDaysHeld(rule, 100)).toBe(2)
    expect(rateForDaysHeld(rule, 400)).toBe(1)
    expect(rateForDaysHeld(rule, 800)).toBe(0)
  })

  it('parses short-window exit load and Nil', () => {
    const icici = parseExitLoadText('Exit load of 1% if redeemed within 15 days')
    expect(rateForDaysHeld(icici, 10)).toBe(1)
    expect(rateForDaysHeld(icici, 20)).toBe(0)

    const nil = parseExitLoadText('Nil')
    expect(nil.tiers).toEqual([])
    expect(rateForDaysHeld(nil, 5)).toBe(0)
  })

  it('uses CAS sell history in last 365 days to compute remaining free exit-load allowance', () => {
    const rule = parseExitLoadText(
      'For units above 10% of the investment, exit load of 2% if redeemed within 365 days and 1% if redeemed after 365 days but on or before 730 days.',
    )
    const baseHolding: Holding = {
      id: 'pp',
      name: 'Parag Parikh Flexi Cap Fund',
      invested: 20000,
      currentValue: 20000,
      units: 200,
      nav: 100,
      snapshotDate: '2026-12-03',
      source: 'cas',
      transactions: [{ date: '2026-06-01', amount: 20000, units: 200, nav: 100 }],
    }
    const fresh = redeemPreview(baseHolding, 200, { asOf: '2026-12-03', exitLoadRule: rule })
    // 0 prior sells -> 10% (20 units) free, 180 units charged 2% = ₹360
    expect(fresh?.exitLoad).toBeCloseTo(360, 2)

    const withPriorSell: Holding = {
      ...baseHolding,
      units: 180,
      currentValue: 18000,
      transactions: [
        { date: '2026-06-01', amount: 20000, units: 200, nav: 100 },
        { date: '2026-09-01', amount: -2000, units: -20, nav: 100 },
      ],
    }
    const afterSell = redeemPreview(withPriorSell, 180, { asOf: '2026-12-03', exitLoadRule: rule })
    // Already sold 20 units (10% of 200) within 365d -> 0 free remaining, all 180 units charged 2% = ₹360
    expect(afterSell?.exitLoadBase).toBeCloseTo(18000, 2)
    expect(afterSell?.exitLoad).toBeCloseTo(360, 2)
  })

  it('suggests splitting LTCG across current FY and next FY to maximize ₹1.25L tax-free exemption', () => {
    const h: Holding = {
      id: 'eq',
      name: 'Nifty 50 Index Fund',
      invested: 100000,
      currentValue: 350000,
      units: 1000,
      nav: 350,
      snapshotDate: '2026-12-03',
      source: 'cas',
      transactions: [{ date: '2024-01-01', amount: 100000, units: 1000, nav: 100 }],
    }
    // Total gain = ₹2,50,000 (₹250/unit). With ₹1,25,000 remaining exemption this FY:
    // 500 units = ₹1,25,000 gain this FY (₹0 tax) + 500 units = ₹1,25,000 gain next FY (₹0 tax), saving ₹15,625!
    const plan = redeemTaxSplitPlan(h, 1000, { asOf: '2026-12-03', exemptionRemaining: 125000 })
    expect(plan).not.toBeNull()
    expect(plan!.thisFyUnits).toBeCloseTo(500, 1)
    expect(plan!.nextFyUnits).toBeCloseTo(500, 1)
    expect(plan!.totalSaved).toBeCloseTo(16250, 0) // ₹1.25L × 13% incl. cess
  })
})

describe('redeemPreview STCG/LTCG split (FIFO, CAS lots)', () => {
  it('splits units, gain and tax long vs short term', async () => {
    const { redeemPreview } = await import('../tax')
    const h = {
      id: 'parag', name: 'Parag Parikh Flexi Cap Fund - Direct Plan - Growth', folio: '1/0',
      invested: 143000, currentValue: 167634, units: 1736.19, nav: 96.55,
      snapshotDate: '2026-12-12', source: 'cas' as const,
      transactions: [
        // 1,087.52 LT units, cost ₹83,787 → gain ₹21,213 at NAV 96.55
        { date: '2024-01-01', amount: 83787, units: 1087.52, nav: 77.04 },
        // 648.67 ST units, cost ₹59,206 → gain ₹3,428
        { date: '2026-06-01', amount: 59206, units: 648.67, nav: 91.27 },
      ],
    }
    const all = redeemPreview(h as never, 1736.19, { asOf: '2026-12-12', exemptionRemaining: 125000 })
    expect(all).not.toBeNull()
    expect(all!.ltcgUnits).toBeCloseTo(1087.52, 2)
    expect(all!.stcgUnits).toBeCloseTo(648.67, 2)
    expect(Math.abs(all!.ltcgGain - 21213)).toBeLessThan(10)
    expect(Math.abs(all!.stcgGain - 3428)).toBeLessThan(10)
    expect(Math.round(all!.ltcgTax)).toBe(0)
    expect(Math.abs(all!.stcgTax - 713)).toBeLessThan(2) // STCG ₹3,428 × 20.8% incl. cess
    expect(Math.abs(all!.totalTax - 713)).toBeLessThan(2)
    // Long-term only: no STCG, no tax.
    const ltOnly = redeemPreview(h as never, 1087.52, { asOf: '2026-12-12', exemptionRemaining: 125000 })
    expect(ltOnly!.stcgUnits).toBe(0)
    expect(Math.round(ltOnly!.totalTax)).toBe(0)
  })
})
