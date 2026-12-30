import { computeGoalStats } from './goals'
import { fmtDate, inr, pct } from './format'
import { xirr } from './xirr'
import { realXirr } from './cpi'
import type { Allocations, Bucket, Goal, Holding, Tx } from './types'

export interface YearReviewSlide {
  id: string
  icon: 'layers' | 'chart' | 'target' | 'trophy'
  label: string
  big: string
  body: string
}

export interface YearReviewData {
  /** Review year — the last completed calendar year, labelled as such. */
  year: number
  /** Date flows and value are both measured to (31 Dec of `year`). */
  valuationDate: string
  investedInYear: number
  withdrawnInYear: number
  /** Nominal portfolio XIRR % — primary figure. */
  portfolioXirrPct: number | null
  /** Real (after inflation) portfolio XIRR % — secondary figure. */
  portfolioRealXirrPct: number | null
  /** Plain basis for the XIRR % (or why it is unavailable). */
  xirrBasis: string
  /** Holdings included in / excluded from the XIRR for lack of a value on the valuation date. */
  xirrIncluded: number
  xirrExcluded: number
  /** Reconstructed portfolio value on the valuation date (included holdings only). */
  valueAtValuation: number | null
  bestFundName: string | null
  bestFundXirrPct: number | null
  bestFundRealXirrPct: number | null
  slides: YearReviewSlide[]
}

/** Last completed calendar year: in Dec 2026 that is 2025, in Jan 2027 it is 2026. */
export function lastCompletedReviewYear(today = new Date()): number {
  return today.getFullYear() - 1
}

interface NavPointLike {
  date: string
  nav: number
}

function txUnits(t: Tx): number {
  if (t.units != null && Number.isFinite(t.units)) return t.units
  if (t.nav != null && t.nav > 0) return t.amount / t.nav
  return 0
}

/** NAV on (or just before) a date; null if none, or the latest is >31 days stale. */
function navOnOrBefore(history: NavPointLike[], date: string): number | null {
  let best: NavPointLike | null = null
  for (const p of history) {
    if (p.date <= date && Number.isFinite(p.nav) && p.nav > 0) best = p
    else if (p.date > date) break
  }
  if (!best) return null
  const staleDays =
    (new Date(`${date}T00:00:00`).getTime() - new Date(`${best.date}T00:00:00`).getTime()) /
    86400000
  return staleDays <= 31 ? best.nav : null
}

interface HoldingValuation {
  flows: Tx[]
  /** Value on the valuation date, or null when it cannot be reconstructed honestly. */
  value: number | null
  /** Invested (buys) up to the valuation date. */
  investedToDate: number
  earliestFlow: string | null
}

/**
 * Flows up to `valuationDate` and the holding's value ON that date.
 * Value is reconstructed as units held then x NAV then (NAV history), or
 * taken from the snapshot only when the snapshot is dated that day.
 * Today's currentValue is never paired with a past date (fault 22).
 * Holdings with an opening-balance gap (units with no purchase flows)
 * cannot be valued/flowed honestly and return value null.
 */
function valueHoldingAt(
  h: Holding,
  valuationDate: string,
  histories?: Record<number, NavPointLike[]>,
): HoldingValuation {
  const allTxns = (h.transactions ?? []).filter((t) => t.amount !== 0)
  const flows = allTxns.filter((t) => t.date <= valuationDate)
  if (flows.length === 0 && h.purchaseDate && h.purchaseDate <= valuationDate && h.invested > 0) {
    flows.push({ date: h.purchaseDate, amount: h.invested })
  }
  const investedToDate = flows.filter((t) => t.amount > 0).reduce((s, t) => s + t.amount, 0)
  const earliestFlow = flows.length > 0 ? flows.map((t) => t.date).sort()[0] : null
  if (flows.length === 0) return { flows, value: null, investedToDate, earliestFlow }

  // Opening-balance gap: current units exceed every recorded flow's units,
  // so part of the holding has no purchase cashflow — XIRR would treat
  // that part's value as pure gain. Exclude (same guard as portfolio XIRR).
  if (h.units != null) {
    const totalTxUnits = allTxns.reduce((s, t) => s + txUnits(t), 0)
    if (h.units > totalTxUnits + 0.05) return { flows, value: null, investedToDate, earliestFlow }
  }

  const unitsHeld = flows.reduce((s, t) => s + txUnits(t), 0)
  if (unitsHeld <= 1e-9) {
    // Fully redeemed by the valuation date: value then was genuinely ₹0.
    return { flows, value: 0, investedToDate, earliestFlow }
  }
  if (h.schemeCode != null && histories?.[h.schemeCode]) {
    const nav = navOnOrBefore(
      [...histories[h.schemeCode]].sort((a, b) => a.date.localeCompare(b.date)),
      valuationDate,
    )
    if (nav != null) return { flows, value: unitsHeld * nav, investedToDate, earliestFlow }
  }
  if (!h.valuePending && (h.snapshotDate === valuationDate || h.navDate === valuationDate)) {
    // The stored value IS the value on that date — but only the slice held
    // then counts if later flows changed the holding. With any flow after
    // the valuation date the snapshot (dated that day) still predates them,
    // so it is the correct then-value as-is.
    return { flows, value: h.currentValue, investedToDate, earliestFlow }
  }
  return { flows, value: null, investedToDate, earliestFlow }
}

export function buildYearReview(
  holdings: Holding[],
  goals: Goal[],
  allocations: Allocations,
  _buckets: Bucket[],
  opts?: {
    year?: number
    asOf?: string
    today?: Date
    /** NAV histories by scheme code, to reconstruct value at 31 Dec. */
    histories?: Record<number, NavPointLike[]>
    historiesLoading?: boolean
    /** Planner inflation assumption for real XIRR (default 6% p.a.). */
    inflationPct?: number
  },
): YearReviewData {
  const year = opts?.year ?? lastCompletedReviewYear(opts?.today)
  const yStart = `${year}-01-01`
  const yEnd = `${year}-12-31`
  // Valuation date: 31 Dec of the review year (an explicit earlier asOf
  // caps it; a later asOf never pulls flows/value past the review year).
  const valuationDate = opts?.asOf && opts.asOf < yEnd ? opts.asOf : yEnd
  const valuationLabel = fmtDate(valuationDate)

  let investedInYear = 0
  let withdrawnInYear = 0
  for (const h of holdings) {
    for (const t of h.transactions ?? []) {
      if (t.date < yStart || t.date > valuationDate) continue
      if (t.amount > 0) investedInYear += t.amount
      else if (t.amount < 0) withdrawnInYear += Math.abs(t.amount)
    }
  }

  // Portfolio XIRR: flows ≤ valuation date ONLY, final value AS OF that
  // date. Holdings that cannot be valued then are excluded whole (flows
  // and value) and counted in the basis label — never today's value
  // against last year's date.
  const valuations = holdings.map((h) => ({ h, v: valueHoldingAt(h, valuationDate, opts?.histories) }))
  const included = valuations.filter((x) => x.v.flows.length > 0 && x.v.value != null)
  const excluded = valuations.filter((x) => x.v.flows.length > 0 && x.v.value == null)
  const flowsToDate = included.flatMap((x) => x.v.flows)
  const valueAtValuation =
    included.length > 0 ? included.reduce((s, x) => s + (x.v.value ?? 0), 0) : null
  const rawXirr =
    flowsToDate.length > 0 && valueAtValuation != null && valueAtValuation > 0
      ? xirr(flowsToDate, valueAtValuation, valuationDate)
      : null
  const portfolioXirrPct = rawXirr != null ? rawXirr * 100 : null
  const rawRealXirr =
    flowsToDate.length > 0 && valueAtValuation != null && valueAtValuation > 0
      ? realXirr(flowsToDate, valueAtValuation, valuationDate, opts?.inflationPct ?? 6)
      : null
  const portfolioRealXirrPct = rawRealXirr != null ? rawRealXirr * 100 : null
  const xirrBasis = opts?.historiesLoading
    ? `Loading NAV history to value holdings at ${valuationLabel}…`
    : portfolioXirrPct != null
      ? `Nominal XIRR p.a. to ${valuationLabel} (portfolio) — flows to that date, value reconstructed as units × NAV that day` +
        (excluded.length > 0
          ? `; ${excluded.length} holding${excluded.length === 1 ? '' : 's'} excluded (no NAV history for that date)`
          : '')
      : excluded.length > 0
        ? `Unavailable — no NAV history to value holdings at ${valuationLabel}, so no honest ${year} XIRR can be shown`
        : `Unavailable — no recorded flows up to ${valuationLabel}`

  // Best fund: >= 12m history by the review year and invested >= ₹10,000
  // up to the valuation date, valued the same honest way.
  let bestFundName: string | null = null
  let bestFundXirrPct: number | null = null
  let bestFundRealXirrPct: number | null = null
  for (const { h, v } of included) {
    if (v.investedToDate < 10000 || v.value == null || v.value <= 0) continue
    if (!v.earliestFlow || v.earliestFlow > yStart) continue
    const r = xirr(v.flows, v.value, valuationDate)
    if (r != null && (bestFundXirrPct == null || r * 100 > bestFundXirrPct)) {
      bestFundXirrPct = r * 100
      const rr = realXirr(v.flows, v.value, valuationDate, opts?.inflationPct ?? 6)
      bestFundRealXirrPct = rr != null ? rr * 100 : null
      bestFundName = h.name
    }
  }

  const stats = computeGoalStats(goals, holdings, allocations)
  const reachedGoals = stats.filter((s) => s.goal.targetAmount > 0 && s.current >= s.goal.targetAmount)
  const closest = [...stats]
    .filter((s) => s.goal.targetAmount > 0 && s.current < s.goal.targetAmount)
    .sort((a, b) => b.progressPct - a.progressPct)[0]

  const slides: YearReviewSlide[] = [
    {
      id: 'invested',
      icon: 'layers',
      label: `You invested in ${year} (last completed year)`,
      big: inr(investedInYear),
      body:
        withdrawnInYear > 0
          ? `Withdrawn ${inr(withdrawnInYear)} during ${year}.`
          : `Withdrawn ₹0 during ${year} — you stayed invested all year.`,
    },
  ]

  if (portfolioXirrPct != null) {
    const inflationPct = opts?.inflationPct ?? 6
    const beatInflation = portfolioXirrPct > inflationPct
    slides.push({
      id: 'xirr',
      icon: 'chart',
      label: `Your money grew at (Portfolio XIRR, to ${valuationLabel})`,
      big: `${pct(portfolioXirrPct, 2)} p.a.`,
      body: `${xirrBasis}.${portfolioRealXirrPct != null ? ` Real ${pct(portfolioRealXirrPct, 2)} after inflation.` : ''} ${beatInflation ? 'Ahead of' : 'Behind'} ${inflationPct}% inflation per year.`,
    })
  } else {
    slides.push({
      id: 'xirr',
      icon: 'chart',
      label: `Your money in ${year} (last completed year)`,
      big: 'XIRR unavailable',
      body: xirrBasis,
    })
  }

  if (bestFundName && bestFundXirrPct != null) {
    slides.push({
      id: 'best',
      icon: 'trophy',
      label: `Best fund XIRR of ${year} (last completed year)`,
      big: `${pct(bestFundXirrPct, 2)} p.a.`,
      body: `${bestFundName} led your holdings — nominal XIRR p.a. to ${valuationLabel}${bestFundRealXirrPct != null ? ` (real ${pct(bestFundRealXirrPct, 2)} after inflation)` : ''}, this holding, value units × NAV that day (12+ months of history).`,
    })
  }

  if (closest) {
    slides.push({
      id: 'closest',
      icon: 'target',
      label: 'Closest to done (today)',
      big: `${Math.round(closest.progressPct)}%`,
      body: `${closest.goal.name} is ${Math.round(closest.progressPct)}% funded today (due ${fmtDate(closest.goal.targetDate)}) — ${inr(closest.gap)} still to find.`,
    })
  }

  if (reachedGoals.length > 0) {
    const g = reachedGoals[0]
    slides.push({
      id: 'reached',
      icon: 'trophy',
      label: 'Goal reached (today)',
      big: inr(g.goal.targetAmount),
      body: `${g.goal.name} has reached its target as of today.`,
    })
  }

  return {
    year,
    valuationDate,
    investedInYear,
    withdrawnInYear,
    portfolioXirrPct,
    portfolioRealXirrPct,
    xirrBasis,
    xirrIncluded: included.length,
    xirrExcluded: excluded.length,
    valueAtValuation,
    bestFundName,
    bestFundXirrPct,
    bestFundRealXirrPct,
    slides,
  }
}
