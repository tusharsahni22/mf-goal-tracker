import { localDateString } from './format'
import type { Holding, SipEntry } from './types'

export interface BuyListRow {
  id: string
  fund: string
  goalTag: string
  amount: number
  schemeCode?: number | null
  isNew?: boolean
  isManualRd?: boolean
}

export interface BuyListPlan {
  monthKey: string
  monthLabel: string
  isPrePlan: boolean
  note: string
  total: number
  rows: BuyListRow[]
}

export const MARCH_2027_PLAN: BuyListRow[] = [
  { id: 'bl-parag', fund: 'Parag Parikh Flexi Cap', goalTag: 'Marriage · flexi core', amount: 8000, schemeCode: 122639 },
  { id: 'bl-motilal', fund: 'Motilal Oswal Flexi Cap', goalTag: 'Marriage · flexi core', amount: 4000, isNew: true },
  { id: 'bl-uti', fund: 'UTI Nifty 50 Index', goalTag: 'Marriage · index core', amount: 10000, schemeCode: 120716 },
  { id: 'bl-sbimid', fund: 'SBI Mid Cap Fund', goalTag: 'Marriage · satellite', amount: 3000, schemeCode: 119716 },
  { id: 'bl-quant', fund: 'Quant Small Cap', goalTag: 'Marriage · satellite', amount: 2000, schemeCode: 120828 },
  { id: 'bl-gold', fund: 'ICICI Gold ETF', goalTag: 'Marriage · diversifier', amount: 3000, isNew: true },
  { id: 'bl-liquid', fund: 'HDFC Liquid Fund', goalTag: 'Short-term · safe bucket', amount: 17172, schemeCode: 119091 },
  { id: 'bl-rd', fund: 'Recurring Deposit', goalTag: 'Marriage · RD (outside app — manual)', amount: 2828, isManualRd: true },
]

export function monthlyBuyList(
  holdings: Holding[],
  sips: SipEntry[],
  opts?: { asOf?: string },
): BuyListPlan {
  const asOf = opts?.asOf ?? localDateString()
  const monthKey = asOf.slice(0, 7)
  const monthLabel = new Date(`${monthKey}-01T00:00:00`).toLocaleDateString('en-IN', {
    month: 'long',
    year: 'numeric',
  })

  if (asOf >= '2027-03-01') {
    return {
      monthKey,
      monthLabel,
      isPrePlan: false,
      note: 'Marriage ₹32,828 + Short-term ₹17,172 = ₹50,000. Near-term goals (≤ 12 months) stay liquid-only.',
      total: MARCH_2027_PLAN.reduce((s, r) => s + r.amount, 0),
      rows: MARCH_2027_PLAN,
    }
  }

  // Pre-March 2027: reflect active detected SIPs
  const rows: BuyListRow[] = sips
    .filter((s) => s.active && s.amount > 0)
    .map((s) => {
      const h = holdings.find((x) => x.id === s.holdingId)
      return {
        id: s.id,
        fund: s.name,
        goalTag: h?.folio ? `Active SIP · Folio …${h.folio.replace(/\s+/g, '').slice(-4)}` : 'Active SIP',
        amount: s.amount,
        schemeCode: h?.schemeCode ?? null,
      }
    })

  return {
    monthKey,
    monthLabel,
    isPrePlan: true,
    note: 'Your ₹50,000/mo plan starts 7 Mar 2027 — showing your active detected SIPs until then.',
    total: rows.reduce((s, r) => s + r.amount, 0),
    rows,
  }
}

export interface WindfallSplitItem {
  id: string
  label: string
  note: string
  percent: number
}

export interface WindfallResult {
  totalPct: number
  valid: boolean
  items: (WindfallSplitItem & { amount: number })[]
}

export const DEFAULT_WINDFALL_SPLITS: WindfallSplitItem[] = [
  { id: 'marriage', label: 'Marriage', note: 'nearest big goal', percent: 40 },
  { id: 'emergency', label: 'Emergency top-up', note: 'below target', percent: 30 },
  { id: 'retirement', label: 'Retirement', note: 'long runway', percent: 20 },
  { id: 'enjoy', label: 'Safe to enjoy', note: 'capped non-investing slice', percent: 10 },
]

export function splitWindfall(
  amount: number,
  splits: WindfallSplitItem[] = DEFAULT_WINDFALL_SPLITS,
): WindfallResult {
  const safeAmt = Math.max(0, Number.isFinite(amount) ? amount : 0)
  const totalPct = splits.reduce((s, x) => s + (Number.isFinite(x.percent) ? x.percent : 0), 0)
  const valid = Math.abs(totalPct - 100) < 0.01
  return {
    totalPct,
    valid,
    items: splits.map((x) => ({
      ...x,
      amount: Math.round((safeAmt * x.percent) / 100),
    })),
  }
}
