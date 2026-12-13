import { localDateString } from './format'
import {
  buildLots,
  EQUITY_LTCG_RATE,
  exemptionUsedFromRealised,
  isLongTerm,
  LTCG_EXEMPTION,
  priceOf,
  realisedGainsYTD,
  taxTypeOf,
} from './tax'
import type { Holding } from './types'

export interface HarvestFifoLot {
  units: number
  gainPerUnit: number
}

export interface HarvestCandidate {
  holdingId: string
  name: string
  folio: string
  /** Value of the long-term lots only (not the whole holding). */
  currentValue: number
  /** Units in those long-term lots, and the NAV they were valued at. */
  ltcgUnits: number
  price: number
  unrealisedLtcg: number
  gainPct: number
  /** Long-term lots in FIFO order — redemption sells these first. */
  fifoLots: HarvestFifoLot[]
  /** FIFO-true suggestion if this fund alone used the whole remaining exemption. */
  suggestedAmount: number
  suggestedUnits: number
  suggestedGain: number
  taxSaved: number
  /** This fund's slice of the shared plan (exemption allocated across funds). */
  planAmount: number
  planUnits: number
  planGain: number
  planTaxSaved: number
}

export interface HarvestSummary {
  exemptionLimit: number
  exemptionUsed: number
  exemptionRemaining: number
  excludedNoHistoryCount: number
  candidates: HarvestCandidate[]
  bestCandidate: HarvestCandidate | null
  hasWorthwhileHarvest: boolean
  /** Total equity LTCG that can actually be booked tax-free (≤ exemption left). */
  harvestableGain: number
  /** Shared plan totals — the same figures on Analysis, Money Saver, notifications. */
  planAmount: number
  planGain: number
  planTaxSaved: number
}

export interface HarvestSimulation {
  redeemAmount: number
  gainBooked: number
  exemptGain: number
  taxableGain: number
  taxDue: number
  futureTaxSaved: number
  exceedsExemption: boolean
}

/**
 * Walk FIFO lots booking gain until `exemption` is consumed. Loss lots are
 * included (they hand exemption back). Returns units/amount/gain that are
 * FIFO-true: redeeming exactly these units books exactly this gain.
 */
export function fifoHarvestWalk(
  lots: HarvestFifoLot[],
  price: number,
  exemption: number,
): { units: number; amount: number; gain: number } {
  let units = 0
  let gain = 0
  let remEx = Math.max(0, exemption)
  for (const lot of lots) {
    if (lot.gainPerUnit <= 0) {
      units += lot.units
      gain += lot.units * lot.gainPerUnit
      remEx += -lot.units * lot.gainPerUnit
      continue
    }
    if (remEx <= 0) break
    const take = Math.min(lot.units, remEx / lot.gainPerUnit)
    units += take
    gain += take * lot.gainPerUnit
    remEx -= take * lot.gainPerUnit
    if (take < lot.units - 1e-9) break
  }
  return { units, amount: units * price, gain: Math.max(0, gain) }
}

/** Allocate the remaining exemption across candidates in order (shared plan). */
export function allocateHarvestPlan(
  candidates: HarvestCandidate[],
  exemptionRemaining: number,
): Map<string, { amount: number; units: number; gain: number; taxSaved: number }> {
  const plan = new Map<string, { amount: number; units: number; gain: number; taxSaved: number }>()
  let remEx = Math.max(0, exemptionRemaining)
  for (const c of candidates) {
    const walk = fifoHarvestWalk(c.fifoLots, c.price, remEx)
    remEx = Math.max(0, remEx - walk.gain)
    plan.set(c.holdingId, { ...walk, taxSaved: walk.gain * EQUITY_LTCG_RATE })
  }
  return plan
}

export function simulateHarvest(
  candidate: HarvestCandidate,
  redeemAmount: number,
  exemptionRemaining: number,
): HarvestSimulation {
  const clamped = Math.max(0, Math.min(redeemAmount, candidate.currentValue))
  // FIFO-true: redeeming `clamped` sells the oldest long-term lots first,
  // whose gain ratio may differ wildly from the holding average.
  let leftUnits = candidate.price > 0 ? clamped / candidate.price : 0
  let gainBooked = 0
  for (const lot of candidate.fifoLots) {
    if (leftUnits <= 0) break
    const used = Math.min(lot.units, leftUnits)
    gainBooked += used * lot.gainPerUnit
    leftUnits -= used
  }
  const exemptGain = Math.min(Math.max(0, gainBooked), Math.max(0, exemptionRemaining))
  const taxableGain = Math.max(0, gainBooked - exemptGain)
  return {
    redeemAmount: clamped,
    gainBooked,
    exemptGain,
    taxableGain,
    taxDue: taxableGain * EQUITY_LTCG_RATE,
    futureTaxSaved: exemptGain * EQUITY_LTCG_RATE,
    exceedsExemption: gainBooked > exemptionRemaining + 1,
  }
}

export function harvestOpportunity(
  holdings: Holding[],
  opts?: { asOf?: string; exemptionLimit?: number },
): HarvestSummary {
  const asOf = opts?.asOf ?? localDateString()
  const exemptionLimit = opts?.exemptionLimit ?? LTCG_EXEMPTION
  const ytd = realisedGainsYTD(holdings, asOf)
  // Only realised EQUITY LTCG (net of ST losses) consumes the exemption —
  // a gold LTCG sale leaves it untouched.
  const exemptionUsed = exemptionUsedFromRealised(ytd, exemptionLimit)
  const exemptionRemaining = Math.max(0, exemptionLimit - exemptionUsed)

  let excludedNoHistoryCount = 0
  const candidates: HarvestCandidate[] = []

  for (const h of holdings) {
    if (h.valuePending || Math.round(h.currentValue) <= 0) continue
    const type = taxTypeOf(h)
    // Only equity funds use the ₹1.25L equity LTCG exemption — debt, gold and
    // international funds are taxed under different rules and never included.
    if (type !== 'equity') continue
    if ((h.transactions ?? []).length === 0 || h.units == null || h.units <= 0) {
      excludedNoHistoryCount++
      continue
    }

    const lots = buildLots(h.transactions ?? [])
    const price = priceOf(h)
    let unrealisedLtcg = 0
    let ltcgValue = 0
    let ltcgUnits = 0
    const fifoLots: HarvestFifoLot[] = []

    for (const lot of lots) {
      if (isLongTerm(type, lot.date, asOf)) {
        // All long-term lots count, including loss lots: redeeming the
        // long-term units sells them FIFO, so the booked gain is the net.
        unrealisedLtcg += lot.units * (price - lot.costPerUnit)
        ltcgValue += lot.units * price
        ltcgUnits += lot.units
        fifoLots.push({ units: lot.units, gainPerUnit: price - lot.costPerUnit })
      }
    }

    if (unrealisedLtcg <= 0 || ltcgValue <= 0) continue
    const gainPct = (unrealisedLtcg / ltcgValue) * 100
    const walk = fifoHarvestWalk(fifoLots, price, exemptionRemaining)

    candidates.push({
      holdingId: h.id,
      name: h.name,
      folio: h.folio ?? '',
      currentValue: ltcgValue,
      ltcgUnits,
      price,
      unrealisedLtcg,
      gainPct,
      fifoLots,
      suggestedAmount: Math.round(Math.min(walk.amount, h.currentValue)),
      suggestedUnits: walk.units,
      suggestedGain: walk.gain,
      taxSaved: walk.gain * EQUITY_LTCG_RATE,
      planAmount: 0,
      planUnits: 0,
      planGain: 0,
      planTaxSaved: 0,
    })
  }

  // Prefer candidates whose LTCG fits cleanly inside remaining exemption, then by largest unrealised LTCG
  candidates.sort((a, b) => {
    const aFits = a.unrealisedLtcg <= exemptionRemaining ? 1 : 0
    const bFits = b.unrealisedLtcg <= exemptionRemaining ? 1 : 0
    if (aFits !== bFits) return bFits - aFits
    return b.unrealisedLtcg - a.unrealisedLtcg
  })

  // One shared plan: exemption allocated across candidates in this order.
  const plan = allocateHarvestPlan(candidates, exemptionRemaining)
  let planAmount = 0
  let planGain = 0
  let planTaxSaved = 0
  for (const c of candidates) {
    const slice = plan.get(c.holdingId)
    if (!slice) continue
    c.planAmount = Math.round(slice.amount)
    c.planUnits = slice.units
    c.planGain = slice.gain
    c.planTaxSaved = slice.taxSaved
    planAmount += c.planAmount
    planGain += slice.gain
    planTaxSaved += slice.taxSaved
  }

  const bestCandidate = candidates[0] ?? null
  const hasWorthwhileHarvest = exemptionRemaining > 0 && planTaxSaved >= 500

  return {
    exemptionLimit,
    exemptionUsed,
    exemptionRemaining,
    excludedNoHistoryCount,
    candidates,
    bestCandidate,
    hasWorthwhileHarvest,
    harvestableGain: planGain,
    planAmount,
    planGain,
    planTaxSaved,
  }
}
