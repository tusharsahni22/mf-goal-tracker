/**
 * Header chip: today's portfolio change (₹ and %), from NAV history.
 * Reuses the same history data as the charts: refreshNav stores each holding's
 * latest NAV + previous-day NAV (fetchLatestNav reads both from the mfapi.in
 * history payload), and dayChangeForHolding() turns them into a ₹ change.
 *
 * Rules (honest by construction, never faked):
 * - No holdings with units yet (empty start / demo seed has no units) → null:
 *   the chip stays "NAV · pending".
 * - Every fund that CAN be priced (units > 0 and a scheme code) has a NAV +
 *   previous NAV → complete: the chip shows the summed change.
 * - Any priceable fund is missing its history (fetch failed, or fewer than 2
 *   NAV points) → NOT complete: the chip falls back to the "NAV · <date>"
 *   chip, and the sheet names the missing funds. A partial total in the
 *   header would mislead, so it is never shown there.
 * - Funds with units but NO scheme code (e.g. SBI Gold, code unverified) can
 *   never be priced — they do not block the chip, but the sheet lists them
 *   as "not counted in today's change".
 */
import { Holding } from './types'
import { dayChangeForHolding } from './analysis'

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
  /** Holdings with units but no scheme code — never priceable, not counted. */
  excludedNoCode: Holding[]
  /** Priceable holdings whose history is missing today — blocks the chip. */
  missing: Holding[]
  /** True when every priceable fund has a change — the chip may show the total. */
  complete: boolean
  /** Priced funds with a change, e.g. 9. */
  updatedCount: number
  /** Priceable funds, e.g. 9 (10 holdings − 1 code-less). */
  pricedCount: number
}

export function computeHeaderDayChange(holdings: Holding[]): HeaderDayChange | null {
  const withUnits = holdings.filter((h) => (h.units ?? 0) > 0)
  if (withUnits.length === 0) return null
  const priced = withUnits.filter((h) => h.schemeCode != null)
  const excludedNoCode = withUnits.filter((h) => h.schemeCode == null)
  const funds: FundDayChange[] = []
  const missing: Holding[] = []
  for (const h of priced) {
    const dc = dayChangeForHolding(h)
    if (!dc || h.nav == null || h.prevNav == null) {
      missing.push(h)
      continue
    }
    funds.push({
      holding: h,
      nav: h.nav,
      prevNav: h.prevNav,
      navDate: h.navDate ?? '',
      change: dc.amount,
      changePct: dc.pct,
    })
  }
  const totalChange = funds.reduce((s, f) => s + f.change, 0)
  const yesterdayValue = funds.reduce((s, f) => s + (f.holding.units ?? 0) * f.prevNav, 0)
  return {
    totalChange,
    pct: yesterdayValue > 0 ? (totalChange / yesterdayValue) * 100 : 0,
    yesterdayValue,
    funds,
    excludedNoCode,
    missing,
    complete: priced.length > 0 && missing.length === 0,
    updatedCount: funds.length,
    pricedCount: priced.length,
  }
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
