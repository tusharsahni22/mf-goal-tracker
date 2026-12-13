import type { Holding, Tx } from './types'
import { localDateString, monthsUntil, pct } from './format'
import { isLongTerm, LTCG_EXEMPTION, taxTypeOf } from './tax'

/** True when a holding's current value is still unknown (NAV pending) — its stored currentValue is only the invested placeholder. */
export function isValuePending(h: Holding): boolean {
  return h.valuePending === true
}

/** Current value that is safe to add into totals: 0 while the NAV is pending. */
export function knownCurrentValue(h: Holding): number {
  return h.valuePending ? 0 : h.currentValue
}

export type AssetClass = 'equity' | 'debt' | 'gold'

/** Simple name-based classification. Liquid / debt funds are the safe bucket; gold funds/ETFs are gold; the rest is equity. */
export function classifyHolding(h: Holding): AssetClass {
  const t = h.assetType ?? 'mf'
  if (t === 'epf' || t === 'ppf' || t === 'fd' || t === 'rd' || t === 'bond' || t === 'bank') {
    return h.isSgb ? 'gold' : 'debt'
  }
  if (t === 'gold' || t === 'silver') return 'gold'
  if (t === 'stock') return 'equity'
  if (t === 'nps') return 'equity'
  const n = h.name.toLowerCase()
  if (n.includes('liquid') || n.includes('overnight') || n.includes('money market') || n.includes('ultra short') || n.includes('short duration') || n.includes('debt') || n.includes('gilt') || n.includes('bond')) return 'debt'
  if (n.includes('gold')) return 'gold'
  return 'equity'
}

/** Projected value at target date: current corpus grown + monthly SIPs. Annual rate as decimal. */
export function projectValue(current: number, monthlySip: number, months: number, annualRate: number): number {
  if (months <= 0) return current
  const r = annualRate / 12
  if (r === 0) return current + monthlySip * months
  return current * Math.pow(1 + r, months) + monthlySip * ((Math.pow(1 + r, months) - 1) / r) * (1 + r)
}

export interface Projection {
  conservative: number
  expected: number
  optimistic: number
}

/** Conservative 8% / expected 11% / optimistic 14% p.a. — illustrative, labelled as such in the UI. */
export function projectRange(current: number, monthlySip: number, months: number): Projection {
  return {
    conservative: projectValue(current, monthlySip, months, 0.08),
    expected: projectValue(current, monthlySip, months, 0.11),
    optimistic: projectValue(current, monthlySip, months, 0.14),
  }
}

/**
 * Months until the goal is reached at `monthlySip` and `annualRate`, starting from `current`.
 * Returns 0 if already funded, Infinity if it never reaches (no SIP and no growth).
 * Default rate is 11% — the "expected" rate used by every finish-date display
 * (goal card, projection chart, extra-SIP card, Dashboard) so they all agree.
 * The goal card used 10% while the chart used 11%, which showed 95 months in
 * one place and 98 in another for the same goal (Dec 2026 bug).
 */
export function monthsToReach(current: number, target: number, monthlySip: number, annualRate = 0.11): number {
  if (current >= target) return 0
  const r = annualRate / 12
  if (r <= 0) {
    return monthlySip > 0 ? Math.ceil((target - current) / monthlySip) : Infinity
  }
  // FV = C(1+r)^n + S * ((1+r)^n - 1)/r * (1+r). Solve for (1+r)^n.
  const a = current + (monthlySip * (1 + r)) / r
  const b = target + (monthlySip * (1 + r)) / r
  if (a <= 0 || b <= 0) return Infinity
  const n = Math.log(b / a) / Math.log(1 + r)
  return Number.isFinite(n) ? Math.ceil(n) : Infinity
}

export function finishDateISO(months: number, from = new Date()): string | null {
  if (!Number.isFinite(months)) return null
  const d = new Date(from.getFullYear(), from.getMonth() + months, from.getDate())
  // Local date, not the UTC slice — toISOString() shifts a local-midnight date back a day in IST.
  return localDateString(d)
}

/**
 * Glide path: target equity % falls as the target date approaches.
 * >5y away: 80% equity · 3–5y: 65% · 1–3y: 50% · <1y: 30% · at target: 10%.
 * Simple rule of thumb, labelled as such — not advice.
 */
export function glideEquityPct(monthsLeft: number): number {
  if (monthsLeft <= 0) return 10
  if (monthsLeft < 12) return 30
  if (monthsLeft < 36) return 50
  if (monthsLeft <= 60) return 65
  return 80
}

export type RebalanceAction = 'no-holdings' | 'on-track' | 'due-soon' | 'equity-to-safe' | 'safe-to-equity'

export interface RebalanceRecommendation {
  /** Effective target equity % — 0 for safe goals, else the glide path. */
  targetEquityPct: number
  currentEquityPct: number
  drift: number
  /** ₹ to move to reach the target (0 when on track / no holdings). */
  moveAmount: number
  action: RebalanceAction
}

/**
 * Pure rebalance recommendation for one goal. Safe goals target 0% equity,
 * so their drift can never be negative and they are never told to move money
 * from safe to equity — a drift only ever moves equity back to safe.
 * Drift under 5pts is "on track" (avoids churn on small moves).
 */
export function rebalanceRecommendation(opts: {
  currentEquityPct: number
  monthsLeft: number
  current: number
  safe?: boolean
}): RebalanceRecommendation {
  const targetEquityPct = opts.safe ? 0 : glideEquityPct(opts.monthsLeft)
  const drift = opts.currentEquityPct - targetEquityPct
  const moveAmount = (Math.abs(drift) / 100) * opts.current
  if (opts.current === 0) {
    return { targetEquityPct, currentEquityPct: opts.currentEquityPct, drift, moveAmount: 0, action: 'no-holdings' }
  }
  if (Math.abs(drift) < 5) {
    return { targetEquityPct, currentEquityPct: opts.currentEquityPct, drift, moveAmount: 0, action: 'on-track' }
  }
  const action: RebalanceAction = drift > 0 ? 'equity-to-safe' : 'safe-to-equity'
  // Never recommend moving money into equity when a goal is 12 months or less
  // away (matches the goal-detail "Safe · under 12 months out" label). This is
  // reported as 'due-soon', not 'on-track': the allocation may be far from the
  // glide target, it is simply too late to add equity risk.
  if (action === 'safe-to-equity' && opts.monthsLeft <= 12) {
    return { targetEquityPct, currentEquityPct: opts.currentEquityPct, drift, moveAmount: 0, action: 'due-soon' }
  }
  return {
    targetEquityPct,
    currentEquityPct: opts.currentEquityPct,
    drift,
    moveAmount,
    action,
  }
}

/**
 * Survival % label — the Retirement verdict badge AND the survival stat must
 * show the same figure (1 decimal). 0.3% rounded to 0 decimals reads as "0%",
 * contradicting the "0.3%" stat (Dec 2026 bug) — always use this helper.
 */
export function survivalPctLabel(survivalPct: number): string {
  return pct(survivalPct, 1)
}

// ---------------------------------------------------------------------------
// Capital gains — FIFO lots (simplified, clearly labelled in the UI)
// ---------------------------------------------------------------------------

export interface Lot {
  date: string
  units: number
  costPerUnit: number
}

export interface GainsSummary {
  lots: Lot[]
  totalUnits: number
  totalCost: number
  currentValue: number
  unrealisedGain: number
  /** Equity: held > 12 months = LTCG. Debt/gold rules differ — see UI note. */
  ltcg: number
  stcg: number
  /** LTCG exemption ₹1.25L per financial year (equity). */
  ltcgExempt: number
  ltcgTaxable: number
  hasTransactions: boolean
}

/**
 * Build FIFO lots from purchase transactions (amount > 0 = buy, amount < 0 = sell/redemption
 * consumes oldest lots first). Unrealised gain is valued at `currentNav` (or the holding's
 * snapshot value per unit when NAV is unknown). Only meaningful after a CAS import.
 */
export function fifoGains(h: Holding): GainsSummary {
  const empty: GainsSummary = {
    lots: [], totalUnits: 0, totalCost: 0, currentValue: h.currentValue,
    unrealisedGain: 0, ltcg: 0, stcg: 0, ltcgExempt: 0, ltcgTaxable: 0, hasTransactions: false,
  }
  const txns = (h.transactions ?? []).filter((t) => t.amount !== 0)
  if (txns.length === 0 || h.units == null) return empty

  const lots: Lot[] = []
  for (const t of [...txns].sort((a, b) => a.date.localeCompare(b.date))) {
    if (t.amount > 0) {
      const units = t.units ?? (t.nav ? t.amount / t.nav : 0)
      if (units > 0) lots.push({ date: t.date, units, costPerUnit: t.nav ?? t.amount / units })
    } else {
      let toSell = t.units ?? 0
      if (toSell <= 0 && t.nav) toSell = Math.abs(t.amount) / t.nav
      while (toSell > 0 && lots.length > 0) {
        const lot = lots[0]
        const used = Math.min(lot.units, toSell)
        lot.units -= used
        toSell -= used
        if (lot.units <= 1e-9) lots.shift()
      }
    }
  }
  const price = h.nav ?? (h.units > 0 ? h.currentValue / h.units : 0)
  const totalUnits = lots.reduce((s, l) => s + l.units, 0)
  const totalCost = lots.reduce((s, l) => s + l.units * l.costPerUnit, 0)
  const currentValue = totalUnits * price
  const type = taxTypeOf(h)
  const todayIso = localDateString()
  let ltcg = 0
  let stcg = 0
  for (const lot of lots) {
    const gain = lot.units * (price - lot.costPerUnit)
    if (isLongTerm(type, lot.date, todayIso)) ltcg += gain
    else stcg += gain
  }
  // ₹1.25L exemption is equity LTCG only (gold gets none); short-term
  // losses offset LTCG before the exemption is applied.
  const ltAfterStLoss = ltcg > 0 ? Math.max(0, ltcg - Math.max(0, -stcg)) : 0
  const ltcgExempt = type === 'equity' ? Math.min(ltAfterStLoss, LTCG_EXEMPTION) : 0
  const ltcgTaxable = Math.max(0, ltAfterStLoss - ltcgExempt)
  return {
    lots, totalUnits, totalCost, currentValue,
    unrealisedGain: currentValue - totalCost,
    ltcg, stcg,
    ltcgExempt,
    ltcgTaxable,
    hasTransactions: true,
  }
}

// ---------------------------------------------------------------------------
// Risk — from NAV history (simple, honest maths, labelled in the UI)
// ---------------------------------------------------------------------------

export interface RiskStats {
  points: number
  volatilityPct: number | null // annualised, from daily NAV moves
  maxDrawdownPct: number | null
  return1m: number | null
  return3m: number | null
  return6m: number | null
  return1y: number | null
  return3y: number | null
}

export function riskFromNavHistory(history: { date: string; nav: number }[]): RiskStats {
  const empty: RiskStats = {
    points: history.length, volatilityPct: null, maxDrawdownPct: null,
    return1m: null, return3m: null, return6m: null, return1y: null, return3y: null,
  }
  if (history.length < 30) return empty
  const navs = history.map((p) => p.nav)
  const daily: number[] = []
  for (let i = 1; i < navs.length; i++) daily.push(navs[i] / navs[i - 1] - 1)
  // Data-glitch guard (found 2 Dec 2026: mfapi.in's HDFC Liquid 119091 history
  // has one day, 2015-08-30, where the NAV jumps 28.56 -> 2857.24 — a 100x
  // face-value restatement, not a market move. A single such day inflates the
  // annualised vol to ~2400% and poisons the portfolio vol to ~850%). A real
  // mutual fund never moves more than ~25% in a day (worst crash days are
  // ~-13%), so daily moves beyond +/-50% are data errors, not returns — drop
  // them from the vol calc. Too many dropped days means unreliable data.
  const clean = daily.filter((r) => Math.abs(r) <= 0.5)
  const mean = clean.length > 0 ? clean.reduce((s, v) => s + v, 0) / clean.length : 0
  const variance =
    clean.length > 1
      ? clean.reduce((s, v) => s + (v - mean) ** 2, 0) / (clean.length - 1)
      : 0
  const volatilityPct = clean.length >= 30 ? Math.sqrt(variance) * Math.sqrt(252) * 100 : null

  let peak = navs[0]
  let maxDd = 0
  for (const n of navs) {
    if (n > peak) peak = n
    maxDd = Math.min(maxDd, n / peak - 1)
  }

  const retOver = (days: number): number | null => {
    const idx = history.length - 1 - days
    if (idx < 0) return null
    return (navs[navs.length - 1] / navs[idx] - 1) * 100
  }
  // NAV history is business days (~21/month), so approximate trading-day counts.
  return {
    points: history.length,
    volatilityPct: Number.isFinite(volatilityPct) ? volatilityPct : null,
    maxDrawdownPct: maxDd * 100,
    return1m: retOver(21),
    return3m: retOver(63),
    return6m: retOver(126),
    return1y: retOver(252),
    return3y: retOver(756),
  }
}

/** 1-day change for a holding, in ₹, from latest vs previous NAV (units required). */
export function dayChangeForHolding(h: Holding): { amount: number; pct: number } | null {
  if (h.units == null || h.nav == null || h.prevNav == null || h.prevNav === 0) return null
  return { amount: h.units * (h.nav - h.prevNav), pct: ((h.nav - h.prevNav) / h.prevNav) * 100 }
}

export function monthsLeftFor(targetDate: string): number {
  return monthsUntil(targetDate)
}

export type { Tx }
