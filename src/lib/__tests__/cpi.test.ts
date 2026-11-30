import { describe, expect, it } from 'vitest'
import { realGain, realXirr } from '../cpi'
import { xirr } from '../xirr'
import type { Tx } from '../types'

describe('Phase 3 — Real (inflation-adjusted) returns & CPI', () => {
  it('V3: single flow −₹10,000 on 2023-01-01, +₹11,000 on 2024-01-01 with CPI 100 → 106 → real XIRR 3.78%', () => {
    const txns: Tx[] = [{ date: '2023-01-01', amount: 10_000 }]
    const customCpi = { '2023-01': 100, '2024-01': 106 }
    const r = realXirr(txns, 11_000, '2024-01-01', 6, customCpi)
    expect(r).not.toBeNull()
    expect(r! * 100).toBeCloseTo(3.78, 2)
  })

  it('in an inflationary period, real XIRR < nominal XIRR and real gain < nominal gain', () => {
    const txns: Tx[] = [
      { date: '2021-01-01', amount: 100_000 },
      { date: '2022-01-01', amount: 100_000 },
    ]
    const finalVal = 280_000
    const finalDate = '2026-01-01'
    const nomX = xirr(txns, finalVal, finalDate)!
    const realX = realXirr(txns, finalVal, finalDate)!
    const nomG = finalVal - 200_000
    const realG = realGain(txns, finalVal, finalDate)

    expect(realX).toBeLessThan(nomX)
    expect(realG).toBeLessThan(nomG)
  })

  it('with flat CPI, real XIRR === nominal XIRR and real gain === nominal gain', () => {
    const txns: Tx[] = [{ date: '2023-01-01', amount: 50_000 }]
    const flatCpi = { '2023-01': 150, '2024-01': 150 }
    const nomX = xirr(txns, 60_000, '2024-01-01')!
    const realX = realXirr(txns, 60_000, '2024-01-01', 6, flatCpi)!
    const realG = realGain(txns, 60_000, '2024-01-01', 6, flatCpi)

    expect(realX).toBeCloseTo(nomX, 10)
    expect(realG).toBeCloseTo(10_000, 6)
  })
})
