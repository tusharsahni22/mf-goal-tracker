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

function addDaysIso(iso: string, delta: number): string {
  const d = new Date(`${iso}T00:00:00`)
  d.setDate(d.getDate() + delta)
  return localDateString(d)
}

function daysBetween(aIso: string, bIso: string): number {
  const a = new Date(`${aIso}T00:00:00`).getTime()
  const b = new Date(`${bIso}T00:00:00`).getTime()
  return Math.round((b - a) / 86_400_000)
}

/**
 * Shift a SIP date forward to Monday if it falls on Saturday or Sunday
 * (Indian mutual fund markets are closed on weekends).
 */
export function nextMarketDayIso(iso: string): string {
  const d = new Date(`${iso}T00:00:00`)
  const dow = d.getDay()
  if (dow === 6) return addDaysIso(iso, 2)
  if (dow === 0) return addDaysIso(iso, 1)
  return iso
}

/**
 * Check the CAS statement (transactions on matching holdings) to see if a
 * Payday buy-list row was already bought this month or within the last 30 days,
 * accounting for Saturday/Sunday market holidays on SIP dates.
 */
export function isBuyListRowBoughtFromStatement(
  row: BuyListRow,
  holdings: Holding[],
  sips: SipEntry[],
  asOf = localDateString(),
): { bought: boolean; matchedDate: string | null; weekendShifted: boolean } {
  const monthKey = asOf.slice(0, 7)
  const matchingHoldings = holdings.filter(
    (h) =>
      !h.hidden &&
      ((row.schemeCode != null && h.schemeCode === row.schemeCode) ||
        h.name.toLowerCase().includes(row.fund.toLowerCase())),
  )
  if (matchingHoldings.length === 0) {
    return { bought: false, matchedDate: null, weekendShifted: false }
  }

  const matchedSip = sips.find(
    (s) =>
      s.id === row.id ||
      matchingHoldings.some((h) => h.id === s.holdingId) ||
      s.name.toLowerCase().includes(row.fund.toLowerCase()),
  )
  let weekendShifted = false
  let shiftedExpected: string | null = null
  if (matchedSip && matchedSip.dayOfMonth > 0) {
    const [y, m] = monthKey.split('-').map(Number)
    const lastDay = new Date(y, m, 0).getDate()
    const rawIso = `${monthKey}-${String(Math.min(matchedSip.dayOfMonth, lastDay)).padStart(2, '0')}`
    shiftedExpected = nextMarketDayIso(rawIso)
    weekendShifted = shiftedExpected !== rawIso
  }

  let bestDate: string | null = null
  for (const h of matchingHoldings) {
    for (const t of h.transactions ?? []) {
      if (t.amount <= 0) continue
      const ageDays = daysBetween(t.date, asOf)
      const inCurrentMonth = t.date.slice(0, 7) === monthKey
      const inLast30Days = ageDays >= 0 && ageDays <= 30
      const nearShiftedSip = shiftedExpected != null && Math.abs(daysBetween(shiftedExpected, t.date)) <= 5
      if (inCurrentMonth || inLast30Days || nearShiftedSip) {
        if (!bestDate || t.date > bestDate) bestDate = t.date
      }
    }
  }

  return {
    bought: bestDate !== null,
    matchedDate: bestDate,
    weekendShifted,
  }
}
