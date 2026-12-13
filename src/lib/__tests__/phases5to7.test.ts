import { describe, expect, it } from 'vitest'
import { extractSipsFromHoldings, totalMonthlySip, upcomingSipsNext30Days } from '../sips'
import type { Holding, SipEntry } from '../types'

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
