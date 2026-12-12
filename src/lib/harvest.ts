import { localDateString } from './format'
import {
  buildLots,
  EQUITY_LTCG_RATE,
  isLongTerm,
  LTCG_EXEMPTION,
  priceOf,
  realisedGainsYTD,
  taxTypeOf,
} from './tax'
import type { Holding } from './types'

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
  suggestedAmount: number
  taxSaved: number
}

export interface HarvestSummary {
  exemptionLimit: number
  exemptionUsed: number
  exemptionRemaining: number
  excludedNoHistoryCount: number
  candidates: HarvestCandidate[]
  bestCandidate: HarvestCandidate | null
  hasWorthwhileHarvest: boolean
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

export function simulateHarvest(
  candidate: HarvestCandidate,
  redeemAmount: number,
  exemptionRemaining: number,
): HarvestSimulation {
  const clamped = Math.max(0, Math.min(redeemAmount, candidate.currentValue))
  const ratio = candidate.currentValue > 0 ? Math.max(0, candidate.unrealisedLtcg / candidate.currentValue) : 0
  const gainBooked = clamped * ratio
  const exemptGain = Math.min(gainBooked, Math.max(0, exemptionRemaining))
  const taxableGain = Math.max(0, gainBooked - exemptGain)
  const taxDue = taxableGain * EQUITY_LTCG_RATE
  const futureTaxSaved = exemptGain * EQUITY_LTCG_RATE
  return {
    redeemAmount: clamped,
    gainBooked,
    exemptGain,
    taxableGain,
    taxDue,
    futureTaxSaved,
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
  const exemptionUsed = Math.min(exemptionLimit, Math.max(0, ytd.ltcg))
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

    for (const lot of lots) {
      if (isLongTerm(type, lot.date, asOf)) {
        // All long-term lots count, including loss lots: redeeming the
        // long-term units sells them FIFO, so the booked gain is the net.
        unrealisedLtcg += lot.units * (price - lot.costPerUnit)
        ltcgValue += lot.units * price
        ltcgUnits += lot.units
      }
    }

    if (unrealisedLtcg <= 0 || ltcgValue <= 0) continue
    const gainPct = (unrealisedLtcg / ltcgValue) * 100
    const suggestedAmount =
      unrealisedLtcg <= exemptionRemaining
        ? Math.round(ltcgValue)
        : Math.round((exemptionRemaining / unrealisedLtcg) * ltcgValue)
    const taxSaved = Math.min(unrealisedLtcg, exemptionRemaining) * EQUITY_LTCG_RATE

    candidates.push({
      holdingId: h.id,
      name: h.name,
      folio: h.folio ?? '',
      currentValue: ltcgValue,
      ltcgUnits,
      price,
      unrealisedLtcg,
      gainPct,
      suggestedAmount: Math.max(0, Math.min(suggestedAmount, Math.round(h.currentValue))),
      taxSaved,
    })
  }

  // Prefer candidates whose LTCG fits cleanly inside remaining exemption, then by largest unrealised LTCG
  candidates.sort((a, b) => {
    const aFits = a.unrealisedLtcg <= exemptionRemaining ? 1 : 0
    const bFits = b.unrealisedLtcg <= exemptionRemaining ? 1 : 0
    if (aFits !== bFits) return bFits - aFits
    return b.unrealisedLtcg - a.unrealisedLtcg
  })

  const bestCandidate = candidates[0] ?? null
  const hasWorthwhileHarvest =
    exemptionRemaining > 0 && bestCandidate != null && bestCandidate.taxSaved >= 500

  return {
    exemptionLimit,
    exemptionUsed,
    exemptionRemaining,
    excludedNoHistoryCount,
    candidates,
    bestCandidate,
    hasWorthwhileHarvest,
  }
}
