/**
 * THE one definition of "today's change" (fault 26), shared by the Home
 * KPI, the header chip, the day-change sheet, Analysis and goal views so
 * they can never disagree again.
 *
 * Definition: over the counted holdings set only (hidden / settled-₹0
 * holdings never count — fault 18), each fund's units × (latest NAV −
 * previous NAV), allocation-weighted for a goal view. A fund counts only
 * when its NAV pair is fresh enough to be a 1-day move:
 * - NAV dated more than 7 days ago, or a previous NAV more than 7 days
 *   before the latest NAV, is stale — the "change" would span weeks, so
 *   the fund is excluded and named, never silently summed.
 * - No NAV date at all = freshness unknown = excluded and named.
 * Partial coverage is shown, not hidden: the total is the sum over the
 * funds that could be priced, labelled with its NAV date(s) and coverage
 * ("NAV dated 13 Dec · 9 of 10 funds") whenever it is not simply today's
 * complete figure. Funds with units but no scheme code and no NAV pair can
 * never be priced; they are listed as not counted.
 */
import type { Allocations, Holding } from './types'
import { dayChangeForHolding } from './analysis'
import { countedHoldings } from './holdingsSet'
import { localDateString } from './format'

export interface FundDayChange {
  holding: Holding
  nav: number
  prevNav: number
  navDate: string
  change: number
  changePct: number
}

export interface HeaderDayChange {
  /** Sum of units × (latest NAV − previous NAV) over priced funds. */
  totalChange: number
  /** totalChange ÷ yesterday's total value, in percent (0–100 scale). */
  pct: number
  /** Yesterday's total value of the priced funds (the % denominator). */
  yesterdayValue: number
  funds: FundDayChange[]
  /** Holdings with units but no scheme code / NAV pair — never priceable, not counted. */
  excludedNoCode: Holding[]
  /** Priceable holdings whose NAV history is missing or undated — not counted. */
  missing: Holding[]
  /** Holdings whose NAV pair is too old to be a 1-day move — not counted. */
  stale: Holding[]
  /** True when every priceable fund has a fresh change. */
  complete: boolean
  /** Priced funds with a change, e.g. 9. */
  updatedCount: number
  /** Priceable funds, e.g. 9 (10 holdings − 1 code-less). */
  pricedCount: number
  /** Oldest / newest NAV date among priced funds (YYYY-MM-DD), or null. */
  navDateFrom: string | null
  navDateTo: string | null
  /** "NAV dated 13 Dec" / "NAV dated 12–13 Dec" / "NAV dated today, 14 Dec". */
  navDateLabel: string
  /** "9 of 10 funds" when coverage is partial, else "All 10 funds". */
  coverageLabel: string
  /** True when the total does not cover every counted holding with units. */
  isPartial: boolean
  /** The total every screen must show (null only when nothing could be priced). */
  displayChange: number | null
}

const MAX_NAV_AGE_DAYS = 7
const MAX_NAV_GAP_DAYS = 7

function daysBetween(fromIso: string, toIso: string): number {
  const a = new Date(fromIso + 'T00:00:00').getTime()
  const b = new Date(toIso + 'T00:00:00').getTime()
  return Math.round((b - a) / 86_400_000)
}

function shortDate(iso: string): string {
  const d = new Date(iso + 'T00:00:00')
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
}

export function navDateLabelFor(from: string | null, to: string | null, today: string): string {
  if (!from || !to) return 'NAV date unknown'
  if (from === to) {
    return to === today ? `NAV dated today, ${shortDate(to)}` : `NAV dated ${shortDate(to)}`
  }
  return `NAV dated ${shortDate(from)}–${shortDate(to)}`
}

/**
 * Core computation. `weightOf` scales each holding (1 for portfolio,
 * allocation % for a goal); holdings with weight 0 are out of scope.
 */
function computeDayChangeWeighted(
  holdings: Holding[],
  weightOf: (h: Holding) => number,
  today: string,
): HeaderDayChange | null {
  const scoped = countedHoldings(holdings).filter(
    (h) => (h.units ?? 0) > 0 && weightOf(h) > 0,
  )
  if (scoped.length === 0) return null
  const funds: FundDayChange[] = []
  const missing: Holding[] = []
  const stale: Holding[] = []
  const excludedNoCode: Holding[] = []
  let pricedCount = 0
  for (const h of scoped) {
    const dc = dayChangeForHolding(h)
    if (!dc || h.nav == null || h.prevNav == null) {
      // No NAV pair: priceable only if a scheme code could fetch one.
      if (h.schemeCode != null) {
        pricedCount += 1
        missing.push(h)
      } else {
        excludedNoCode.push(h)
      }
      continue
    }
    pricedCount += 1
    if (!h.navDate) {
      missing.push(h)
      continue
    }
    const ageDays = daysBetween(h.navDate, today)
    const gapDays = h.prevNavDate ? daysBetween(h.prevNavDate, h.navDate) : 0
    if (ageDays > MAX_NAV_AGE_DAYS || gapDays > MAX_NAV_GAP_DAYS || ageDays < 0) {
      stale.push(h)
      continue
    }
    const w = weightOf(h)
    funds.push({
      holding: h,
      nav: h.nav,
      prevNav: h.prevNav,
      navDate: h.navDate,
      change: dc.amount * w,
      changePct: dc.pct,
    })
  }
  const totalChange = funds.reduce((s, f) => s + f.change, 0)
  const yesterdayValue = funds.reduce(
    (s, f) => s + (f.holding.units ?? 0) * f.prevNav * weightOf(f.holding),
    0,
  )
  const dates = funds.map((f) => f.navDate).sort()
  const navDateFrom = dates[0] ?? null
  const navDateTo = dates[dates.length - 1] ?? null
  const isPartial = missing.length + stale.length + excludedNoCode.length > 0
  return {
    totalChange,
    pct: yesterdayValue > 0 ? (totalChange / yesterdayValue) * 100 : 0,
    yesterdayValue,
    funds,
    excludedNoCode,
    missing,
    stale,
    complete: pricedCount > 0 && missing.length === 0 && stale.length === 0,
    updatedCount: funds.length,
    pricedCount,
    navDateFrom,
    navDateTo,
    navDateLabel: navDateLabelFor(navDateFrom, navDateTo, today),
    coverageLabel: isPartial
      ? `${funds.length} of ${scoped.length} funds`
      : `All ${scoped.length} fund${scoped.length === 1 ? '' : 's'}`,
    isPartial,
    displayChange: funds.length > 0 ? totalChange : null,
  }
}

/** Portfolio day change over the counted holdings set. */
export function computeDayChange(
  holdings: Holding[],
  today: string = localDateString(),
): HeaderDayChange | null {
  return computeDayChangeWeighted(holdings, () => 1, today)
}

/** Back-compat name for the header chip / sheet — same one definition. */
export function computeHeaderDayChange(
  holdings: Holding[],
  today: string = localDateString(),
): HeaderDayChange | null {
  return computeDayChange(holdings, today)
}

/**
 * Day change scoped to ONE goal (fault 26): only the slices allocated to
 * the goal, so a goal-selected Home never shows the portfolio move under
 * goal labels. Same freshness/coverage rules and labels.
 */
export function computeGoalDayChange(
  holdings: Holding[],
  allocations: Allocations,
  goalId: string,
  today: string = localDateString(),
): HeaderDayChange | null {
  return computeDayChangeWeighted(
    holdings,
    (h) => (allocations[h.id]?.[goalId] ?? 0) / 100,
    today,
  )
}

/** One-line label every screen can share, e.g. "NAV dated 13 Dec · 9 of 10 funds". */
export function dayChangeScopeLabel(dc: HeaderDayChange): string {
  return `${dc.navDateLabel} · ${dc.coverageLabel}`
}


/** Signed ₹ for the chip, e.g. +₹1,240 / −₹800 / ₹0. */
export function signedInr(n: number): string {
  if (n > 0) return `+₹${Math.round(n).toLocaleString('en-IN')}`
  if (n < 0) return `−₹${Math.round(Math.abs(n)).toLocaleString('en-IN')}`
  return '₹0'
}

/** Signed % for the chip, e.g. +0.12% / −0.08% / 0.00%. */
export function signedPct(n: number): string {
  if (n > 0) return `+${n.toFixed(2)}%`
  if (n < 0) return `−${Math.abs(n).toFixed(2)}%`
  return '0.00%'
}
