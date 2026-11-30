import { describe, expect, it } from 'vitest'
import { computeRemainingInvested, isRedemptionTx, isStampDutyTx } from '../cas'

describe('CAS parser — Stamp duty exclusion & Redemption FIFO invested', () => {
  it('excludes stamp duty descriptions', () => {
    expect(isStampDutyTx('*** Stamp Duty ***')).toBe(true)
    expect(isStampDutyTx('Stamp Duty')).toBe(true)
    expect(isStampDutyTx('Purchase-BSE - Online')).toBe(false)
  })

  it('detects redemptions, switch-outs, and SWP', () => {
    expect(isRedemptionTx('Redemption')).toBe(true)
    expect(isRedemptionTx('Switch Out - To Liquid')).toBe(true)
    expect(isRedemptionTx('SWP Instalment')).toBe(true)
    expect(isRedemptionTx('Purchase-BSE - Online')).toBe(false)
  })

  it('excludes redeemed cost basis from invested amount via FIFO', () => {
    const invested = computeRemainingInvested([
      { date: '2026-01-01', amount: 100_000, units: 1_000, nav: 100 },
      { date: '2026-06-01', amount: -75_000, units: -500, nav: 150 },
    ])
    expect(invested).toBeCloseTo(50_000, 2)

    const fullyExited = computeRemainingInvested([
      { date: '2026-01-01', amount: 100_000, units: 1_000, nav: 100 },
      { date: '2026-06-01', amount: -150_000, units: -1_000, nav: 150 },
    ])
    expect(fullyExited).toBe(0)
  })
})
