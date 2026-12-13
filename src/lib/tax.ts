import type { Holding, Tx } from './types'
import { classifyHolding } from './analysis'
import { localDateString } from './format'
import { rateForDaysHeld, type ExitLoadRule } from './exitLoad'

/**
 * Redemption tax preview (INDmoney-style) — ESTIMATE, not tax advice.
 * Rates follow current Indian rules (Finance Act 2024, as briefed):
 * - Equity funds: STCG 20% (held ≤ 12 months); LTCG 12.5% on gains above the
 *   ₹1.25L/year exemption (held > 12 months). The exemption is equity-only.
 * - Debt / liquid funds: gains taxed at the investor's slab rate (no LTCG
 *   benefit for units bought after Apr 2023).
 * - Gold funds (specified mutual funds): STCG at slab (≤ 24 months);
 *   LTCG 12.5% (> 24 months), NO ₹1.25L exemption.
 * - All rates below include 4% health & education cess (12.5% → 13%,
 *   20% → 20.8%, slab → slab × 1.04). Surcharge is not modelled.
 * - Loss set-off: short-term losses offset STCG and LTCG; long-term losses
 *   offset LTCG only (never STCG).
 * All matching is FIFO from CAS transactions (oldest units sold first).
 * The app never actually redeems anything — preview only.
 */

export type FundTaxType = 'equity' | 'debt' | 'gold' | 'international' | 'hybrid35'

export function taxTypeOf(h: Holding): FundTaxType {
  const base = classifyHolding(h)
  if (base === 'gold') return 'gold'
  const n = h.name.toLowerCase()
  if (
    n.includes('nasdaq') ||
    n.includes('s&p') ||
    n.includes('international') ||
    n.includes('global') ||
    n.includes('world') ||
    n.includes('overseas') ||
    n.includes('hang seng') ||
    n.includes('fang') ||
    /\bus\b/.test(n)
  ) {
    return 'international'
  }
  if (n.includes('conservative hybrid') || n.includes('35-65') || n.includes('debt hybrid')) {
    return 'hybrid35'
  }
  return base
}

export const LTCG_EXEMPTION = 125000
/** 4% health & education cess multiplier — all rates here include it. */
export const CESS_MULTIPLIER = 1.04
/** Equity STCG 20% + cess. */
export const EQUITY_STCG_RATE = 0.2 * CESS_MULTIPLIER
/** Equity LTCG 12.5% + cess (above the ₹1.25L equity-only exemption). */
export const EQUITY_LTCG_RATE = 0.125 * CESS_MULTIPLIER
/** Gold / specified-fund LTCG 12.5% + cess (no exemption). */
export const GOLD_LTCG_RATE = 0.125 * CESS_MULTIPLIER
/** Slab rate including cess, e.g. 30% slab → 31.2%. */
export function slabRateWithCess(slabRate: number): number {
  return slabRate * CESS_MULTIPLIER
}
/** Long-term threshold in months for equity (gold/specified funds: 24). */
export const LTCG_MONTHS = 12

export interface TaxComputation {
  stcgTax: number
  ltcgTaxable: number
  ltcgTax: number
  totalTax: number
  /** Equity exemption actually consumed by this gain set (0 for non-equity). */
  exemptionUsed: number
}

/**
 * One tax computation for a signed STCG/LTCG pair, with loss set-off:
 * ST losses offset LTCG; LT losses never offset STCG. The ₹1.25L exemption
 * applies to equity LTCG only — gold/international/hybrid/debt get none.
 */
export function computeTax(
  type: FundTaxType,
  stcgGain: number,
  ltcgGain: number,
  opts?: { slabRate?: number; exemptionRemaining?: number },
): TaxComputation {
  const slabRate = opts?.slabRate ?? 0.3
  const exemptionRemaining = Math.max(0, opts?.exemptionRemaining ?? LTCG_EXEMPTION)
  const stLoss = Math.max(0, -stcgGain)
  const ltAfterStLoss = ltcgGain > 0 ? Math.max(0, ltcgGain - stLoss) : 0
  const exemptionUsed = type === 'equity' ? Math.min(ltAfterStLoss, exemptionRemaining) : 0
  const ltcgTaxable = Math.max(0, ltAfterStLoss - exemptionUsed)
  const stcgTax =
    Math.max(0, stcgGain) * (type === 'equity' ? EQUITY_STCG_RATE : slabRateWithCess(slabRate))
  const ltcgTax = ltcgTaxable * (type === 'gold' ? GOLD_LTCG_RATE : EQUITY_LTCG_RATE)
  return { stcgTax, ltcgTaxable, ltcgTax, totalTax: stcgTax + ltcgTax, exemptionUsed }
}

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

export function addCalendarYears(isoDate: string, years: number): string | null {
  const [y, m, d] = isoDate.split('-').map(Number)
  if (!y || !m || !d) return null
  return `${y + years}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

export function isLongTerm(type: FundTaxType, lotDate: string, asOf: string): boolean {
  if (type === 'debt') {
    // Debt bought on/after 1 Apr 2023 is always STCG; bought before 1 Apr 2023 is LTCG after 24 months.
    if (lotDate >= '2023-04-01') return false
    const twoYearsLater = addCalendarYears(lotDate, 2)
    return twoYearsLater ? asOf > twoYearsLater : monthsHeld(lotDate, asOf) > 24
  }
  const years = type === 'equity' ? 1 : 2 // gold/international/hybrid35: specified funds, 24 months
  const threshold = addCalendarYears(lotDate, years)
  return threshold ? asOf > threshold : monthsHeld(lotDate, asOf) > years * 12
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
  const asOf = opts?.asOf ?? localDateString()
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
  const { stcgTax, ltcgTaxable, ltcgTax, totalTax } = computeTax(type, stcgGain, ltcgGain, {
    slabRate,
    exemptionRemaining,
  })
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
  stcgUnits: number
  ltcgUnits: number
  stcgGain: number
  ltcgGain: number
  stcgTax: number
  ltcgTax: number
  ltcgTaxable: number
  totalTax: number
  exitLoad: number
  exitLoadBase: number
  exitLoadLabel: string
  bankPayout: number
  net: number
  stcgRateLabel: string
  ltcgRateLabel: string
  type: FundTaxType
}

export interface HoldingLotSummary {
  totalUnits: number
  totalValue: number
  stcgUnits: number
  ltcgUnits: number
  stcgValue: number
  ltcgValue: number
}

/** Total units & value split into STCG vs LTCG for the whole holding (FIFO). */
export function holdingLotSummary(h: Holding, asOf = localDateString()): HoldingLotSummary | null {
  if ((h.transactions ?? []).length === 0 || h.units == null) return null
  const type = taxTypeOf(h)
  const lots = buildLots(h.transactions ?? [])
  const price = priceOf(h)
  let stcgUnits = 0
  let ltcgUnits = 0
  for (const lot of lots) {
    if (isLongTerm(type, lot.date, asOf)) ltcgUnits += lot.units
    else stcgUnits += lot.units
  }
  const totalUnits = h.units
  const totalValue = h.currentValue
  return {
    totalUnits,
    totalValue,
    stcgUnits,
    ltcgUnits,
    stcgValue: stcgUnits * price,
    ltcgValue: ltcgUnits * price,
  }
}

/** Automatic Indian MF exit load rate (%) for a single FIFO lot based on fund type & days held. */
export function lotExitLoadPct(h: Holding, daysHeld: number): number {
  if ((h.assetType ?? 'mf') !== 'mf') return 0
  const n = h.name.toLowerCase()
  if (n.includes('overnight') || n.includes('index') || n.includes('nifty') || n.includes('etf') || n.includes('elss')) {
    return 0
  }
  if (n.includes('liquid')) {
    if (daysHeld <= 1) return 0.007
    if (daysHeld === 2) return 0.0065
    if (daysHeld === 3) return 0.006
    if (daysHeld === 4) return 0.0055
    if (daysHeld === 5) return 0.005
    if (daysHeld === 6) return 0.0045
    return 0
  }
  if (n.includes('parag parikh') && n.includes('flexi')) {
    if (daysHeld <= 365) return 2
    if (daysHeld <= 730) return 1
    return 0
  }
  return daysHeld < 365 ? 1 : 0
}

export function exitLoadRuleLabel(h: Holding): string {
  if ((h.assetType ?? 'mf') !== 'mf') return '0% (non-MF)'
  const n = h.name.toLowerCase()
  if (n.includes('overnight') || n.includes('index') || n.includes('nifty') || n.includes('etf') || n.includes('elss')) {
    return '0% exit load'
  }
  if (n.includes('liquid')) return '0.007%–0.0045% ≤ 6d, 0% after 7d'
  if (n.includes('parag parikh') && n.includes('flexi')) return '2% ≤ 1y, 1% 1–2y, 0% after 2y'
  return '1% < 365d, 0% after 1y'
}

/** Preview redeeming `redeemUnits` (or the ₹ amount's worth) — FIFO, oldest first. */
export function redeemPreview(
  h: Holding,
  redeemUnits: number,
  opts?: { asOf?: string; slabRate?: number; exemptionRemaining?: number; exitLoadRule?: ExitLoadRule | null },
): RedeemPreview | null {
  const asOf = opts?.asOf ?? localDateString()
  const slabRate = opts?.slabRate ?? 0.3
  const exemptionRemaining = opts?.exemptionRemaining ?? LTCG_EXEMPTION
  const rule = opts?.exitLoadRule ?? null
  const type = taxTypeOf(h)
  if ((h.transactions ?? []).length === 0 || h.units == null || redeemUnits <= 0) return null
  const lots = buildLots(h.transactions ?? [])
  const price = priceOf(h)
  const asOfMs = new Date(asOf + 'T00:00:00').getTime()
  let left = Math.min(redeemUnits, h.units)
  let stcgUnits = 0
  let ltcgUnits = 0
  let stcgGain = 0
  let ltcgGain = 0
  let exitLoadBase = 0
  let exitLoad = 0
  let freeRemaining = 0
  if (rule && rule.freePct > 0) {
    const redeemedLast365Units = (h.transactions ?? []).reduce((sum, t) => {
      if (t.amount >= 0) return sum
      const tMs = new Date(t.date + 'T00:00:00').getTime()
      const daysAgo = Math.floor((asOfMs - tMs) / 86400000)
      if (daysAgo < 0 || daysAgo > 365) return sum
      const u = Math.abs(t.units ?? (t.nav ? t.amount / t.nav : price > 0 ? t.amount / price : 0))
      return sum + u
    }, 0)
    const annualFreeQuota = (h.units + redeemedLast365Units) * (rule.freePct / 100)
    freeRemaining = Math.max(0, annualFreeQuota - redeemedLast365Units)
  }
  for (const lot of lots) {
    if (left <= 0) break
    const used = Math.min(lot.units, left)
    const gain = used * (price - lot.costPerUnit)
    if (isLongTerm(type, lot.date, asOf)) {
      ltcgUnits += used
      ltcgGain += gain
    } else {
      stcgUnits += used
      stcgGain += gain
    }
    const lotMs = new Date(lot.date + 'T00:00:00').getTime()
    const daysHeld = Math.max(0, Math.floor((asOfMs - lotMs) / 86400000))
    const loadPct = rule ? rateForDaysHeld(rule, daysHeld) : lotExitLoadPct(h, daysHeld)
    if (loadPct > 0) {
      let chargeableUnits = used
      if (freeRemaining > 0) {
        const waived = Math.min(chargeableUnits, freeRemaining)
        chargeableUnits -= waived
        freeRemaining -= waived
      }
      if (chargeableUnits > 0) {
        const lotVal = chargeableUnits * price
        exitLoadBase += lotVal
        exitLoad += lotVal * (loadPct / 100)
      }
    }
    left -= used
  }
  const sold = Math.min(redeemUnits, h.units) - left
  const value = sold * price
  const { stcgTax, ltcgTaxable, ltcgTax, totalTax } = computeTax(type, stcgGain, ltcgGain, {
    slabRate,
    exemptionRemaining,
  })
  const bankPayout = Math.max(0, value - exitLoad)
  return {
    units: sold,
    value,
    totalGain: stcgGain + ltcgGain,
    stcgUnits,
    ltcgUnits,
    stcgGain,
    ltcgGain,
    stcgTax,
    ltcgTax,
    ltcgTaxable,
    totalTax,
    exitLoad,
    exitLoadBase,
    exitLoadLabel: rule ? rule.text : exitLoadRuleLabel(h),
    bankPayout,
    net: Math.max(0, bankPayout - totalTax),
    stcgRateLabel:
      type === 'equity'
        ? '20.8% (short-term equity ≤ 12m, incl. 4% cess)'
        : `${(slabRateWithCess(slabRate) * 100).toFixed(1).replace(/\.0$/, '')}% (${Math.round(slabRate * 100)}% slab + 4% cess)`,
    ltcgRateLabel:
      type === 'debt'
        ? ltcgUnits > 0
          ? '13% (pre-Apr 2023 debt > 24m, no indexation, incl. cess)'
          : 'N/A (post-Apr 2023 debt is always STCG)'
        : type === 'equity'
          ? '13% (long-term equity, after ₹1.25L yearly exemption, incl. cess)'
          : type === 'gold'
            ? '13% (gold long-term > 24m, no ₹1.25L exemption, incl. cess)'
            : '13% (long-term > 24m, no exemption, incl. cess)',
    type,
  }
}

export interface RedeemSplitPlan {
  currentFyLabel: string
  nextFyLabel: string
  nextFyStart: string
  thisFyUnits: number
  thisFyAmount: number
  nextFyUnits: number
  nextFyAmount: number
  taxNow: number
  taxSplit: number
  exitLoadNow: number
  exitLoadSplit: number
  totalSaved: number
  reason: string
}

export function fyLabels(asOf = localDateString()): { currentFyLabel: string; nextFyLabel: string; nextFyStart: string } {
  const [y, m] = asOf.split('-').map(Number)
  const startYear = m >= 4 ? y : y - 1
  const yy = (n: number) => String(n).slice(-2)
  return {
    currentFyLabel: `FY ${startYear}-${yy(startYear + 1)}`,
    nextFyLabel: `FY ${startYear + 1}-${yy(startYear + 2)}`,
    nextFyStart: `${startYear + 1}-04-01`,
  }
}

/**
 * Suggest splitting a redemption across the current FY (before 31 Mar) and next FY (from 1 Apr)
 * based on remaining ₹1.25L LTCG exemption, CAS sell history, STCG→LTCG aging, and exit-load drops.
 */
export function redeemTaxSplitPlan(
  h: Holding,
  redeemUnits: number,
  opts?: { asOf?: string; slabRate?: number; exemptionRemaining?: number; exitLoadRule?: ExitLoadRule | null },
): RedeemSplitPlan | null {
  const asOf = opts?.asOf ?? localDateString()
  const slabRate = opts?.slabRate ?? 0.3
  const exemptionRemaining = opts?.exemptionRemaining ?? LTCG_EXEMPTION
  const rule = opts?.exitLoadRule ?? null
  const nowPreview = redeemPreview(h, redeemUnits, { asOf, slabRate, exemptionRemaining, exitLoadRule: rule })
  if (!nowPreview || nowPreview.units <= 0) return null

  const { currentFyLabel, nextFyLabel, nextFyStart } = fyLabels(asOf)
  const price = priceOf(h)
  const lots = buildLots(h.transactions ?? [])
  const type = taxTypeOf(h)
  const getsExemption = type === 'equity' // ₹1.25L exemption is equity-only

  // FIFO-true prefix: redemption sells oldest lots first, so this-FY units
  // must be a PREFIX of the FIFO queue — never cherry-picked lots behind a
  // short-term lot. Walk the prefix while lots are loss lots or equity LTCG
  // lots inside the remaining exemption (ST losses booked in the prefix
  // offset LTCG, freeing exemption); stop at the first lot that would be
  // taxed this FY and defer it and everything behind it to next FY.
  let left = nowPreview.units
  let thisFyUnits = 0
  let remEx = getsExemption ? exemptionRemaining : 0

  for (const lot of lots) {
    if (left <= 0) break
    const used = Math.min(lot.units, left)
    const gainPerUnit = price - lot.costPerUnit
    const isLtNow = isLongTerm(type, lot.date, asOf)

    if (gainPerUnit <= 0) {
      thisFyUnits += used
      // A short-term loss offsets LTCG, so it hands exemption back.
      if (!isLtNow && getsExemption) remEx += -gainPerUnit * used
    } else if (isLtNow && getsExemption && remEx > 0) {
      const taxFreeUnits = Math.min(used, remEx / gainPerUnit)
      thisFyUnits += taxFreeUnits
      remEx -= taxFreeUnits * gainPerUnit
      if (taxFreeUnits < used - 1e-9) break // rest of this lot defers; FIFO stops here
    } else {
      break // first taxable lot: it and everything behind it defer to next FY
    }
    left -= used
  }

  // If no tax/exit-load benefit to splitting (e.g. debt post-Apr 2023 at same slab and 0 exit load, or all fits tax-free now)
  const nextFyUnits = Math.max(0, nowPreview.units - thisFyUnits)
  const thisFyPreview = thisFyUnits > 1e-6 ? redeemPreview(h, thisFyUnits, { asOf, slabRate, exemptionRemaining, exitLoadRule: rule }) : null
  const nextFyPreview =
    nextFyUnits > 1e-6
      ? redeemPreview(
          {
            ...h,
            // Simulate FIFO after thisFyUnits are redeemed
            transactions: h.transactions,
          },
          nextFyUnits,
          {
            asOf: nextFyStart,
            slabRate,
            exemptionRemaining: LTCG_EXEMPTION, // fresh ₹1.25L exemption in next FY
            exitLoadRule: rule,
          },
        )
      : null

  // For nextFyPreview on the remaining tail units, compute via total at nextFyStart minus thisFyUnits if both exist
  let taxSplit = thisFyPreview?.totalTax ?? 0
  let exitLoadSplit = thisFyPreview?.exitLoad ?? 0
  if (nextFyUnits > 1e-6) {
    // Evaluate tail lots directly at nextFyStart with fresh LTCG_EXEMPTION
    const nextStartMs = new Date(nextFyStart + 'T00:00:00').getTime()
    let skip = thisFyUnits
    let take = nextFyUnits
    let nextStcg = 0
    let nextLtcg = 0
    let nextExitLoad = 0
    for (const lot of lots) {
      if (take <= 1e-9) break
      let avail = lot.units
      if (skip > 1e-9) {
        const s = Math.min(avail, skip)
        avail -= s
        skip -= s
      }
      if (avail <= 1e-9) continue
      const used = Math.min(avail, take)
      const gain = used * (price - lot.costPerUnit)
      if (isLongTerm(type, lot.date, nextFyStart)) nextLtcg += gain
      else nextStcg += gain
      const lotMs = new Date(lot.date + 'T00:00:00').getTime()
      const daysHeld = Math.max(0, Math.floor((nextStartMs - lotMs) / 86400000))
      const loadPct = rule ? rateForDaysHeld(rule, daysHeld) : lotExitLoadPct(h, daysHeld)
      if (loadPct > 0) nextExitLoad += used * price * (loadPct / 100)
      take -= used
    }
    taxSplit += computeTax(type, nextStcg, nextLtcg, {
      slabRate,
      exemptionRemaining: LTCG_EXEMPTION,
    }).totalTax
    exitLoadSplit += nextExitLoad
  }

  const taxNow = nowPreview.totalTax
  const exitLoadNow = nowPreview.exitLoad
  const totalSaved = Math.max(0, (taxNow + exitLoadNow) - (taxSplit + exitLoadSplit))

  const taxSaved = Math.max(0, taxNow - taxSplit)
  const exitLoadSaved = Math.max(0, exitLoadNow - exitLoadSplit)
  const savedFmt = `₹${Math.round(totalSaved).toLocaleString('en-IN')}`

  let reason: string
  if (totalSaved < 1) {
    reason = `Redeeming all ${nowPreview.units.toLocaleString('en-IN', { maximumFractionDigits: 3 })} units in ${currentFyLabel} is already optimal (splitting to ${nextFyLabel} saves ₹0).`
  } else if (thisFyUnits <= 1e-6) {
    if (exitLoadSaved > 0 && taxSaved < 1) {
      reason = `Waiting until ${nextFyStart} (${nextFyLabel}) avoids exit load, saving ${savedFmt}.`
    } else if (nowPreview.ltcgUnits <= 1e-6) {
      reason = `All ${nowPreview.units.toLocaleString('en-IN', { maximumFractionDigits: 3 })} units are currently short-term (STCG). Waiting until ${nextFyStart} (${nextFyLabel}) lets older units cross 12 months into LTCG / lower exit load, saving ${savedFmt}.`
    } else if (exemptionRemaining < 1) {
      reason = `Your ₹1.25L LTCG exemption for ${currentFyLabel} is already used. Waiting until ${nextFyStart} (${nextFyLabel}) uses next year's fresh ₹1.25L exemption, saving ${savedFmt}.`
    } else {
      reason = `Waiting until ${nextFyStart} (${nextFyLabel}) saves ${savedFmt} in tax and exit load.`
    }
  } else {
    reason = `Redeem ${thisFyUnits.toLocaleString('en-IN', { maximumFractionDigits: 3 })} units in ${currentFyLabel} (using your remaining exemption) and ${nextFyUnits.toLocaleString('en-IN', { maximumFractionDigits: 3 })} units in ${nextFyLabel} (from 1 Apr) to save ${savedFmt}.`
  }

  void nextFyPreview
  return {
    currentFyLabel,
    nextFyLabel,
    nextFyStart,
    thisFyUnits: totalSaved < 1 ? nowPreview.units : thisFyUnits,
    thisFyAmount: totalSaved < 1 ? nowPreview.value : thisFyUnits * price,
    nextFyUnits: totalSaved < 1 ? 0 : nextFyUnits,
    nextFyAmount: totalSaved < 1 ? 0 : nextFyUnits * price,
    taxNow,
    taxSplit: totalSaved < 1 ? taxNow : taxSplit,
    exitLoadNow,
    exitLoadSplit: totalSaved < 1 ? exitLoadNow : exitLoadSplit,
    totalSaved,
    reason,
  }
}

export function fyStart(asOf = new Date()): string {
  const y = asOf.getMonth() + 1 >= 4 ? asOf.getFullYear() : asOf.getFullYear() - 1
  return `${y}-04-01`
}

/** Realised STCG/LTCG in the current financial year, from redemption transactions (FIFO). */
/** Signed realised gains (losses negative — never clamped). `equityLtcg` is
 * the equity-only slice that consumes the ₹1.25L exemption. */
export function realisedGainsYTD(
  holdings: Holding[],
  asOf?: string,
): { stcg: number; ltcg: number; equityLtcg: number } {
  const asOfDate = asOf ?? localDateString()
  const start = fyStart(new Date(asOfDate + 'T00:00:00'))
  let stcg = 0
  let ltcg = 0
  let equityLtcg = 0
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
            if (isLongTerm(type, lot.date, t.date)) {
              ltcg += gain
              if (type === 'equity') equityLtcg += gain
            } else stcg += gain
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
  return { stcg, ltcg, equityLtcg }
}

/**
 * Equity ₹1.25L exemption already consumed by realised gains this FY:
 * realised equity LTCG net of realised short-term losses (ST losses offset
 * LTCG before the exemption). Gold/other LTCG never consumes it.
 */
export function exemptionUsedFromRealised(
  ytd: { stcg: number; equityLtcg: number },
  limit: number = LTCG_EXEMPTION,
): number {
  const netEquityLtcg = Math.max(0, ytd.equityLtcg - Math.max(0, -ytd.stcg))
  return Math.min(limit, netEquityLtcg)
}

export function exemptionRemainingFromRealised(
  ytd: { stcg: number; equityLtcg: number },
  limit: number = LTCG_EXEMPTION,
): number {
  return Math.max(0, limit - exemptionUsedFromRealised(ytd, limit))
}
