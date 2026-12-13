import type { Holding } from './types'

/** The Edit-holding sheet's draft: every field as typed text. */
export interface HoldingEditDraft {
  name: string
  invested: string
  currentValue: string
  units: string
  rate: string
  tenure: string
  maturity: string
  account: string
  ticker: string
  grams: string
  purity: string
  monthly: string
  nominee: string
}

export function holdingEditDraft(h: Holding): HoldingEditDraft {
  return {
    name: h.name,
    invested: String(h.invested ?? ''),
    currentValue: String(h.currentValue ?? ''),
    units: String(h.units ?? ''),
    rate: String(h.interestRatePct ?? ''),
    tenure: String(h.tenureMonths ?? ''),
    maturity: h.maturityDate ?? '',
    account: h.accountNumber ?? '',
    ticker: h.ticker ?? '',
    grams: String(h.metalGrams ?? ''),
    purity: h.metalPurity ?? '',
    monthly: String(h.monthlyContribution ?? ''),
    nominee: h.nominee ?? '',
  }
}

/**
 * Apply the Edit sheet to a holding (fault 41).
 *
 * Optional text fields (account number, ticker, purity, maturity date,
 * nominee) CLEAR when the user empties them — the old
 * `draft.trim() || holding.field` save silently kept the old value, so
 * a wrong account number / nominee could never be removed. Numeric
 * fields keep the old value when left blank or invalid (blanking
 * "invested" must not zero a holding by accident), and the name keeps
 * the old value when blanked.
 */
export function applyHoldingEdit(holding: Holding, draft: HoldingEditDraft): Holding {
  const num = (v: string) => {
    const x = Number(v)
    return Number.isFinite(x) && x > 0 ? x : undefined
  }
  const text = (v: string) => v.trim() || undefined
  return {
    ...holding,
    name: draft.name.trim() || holding.name,
    invested: num(draft.invested) ?? holding.invested,
    currentValue: num(draft.currentValue) ?? holding.currentValue,
    units: num(draft.units) ?? holding.units,
    interestRatePct: num(draft.rate) ?? holding.interestRatePct,
    tenureMonths: num(draft.tenure) ?? holding.tenureMonths,
    maturityDate: text(draft.maturity),
    monthlyContribution: num(draft.monthly) ?? holding.monthlyContribution,
    accountNumber: text(draft.account) ?? null,
    ticker: text(draft.ticker),
    metalGrams: num(draft.grams) ?? holding.metalGrams,
    metalPurity: text(draft.purity),
    nominee: text(draft.nominee),
  }
}
