import { describe, expect, it } from 'vitest'
import type { Bucket, Goal, Holding } from '../types'
import {
  addHoldingToGoalBucket,
  allocationsFromBuckets,
  bucketPercentTotals,
  bucketsFromAllocations,
  bucketValue,
  freePercentForHolding,
  linkHoldingToGoal,
  migrateBucketShapes,
  overCapHoldings,
  remapBucketHoldingIds,
  unassignedValue,
} from '../buckets'
import { goalMonteCarloInputs, runGoalMonteCarlo, runRetirementMonteCarlo } from '../montecarlo'
import { localDateString } from '../format'
import { streak } from '../insights'

const goal = (id: string, name: string, targetAmount: number): Goal => ({
  id,
  name,
  targetAmount,
  targetDate: '2030-03-31',
  monthlySip: 10_000,
})

const holding = (id: string, invested: number, currentValue: number): Holding => ({
  id,
  name: `Fund ${id}`,
  invested,
  currentValue,
  source: 'manual',
  snapshotDate: '2026-11-30',
})

describe('buckets — % split value math', () => {
  it('a 50% slice counts half the fund, and slices across buckets add up', () => {
    const h = holding('h1', 100_000, 120_000)
    const b1: Bucket = { id: 'b1', name: 'Core', goalId: 'g1', members: [{ holdingId: 'h1', percent: 50 }] }
    const b2: Bucket = { id: 'b2', name: 'Satellite', goalId: 'g2', members: [{ holdingId: 'h1', percent: 30 }] }
    expect(bucketValue(b1, [h]).current).toBe(60_000)
    expect(bucketValue(b1, [h]).invested).toBe(50_000)
    expect(bucketValue(b2, [h]).current).toBe(36_000)
    // The remaining 20% is unassigned — never silently assigned anywhere.
    const u = unassignedValue([h], [b1, b2])
    expect(u.current).toBe(24_000)
    expect(u.invested).toBe(20_000)
  })

  it('pending-NAV holdings contribute nothing to bucket current value', () => {
    const h = holding('h1', 100_000, 100_000)
    h.valuePending = true
    const b: Bucket = { id: 'b1', name: 'Core', goalId: 'g1', members: [{ holdingId: 'h1', percent: 100 }] }
    const v = bucketValue(b, [h])
    expect(v.current).toBe(0)
    expect(v.pendingInvested).toBe(100_000)
    expect(unassignedValue([h], []).pendingInvested).toBe(100_000)
  })

  it('allocations derived from buckets round-trip back to the same buckets', () => {
    const goals = [goal('g1', 'Marriage', 1_500_000), goal('g2', 'Car', 400_000)]
    const holdings = [holding('h1', 100_000, 120_000), holding('h2', 50_000, 60_000)]
    const buckets: Bucket[] = [
      { id: 'b1', name: 'Marriage funds', goalId: 'g1', members: [{ holdingId: 'h1', percent: 70 }, { holdingId: 'h2', percent: 100 }] },
      { id: 'b2', name: 'Car funds', goalId: 'g2', members: [{ holdingId: 'h1', percent: 30 }] },
    ]
    const alloc = allocationsFromBuckets(buckets, holdings, goals)
    expect(alloc['h1']).toEqual({ g1: 70, g2: 30 })
    // A missing key means 0% everywhere in the app (`?? 0` at read sites).
    expect(alloc['h2']).toEqual({ g1: 100 })
    // Round-trip: buckets rebuilt from those allocations carry the same splits.
    const rebuilt = bucketsFromAllocations(alloc, holdings, goals)
    const totals = bucketPercentTotals(rebuilt)
    expect(totals['h1']).toBe(100)
    expect(totals['h2']).toBe(100)
    const marriage = rebuilt.find((b) => b.goalId === 'g1')
    expect(marriage?.members.find((m) => m.holdingId === 'h1')?.percent).toBe(70)
  })
})

describe('buckets — % cap validation (sum ≤ 100)', () => {
  it('free % is 100 minus what other buckets already hold', () => {
    const buckets: Bucket[] = [
      { id: 'b1', name: 'A', members: [{ holdingId: 'h1', percent: 60 }] },
      { id: 'b2', name: 'B', members: [{ holdingId: 'h1', percent: 30 }] },
    ]
    expect(freePercentForHolding(buckets, 'h1')).toBe(10)
    // Excluding the bucket being edited frees its own slice.
    expect(freePercentForHolding(buckets, 'h1', 'b2')).toBe(40)
    expect(freePercentForHolding(buckets, 'h2')).toBe(100)
  })

  it('over-cap holdings are flagged, never silently reassigned', () => {
    const buckets: Bucket[] = [
      { id: 'b1', name: 'A', members: [{ holdingId: 'h1', percent: 70 }] },
      { id: 'b2', name: 'B', members: [{ holdingId: 'h1', percent: 50 }] },
    ]
    const over = overCapHoldings(buckets)
    expect(over).toEqual([{ holdingId: 'h1', total: 120 }])
    expect(overCapHoldings([{ id: 'b1', name: 'A', members: [{ holdingId: 'h1', percent: 100 }] }])).toEqual([])
  })

  it('adding a fund to a goal bucket caps the slice and reuses the goal bucket', () => {
    const goals = [goal('g1', 'Marriage', 1_500_000)]
    const out = addHoldingToGoalBucket([], 'h1', 'g1', 100, goals)
    expect(out).toHaveLength(1)
    expect(out[0].name).toBe('Marriage funds')
    expect(out[0].members).toEqual([{ holdingId: 'h1', percent: 100 }])
    // Adding a second fund reuses the same bucket, no duplicate created.
    const out2 = addHoldingToGoalBucket(out, 'h2', 'g1', 50, goals)
    expect(out2).toHaveLength(1)
    expect(out2[0].members).toHaveLength(2)
  })
})

describe('buckets — migration (never lose user data)', () => {
  it('old-shape buckets (holdingIds) become 100% members', () => {
    const migrated = migrateBucketShapes([
      { id: 'b1', name: 'Old', holdingIds: ['h1', 'h2'] },
    ])
    expect(migrated).toEqual([
      {
        id: 'b1',
        name: 'Old',
        goalId: null,
        members: [{ holdingId: 'h1', percent: 100 }, { holdingId: 'h2', percent: 100 }],
      },
    ])
  })

  it('old buckets that over-assign a fund are kept as-is for manual fix', () => {
    const migrated = migrateBucketShapes([
      { id: 'b1', name: 'A', holdingIds: ['h1'] },
      { id: 'b2', name: 'B', holdingIds: ['h1'] },
    ])
    // Both keep 100% — the UI flags the 200% total instead of reassigning.
    expect(overCapHoldings(migrated)).toEqual([{ holdingId: 'h1', total: 200 }])
  })

  it('empty buckets + existing allocations auto-create one bucket per goal', () => {
    const goals = [goal('g1', 'Marriage', 1_500_000), goal('g2', 'Car', 400_000)]
    const holdings = [holding('h1', 100_000, 120_000)]
    const alloc = { h1: { g1: 70, g2: 30 } }
    const buckets = bucketsFromAllocations(alloc, holdings, goals)
    expect(buckets).toHaveLength(2)
    expect(buckets.find((b) => b.goalId === 'g1')?.members).toEqual([{ holdingId: 'h1', percent: 70 }])
    expect(buckets.find((b) => b.goalId === 'g2')?.members).toEqual([{ holdingId: 'h1', percent: 30 }])
  })

  it('combining holdings remaps bucket members onto the merged id, value-weighted (fault 28)', () => {
    // Percents are per-folio and must never be added: 40% of folio A plus
    // 60% of folio B (equal values) is 50% of the combined holding, not 100%.
    const buckets: Bucket[] = [
      { id: 'b1', name: 'A', goalId: 'g1', members: [{ holdingId: 'h1', percent: 40 }, { holdingId: 'h2', percent: 60 }] },
    ]
    const remapped = remapBucketHoldingIds(buckets, { h1: 'h-merged', h2: 'h-merged' })
    expect(remapped[0].members).toEqual([{ holdingId: 'h-merged', percent: 50 }])
  })
})

describe('issue 9 — Monte Carlo medians agree across views', () => {
  it('Goals-tab p50 === Retirement-tab p50AtRetirement for the same goal + inputs', () => {
    const g = goal('g1', 'Retirement', 10_120_000)
    const holdings = [holding('h1', 400_000, 500_000)]
    const allocations = { h1: { g1: 100 } }
    const inputs = goalMonteCarloInputs(g, holdings, allocations, {
      equity: { returnPct: 12, volPct: 15 },
      debt: { returnPct: 7, volPct: 3 },
      gold: { returnPct: 8, volPct: 12 },
    })
    const goalMc = runGoalMonteCarlo({
      current: inputs.current,
      target: inputs.target,
      monthlySip: inputs.monthlySip,
      months: inputs.months,
      annualReturn: inputs.annualReturn,
      annualVol: inputs.annualVol,
    })
    const retMc = runRetirementMonteCarlo({
      current: inputs.current,
      monthlySip: inputs.monthlySip,
      accumulationMonths: inputs.months,
      retirementMonths: 35 * 12,
      monthlyWithdrawalAtRetirement: 100_000,
      inflationRate: 0.06,
      annualReturn: inputs.annualReturn,
      annualVol: inputs.annualVol,
      retirementAge: 50,
    })
    expect(retMc.p50AtRetirement).toBe(goalMc.p50)
  })
})

describe('issue 5/7 — local dates and the check-in streak', () => {
  it('localDateString is today in local time, never a UTC-shifted date', () => {
    const d = new Date()
    const p = (n: number) => String(n).padStart(2, '0')
    expect(localDateString()).toBe(`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`)
    expect(localDateString(d)).toBe(`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`)
  })

  it('a check-in stamped today (local) counts as streak day 1', () => {
    const today = localDateString()
    const st = streak([today])
    expect(st.days).toBe(1)
    expect(st.last).toBe(today)
  })
})


describe('linkHoldingToGoal — EPF import Goal-link choice', () => {
  it('creates a dedicated EPF bucket at 100% when unlinked', () => {
    const out = linkHoldingToGoal([], 'epf1', 'g-ret', 'EPF')
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ name: 'EPF', goalId: 'g-ret', members: [{ holdingId: 'epf1', percent: 100 }] })
  })

  it('reuses a sole-member bucket and updates its goal', () => {
    const buckets: Bucket[] = [{ id: 'b1', name: 'EPF', goalId: 'g1', members: [{ holdingId: 'epf1', percent: 60 }] }]
    const out = linkHoldingToGoal(buckets, 'epf1', 'g2', 'EPF')
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ id: 'b1', goalId: 'g2', members: [{ holdingId: 'epf1', percent: 100 }] })
  })

  it('unlinks with No goal but keeps the bucket', () => {
    const buckets: Bucket[] = [{ id: 'b1', name: 'EPF', goalId: 'g1', members: [{ holdingId: 'epf1', percent: 100 }] }]
    const out = linkHoldingToGoal(buckets, 'epf1', null, 'EPF')
    expect(out).toEqual([{ id: 'b1', name: 'EPF', goalId: null, members: [{ holdingId: 'epf1', percent: 100 }] }])
  })

  it('shared bucket: only EPF moves, other funds keep their goal', () => {
    const buckets: Bucket[] = [{
      id: 'b1', name: 'Retirement funds', goalId: 'g-ret',
      members: [{ holdingId: 'mf1', percent: 100 }, { holdingId: 'epf1', percent: 100 }],
    }]
    const out = linkHoldingToGoal(buckets, 'epf1', 'g-marriage', 'EPF')
    expect(out[0]).toMatchObject({ id: 'b1', goalId: 'g-ret', members: [{ holdingId: 'mf1', percent: 100 }] })
    expect(out[1]).toMatchObject({ name: 'EPF', goalId: 'g-marriage', members: [{ holdingId: 'epf1', percent: 100 }] })
  })

  it('collapses splits to 100% on the chosen goal', () => {
    const buckets: Bucket[] = [
      { id: 'b1', name: 'A', goalId: 'g1', members: [{ holdingId: 'epf1', percent: 50 }] },
      { id: 'b2', name: 'B', goalId: 'g2', members: [{ holdingId: 'epf1', percent: 50 }] },
    ]
    const out = linkHoldingToGoal(buckets, 'epf1', 'g2', 'EPF')
    const total = out.flatMap((b) => b.members).filter((m) => m.holdingId === 'epf1').reduce((sum, m) => sum + m.percent, 0)
    expect(total).toBe(100)
    expect(out.find((b) => b.members.some((m) => m.holdingId === 'epf1'))?.goalId).toBe('g2')
  })

  it('No goal with nothing linked is a no-op', () => {
    expect(linkHoldingToGoal([], 'epf1', null, 'EPF')).toEqual([])
  })
})
