import type { Holding, Tx } from './types'
import { classifyHolding } from './analysis'

/**
 * Redemption tax preview (INDmoney-style) — ESTIMATE, not tax advice.
 * Rates follow current Indian rules (Finance Act 2024, as briefed):
 * - Equity funds: STCG 20% (held ≤ 12 months); LTCG 12.5% on gains above the
 *   ₹1.25L/year exemption (held > 12 months).
 * - Debt / liquid funds: gains taxed at the investor's slab rate (no LTCG
 *   benefit for units bought after Apr 2023).
 * - Gold funds: STCG at slab (≤ 12 months); LTCG 12.5% (> 12 months).
 * All matching is FIFO from CAS transactions (oldest units sold first).
 * The app never actually redeems anything — preview only.
 */

export type FundTaxType = 'equity' | 'debt' | 'gold'

export function taxTypeOf(h: Holding): FundTaxType {
  return classifyHolding(h)
}

export const LTCG_EXEMPTION = 125000
export const EQUITY_STCG_RATE = 0.2
export const EQUITY_LTCG_RATE = 0.125
export const GOLD_LTCG_RATE = 0.125
/** Long-term threshold in months (equity & gold). */
export const LTCG_MONTHS = 12

export interface Lot {
  date: string
  units: number
  costPerUnit: number
}

/** Build FIFO lots from transactions: buys add lots, sells consume oldest first. */
export function buildLots(txns: Tx[]): Lot[] {
  const lots: Lot[] = []
  for (const t of [...txns].filter((x) => x.amount !== 0).sort((a, b) => a.date.localeCompare(b.date))) {
    if (t.amount > 0) {
      const units = t.units ?? (t.nav ? t.amount / t.nav : 0)
      if (units > 0) lots.push({ date: t.date, units, costPerUnit: t.nav ?? t.amount / units })
    } else {
      let toSell = t.units ?? 0
      if (toSell <= 0 && t.nav) toSell = Math.abs(t.amount) / t.nav
      if (toSell <= 0) toSell = 0
      while (toSell > 0 && lots.length > 0) {
        const lot = lots[0]
        const used = Math.min(lot.units, toSell)
        lot.units -= used
        toSell -= used
        if (lot.units <= 1e-9) lots.shift()
      }
    }
  }
  return lots.filter((l) => l.units > 1e-9)
}

export function monthsHeld(fromDate: string, toDate: string): number {
  const a = new Date(fromDate + 'T00:00:00').getTime()
  const b = new Date(toDate + 'T00:00:00').getTime()
  if (Number.isNaN(a) || Number.isNaN(b)) return 0
  return Math.max(0, (b - a) / (30.44 * 24 * 3600 * 1000))
}

export function isLongTerm(type: FundTaxType, lotDate: string, asOf: string): boolean {
  if (type === 'debt') return false // debt gains are slab-taxed, no LTCG benefit
  return monthsHeld(lotDate, asOf) > LTCG_MONTHS
}

export function priceOf(h: Holding): number {
  if (h.nav != null && h.nav > 0) return h.nav
  if (h.units != null && h.units > 0) return h.currentValue / h.units
  return 0
}

export interface HoldingTax {
  hasTransactions: boolean
  type: FundTaxType
  units: number
  purchaseValue: number
  currentValue: number
  totalGain: number
  stcgGain: number
  ltcgGain: number
  oldestLotDate: string | null
  /** Estimated tax on selling everything today (before exemption already used this year). */
  stcgTax: number
  ltcgTaxable: number
  ltcgTax: number
  totalTax: number
  netAfterTax: number
}

/** STCG/LTCG split + estimated tax if the whole holding were sold today. */
export function holdingTaxSplit(
  h: Holding,
  opts?: { asOf?: string; slabRate?: number; exemptionRemaining?: number },
): HoldingTax {
  const asOf = opts?.asOf ?? new Date().toISOString().slice(0, 10)
  const slabRate = opts?.slabRate ?? 0.3
  const exemptionRemaining = opts?.exemptionRemaining ?? LTCG_EXEMPTION
  const type = taxTypeOf(h)
  const txns = h.transactions ?? []
  const empty: HoldingTax = {
    hasTransactions: false,
    type,
    units: h.units ?? 0,
    purchaseValue: h.invested,
    currentValue: h.currentValue,
    totalGain: h.currentValue - h.invested,
    stcgGain: 0,
    ltcgGain: 0,
    oldestLotDate: null,
    stcgTax: 0,
    ltcgTaxable: 0,
    ltcgTax: 0,
    totalTax: 0,
    netAfterTax: h.currentValue,
  }
  if (txns.length === 0 || h.units == null) return empty
  const lots = buildLots(txns)
  const price = priceOf(h)
  let stcgGain = 0
  let ltcgGain = 0
  let purchaseValue = 0
  let currentValue = 0
  for (const lot of lots) {
    const gain = lot.units * (price - lot.costPerUnit)
    purchaseValue += lot.units * lot.costPerUnit
    currentValue += lot.units * price
    if (isLongTerm(type, lot.date, asOf)) ltcgGain += gain
    else stcgGain += gain
  }
  const stcgTax =
    type === 'equity' ? Math.max(0, stcgGain) * EQUITY_STCG_RATE : Math.max(0, stcgGain) * slabRate
  const ltcgTaxable = Math.max(0, ltcgGain - exemptionRemaining)
  const ltcgTax = type === 'debt' ? 0 : ltcgTaxable * (type === 'gold' ? GOLD_LTCG_RATE : EQUITY_LTCG_RATE)
  const totalTax = stcgTax + ltcgTax
  return {
    hasTransactions: true,
    type,
    units: h.units,
    purchaseValue,
    currentValue,
    totalGain: currentValue - purchaseValue,
    stcgGain,
    ltcgGain,
    oldestLotDate: lots.length > 0 ? lots[0].date : null,
    stcgTax,
    ltcgTaxable,
    ltcgTax,
    totalTax,
    netAfterTax: currentValue - totalTax,
  }
}

export interface RedeemPreview {
  units: number
  value: number
  totalGain: number
  stcgGain: number
  ltcgGain: number
  stcgTax: number
  ltcgTax: number
  ltcgTaxable: number
  totalTax: number
  net: number
  stcgRateLabel: string
  ltcgRateLabel: string
  type: FundTaxType
}

/** Preview redeeming `redeemUnits` (or the ₹ amount's worth) — FIFO, oldest first. */
export function redeemPreview(
  h: Holding,
  redeemUnits: number,
  opts?: { asOf?: string; slabRate?: number; exemptionRemaining?: number },
): RedeemPreview | null {
  const asOf = opts?.asOf ?? new Date().toISOString().slice(0, 10)
  const slabRate = opts?.slabRate ?? 0.3
  const exemptionRemaining = opts?.exemptionRemaining ?? LTCG_EXEMPTION
  const type = taxTypeOf(h)
  if ((h.transactions ?? []).length === 0 || h.units == null || redeemUnits <= 0) return null
  const lots = buildLots(h.transactions ?? [])
  const price = priceOf(h)
  let left = Math.min(redeemUnits, h.units)
  let stcgGain = 0
  let ltcgGain = 0
  for (const lot of lots) {
    if (left <= 0) break
    const used = Math.min(lot.units, left)
    const gain = used * (price - lot.costPerUnit)
    if (isLongTerm(type, lot.date, asOf)) ltcgGain += gain
    else stcgGain += gain
    left -= used
  }
  const sold = Math.min(redeemUnits, h.units) - left
  const value = sold * price
  const stcgTax =
    type === 'equity' ? Math.max(0, stcgGain) * EQUITY_STCG_RATE : Math.max(0, stcgGain) * slabRate
  const ltcgTaxable = Math.max(0, ltcgGain - exemptionRemaining)
  const ltcgTax = type === 'debt' ? 0 : ltcgTaxable * (type === 'gold' ? GOLD_LTCG_RATE : EQUITY_LTCG_RATE)
  const totalTax = stcgTax + ltcgTax
  return {
    units: sold,
    value,
    totalGain: stcgGain + ltcgGain,
    stcgGain,
    ltcgGain,
    stcgTax,
    ltcgTax,
    ltcgTaxable,
    totalTax,
    net: value - totalTax,
    stcgRateLabel:
      type === 'equity' ? '20% (short-term, equity)' : `${Math.round(slabRate * 100)}% (your slab rate)`,
    ltcgRateLabel:
      type === 'debt'
        ? 'Slab rate (no LTCG benefit)'
        : `12.5% (long-term, after ₹1.25L yearly exemption)`,
    type,
  }
}

export function fyStart(asOf = new Date()): string {
  const y = asOf.getMonth() + 1 >= 4 ? asOf.getFullYear() : asOf.getFullYear() - 1
  return `${y}-04-01`
}

/** Realised STCG/LTCG in the current financial year, from redemption transactions (FIFO). */
export function realisedGainsYTD(holdings: Holding[], asOf?: string): { stcg: number; ltcg: number } {
  const asOfDate = asOf ?? new Date().toISOString().slice(0, 10)
  const start = fyStart(new Date(asOfDate + 'T00:00:00'))
  let stcg = 0
  let ltcg = 0
  for (const h of holdings) {
    const type = taxTypeOf(h)
    const txns = [...(h.transactions ?? [])].sort((a, b) => a.date.localeCompare(b.date))
    const lots: Lot[] = []
    for (const t of txns) {
      if (t.amount > 0) {
        const units = t.units ?? (t.nav ? t.amount / t.nav : 0)
        if (units > 0) lots.push({ date: t.date, units, costPerUnit: t.nav ?? t.amount / units })
      } else if (t.amount < 0) {
        let toSell = t.units ?? 0
        if (toSell <= 0 && t.nav) toSell = Math.abs(t.amount) / t.nav
        let cost = 0
        let sold = 0
        while (toSell > 0 && lots.length > 0) {
          const lot = lots[0]
          const used = Math.min(lot.units, toSell)
          cost += used * lot.costPerUnit
          sold += used
          if (t.date >= start) {
            const gain = used * ((t.nav ?? 0) - lot.costPerUnit)
            if (isLongTerm(type, lot.date, t.date)) ltcg += gain
            else stcg += gain
          }
          lot.units -= used
          toSell -= used
          if (lot.units <= 1e-9) lots.shift()
        }
        void cost
        void sold
      }
    }
  }
  return { stcg: Math.max(0, stcg), ltcg: Math.max(0, ltcg) }
}
