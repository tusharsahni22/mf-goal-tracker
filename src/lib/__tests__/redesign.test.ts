import { describe, expect, it } from 'vitest'
import {
  rebalanceRecommendation,
  riskFromNavHistory,
  survivalPctLabel,
} from '../analysis'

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
})
