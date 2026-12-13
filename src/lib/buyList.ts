import { localDateString } from './format'
import { isStpDescription, sipFrequencyLabel, totalMonthlySip } from './sips'
import type { Holding, SipEntry } from './types'

export interface BuyListRow {
  id: string
  /** Pre-fault-37 row id (the SIP entry id) so done-ticks saved under
   *  the old key still count after the deterministic-id change. */
  legacyId?: string
  fund: string
  goalTag: string
  /** Monthly amount for this row (normalised for weekly/quarterly SIPs). */
  amount: number
  schemeCode?: number | null
  isNew?: boolean
  isManualRd?: boolean
  /** Per-instalment amount when it differs from the monthly amount. */
  instalmentAmount?: number
  /** Next expected instalment date (YYYY-MM-DD), when known. */
  nextDueDate?: string
}

export interface BuyListPlan {
  monthKey: string
  monthLabel: string
  isPrePlan: boolean
  /** True only inside the defined Mar 2027 plan window (fault 24). */
  isPlanWindow: boolean
  note: string
  total: number
  rows: BuyListRow[]
}

/**
 * The Rs50,000/mo plan rows below are Phase 1 of the March-2027 plan:
 * Mar 2027 - Feb 2029 (Marriage Rs32,828 + Short-term Rs17,172). From
 * Mar 2029 the allocation changes (Marriage Rs50,000, then Emergency /
 * Retirement / Child phases), so these rows must NOT be assumed forever:
 * outside the window the buy list and safe-to-spend fall back to detected
 * SIPs until a new phase is defined in code.
 */
export const MARCH_2027_PLAN_START = '2027-03-01'
export const MARCH_2027_PLAN_END = '2029-03-01' // exclusive

export function march2027PlanActive(asOf: string = localDateString()): boolean {
  return asOf >= MARCH_2027_PLAN_START && asOf < MARCH_2027_PLAN_END
}

/** Monthly investing assumed by safe-to-spend: Rs50,000 only inside the
 *  plan window, detected SIPs (monthly-normalised) outside it. */
export function plannedMonthlyInvesting(
  sips: SipEntry[],
  asOf: string = localDateString(),
): number {
  return march2027PlanActive(asOf) ? 50_000 : totalMonthlySip(sips)
}

export const MARCH_2027_PLAN: BuyListRow[] = [
  { id: 'bl-parag', fund: 'Parag Parikh Flexi Cap', goalTag: 'Marriage Â· flexi core', amount: 8000, schemeCode: 122639 },
  { id: 'bl-motilal', fund: 'Motilal Oswal Flexi Cap', goalTag: 'Marriage Â· flexi core', amount: 4000, isNew: true },
  { id: 'bl-uti', fund: 'UTI Nifty 50 Index', goalTag: 'Marriage Â· index core', amount: 10000, schemeCode: 120716 },
  { id: 'bl-sbimid', fund: 'SBI Mid Cap Fund', goalTag: 'Marriage Â· satellite', amount: 3000, schemeCode: 119716 },
  { id: 'bl-quant', fund: 'Quant Small Cap', goalTag: 'Marriage Â· satellite', amount: 2000, schemeCode: 120828 },
  { id: 'bl-gold', fund: 'ICICI Gold ETF', goalTag: 'Marriage Â· diversifier', amount: 3000, isNew: true },
  { id: 'bl-liquid', fund: 'HDFC Liquid Fund', goalTag: 'Short-term Â· safe bucket', amount: 17172, schemeCode: 119091 },
  { id: 'bl-rd', fund: 'Recurring Deposit', goalTag: 'Marriage Â· RD (outside app â manual)', amount: 2828, isManualRd: true },
]

/**
 * Deterministic buy-list row id (fault 37): holding + instalment amount
 * + anchor day. The same SIP stream always mints the same row id across
 * renders, reloads and re-extractions, so "I bought it" done-ticks —
 * stored by row id — stick. (SIP ids minted per extraction used to
 * change under the tick, which then vanished.)
 */
export function buyListRowId(sip: SipEntry): string {
  const amount = Math.round(sip.instalmentAmount ?? sip.amount)
  const day = Math.min(28, Math.max(1, sip.dayOfMonth || 1))
  return `buy-${sip.holdingId}-${amount}-${day}`
}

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

  if (march2027PlanActive(asOf)) {
    return {
      monthKey,
      monthLabel,
      isPrePlan: false,
      isPlanWindow: true,
      note: 'Marriage ₹32,828 + Short-term ₹17,172 = ₹50,000 (plan window Mar 2027 – Feb 2029). Near-term goals (≤ 12 months) stay liquid-only.',
      total: MARCH_2027_PLAN.reduce((s, r) => s + r.amount, 0),
      rows: MARCH_2027_PLAN,
    }
  }

  // Outside the plan window: reflect active detected SIPs. Never assume
  // the Rs50,000 plan runs forever (fault 24).
  const isPrePlan = asOf < MARCH_2027_PLAN_START
  const rows: BuyListRow[] = sips
    .filter((s) => s.active && s.amount > 0)
    .map((s) => {
      const h = holdings.find((x) => x.id === s.holdingId)
      return {
        id: buyListRowId(s),
        legacyId: s.id,
        fund: s.name,
        goalTag: `${sipFrequencyLabel(s.frequency)} SIP`,
        amount: s.amount,
        instalmentAmount: s.instalmentAmount ?? s.amount,
        nextDueDate: s.nextDueDate,
        schemeCode: h?.schemeCode ?? null,
      }
    })

  return {
    monthKey,
    monthLabel,
    isPrePlan,
    isPlanWindow: false,
    note: isPrePlan
      ? 'Your ₹50,000/mo plan starts 7 Mar 2027 — showing your active detected SIPs until then.'
      : 'The Mar 2027 – Feb 2029 ₹50,000 plan window has ended — showing your active detected SIPs. Add the next plan phase to use a fixed list again.',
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
 * Check the CAS statement to see if a Payday buy-list row's upcoming
 * instalment was already bought (faults 19 + 24).
 *
 * A row counts as bought only when a purchase in the SAME calendar month
 * matches the instalment amount within ±1% — a ₹100 test buy never
 * marks a ₹10,000 row bought, and last month's instalment never marks
 * this month's row bought. When the next instalment is still in the
 * future, only a payment made for that instalment (within 5 days before
 * its due date) counts, so Payday never says "Bought" for a SIP due
 * next month just because last month's instalment landed. STP-in rows
 * never count.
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
      buyListRowId(s) === row.id ||
      matchingHoldings.some((h) => h.id === s.holdingId) ||
      s.name.toLowerCase().includes(row.fund.toLowerCase()),
  )
  let weekendShifted = false
  if (matchedSip && matchedSip.dayOfMonth > 0) {
    const [y, m] = monthKey.split('-').map(Number)
    const lastDay = new Date(y, m, 0).getDate()
    const rawIso = `${monthKey}-${String(Math.min(matchedSip.dayOfMonth, lastDay)).padStart(2, '0')}`
    weekendShifted = nextMarketDayIso(rawIso) !== rawIso
  }

  const instalment = row.instalmentAmount ?? matchedSip?.instalmentAmount ?? row.amount
  const tolerance = Math.max(1, instalment * 0.01)
  const nextDue = row.nextDueDate ?? matchedSip?.nextDueDate
  // Earliest payment date that can belong to the upcoming instalment.
  const earliestForUpcoming =
    nextDue && nextDue > asOf ? addDaysIso(nextDue, -5) : null

  let bestDate: string | null = null
  for (const h of matchingHoldings) {
    for (const t of h.transactions ?? []) {
      if (t.amount <= 0 || isStpDescription(t.description)) continue
      if (t.date.slice(0, 7) !== monthKey || t.date > asOf) continue
      if (Math.abs(t.amount - instalment) > tolerance) continue
      if (earliestForUpcoming && t.date < earliestForUpcoming) continue
      if (!bestDate || t.date > bestDate) bestDate = t.date
    }
  }

  return {
    bought: bestDate !== null,
    matchedDate: bestDate,
    weekendShifted,
  }
}
