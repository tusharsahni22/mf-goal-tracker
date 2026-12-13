import { describe, expect, it } from 'vitest'
import { computeGoalStats, goalOnTrack, goalXirr } from '../goals'
import { goalMonteCarloInputs } from '../montecarlo'
import { goalRescue } from '../moneySaver'
import { countedHoldings } from '../holdingsSet'
import { bucketValue } from '../buckets'
import { completeCashflowsForXirr, xirr } from '../xirr'
import { realXirr } from '../cpi'
import { localDateString } from '../format'
import type { Goal, Holding } from '../types'

const daysAgo = (n: number) => {
  const d = new Date()
  d.setDate(d.getDate() - n)
  return localDateString(d)
}
const inDays = (n: number) => {
  const d = new Date()
  d.setDate(d.getDate() + n)
  return localDateString(d)
}

const mf = (patch: Partial<Holding>): Holding => ({
  id: 'h1',
  name: 'Parag Parikh Flexi Cap Fund-Direct Plan-Growth',
  assetType: 'mf',
  invested: 100_000,
  currentValue: 120_000,
  snapshotDate: daysAgo(1),
  source: 'cas',
  ...patch,
})

const goal = (patch: Partial<Goal>): Goal => ({
  id: 'g1',
  name: 'Retirement Fund',
  targetAmount: 1_000_000,
  targetDate: inDays(365),
  monthlySip: 0,
  ...patch,
})

describe('Batch 2 fault 10 — SIP needed credits growth of money already saved', () => {
  it('₹9L saved, ₹10L target, 12 months → ~₹454/mo, not ₹7,892/mo', () => {
    const h = mf({ invested: 800_000, currentValue: 900_000 })
    const [s] = computeGoalStats([goal({})], [h], { h1: { g1: 100 } })
    // Fractional months for maths (fault 30): 365 days ≈ 11.99, displays as 12.
    expect(s.monthsLeft).toBeCloseTo(11.99, 1)
    expect(s.sipAt10).toBeGreaterThan(400)
    expect(s.sipAt10).toBeLessThan(520)
  })

  it('corpus growth alone covering the target → SIP needed ₹0', () => {
    const h = mf({ invested: 900_000, currentValue: 980_000 })
    const [s] = computeGoalStats([goal({})], [h], { h1: { g1: 100 } })
    expect(s.sipAt10).toBe(0)
  })

  it('nothing saved → SIP needed is the full annuity figure', () => {
    const [s] = computeGoalStats([goal({})], [], {})
    // ₹10L in 12 months at 10% p.a. annuity-due ≈ ₹79,244/mo
    expect(s.sipAt10).toBeGreaterThan(78_000)
    expect(s.sipAt10).toBeLessThan(80_500)
  })
})

describe('Batch 2 fault 11 — effective SIP (detected) drives every verdict', () => {
  const sipHolding = mf({
    invested: 50_000,
    currentValue: 55_000,
    transactions: [
      { date: daysAgo(35), amount: 2600, units: 20, description: 'Systematic Investment Plan' },
      { date: daysAgo(5), amount: 2600, units: 20, description: 'Systematic Investment Plan' },
    ],
  })
  const alloc = { h1: { g1: 100 } }

  it('planned ₹0 + detected ₹2,600 → effectiveSip ₹2,600 detected', () => {
    const [s] = computeGoalStats([goal({})], [sipHolding], alloc)
    expect(s.detectedSip).toBe(2600)
    expect(s.effectiveSip).toBe(2600)
    expect(s.sipSource).toBe('detected')
  })

  it('planned larger than detected wins; never summed', () => {
    const [s] = computeGoalStats([goal({ monthlySip: 5000 })], [sipHolding], alloc)
    expect(s.effectiveSip).toBe(5000)
    expect(s.sipSource).toBe('planned')
  })

  it('Monte Carlo inputs use the detected SIP, not planned ₹0', () => {
    const inputs = goalMonteCarloInputs(goal({}), [sipHolding], alloc)
    expect(inputs.monthlySip).toBe(2600)
    expect(inputs.sipSource).toBe('detected')
  })

  it('on-track uses detected SIP', () => {
    // ₹55k now + ₹2,600/mo for 12 months at 11% ≈ ₹94k — covers a ₹90k target.
    const [s] = computeGoalStats(
      [goal({ targetAmount: 90_000 })],
      [sipHolding],
      alloc,
    )
    expect(goalOnTrack(s)).toBe(true)
  })

  it('Money Saver rescue reports the detected SIP as current, not "start from zero"', () => {
    const rows = goalRescue({
      holdings: [sipHolding],
      goals: [goal({ targetAmount: 5_000_000 })],
      allocations: alloc,
      asOf: localDateString(),
    })
    expect(rows).toHaveLength(1)
    expect(rows[0].currentSip).toBe(2600)
    expect(rows[0].extraSip).toBe(Math.max(0, rows[0].sipNeededTotal - 2600))
  })
})

describe('Batch 2 fault 12 — headline XIRR is true real, scope is honest', () => {
  it('real XIRR is below nominal XIRR for the same flows', () => {
    const txns = [{ date: daysAgo(730), amount: 100_000 }]
    const today = localDateString()
    const nominal = xirr(txns, 121_000, today)
    const real = realXirr(txns, 121_000, today, 6)
    expect(nominal).not.toBeNull()
    expect(real).not.toBeNull()
    expect(real!).toBeLessThan(nominal!)
  })

  it('completeCashflowsForXirr reports included/excluded scope', () => {
    const good = mf({
      id: 'good',
      transactions: [{ date: daysAgo(400), amount: 100_000, units: 100 }],
      units: 100,
    })
    const noHistory = mf({ id: 'bare', transactions: [], purchaseDate: undefined })
    const pending = mf({ id: 'pend', valuePending: true, currentValue: 50_000, invested: 50_000 })
    const { included, excluded } = completeCashflowsForXirr([good, noHistory, pending])
    expect(included).toBe(1)
    expect(excluded).toBe(1) // pending is skipped before scope counting; bare has no history
  })

  it('goal XIRR is real-basis and excludes NAV-pending holdings', () => {
    const good = mf({
      id: 'good',
      invested: 100_000,
      currentValue: 121_000,
      units: 100,
      transactions: [{ date: daysAgo(730), amount: 100_000, units: 100 }],
    })
    const pending = mf({
      id: 'pend',
      invested: 50_000,
      currentValue: 50_000,
      valuePending: true,
      transactions: [{ date: daysAgo(30), amount: 50_000, units: 40 }],
    })
    const alloc = { good: { g1: 100 }, pend: { g1: 100 } }
    const gx = goalXirr(goal({}), [good, pending], alloc)
    const expected = realXirr(good.transactions!, 121_000, localDateString())
    expect(gx).not.toBeNull()
    expect(gx!).toBeCloseTo(expected!, 10)
  })
})

describe('Batch 2 fault 17 — NAV-pending never poisons figures', () => {
  const pending = mf({
    id: 'pend',
    invested: 50_000,
    currentValue: 50_000,
    valuePending: true,
  })

  it('pending-only goal: gain ₹0 (not −₹50,000 / −100%), current ₹0, pending labelled', () => {
    const [s] = computeGoalStats([goal({})], [pending], { pend: { g1: 100 } })
    expect(s.current).toBe(0)
    expect(s.gain).toBe(0)
    expect(s.gainPct).toBe(0)
    expect(s.pendingInvested).toBe(50_000)
    expect(s.invested).toBe(50_000)
  })

  it('Monte Carlo current excludes the pending placeholder', () => {
    const inputs = goalMonteCarloInputs(goal({}), [pending], { pend: { g1: 100 } })
    expect(inputs.current).toBe(0)
  })

  it('bucket gain% excludes pending invested', () => {
    const v = bucketValue(
      { id: 'b1', name: 'B', members: [{ holdingId: 'pend', percent: 100 }] },
      [pending],
    )
    expect(v.current).toBe(0)
    expect(v.gainPct).toBe(0)
    expect(v.pendingInvested).toBe(50_000)
    expect(v.live).toBeNull()
  })
})

describe('Batch 2 fault 18 — one counted holdings set', () => {
  it('hidden and settled ₹0 excluded; pending and positive included', () => {
    const list = [
      mf({ id: 'a', currentValue: 10_000 }),
      mf({ id: 'b', currentValue: 10_000, hidden: true }),
      mf({ id: 'c', currentValue: 0, invested: 5_000 }),
      mf({ id: 'd', currentValue: 50_000, invested: 50_000, valuePending: true }),
      mf({ id: 'e', currentValue: 0.4, invested: 5_000 }),
    ]
    expect(countedHoldings(list).map((h) => h.id)).toEqual(['a', 'd'])
  })

  it('same goal figures from the counted set regardless of display toggles', () => {
    const hidden = mf({ id: 'b', currentValue: 500_000, invested: 400_000, hidden: true })
    const shown = mf({ id: 'a', currentValue: 100_000, invested: 90_000 })
    const alloc = { a: { g1: 100 }, b: { g1: 100 } }
    const [s] = computeGoalStats([goal({})], countedHoldings([shown, hidden]), alloc)
    expect(s.current).toBe(100_000)
    expect(s.holdingCount).toBe(1)
  })
})
