import { describe, expect, it } from 'vitest'
import { computeDayChange, computeGoalDayChange } from '../dayChange'
import { goalXirr, goalXirrDetail, isSafeGoal, findEmergencyGoal, pickEmergencyStat, withSafeGoalDefaults, assumedReturnForGoal } from '../goals'
import { bucketValue, remapBucketHoldingIds } from '../buckets'
import { combineSameHoldings, countDuplicateGroups, holdingsCountLabel, noMatchHeading, platformLabelForHoldings } from '../holdingsMerge'
import { displayMonths, finishDateISO, monthsUntil, monthsUntilFractional, sipNeeded } from '../format'
import { capRedeemAmount, defaultRedeemAmount, redeemOptionLabel } from '../redeemUi'
import { emergencyGap } from '../moneySaver'
import type { Bucket, Goal, Holding } from '../types'

const mf = (patch: Partial<Holding>): Holding => ({
  id: 'h1',
  name: 'HDFC Liquid Fund - Direct Plan - Growth',
  assetType: 'mf',
  schemeCode: 123,
  units: 1000,
  invested: 90_000,
  currentValue: 100_000,
  snapshotDate: '2026-12-13',
  source: 'cas',
  nav: 100,
  prevNav: 99,
  navDate: '2026-12-13',
  prevNavDate: '2026-12-12',
  ...patch,
})

const goal = (patch: Partial<Goal>): Goal => ({
  id: 'g1',
  name: 'Marriage',
  targetAmount: 1_000_000,
  targetDate: '2028-12-31',
  ...patch,
})

describe('fault 26 — one day-change definition, NAV-date/coverage labelled', () => {
  const today = '2026-12-14'

  it('NAV dated 13 Dec is labelled as such, not "today", with coverage', () => {
    const a = mf({ id: 'a' }) // +₹1,000 (1000 × ₹1)
    const b = mf({ id: 'b', name: 'Other Fund', nav: 50, prevNav: 51, units: 100, currentValue: 5_000 }) // −₹100
    const dc = computeDayChange([a, b], today)!
    expect(dc.displayChange).toBe(900)
    expect(dc.navDateLabel).toBe('NAV dated 13 Dec')
    expect(dc.coverageLabel).toBe('All 2 funds')
    expect(dc.complete).toBe(true)
  })

  it('partial coverage: total shown with "1 of 2 funds", missing fund named', () => {
    const a = mf({ id: 'a' })
    const missing = mf({ id: 'b', name: 'No History Fund', nav: null, prevNav: null, navDate: null, prevNavDate: null })
    const dc = computeDayChange([a, missing], today)!
    expect(dc.displayChange).toBe(1000)
    expect(dc.isPartial).toBe(true)
    expect(dc.coverageLabel).toBe('1 of 2 funds')
    expect(dc.missing.map((h) => h.id)).toEqual(['b'])
    expect(dc.complete).toBe(false)
  })

  it('stale NAV pair (weeks old) is excluded, never summed as a 1-day move', () => {
    const fresh = mf({ id: 'a' })
    const stale = mf({
      id: 'b',
      name: 'Stale Fund',
      navDate: '2026-11-20',
      prevNavDate: '2026-11-19',
      nav: 120,
      prevNav: 100,
      units: 1000,
      currentValue: 120_000,
    })
    const dc = computeDayChange([fresh, stale], today)!
    expect(dc.displayChange).toBe(1000) // not 1000 + 20,000
    expect(dc.stale.map((h) => h.id)).toEqual(['b'])
    expect(dc.coverageLabel).toBe('1 of 2 funds')
  })

  it('hidden and settled-₹0 holdings never count (counted set)', () => {
    const visible = mf({ id: 'a' })
    const hidden = mf({ id: 'b', hidden: true, nav: 200, prevNav: 100 })
    const zero = mf({ id: 'c', currentValue: 0, nav: 200, prevNav: 100 })
    const dc = computeDayChange([visible, hidden, zero], today)!
    expect(dc.displayChange).toBe(1000)
    expect(dc.coverageLabel).toBe('All 1 fund')
  })

  it('goal day change is scoped to goal slices only', () => {
    const a = mf({ id: 'a' }) // +₹1,000 whole holding
    const b = mf({ id: 'b', name: 'Other', nav: 110, prevNav: 100, units: 1000, currentValue: 110_000 }) // +₹10,000
    const alloc = { a: { g1: 50 }, b: { g2: 100 } }
    const dc = computeGoalDayChange([a, b], alloc, 'g1', today)!
    expect(dc.displayChange).toBe(500) // 50% slice of a only — not the ₹11,000 portfolio move
    expect(dc.coverageLabel).toBe('All 1 fund')
  })
})

describe('fault 27 — goal/bucket XIRR opening-balance guard', () => {
  // Mid-life import: 800 units held, transactions explain only 100.
  const gapHolding = mf({
    id: 'gap',
    name: 'Mid-life Import Fund',
    units: 800,
    invested: 10_000,
    currentValue: 80_000,
    transactions: [{ date: '2024-01-01', amount: 10_000, units: 100 }],
  })
  const goodHolding = mf({
    id: 'good',
    name: 'Complete Fund',
    units: 100,
    invested: 10_000,
    currentValue: 12_000,
    transactions: [{ date: '2024-01-01', amount: 10_000, units: 100 }],
  })

  it('goal XIRR excludes the opening-gap holding and labels it', () => {
    const detail = goalXirrDetail(goal({}), [gapHolding, goodHolding], {
      gap: { g1: 100 },
      good: { g1: 100 },
    })
    expect(detail.included).toBe(1)
    expect(detail.excluded).toBe(1)
    expect(detail.excludedNames).toEqual(['Mid-life Import Fund'])
    // Same as the good holding alone — the ₹80,000 opening balance is not gain.
    const alone = goalXirr(goal({}), [goodHolding], { good: { g1: 100 } })
    expect(detail.xirr).toBeCloseTo(alone!, 10)
    expect(detail.xirr!).toBeLessThan(0.2) // no fantasy %
  })

  it('goal XIRR is null when only incomplete holdings are linked', () => {
    expect(goalXirr(goal({}), [gapHolding], { gap: { g1: 100 } })).toBeNull()
  })

  it('bucket XIRR excludes the gap slice from flows AND corpus', () => {
    const bucket: Bucket = {
      id: 'b1',
      name: 'B',
      goalId: 'g1',
      members: [
        { holdingId: 'gap', percent: 100 },
        { holdingId: 'good', percent: 100 },
      ],
    }
    const v = bucketValue(bucket, [gapHolding, goodHolding])
    expect(v.liveIncluded).toBe(1)
    expect(v.liveExcluded).toBe(1)
    const goodOnly = bucketValue(
      { ...bucket, members: [{ holdingId: 'good', percent: 100 }] },
      [goodHolding],
    )
    expect(v.live).toBeCloseTo(goodOnly.live!, 10)
  })
})

describe('fault 28 — combine by member + variant, value-weighted remap', () => {
  const goals = [goal({ id: 'g1', name: 'Goal 1' }), goal({ id: 'g2', name: 'Goal 2' })]

  it('Direct vs Regular and Growth vs IDCW never merge', () => {
    const holdings = [
      mf({ id: 'a', name: 'HDFC Liquid Fund - Direct Plan - Growth' }),
      mf({ id: 'b', name: 'HDFC Liquid Fund - Regular Plan - Growth' }),
      mf({ id: 'c', name: 'HDFC Liquid Fund - Direct Plan - IDCW Payout' }),
    ]
    expect(countDuplicateGroups(holdings)).toBe(0)
    expect(combineSameHoldings(holdings, {}, goals).holdings).toHaveLength(3)
  })

  it('two members’ same scheme never merges; same member Demat/Non-Demat does', () => {
    const mine = mf({ id: 'a', memberId: 'tushar' })
    const spouse = mf({ id: 'b', memberId: 'spouse' })
    expect(combineSameHoldings([mine, spouse], {}, goals).holdings).toHaveLength(2)
    const demat = mf({ id: 'a', memberId: 'tushar', name: 'HDFC Liquid Fund - Direct Plan - Growth (Demat)' })
    const nonDemat = mf({ id: 'b', memberId: 'tushar', name: 'HDFC Liquid Fund - Direct Plan - Growth (Non Demat)' })
    expect(combineSameHoldings([demat, nonDemat], {}, goals).holdings).toHaveLength(1)
  })

  it('conflicting scheme codes split a name group', () => {
    const a = mf({ id: 'a', schemeCode: 111 })
    const b = mf({ id: 'b', schemeCode: 222 })
    expect(combineSameHoldings([a, b], {}, goals).holdings).toHaveLength(2)
  })

  it('folio A 100% Goal1 + folio B 100% Goal2 ≠ 100% in both (allocations)', () => {
    const a = mf({ id: 'a', currentValue: 100_000, invested: 90_000 })
    const b = mf({ id: 'b', currentValue: 100_000, invested: 90_000 })
    const res = combineSameHoldings([a, b], { a: { g1: 100 }, b: { g2: 100 } }, goals)
    const row = res.allocations[res.holdings[0].id]
    expect(row.g1).toBe(50)
    expect(row.g2).toBe(50)
  })

  it('bucket remap value-weights: ₹3L folio vs ₹1L folio → 75/25', () => {
    const a = mf({ id: 'a', currentValue: 300_000 })
    const b = mf({ id: 'b', currentValue: 100_000 })
    const buckets: Bucket[] = [
      { id: 'b1', name: 'Goal 1 funds', goalId: 'g1', members: [{ holdingId: 'a', percent: 100 }] },
      { id: 'b2', name: 'Goal 2 funds', goalId: 'g2', members: [{ holdingId: 'b', percent: 100 }] },
    ]
    const remapped = remapBucketHoldingIds(buckets, { a: 'a', b: 'a' }, [a, b])
    expect(remapped[0].members).toEqual([{ holdingId: 'a', percent: 75 }])
    expect(remapped[1].members).toEqual([{ holdingId: 'a', percent: 25 }])
  })

  it('combined platform label covers all folios: Groww + INDmoney', () => {
    const a = mf({ id: 'a', broker: 'ARN-111569/Groww' })
    const b = mf({ id: 'b', broker: 'INA100012190/INDmoney' })
    expect(platformLabelForHoldings([a, b])).toBe('Groww + INDmoney')
    const res = combineSameHoldings([a, b], {}, goals)
    expect(res.holdings[0].broker).toBe('Groww + INDmoney')
  })

  it('header count matches rows shown; no-match heading names the reason', () => {
    expect(holdingsCountLabel(7, 7, 'holdings')).toBe('7 holdings')
    expect(holdingsCountLabel(7, 10, 'holdings')).toBe('7 of 10 holdings shown')
    expect(noMatchHeading('hdfc', false).title).toBe('No funds match “hdfc”')
    expect(noMatchHeading('', true).title).toBe('No funds in this filter')
  })
})

describe('fault 30 — fractional months, ceil display, month-end finish dates', () => {
  const from = new Date(2026, 11, 14) // 14 Dec 2026

  it('15 days is ~0.49 months for maths and 1 month on display — never 0', () => {
    expect(monthsUntilFractional('2026-12-29', from)).toBeCloseTo(0.49, 2)
    expect(monthsUntil('2026-12-29', from)).toBe(1)
    expect(displayMonths(monthsUntilFractional('2026-12-29', from))).toBe(1)
  })

  it('44 vs 46 days no longer flips 1 → 2 months and halves SIP needed', () => {
    const m44 = monthsUntilFractional('2027-01-27', from)
    const m46 = monthsUntilFractional('2027-01-29', from)
    expect(m44).toBeCloseTo(1.45, 2)
    expect(m46).toBeCloseTo(1.51, 2)
    const sip44 = sipNeeded(100_000, m44, 0.11)
    const sip46 = sipNeeded(100_000, m46, 0.11)
    expect(sip46).toBeLessThan(sip44)
    expect(sip46 / sip44).toBeGreaterThan(0.9) // smooth, not halved overnight
    expect(monthsUntil('2027-01-27', from)).toBe(monthsUntil('2027-01-29', from))
  })

  it('SIP needed under one month never exceeds the gap', () => {
    expect(sipNeeded(100_000, 0.49, 0.11)).toBeLessThanOrEqual(100_000)
    expect(sipNeeded(100_000, 0.49, 0)).toBe(100_000)
  })

  it('finish date clamps month-end overflow: 31 Jan + 1 month = 28 Feb', () => {
    expect(finishDateISO(1, new Date(2027, 0, 31))).toBe('2027-02-28')
    expect(finishDateISO(1, new Date(2028, 0, 31))).toBe('2028-02-29')
    expect(finishDateISO(13, new Date(2027, 0, 31))).toBe('2028-02-29')
  })

  it('one assumed return per goal: 11% equity, 6% safe', () => {
    expect(assumedReturnForGoal(goal({}))).toBe(0.11)
    expect(assumedReturnForGoal(goal({ name: 'Emergency fund' }))).toBe(0.06)
    expect(assumedReturnForGoal(goal({ name: 'Emergency fund', safe: false }))).toBe(0.11)
  })
})

describe('fault 31 — safe-goal toggle wins, "Gold" recognised, emergency-only cover', () => {
  it('explicit Safe toggle wins over the name both ways', () => {
    expect(isSafeGoal(goal({ name: 'Emergency fund', safe: false }))).toBe(false)
    expect(isSafeGoal(goal({ name: 'Marriage', safe: true }))).toBe(true)
    expect(isSafeGoal(goal({ name: 'Emergency fund' }))).toBe(true)
  })

  it('a goal named just "Gold" is recognised as safe by name', () => {
    expect(isSafeGoal(goal({ name: 'Gold' }))).toBe(true)
    expect(isSafeGoal(goal({ name: 'Gold', safe: false }))).toBe(false)
    expect(withSafeGoalDefaults([goal({ name: 'Gold' })])[0].safe).toBe(true)
    expect(withSafeGoalDefaults([goal({ name: 'Gold', safe: false })])[0].safe).toBe(false)
  })

  it('emergency cover never comes from Gold Reserve', () => {
    const goals = [goal({ id: 'gold', name: 'Gold Reserve', targetAmount: 500_000 })]
    expect(findEmergencyGoal(goals)).toBeNull()
    expect(pickEmergencyStat([{ goal: goals[0] }])).toBeNull()
    const gap = emergencyGap({
      goals,
      holdings: [mf({ id: 'h1', currentValue: 300_000 })],
      allocations: { h1: { gold: 100 } },
      monthlyExpense: 50_000,
    } as Parameters<typeof emergencyGap>[0])
    expect(gap.goalName).toBeNull()
    expect(gap.current).toBe(0)
    expect(gap.monthsCover).toBe(0)
  })
})

describe('fault 34 — redeem preview cap and dropdown identity', () => {
  it('₹50,000 default against a ₹10,111 holding caps visibly to ₹10,111', () => {
    const capped = capRedeemAmount(50_000, 10_111)
    expect(capped.amount).toBe(10_111)
    expect(capped.capped).toBe(true)
    expect(capped.message).toContain('₹10,111')
    expect(defaultRedeemAmount(10_111)).toBe(10_111)
    expect(defaultRedeemAmount(500_000)).toBe(50_000)
    expect(capRedeemAmount(5_000, 10_111)).toEqual({ amount: 5_000, capped: false, message: null })
  })

  it('dropdown identifies by goal + platform, never folio', () => {
    const h = mf({ id: 'h1', folio: '12345678', broker: 'ARN-111569/Groww', currentValue: 10_111 })
    const label = redeemOptionLabel(h, { h1: { g1: 100 } }, [goal({ id: 'g1', name: 'Emergency fund' })])
    expect(label).toBe('HDFC Liquid Fund · ₹10,111 · Emergency fund · Groww')
    expect(label).not.toContain('12345678')
  })
})
