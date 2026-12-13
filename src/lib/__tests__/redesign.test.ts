import { describe, expect, it } from 'vitest'
import {
  rebalanceRecommendation,
  riskFromNavHistory,
  survivalPctLabel,
} from '../analysis'
import { goalOnTrack, goalStatusPill, isSafeGoal, startsFromNote, withSafeGoalDefaults, type GoalStats } from '../goals'

function stat(over: Partial<GoalStats> & { goal: GoalStats['goal'] }): GoalStats {
  return {
    invested: 0,
    current: 0,
    gain: 0,
    gainPct: 0,
    progressPct: 0,
    gap: over.goal.targetAmount,
    monthsLeft: 36,
    sipAt10: 0,
    sipPlain: 0,
    holdingCount: 0,
    pendingInvested: 0,
    effectiveSip: over.goal.monthlySip ?? 0,
    sipSource: (over.goal.monthlySip ?? 0) > 0 ? 'planned' : 'none',
    detectedSip: 0,
    ...over,
  }
}

describe('pixel rebuild — shared goal status helpers', () => {
  it('funded goal is on track', () => {
    const s = stat({ goal: { id: 'g', name: 'X', targetAmount: 100000, targetDate: '2029-01-31' }, current: 100000, gap: 0 })
    expect(goalOnTrack(s)).toBe(true)
    expect(goalStatusPill(s)).toEqual({ label: 'On track', tone: 'primary' })
  })

  it('SIP at 11% reaching the target in time is on track', () => {
    // ₹0 now, ₹10,000/mo for 36 months at 11% ≈ ₹4.4L — covers a ₹4L target.
    const s = stat({ goal: { id: 'g', name: 'X', targetAmount: 400000, targetDate: '2029-01-31', monthlySip: 10000 }, current: 0, gap: 400000, monthsLeft: 36 })
    expect(goalOnTrack(s)).toBe(true)
  })

  it('no SIP and unfunded is not on track', () => {
    const s = stat({ goal: { id: 'g', name: 'X', targetAmount: 400000, targetDate: '2029-01-31' }, current: 0, gap: 400000 })
    expect(goalOnTrack(s)).toBe(false)
    expect(goalStatusPill(s)).toEqual({ label: 'Not started', tone: 'rose' })
  })

  it('funded-but-in-progress shows Building, not On track, when the SIP cannot close the gap', () => {
    const s = stat({ goal: { id: 'g', name: 'X', targetAmount: 1000000, targetDate: '2029-01-31' }, current: 50000, gap: 950000, monthsLeft: 12 })
    expect(goalOnTrack(s)).toBe(false)
    expect(goalStatusPill(s)).toEqual({ label: 'Building', tone: 'grey' })
  })

  it('startsFromNote pulls "Mar \'27" from a note, null otherwise', () => {
    expect(startsFromNote('Marriage fund from Mar 2027')).toBe("Mar '27")
    expect(startsFromNote('no date here')).toBeNull()
    expect(startsFromNote(undefined)).toBeNull()
  })

  it('unfunded goal with a start month in its note shows Starts {Mon \'yy}', () => {
    const s = stat({ goal: { id: 'g', name: 'X', targetAmount: 1500000, targetDate: '2030-03-31', note: 'from Mar 2027' }, current: 0, gap: 1500000 })
    expect(goalStatusPill(s)).toEqual({ label: "Starts Mar '27", tone: 'rose' })
  })
})


describe('redesign — rebalance safe-goal rule', () => {
  it('safe goal at 0% equity is on track with no move', () => {
    const r = rebalanceRecommendation({ currentEquityPct: 0, monthsLeft: 24, current: 500000, safe: true })
    expect(r.targetEquityPct).toBe(0)
    expect(r.action).toBe('on-track')
    expect(r.moveAmount).toBe(0)
  })

  it('safe goal at 20% equity only ever moves equity back to safe', () => {
    const r = rebalanceRecommendation({ currentEquityPct: 20, monthsLeft: 24, current: 500000, safe: true })
    expect(r.action).toBe('equity-to-safe')
    expect(r.moveAmount).toBeCloseTo(100000)
    expect(r.targetEquityPct).toBe(0)
  })

  it('safe goal never suggests safe-to-equity, even when the glide path would', () => {
    // A short-horizon goal: glide would target 30–50% equity, but safe wins.
    for (const monthsLeft of [0, 6, 24, 120]) {
      const r = rebalanceRecommendation({ currentEquityPct: 0, monthsLeft, current: 100000, safe: true })
      expect(r.action).not.toBe('safe-to-equity')
    }
  })

  it('normal goal below its glide target may move safe to equity', () => {
    // 24 months left → glide target 50%; at 10% equity the move is safe→equity.
    const r = rebalanceRecommendation({ currentEquityPct: 10, monthsLeft: 24, current: 200000 })
    expect(r.targetEquityPct).toBe(50)
    expect(r.action).toBe('safe-to-equity')
    expect(r.moveAmount).toBeCloseTo(80000)
  })

  it('goal with no holdings reports no-holdings, not a move', () => {
    const r = rebalanceRecommendation({ currentEquityPct: 0, monthsLeft: 24, current: 0 })
    expect(r.action).toBe('no-holdings')
    expect(r.moveAmount).toBe(0)
  })

  it('drift under 5pts is on track (no churn on small moves)', () => {
    const r = rebalanceRecommendation({ currentEquityPct: 52, monthsLeft: 24, current: 100000 })
    expect(r.action).toBe('on-track')
  })

  it('goal due within 12 months is due-soon, never safe-to-equity (Sister Marriage case)', () => {
    for (const monthsLeft of [0, 3, 12]) {
      const r = rebalanceRecommendation({ currentEquityPct: 0, monthsLeft, current: 499108 })
      expect(r.action).toBe('due-soon')
      expect(r.moveAmount).toBe(0)
    }
    // 13 months is outside the guard and may move to equity.
    const r = rebalanceRecommendation({ currentEquityPct: 0, monthsLeft: 13, current: 100000 })
    expect(r.action).toBe('safe-to-equity')
  })

  it('Emergency / Gold Reserve goals are safe by name only when the toggle was never set (fault 31)', () => {
    // safe: false is an explicit user choice and wins over the name — an
    // Emergency goal can be un-safed. Only safe === undefined defaults by name.
    const emergency = { id: 'e', name: 'Emergency fund', targetAmount: 1000000, targetDate: '2027-12-31', safe: false }
    const emergencyUnset = { id: 'e2', name: 'Emergency fund', targetAmount: 1000000, targetDate: '2027-12-31' }
    const gold = { id: 'g', name: 'Gold Reserve', targetAmount: 500000, targetDate: '2036-11-30' }
    const marriage = { id: 'm', name: 'Marriage', targetAmount: 1500000, targetDate: '2030-03-31', safe: false }
    expect(isSafeGoal(emergency)).toBe(false)
    expect(isSafeGoal(emergencyUnset)).toBe(true)
    expect(isSafeGoal(gold)).toBe(true)
    expect(isSafeGoal(marriage)).toBe(false)
    const migrated = withSafeGoalDefaults([emergency, emergencyUnset, gold, marriage])
    expect(migrated[0].safe).toBe(false)
    expect(migrated[1].safe).toBe(true)
    expect(migrated[2].safe).toBe(true)
    expect(migrated[3].safe).toBe(false)
    // A safe-by-name goal whose flag was never set can never be told to move into equity.
    const r = rebalanceRecommendation({ currentEquityPct: 0, monthsLeft: 13, current: 10105, safe: isSafeGoal(migrated[1]) })
    expect(r.action).toBe('on-track')
    expect(r.targetEquityPct).toBe(0)
  })
})

describe('redesign — survival % formatting', () => {
  it('verdict badge and stat use the same 1-decimal label', () => {
    expect(survivalPctLabel(0.3)).toBe('0.3%')
    expect(survivalPctLabel(0)).toBe('0.0%')
    expect(survivalPctLabel(87.26)).toBe('87.3%')
  })
})

describe('redesign — risk table inclusion (null scheme code)', () => {
  it('a holding with no NAV history reports nulls, rendered as "needs NAV history"', () => {
    // SBI Gold has schemeCode null → no history → every stat null.
    const stats = riskFromNavHistory([])
    expect(stats.volatilityPct).toBeNull()
    expect(stats.return3y).toBeNull()
    expect(stats.return1m).toBeNull()
    expect(stats.maxDrawdownPct).toBeNull()
  })

  it('one 100x data-glitch day does not poison volatility (HDFC Liquid 119091, 2015-08-30)', () => {
    // Smooth liquid-fund series (~0.02%/day) with a single 28.56 -> 2857.24
    // restatement jump. Unfiltered, that one day gives ~2400% annualised vol.
    const history: { date: string; nav: number }[] = []
    let nav = 3500
    for (let i = 0; i < 200; i++) {
      history.push({ date: `2025-01-${String((i % 28) + 1).padStart(2, '0')}`, nav })
      nav *= 1.0002
      if (i === 99) nav = 28.56 // glitch day: next point jumps back 100x
      if (i === 100) nav = 2857.24
    }
    const stats = riskFromNavHistory(history)
    expect(stats.volatilityPct).not.toBeNull()
    expect(stats.volatilityPct!).toBeLessThan(5)
  })
})
