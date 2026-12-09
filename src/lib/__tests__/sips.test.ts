import { describe, expect, it } from 'vitest'
import { analyzeRefreshReminder, extractSipsFromHoldings } from '../sips'
import type { Holding } from '../types'

function makeHolding(id: string, dates: string[]): Holding {
  return {
    id,
    name: `Fund ${id}`,
    invested: dates.length * 1000,
    currentValue: dates.length * 1050,
    units: dates.length * 10,
    snapshotDate: dates[dates.length - 1] ?? '2026-12-01',
    source: 'cas',
    transactions: dates.map((date) => ({ date, amount: 1000 })),
  }
}

describe('analyzeRefreshReminder', () => {
  it('returns shouldShow=false for empty holdings', () => {
    const res = analyzeRefreshReminder([], null, new Date('2026-12-09T12:00:00'))
    expect(res.shouldShow).toBe(false)
    expect(res.frequency).toBe('none')
  })

  it('detects weekly order cadence and marks orderPossiblyDue after 7+ days', () => {
    const h = makeHolding('w', ['2026-11-10', '2026-11-17', '2026-11-24', '2026-12-01'])
    const res = analyzeRefreshReminder([h], '2026-12-09T10:00:00', new Date('2026-12-09T12:00:00'))
    expect(res.frequency).toBe('weekly')
    expect(res.frequencyLabel).toBe('weekly')
    expect(res.latestOrderDate).toBe('2026-12-01')
    expect(res.orderPossiblyDue).toBe(true)
    expect(res.navStale).toBe(false)
    expect(res.shouldShow).toBe(true)
  })

  it('detects monthly order cadence and hides banner when refreshed today and not overdue', () => {
    const h = makeHolding('m', ['2026-09-05', '2026-10-05', '2026-11-05', '2026-12-05'])
    const res = analyzeRefreshReminder([h], '2026-12-09T09:30:00', new Date('2026-12-09T12:00:00'))
    expect(res.frequency).toBe('monthly')
    expect(res.orderPossiblyDue).toBe(false)
    expect(res.navStale).toBe(false)
    expect(res.shouldShow).toBe(false)
  })

  it('flags navStale when lastNavRefresh is from a previous day', () => {
    const h = makeHolding('m', ['2026-10-05', '2026-11-05', '2026-12-05'])
    const res = analyzeRefreshReminder([h], '2026-12-08T18:00:00', new Date('2026-12-09T12:00:00'))
    expect(res.frequency).toBe('monthly')
    expect(res.navStale).toBe(true)
    expect(res.shouldShow).toBe(true)
  })
})

describe('extractSipsFromHoldings', () => {
  it('does not treat two irregular equal-amount transfers as a monthly SIP', () => {
    const h: Holding = {
      id: 'liq',
      name: 'HDFC Liquid Fund',
      invested: 99996,
      currentValue: 100500,
      units: 20,
      snapshotDate: '2026-12-01',
      source: 'cas',
      transactions: [
        { date: '2026-11-10', amount: 49998, description: 'Purchase' },
        { date: '2026-11-13', amount: 49998, description: 'Purchase' },
      ],
    }
    expect(extractSipsFromHoldings([h], new Date('2026-12-09T12:00:00'))).toEqual([])
  })
})
