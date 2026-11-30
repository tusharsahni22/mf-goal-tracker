import { describe, expect, it } from 'vitest'
import { extractSipsFromHoldings, totalMonthlySip, upcomingSipsNext30Days } from '../sips'
import { simulateWithdrawalPlan } from '../withdrawal'
import { correlationMatrix, pearsonCorrelation, simulateFundGroup } from '../groups'
import type { Holding, SipEntry } from '../types'
import type { NavPoint } from '../nav'

describe('Phase 5 — Active SIP tracking', () => {
  it('extracts SIPs from CAS systematic rows and computes upcoming 30-day schedule', () => {
    const h: Holding = {
      id: 'h1',
      name: 'UTI Nifty 50 Index Fund',
      invested: 30_000,
      currentValue: 32_000,
      snapshotDate: '2026-11-30',
      source: 'cas',
      transactions: [
        { date: '2026-10-10', amount: 10_000, description: 'Systematic Investment (SIP)' },
        { date: '2026-11-10', amount: 10_000, description: 'Systematic Investment (SIP)' },
      ],
    }
    const sips = extractSipsFromHoldings([h], new Date('2026-11-30T00:00:00'))
    expect(sips).toHaveLength(1)
    expect(sips[0].amount).toBe(10_000)
    expect(sips[0].dayOfMonth).toBe(10)

    const upcoming = upcomingSipsNext30Days(sips, new Date('2026-11-30T00:00:00'))
    expect(upcoming).toHaveLength(1)
    expect(upcoming[0].dueDate).toBe('2026-12-10')
    expect(totalMonthlySip(sips)).toBe(10_000)

    const paused: SipEntry[] = [{ ...sips[0], active: false }]
    expect(totalMonthlySip(paused)).toBe(0)
    expect(upcomingSipsNext30Days(paused, new Date('2026-11-30T00:00:00'))).toHaveLength(0)
  })
})

describe('Phase 6 — Retirement 3-bucket & 5-bucket withdrawal strategy', () => {
  it('(a) with 0% inflation and 0% returns, corpus depletes in exactly corpus / annual-withdrawal years', () => {
    const res = simulateWithdrawalPlan({
      strategy: 'three-bucket',
      initialCorpus: 1_000_000,
      retirementAge: 60,
      planToAge: 80,
      annualLivingExpense: 200_000,
      annualHealthcareExpense: 0,
      livingInflationPct: 0,
      healthcareInflationPct: 0,
      growthReturnPct: 0,
      incomeReturnPct: 0,
      safetyReturnPct: 0,
      growthTaxDragPct: 0,
      incomeTaxDragPct: 0,
      safetyTaxDragPct: 0,
    })
    // 10,00,000 / 2,00,000 = 5 full years (ages 60,61,62,63,64); depletes at age 65
    expect(res.depletedAge).toBe(65)
  })

  it('(b) bucket balances always sum to totalCorpus', () => {
    for (const strategy of ['three-bucket', 'five-bucket'] as const) {
      const res = simulateWithdrawalPlan({
        strategy,
        initialCorpus: 5_000_000,
        retirementAge: 55,
        planToAge: 85,
        annualLivingExpense: 300_000,
        annualHealthcareExpense: 60_000,
        livingInflationPct: 6,
        healthcareInflationPct: 10,
        growthReturnPct: 11,
        incomeReturnPct: 7,
        safetyReturnPct: 5,
        growthTaxDragPct: 10,
        incomeTaxDragPct: 20,
        safetyTaxDragPct: 20,
      })
      for (const row of res.rows) {
        const sum = row.buckets.reduce((s, v) => s + v, 0)
        expect(sum).toBeCloseTo(row.totalCorpus, 4)
      }
    }
  })

  it('(c) raising healthcare inflation shortens survival age and never lengthens it', () => {
    const baseCfg = {
      strategy: 'three-bucket' as const,
      initialCorpus: 4_000_000,
      retirementAge: 60,
      planToAge: 95,
      annualLivingExpense: 250_000,
      annualHealthcareExpense: 100_000,
      livingInflationPct: 6,
      healthcareInflationPct: 6,
      growthReturnPct: 8,
      incomeReturnPct: 6,
      safetyReturnPct: 5,
      growthTaxDragPct: 10,
      incomeTaxDragPct: 10,
      safetyTaxDragPct: 10,
    }
    const lowHc = simulateWithdrawalPlan(baseCfg)
    const highHc = simulateWithdrawalPlan({ ...baseCfg, healthcareInflationPct: 15 })
    expect(lowHc.depletedAge).not.toBeNull()
    expect(highHc.depletedAge).not.toBeNull()
    expect(highHc.depletedAge!).toBeLessThanOrEqual(lowHc.depletedAge!)
  })
})

describe('Phase 7 — Fund groups & correlation matrix (V9)', () => {
  it('V9: self-correlation = 1.00, identical = 1.00, opposite = -1.00', () => {
    const a = [0.01, -0.02, 0.03, 0.015, -0.005]
    const b = a.map((x) => -x)
    expect(pearsonCorrelation(a, a)).toBeCloseTo(1.0, 6)
    expect(pearsonCorrelation(a, [...a])).toBeCloseTo(1.0, 6)
    expect(pearsonCorrelation(a, b)).toBeCloseTo(-1.0, 6)

    const mat = correlationMatrix([
      { name: 'Fund A', returns: a },
      { name: 'Fund B', returns: b },
    ])
    expect(mat.matrix[0][0]).toBeCloseTo(1.0, 6)
    expect(mat.matrix[0][1]).toBeCloseTo(-1.0, 6)
  })

  it('rebalancing never vs yearly changes simulated SIP outcome', () => {
    const h1: NavPoint[] = Array.from({ length: 25 }, (_, i) => ({
      date: `${2024 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-01`,
      nav: 100 * Math.pow(1.02, i), // fast grower
    }))
    const h2: NavPoint[] = Array.from({ length: 25 }, (_, i) => ({
      date: `${2024 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-01`,
      nav: 100 * Math.pow(1.003, i), // slow grower
    }))
    const never = simulateFundGroup(
      [
        { name: 'Fast', weightPct: 50, history: h1 },
        { name: 'Slow', weightPct: 50, history: h2 },
      ],
      'never',
    )
    const yearly = simulateFundGroup(
      [
        { name: 'Fast', weightPct: 50, history: h1 },
        { name: 'Slow', weightPct: 50, history: h2 },
      ],
      'yearly',
    )
    expect(never.sipFinalValue).not.toBeCloseTo(yearly.sipFinalValue, 2)
  })
})
