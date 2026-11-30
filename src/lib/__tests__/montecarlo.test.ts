import { describe, expect, it } from 'vitest'
import { projectValue } from '../analysis'
import { blendAssumptions, runGoalMonteCarlo, runRetirementMonteCarlo } from '../montecarlo'

describe('Phase 1 — Monte Carlo goal probability & retirement verdict', () => {
  it('(a) volatility 0 is deterministic and matches fixed-return projectValue exactly', () => {
    const current = 500_000
    const monthlySip = 25_000
    const months = 60
    const annualReturn = 0.11

    const expected = projectValue(current, monthlySip, months, annualReturn)
    const mc = runGoalMonteCarlo({
      current,
      target: expected,
      monthlySip,
      months,
      annualReturn,
      annualVol: 0,
    })

    expect(mc.p10).toBeCloseTo(expected, 4)
    expect(mc.p50).toBeCloseTo(expected, 4)
    expect(mc.p90).toBeCloseTo(expected, 4)
    expect(mc.probabilityPct).toBe(100)
  })

  it('(b) 10,000 paths with different seeds vary by < 2 percentage points', () => {
    const base = {
      current: 400_000,
      target: 2_500_000,
      monthlySip: 20_000,
      months: 60,
      annualReturn: 0.11,
      annualVol: 0.15,
      paths: 10_000,
    }
    const r1 = runGoalMonteCarlo({ ...base, seed: 101 })
    const r2 = runGoalMonteCarlo({ ...base, seed: 999 })
    expect(Math.abs(r1.probabilityPct - r2.probabilityPct)).toBeLessThan(2)
  })

  it('(c) already fully funded goal shows 100%', () => {
    const mc = runGoalMonteCarlo({
      current: 1_500_000,
      target: 1_000_000,
      monthlySip: 0,
      months: 0,
      annualReturn: 0.11,
      annualVol: 0.15,
    })
    expect(mc.probabilityPct).toBe(100)
  })

  it('(d) impossible goal (10x projected corpus) shows < 5%', () => {
    const projected = projectValue(100_000, 5_000, 36, 0.11)
    const mc = runGoalMonteCarlo({
      current: 100_000,
      target: projected * 10,
      monthlySip: 5_000,
      months: 36,
      annualReturn: 0.11,
      annualVol: 0.15,
    })
    expect(mc.probabilityPct).toBeLessThan(5)
  })

  it('(e) 10,000 paths x 120 months completes well under 2 seconds', () => {
    const t0 = performance.now()
    const mc = runGoalMonteCarlo({
      current: 500_000,
      target: 5_000_000,
      monthlySip: 25_000,
      months: 120,
      annualReturn: 0.11,
      annualVol: 0.15,
    })
    const elapsed = performance.now() - t0
    expect(mc.paths).toBe(10_000)
    expect(elapsed).toBeLessThan(2_000)
  })

  it('property: raising SIP or lowering target never lowers probability; doubling paths changes < 2 pp', () => {
    const base = {
      current: 300_000,
      target: 2_000_000,
      monthlySip: 15_000,
      months: 60,
      annualReturn: 0.11,
      annualVol: 0.15,
      paths: 10_000,
      seed: 42,
    }
    const rBase = runGoalMonteCarlo(base)
    const rHigherSip = runGoalMonteCarlo({ ...base, monthlySip: 25_000 })
    const rLowerTarget = runGoalMonteCarlo({ ...base, target: 1_500_000 })
    const rDoubled = runGoalMonteCarlo({ ...base, paths: 20_000 })

    expect(rHigherSip.probabilityPct).toBeGreaterThanOrEqual(rBase.probabilityPct)
    expect(rLowerTarget.probabilityPct).toBeGreaterThanOrEqual(rBase.probabilityPct)
    expect(Math.abs(rDoubled.probabilityPct - rBase.probabilityPct)).toBeLessThan(2)
  })

  it('blends asset class assumptions by weight', () => {
    const blended = blendAssumptions({ equity: 50, debt: 50, gold: 0 })
    expect(blended.returnPct).toBeCloseTo(8.5, 4) // (11 + 6) / 2
    expect(blended.volPct).toBeCloseTo(9.0, 4) // (15 + 3) / 2
  })

  it('retirement sequence-of-returns: well-funded survives 100%, underfunded depletes with medianShortfallAge', () => {
    const rich = runRetirementMonteCarlo({
      current: 50_000_000,
      monthlySip: 0,
      accumulationMonths: 12,
      retirementMonths: 240,
      monthlyWithdrawalAtRetirement: 50_000,
      inflationRate: 0.06,
      annualReturn: 0.1,
      annualVol: 0.1,
      retirementAge: 50,
      paths: 1_000,
    })
    expect(rich.survivalPct).toBe(100)
    expect(rich.medianShortfallAge).toBeNull()

    const poor = runRetirementMonteCarlo({
      current: 500_000,
      monthlySip: 0,
      accumulationMonths: 0,
      retirementMonths: 240,
      monthlyWithdrawalAtRetirement: 50_000,
      inflationRate: 0.06,
      annualReturn: 0.06,
      annualVol: 0.05,
      retirementAge: 50,
      paths: 1_000,
    })
    expect(poor.survivalPct).toBe(0)
    expect(poor.medianShortfallAge).not.toBeNull()
    expect(poor.medianShortfallAge!).toBeGreaterThanOrEqual(50)
    expect(poor.medianShortfallAge!).toBeLessThan(52)
  })
})
