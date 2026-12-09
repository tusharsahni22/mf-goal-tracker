import { describe, expect, it } from 'vitest'
import { monthlyBuyList, splitWindfall } from '../buyList'
import { getInvestLink, saveInvestLink } from '../investLinks'
import { computeSafeToSpend } from '../safeToSpend'
import { detectMissedSips } from '../sipMissed'
import type { Holding, SipEntry } from '../types'

describe('Phase 3: missed SIPs, buy list, invest links, safe-to-spend', () => {
  it('detects missed SIPs after the 3-day grace window and marks on-time/late within grace as done', () => {
    const h: Holding = {
      id: 'parag',
      name: 'Parag Parikh Flexi Cap',
      invested: 8000,
      currentValue: 8200,
      units: 100,
      snapshotDate: '2026-12-14',
      source: 'cas',
      transactions: [{ date: '2026-11-05', amount: 8000 }],
    }
    const sip: SipEntry = {
      id: 's1',
      holdingId: 'parag',
      name: 'Parag Parikh Flexi Cap',
      amount: 8000,
      dayOfMonth: 5,
      active: true,
      source: 'cas',
    }
    const res = detectMissedSips([h], [sip], { asOf: '2026-12-14', excludedHoldingIds: [] })
    expect(res.missed).toHaveLength(1)
    expect(res.missed[0].catchUpLumpSum).toBe(8000)
    expect(res.missed[0].catchUpSpread4).toBe(2000)

    const hLate: Holding = {
      ...h,
      transactions: [{ date: '2026-12-07', amount: 8000 }],
    }
    const resDone = detectMissedSips([hLate], [sip], { asOf: '2026-12-14', excludedHoldingIds: [] })
    expect(resDone.missed).toHaveLength(0)
    expect(resDone.items[0].status).toBe('done')
  })

  it('produces exact ₹50,000 March 2027 buy list and validates windfall splits', () => {
    const plan = monthlyBuyList([], [], { asOf: '2027-03-07' })
    expect(plan.isPrePlan).toBe(false)
    expect(plan.total).toBe(50000)
    expect(plan.rows).toHaveLength(8)

    const wfOk = splitWindfall(100000)
    expect(wfOk.valid).toBe(true)
    expect(wfOk.items.map((x) => x.amount)).toEqual([40000, 30000, 20000, 10000])

    const wfBad = splitWindfall(100000, [
      { id: 'a', label: 'A', note: '', percent: 50 },
      { id: 'b', label: 'B', note: '', percent: 60 },
    ])
    expect(wfBad.valid).toBe(false)
    expect(wfBad.totalPct).toBe(110)
  })

  it('computes safeToSpend and handles over-committed state', () => {
    expect(computeSafeToSpend({ takeHome: 85000, monthlyInvesting: 50000, fixedOutflows: 22000 })).toEqual({
      isConfigured: true,
      safe: 13000,
      over: 0,
      isOverCommitted: false,
    })
    expect(computeSafeToSpend({ takeHome: 85000, monthlyInvesting: 60000, fixedOutflows: 30000 })).toEqual({
      isConfigured: true,
      safe: 0,
      over: 5000,
      isOverCommitted: true,
    })
    expect(computeSafeToSpend({ takeHome: 85000, monthlyInvesting: 50000, fixedOutflows: null }).isConfigured).toBe(false)
  })

  it('saves and resolves invest links with broker fallback', () => {
    const store: Record<string, string> = {}
    const orig = globalThis.localStorage
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (k: string) => store[k] ?? null,
        setItem: (k: string, v: string) => { store[k] = v },
      },
      configurable: true,
    })
    expect(saveInvestLink(122639, 'Parag Parikh Flexi Cap', 'groww', 'https://groww.in/mutual-funds/parag')).toBe(true)
    const hit = getInvestLink(122639, 'Parag Parikh Flexi Cap', 'indmoney')
    expect(hit?.url).toBe('https://groww.in/mutual-funds/parag')
    expect(hit?.isFallback).toBe(true)
    Object.defineProperty(globalThis, 'localStorage', { value: orig, configurable: true })
  })
})
