import type { Holding } from './types'

/**
 * THE one holdings set every figure in the app is computed from (fault 18).
 * Before this, Home/Family/Expenses filtered hidden + ₹0 holdings while
 * Goals/Analysis/MoneySaver/Retirement used raw holdings, so the same goal
 * showed different figures on different screens, and toggling the Holdings
 * "Show ₹0 holdings" display switch silently changed Home totals.
 *
 * Definition: a holding counts toward every total/verdict unless the user
 * hid it, or it is a settled ₹0 holding (value known and rounds to ₹0).
 * NAV-pending holdings DO count as holdings (their invested is real); their
 * unknown current value is excluded from value totals via knownCurrentValue.
 * The Holdings screen still receives ALL holdings so hidden/₹0 rows can be
 * managed/unhidden — its headline totals use this same counted set.
 */
export function isCountedHolding(h: Holding): boolean {
  return !h.hidden && (h.valuePending === true || Math.round(h.currentValue) > 0)
}

export function countedHoldings(holdings: Holding[]): Holding[] {
  return holdings.filter(isCountedHolding)
}
