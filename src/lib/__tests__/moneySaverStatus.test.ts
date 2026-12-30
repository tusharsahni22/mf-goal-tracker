import { describe, expect, it } from 'vitest'
import { computeMoneySaver, type MoneySaverResult } from '../moneySaver'
import { moneySaverHeroMode, moneySaverStatuses } from '../moneySaverStatus'

const baseResult = (): MoneySaverResult =>
  computeMoneySaver({ holdings: [], goals: [], allocations: {}, asOf: '2026-12-13' })

describe('Money saver summary statuses', () => {
  it('marks an empty, covered safety net all good across every section', () => {
    const result = baseResult()
    result.emergency.monthsCover = 6

    expect(moneySaverStatuses(result, 10_000_000, 10)).toEqual({
      plan: 'all-good',
      tax: 'all-good',
      nominee: 'all-good',
      'fund-health': 'all-good',
      duplicates: 'all-good',
      maturity: 'all-good',
      safety: 'all-good',
      'behind-goals': 'all-good',
    })
  })

  it('uses the plan leak size threshold', () => {
    const result = baseResult()
    result.regularLeak.rows = [
      {
        holdingId: 'regular',
        name: 'Regular fund',
        context: null,
        currentValue: 100_000,
        explicitRegular: true,
        estLeakPerYear: 4_999,
      },
    ]
    result.regularLeak.totalEstLeakPerYear = 4_999
    expect(moneySaverStatuses(result, 1, 10).plan).toBe('check-soon')

    result.regularLeak.totalEstLeakPerYear = 5_000
    expect(moneySaverStatuses(result, 1, 10).plan).toBe('act-now')
  })

  it('escalates tax only for a material or urgent opportunity', () => {
    const result = baseResult()
    result.tax.estLossBookingSaving = 999
    result.tax.daysToFyEnd = 90
    expect(moneySaverStatuses(result, 1, 10).tax).toBe('check-soon')

    result.tax.estLossBookingSaving = 1_000
    expect(moneySaverStatuses(result, 1, 10).tax).toBe('act-now')

    result.tax.estLossBookingSaving = 1
    result.tax.daysToFyEnd = 30
    expect(moneySaverStatuses(result, 1, 10).tax).toBe('act-now')

    result.tax.estLossBookingSaving = 0
    result.tax.totalEstFdTds = 1
    expect(moneySaverStatuses(result, 1, 10).tax).toBe('check-soon')
  })

  it('derives nominee, fund health, duplicate and behind-goal statuses', () => {
    const result = baseResult()
    result.nominee.missing = [
      {
        holdingId: 'h1',
        name: 'Fund',
        typeLabel: 'Mutual fund',
        context: null,
        currentValue: 1,
        nominee: null,
      },
    ]
    result.fundHealth = [
      {
        holdingId: 'h1',
        name: 'Fund',
        context: null,
        currentValue: 1,
        nominalXirr: 0.05,
        realXirr: -0.01,
        yearsHeld: 2,
        verdict: 'watch',
        switchCost: null,
        exitLoad: null,
        switchTax: null,
      },
    ]
    result.overlap = [
      { schemeName: 'Fund', count: 2, totalCurrent: 2, totalInvested: 2, rows: [] },
    ]
    result.rescue = [
      {
        goalId: 'g1',
        name: 'Goal',
        progressPct: 10,
        monthsLeft: 12,
        current: 10,
        target: 100,
        gap: 90,
        currentSip: 0,
        sipNeededTotal: 10,
        extraSip: 10,
        monthsToFinishAtCurrentSip: null,
        extendMonths: null,
      },
    ]

    const statuses = moneySaverStatuses(result, 1, 10)
    expect(statuses.nominee).toBe('act-now')
    expect(statuses['fund-health']).toBe('check-soon')
    expect(statuses.duplicates).toBe('check-soon')
    expect(statuses['behind-goals']).toBe('act-now')
  })

  it('uses maturity date thresholds and missing-date checks', () => {
    const result = baseResult()
    result.maturity.rows = [
      {
        holdingId: 'fd1',
        name: 'FD',
        typeLabel: 'Bank FD',
        maturityDate: '2027-03-13',
        daysLeft: 90,
        amount: 100,
        amountIsEstimate: true,
        interest: 7,
        monthlyInstalment: null,
        instalmentUnknown: false,
      },
    ]
    expect(moneySaverStatuses(result, 1, 10).maturity).toBe('check-soon')

    result.maturity.rows[0].daysLeft = 30
    expect(moneySaverStatuses(result, 1, 10).maturity).toBe('act-now')

    result.maturity.rows[0].daysLeft = 91
    expect(moneySaverStatuses(result, 1, 10).maturity).toBe('all-good')

    result.maturity.missingDateCount = 1
    expect(moneySaverStatuses(result, 1, 10).maturity).toBe('check-soon')
  })

  it('escalates safety for unset cover or under three months of expenses', () => {
    const result = baseResult()
    result.emergency.monthsCover = 6
    expect(moneySaverStatuses(result, null, null).safety).toBe('act-now')

    result.emergency.monthsCover = 2.9
    expect(moneySaverStatuses(result, 10_000_000, 12).safety).toBe('act-now')

    result.emergency.monthsCover = 3
    expect(moneySaverStatuses(result, 10_000_000, 12).safety).toBe('check-soon')

    result.emergency.monthsCover = 6
    expect(moneySaverStatuses(result, 10_000_000, 9.9).safety).toBe('check-soon')
    expect(moneySaverStatuses(result, 10_000_000, 10).safety).toBe('all-good')

    result.emergency.monthsCover = null
    expect(moneySaverStatuses(result, 10_000_000, 12).safety).toBe('check-soon')
  })
})

describe('moneySaverHeroMode', () => {
  it('headlines the one-off when recurring is zero', () => {
    expect(moneySaverHeroMode(0, 7062)).toBe('one-off')
  })
  it('shows both when both are positive', () => {
    expect(moneySaverHeroMode(5000, 7062)).toBe('recurring-and-one-off')
  })
  it('recurring only and none', () => {
    expect(moneySaverHeroMode(5000, 0)).toBe('recurring')
    expect(moneySaverHeroMode(0, 0)).toBe('none')
  })
})
