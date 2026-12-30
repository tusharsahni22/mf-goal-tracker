import { monthsToReach } from './analysis'
import { ASSET_TYPE_LABELS, fdMaturityValue, rdMaturityValue } from './assets'
import { realXirr } from './cpi'
import { xirr as nominalXirr } from './xirr'
import { localDateString } from './format'
import { computeGoalStats, goalOnTrack, pickEmergencyStat } from './goals'
import { harvestOpportunity, type HarvestSummary } from './harvest'
import { nomineeForHolding, normalizeFolioKey } from './nominees'
import {
  buildLots,
  EQUITY_LTCG_RATE,
  EQUITY_STCG_RATE,
  holdingTaxSplit,
  isLongTerm,
  LTCG_EXEMPTION,
  priceOf,
  realisedGainsYTD,
  redeemPreview,
  taxTypeOf,
} from './tax'
import type { Allocations, Bucket, Goal, Holding } from './types'

/**
 * Money saver (Dec 2026) — additive, read-only checks over existing state.
 *
 * This module NEVER writes state and never re-implements an existing
 * calculation: tax lots, harvest, goal stats, SIP-needed and real XIRR all
 * come from the modules that already own them (tax.ts, harvest.ts, goals.ts,
 * cpi.ts, analysis.ts, assets.ts). Where the app has no data (expense
 * ratios, benchmark returns, KYC status, insurance cover) the result says
 * so explicitly instead of inventing a figure; the one labelled assumption
 * is the Regular–Direct expense gap below.
 */

/** Assumed Regular–Direct expense-ratio gap (%/yr). The app stores no
 *  expense ratios, so every leak figure using this is labelled an estimate. */
export const REGULAR_DIRECT_GAP_PCT = 0.75

export interface MoneySaverInput {
  holdings: Holding[]
  goals: Goal[]
  allocations: Allocations
  buckets?: Bucket[]
  /** Folio -> nominee name (CAS-extracted / recorded), as in AppState. */
  nominees?: Record<string, string>
  /** User-set monthly expenses (₹). Null when never set — never assumed here. */
  monthlyExpense?: number | null
  /** FD TDS rate preference (10 with PAN, 20 without). */
  fdTdsRate?: 10 | 20
  /** Planner inflation assumption for real XIRR (default 6% p.a.). */
  inflationPct?: number
  asOf?: string
}

const isMf = (h: Holding) => (h.assetType ?? 'mf') === 'mf'
const knownValue = (h: Holding) => (h.valuePending ? 0 : Math.max(0, h.currentValue))

function daysBetween(fromIso: string, toIso: string): number {
  const a = new Date(fromIso + 'T00:00:00').getTime()
  const b = new Date(toIso + 'T00:00:00').getTime()
  if (Number.isNaN(a) || Number.isNaN(b)) return 0
  return Math.round((b - a) / 86_400_000)
}

function addMonthsIso(iso: string, months: number): string {
  const d = new Date(iso + 'T00:00:00')
  if (Number.isNaN(d.getTime())) return ''
  d.setMonth(d.getMonth() + months)
  return localDateString(d)
}

/** Goal / bucket context for a holding — distinguishes same-scheme folios
 *  without ever showing a folio number outside the holding's own screen. */
export function holdingContextLabel(
  h: Holding,
  goals: Goal[],
  allocations: Allocations,
  buckets: Bucket[] = [],
): string | null {
  const parts: string[] = []
  for (const g of goals) {
    const pct = allocations[h.id]?.[g.id] ?? 0
    if (pct > 0) parts.push(pct >= 100 ? g.name : `${g.name} ${Math.round(pct)}%`)
  }
  if (parts.length > 0) return parts.join(' · ')
  for (const b of buckets) {
    if (b.members.some((m) => m.holdingId === h.id)) parts.push(b.name)
  }
  return parts.length > 0 ? parts.join(' · ') : null
}

// ---------------------------------------------------------------------------
// 1. Regular → Direct leak
// ---------------------------------------------------------------------------

export interface RegularLeakRow {
  holdingId: string
  name: string
  context: string | null
  currentValue: number
  /** True when the name says "Regular"; false when it simply lacks "Direct". */
  explicitRegular: boolean
  /** Estimated yearly leak at REGULAR_DIRECT_GAP_PCT — an estimate, labelled. */
  estLeakPerYear: number
}

export interface RegularLeak {
  rows: RegularLeakRow[]
  directCount: number
  totalEstLeakPerYear: number
  gapAssumptionPct: number
}

export function regularDirectLeak(
  holdings: Holding[],
  goals: Goal[],
  allocations: Allocations,
  buckets: Bucket[] = [],
): RegularLeak {
  const rows: RegularLeakRow[] = []
  let directCount = 0
  for (const h of holdings) {
    if (!isMf(h) || h.hidden) continue
    if (!h.valuePending && Math.round(h.currentValue) <= 0) continue
    if (/\bdirect\b/i.test(h.name)) {
      directCount += 1
      continue
    }
    const value = knownValue(h)
    rows.push({
      holdingId: h.id,
      name: h.name,
      context: holdingContextLabel(h, goals, allocations, buckets),
      currentValue: value,
      explicitRegular: /\bregular\b/i.test(h.name),
      estLeakPerYear: (value * REGULAR_DIRECT_GAP_PCT) / 100,
    })
  }
  rows.sort((a, b) => b.estLeakPerYear - a.estLeakPerYear)
  return {
    rows,
    directCount,
    totalEstLeakPerYear: rows.reduce((s, r) => s + r.estLeakPerYear, 0),
    gapAssumptionPct: REGULAR_DIRECT_GAP_PCT,
  }
}

// ---------------------------------------------------------------------------
// 2. Tax calendar + loss harvest
// ---------------------------------------------------------------------------

export interface LossRow {
  holdingId: string
  name: string
  context: string | null
  /** Negative ₹ amounts (unrealised losses in lots of each kind). */
  stLoss: number
  ltLoss: number
}

export interface FdTdsRow {
  holdingId: string
  name: string
  principal: number
  ratePct: number | null
  /** Approx yearly interest (principal × rate) — labelled an estimate. */
  estYearlyInterest: number | null
  estTds: number | null
  /** True when est. yearly interest is at/below the ₹40,000/yr TDS
   *  threshold, so no tax is deducted (fault 20). */
  belowTdsThreshold: boolean
}

/** Banks deduct TDS on FD interest only when yearly interest exceeds
 *  ₹40,000 (per bank). At/below it the deduction is ₹0, not 10%. */
export const FD_TDS_INTEREST_THRESHOLD = 40_000

export interface TaxCalendar {
  fyLabel: string
  exemptionLimit: number
  exemptionUsed: number
  exemptionRemaining: number
  realisedStcg: number
  realisedLtcg: number
  unrealisedStcg: number
  unrealisedLtcg: number
  /** MF holdings with no transaction history — excluded from gain figures. */
  noHistoryCount: number
  harvest: HarvestSummary
  losses: LossRow[]
  totalStLoss: number
  totalLtLoss: number
  /** Upper-bound estimate: loss that could offset gains that exist today. */
  estLossBookingSaving: number
  fdTds: FdTdsRow[]
  fdTdsRate: 10 | 20
  totalEstFdTds: number
  /** Next advance-tax instalment date (15 Jun / 15 Sep / 15 Dec / 15 Mar). */
  nextAdvanceTaxDate: string
  /** 31 March ending the current FY — exemption + loss-booking deadline. */
  fyEndDate: string
  daysToFyEnd: number
}

export function taxCalendar(input: MoneySaverInput, asOf: string): TaxCalendar {
  const { holdings, goals, allocations } = input
  const buckets = input.buckets ?? []
  const fdTdsRate = input.fdTdsRate ?? 10
  const harvest = harvestOpportunity(holdings, { asOf })
  const realised = realisedGainsYTD(holdings, asOf)

  let unrealisedStcg = 0
  let unrealisedLtcg = 0
  let noHistoryCount = 0
  const losses: LossRow[] = []
  let totalStLoss = 0
  let totalLtLoss = 0

  for (const h of holdings) {
    if (!isMf(h) || h.hidden || h.valuePending || Math.round(h.currentValue) <= 0) continue
    const split = holdingTaxSplit(h, { asOf })
    if (!split.hasTransactions) {
      noHistoryCount += 1
      continue
    }
    unrealisedStcg += split.stcgGain
    unrealisedLtcg += split.ltcgGain

    const type = taxTypeOf(h)
    const price = priceOf(h)
    let stLoss = 0
    let ltLoss = 0
    for (const lot of buildLots(h.transactions ?? [])) {
      const gain = lot.units * (price - lot.costPerUnit)
      if (gain >= 0) continue
      if (isLongTerm(type, lot.date, asOf)) ltLoss += gain
      else stLoss += gain
    }
    if (stLoss < 0 || ltLoss < 0) {
      losses.push({
        holdingId: h.id,
        name: h.name,
        context: holdingContextLabel(h, goals, allocations, buckets),
        stLoss,
        ltLoss,
      })
      totalStLoss += stLoss
      totalLtLoss += ltLoss
    }
  }
  losses.sort((a, b) => a.stLoss + a.ltLoss - (b.stLoss + b.ltLoss))

  // Upper-bound saving if losses are booked and offset against gains that
  // exist today (realised this FY + unrealised). ST loss can offset STCG
  // (20.8% equity rate incl. cess used as the estimate) and then LTCG; LT loss
  // only LTCG (13% incl. cess). Labelled an estimate in the UI — actual saving depends on the
  // gains actually booked and on filing to carry losses forward.
  //
  // Pools are NETTED against the harvest plan (fault 20): long-term gain
  // the harvest would book tax-free under the ₹1.25L exemption cannot also
  // absorb a loss saving — that rupee of gain is already tax-free, so
  // counting both double-counts the same pool. Likewise the exempt part
  // of already-realised LTCG is not a taxable pool.
  const stGainPool = Math.max(0, realised.stcg) + Math.max(0, unrealisedStcg)
  const taxableRealisedLtcg = Math.max(0, realised.ltcg - harvest.exemptionUsed)
  const taxableUnrealisedLtcg = Math.max(0, unrealisedLtcg - harvest.planGain)
  const ltGainPool = taxableRealisedLtcg + taxableUnrealisedLtcg
  const stOffset = Math.min(Math.abs(totalStLoss), stGainPool)
  const ltOffset = Math.min(Math.abs(totalLtLoss) + Math.max(0, Math.abs(totalStLoss) - stOffset), ltGainPool)
  const estLossBookingSaving = stOffset * EQUITY_STCG_RATE + ltOffset * EQUITY_LTCG_RATE

  const fdTds: FdTdsRow[] = []
  for (const h of holdings) {
    if ((h.assetType ?? 'mf') !== 'fd' || h.hidden) continue
    const principal = h.invested || h.currentValue
    const ratePct = h.interestRatePct ?? null
    const estYearlyInterest = ratePct != null && principal > 0 ? (principal * ratePct) / 100 : null
    const belowTdsThreshold =
      estYearlyInterest != null && estYearlyInterest <= FD_TDS_INTEREST_THRESHOLD
    fdTds.push({
      holdingId: h.id,
      name: h.nickname?.trim() || h.name,
      principal,
      ratePct,
      estYearlyInterest,
      // Above the threshold TDS applies to the full interest; at/below
      // it (e.g. ₹5,000 interest) the deduction is ₹0.
      estTds:
        estYearlyInterest == null
          ? null
          : belowTdsThreshold
            ? 0
            : (estYearlyInterest * fdTdsRate) / 100,
      belowTdsThreshold,
    })
  }

  const [y, m] = asOf.split('-').map(Number)
  const fyStartYear = m >= 4 ? y : y - 1
  const fyEndDate = `${fyStartYear + 1}-03-31`
  const instalments = [
    `${fyStartYear}-06-15`,
    `${fyStartYear}-09-15`,
    `${fyStartYear}-12-15`,
    `${fyStartYear + 1}-03-15`,
    `${fyStartYear + 1}-06-15`,
  ]
  const nextAdvanceTaxDate = instalments.find((d) => d >= asOf) ?? instalments[instalments.length - 1]

  return {
    fyLabel: `FY ${fyStartYear}-${String(fyStartYear + 1).slice(2)}`,
    exemptionLimit: LTCG_EXEMPTION,
    exemptionUsed: harvest.exemptionUsed,
    exemptionRemaining: harvest.exemptionRemaining,
    realisedStcg: realised.stcg,
    realisedLtcg: realised.ltcg,
    unrealisedStcg,
    unrealisedLtcg,
    noHistoryCount,
    harvest,
    losses,
    totalStLoss,
    totalLtLoss,
    estLossBookingSaving,
    fdTds,
    fdTdsRate,
    totalEstFdTds: fdTds.reduce((s, r) => s + (r.estTds ?? 0), 0),
    nextAdvanceTaxDate,
    fyEndDate,
    daysToFyEnd: Math.max(0, daysBetween(asOf, fyEndDate)),
  }
}

// ---------------------------------------------------------------------------
// 3. Nominee + KYC check
// ---------------------------------------------------------------------------

export interface NomineeRow {
  holdingId: string
  name: string
  typeLabel: string
  context: string | null
  currentValue: number
  nominee: string | null
}

export interface NomineeCheck {
  missing: NomineeRow[]
  mfFolioTotal: number
  mfFolioDone: number
  otherTotal: number
  otherDone: number
}

export function nomineeCheck(input: MoneySaverInput): NomineeCheck {
  const { holdings, goals, allocations } = input
  const buckets = input.buckets ?? []
  const nominees = input.nominees ?? {}
  const missing: NomineeRow[] = []
  const mfFolios = new Map<string, boolean>() // folio key -> has nominee
  let otherTotal = 0
  let otherDone = 0

  for (const h of holdings) {
    if (h.hidden) continue
    if (!h.valuePending && Math.round(h.currentValue) <= 0) continue
    const key = normalizeFolioKey(h.folio ?? undefined)
    // Same resolution as the holding detail screen (fault 41).
    const nominee = nomineeForHolding(h, nominees)
    if (isMf(h)) {
      const folioKey = key || h.id
      mfFolios.set(folioKey, (mfFolios.get(folioKey) ?? false) || nominee != null)
    } else {
      otherTotal += 1
      if (nominee) otherDone += 1
    }
    if (!nominee) {
      missing.push({
        holdingId: h.id,
        name: h.nickname?.trim() || h.name,
        typeLabel: ASSET_TYPE_LABELS[h.assetType ?? 'mf'],
        context: holdingContextLabel(h, goals, allocations, buckets),
        currentValue: knownValue(h),
        nominee: null,
      })
    }
  }
  missing.sort((a, b) => b.currentValue - a.currentValue)
  const mfFolioDone = [...mfFolios.values()].filter(Boolean).length
  return {
    missing,
    mfFolioTotal: mfFolios.size,
    mfFolioDone,
    otherTotal,
    otherDone,
  }
}

// ---------------------------------------------------------------------------
// 4. Fund health check
// ---------------------------------------------------------------------------

export type FundVerdict = 'keep' | 'watch' | 'too-early' | 'no-history'

export interface FundHealthRow {
  holdingId: string
  name: string
  context: string | null
  currentValue: number
  /** Nominal XIRR (decimal) — the primary figure shown. */
  nominalXirr: number | null
  /** Inflation-adjusted XIRR (decimal), shown secondary after nominal. */
  realXirr: number | null
  yearsHeld: number | null
  verdict: FundVerdict
  /** Exit load + tax to switch the whole holding, before LTCG exemption. */
  switchCost: number | null
  exitLoad: number | null
  switchTax: number | null
}

export function fundHealth(input: MoneySaverInput, asOf: string): FundHealthRow[] {
  const { holdings, goals, allocations } = input
  const buckets = input.buckets ?? []
  const rows: FundHealthRow[] = []

  for (const h of holdings) {
    if (!isMf(h) || h.hidden || h.valuePending || Math.round(h.currentValue) <= 0) continue
    const txns = h.transactions ?? []
    const firstDate =
      txns.length > 0
        ? [...txns].sort((a, b) => a.date.localeCompare(b.date))[0].date
        : h.purchaseDate ?? null
    const yearsHeld = firstDate ? Math.max(0, daysBetween(firstDate, asOf) / 365.25) : null
    const rx = txns.length > 0 ? realXirr(txns, h.currentValue, asOf, input.inflationPct ?? 6) : null
    const nx = txns.length > 0 ? nominalXirr(txns, h.currentValue, asOf) : null

    let verdict: FundVerdict
    if (rx == null || yearsHeld == null) verdict = 'no-history'
    else if (yearsHeld < 1) verdict = 'too-early'
    else if (rx < 0) verdict = 'watch'
    else verdict = 'keep'

    let switchCost: number | null = null
    let exitLoad: number | null = null
    let switchTax: number | null = null
    if (h.units != null && h.units > 0 && txns.length > 0) {
      const preview = redeemPreview(h, h.units, { asOf, exemptionRemaining: 0 })
      if (preview) {
        exitLoad = preview.exitLoad
        switchTax = preview.totalTax
        switchCost = preview.exitLoad + preview.totalTax
      }
    }

    rows.push({
      holdingId: h.id,
      name: h.name,
      context: holdingContextLabel(h, goals, allocations, buckets),
      currentValue: knownValue(h),
      nominalXirr: nx,
      realXirr: rx,
      yearsHeld,
      verdict,
      switchCost,
      exitLoad,
      switchTax,
    })
  }
  const rank: Record<FundVerdict, number> = { watch: 0, 'too-early': 1, 'no-history': 2, keep: 3 }
  rows.sort((a, b) => rank[a.verdict] - rank[b.verdict] || b.currentValue - a.currentValue)
  return rows
}

// ---------------------------------------------------------------------------
// 5. Overlap detector (duplicate folios of the same scheme)
// ---------------------------------------------------------------------------

export interface OverlapGroup {
  schemeName: string
  count: number
  totalCurrent: number
  totalInvested: number
  rows: { holdingId: string; context: string | null; currentValue: number; invested: number }[]
}

export function overlapGroups(input: MoneySaverInput): OverlapGroup[] {
  const { holdings, goals, allocations } = input
  const buckets = input.buckets ?? []
  const groups = new Map<string, Holding[]>()
  for (const h of holdings) {
    if (!isMf(h) || h.hidden) continue
    if (!h.valuePending && Math.round(h.currentValue) <= 0) continue
    const key =
      h.schemeCode != null
        ? `code:${h.schemeCode}`
        : `name:${h.name.trim().toLowerCase().replace(/\s+/g, ' ')}`
    const arr = groups.get(key) ?? []
    arr.push(h)
    groups.set(key, arr)
  }
  const out: OverlapGroup[] = []
  for (const arr of groups.values()) {
    if (arr.length < 2) continue
    out.push({
      schemeName: arr[0].name,
      count: arr.length,
      totalCurrent: arr.reduce((s, h) => s + knownValue(h), 0),
      totalInvested: arr.reduce((s, h) => s + h.invested, 0),
      rows: arr
        .map((h) => ({
          holdingId: h.id,
          context: holdingContextLabel(h, goals, allocations, buckets),
          currentValue: knownValue(h),
          invested: h.invested,
        }))
        .sort((a, b) => b.currentValue - a.currentValue),
    })
  }
  out.sort((a, b) => b.totalCurrent - a.totalCurrent)
  return out
}

// ---------------------------------------------------------------------------
// 6. Maturity alerts
// ---------------------------------------------------------------------------

export interface MaturityRow {
  holdingId: string
  name: string
  typeLabel: string
  maturityDate: string
  daysLeft: number
  /** Maturity amount where computable (FD/RD), else current value. */
  amount: number
  amountIsEstimate: boolean
  interest: number | null
  /** RD monthly instalment when recorded; null = unknown, maturity not
   *  estimated (total invested is never used as the instalment). */
  monthlyInstalment: number | null
  instalmentUnknown: boolean
}

export interface MaturityAlerts {
  rows: MaturityRow[]
  /** FD/RD/PPF entries with no maturity date or opened date recorded. */
  missingDateCount: number
}

/** PPF matures 15 years from the end of the FY of opening, +5y per extension.
 *  Same rule as InterestRatesTab.ppfMaturityFromOpened. */
export function ppfMaturityDate(opened: string, extensions = 0): string {
  const parts = opened.split('-').map(Number)
  if (parts.length !== 3 || parts.some(Number.isNaN)) return ''
  const [y, m] = parts
  const fyEndYear = m >= 4 ? y + 1 : y
  const base = `${fyEndYear + 15}-03-31`
  return extensions > 0 ? addMonthsIso(base, extensions * 5 * 12) : base
}

export function maturityAlerts(holdings: Holding[], asOf: string): MaturityAlerts {
  const rows: MaturityRow[] = []
  let missingDateCount = 0
  for (const h of holdings) {
    const t = h.assetType ?? 'mf'
    if (h.hidden || (t !== 'fd' && t !== 'rd' && t !== 'ppf' && t !== 'epf' && t !== 'nps' && t !== 'bond')) {
      continue
    }
    if (!h.valuePending && Math.round(h.currentValue) <= 0) continue
    let date = h.maturityDate ?? ''
    if (!date && t === 'ppf' && h.purchaseDate) date = ppfMaturityDate(h.purchaseDate, h.ppfExtensions ?? 0)
    if (!date && (t === 'fd' || t === 'rd')) {
      const start = h.purchaseDate || h.snapshotDate
      if (start && (h.tenureMonths ?? 0) > 0) date = addMonthsIso(start, h.tenureMonths ?? 0)
    }
    if (!date) {
      if (t === 'fd' || t === 'rd' || t === 'ppf') missingDateCount += 1
      continue
    }

    let amount = knownValue(h)
    let amountIsEstimate = false
    let interest: number | null = null
    const tenure = h.tenureMonths ?? 0
    const rate = h.interestRatePct ?? 0
    const monthlyInstalment =
      t === 'rd' && h.monthlyContribution != null && h.monthlyContribution > 0
        ? h.monthlyContribution
        : null
    const instalmentUnknown = t === 'rd' && monthlyInstalment == null
    if (t === 'fd' && tenure > 0) {
      const principal = h.invested || h.currentValue
      const gross = fdMaturityValue(principal, rate, tenure / 12, h.compoundingPerYear ?? 4)
      interest = Math.max(0, gross - principal)
      amount = h.fdPayout === 'payout' ? principal : gross
      amountIsEstimate = true
    } else if (t === 'rd' && tenure > 0 && monthlyInstalment != null) {
      const gross = rdMaturityValue(monthlyInstalment, rate, tenure, h.compoundingPerYear ?? 4)
      interest = Math.max(0, gross - monthlyInstalment * tenure)
      amount = gross
      amountIsEstimate = true
    }
    // RD with no recorded instalment: amount stays at current value and
    // interest stays null — total invested (e.g. ₹60,000) is never treated
    // as a monthly instalment (which fabricated a ~₹7.4L maturity).

    rows.push({
      holdingId: h.id,
      name: h.nickname?.trim() || h.name,
      typeLabel: ASSET_TYPE_LABELS[t],
      maturityDate: date,
      daysLeft: daysBetween(asOf, date),
      amount,
      amountIsEstimate,
      interest,
      monthlyInstalment,
      instalmentUnknown,
    })
  }
  rows.sort((a, b) => a.maturityDate.localeCompare(b.maturityDate))
  return { rows, missingDateCount }
}

// ---------------------------------------------------------------------------
// 7. Emergency + insurance gap
// ---------------------------------------------------------------------------

export interface EmergencyGap {
  goalName: string | null
  current: number
  target: number | null
  progressPct: number | null
  monthlyExpense: number | null
  /** Months of expenses covered — null until monthly expenses are set. */
  monthsCover: number | null
  targetMonths: number
  /** ₹ still needed for targetMonths of cover — null without expenses. */
  gapToTargetMonths: number | null
}

export function emergencyGap(input: MoneySaverInput): EmergencyGap {
  const stats = computeGoalStats(input.goals, input.holdings, input.allocations)
  // Fault 31: emergency cover only from an emergency goal — never fall back
  // to a safe-by-name goal (a Gold Reserve is not an emergency fund).
  const emergency = pickEmergencyStat(stats)
  const current = emergency?.current ?? 0
  const monthlyExpense =
    input.monthlyExpense != null && input.monthlyExpense > 0 ? input.monthlyExpense : null
  const targetMonths = 6
  return {
    goalName: emergency?.goal.name ?? null,
    current,
    target: emergency?.goal.targetAmount ?? null,
    progressPct: emergency?.progressPct ?? null,
    monthlyExpense,
    monthsCover: monthlyExpense ? current / monthlyExpense : null,
    targetMonths,
    gapToTargetMonths: monthlyExpense ? Math.max(0, targetMonths * monthlyExpense - current) : null,
  }
}

/** Term-cover multiple of annual take-home. Rule-of-thumb context only —
 *  the app stores no insurance data, cover is user-entered in the UI. */
export function insuranceMultiple(cover: number | null, monthlyTakeHome: number | null): number | null {
  if (cover == null || cover <= 0 || monthlyTakeHome == null || monthlyTakeHome <= 0) return null
  return cover / (monthlyTakeHome * 12)
}

// ---------------------------------------------------------------------------
// 8. Goal rescue
// ---------------------------------------------------------------------------

export interface GoalRescueRow {
  goalId: string
  name: string
  progressPct: number
  monthsLeft: number
  current: number
  target: number
  gap: number
  currentSip: number
  /** Total SIP/month needed by target date at 10% p.a. (Goals-screen basis). */
  sipNeededTotal: number
  /** Extra SIP/month on top of the current SIP. */
  extraSip: number
  /** Months to finish at the current SIP (11% basis, on-track check basis). */
  monthsToFinishAtCurrentSip: number | null
  /** Extra months beyond the target date at the current SIP. */
  extendMonths: number | null
}

export function goalRescue(input: MoneySaverInput): GoalRescueRow[] {
  const stats = computeGoalStats(input.goals, input.holdings, input.allocations)
  const rows: GoalRescueRow[] = []
  for (const s of stats) {
    if (s.gap <= 0 || goalOnTrack(s)) continue
    // Effective SIP (detected running SIPs count — fault 11), so a goal with
    // real SIPs is never told to "Start SIP" from zero.
    const currentSip = s.effectiveSip
    const monthsToFinish =
      currentSip > 0 ? monthsToReach(s.current, s.goal.targetAmount, currentSip, 0.11) : null
    rows.push({
      goalId: s.goal.id,
      name: s.goal.name,
      progressPct: s.progressPct,
      monthsLeft: s.monthsLeft,
      current: s.current,
      target: s.goal.targetAmount,
      gap: s.gap,
      currentSip,
      sipNeededTotal: s.sipNeededAssumed ?? s.sipAt10,
      extraSip: Math.max(0, (s.sipNeededAssumed ?? s.sipAt10) - currentSip),
      monthsToFinishAtCurrentSip:
        monthsToFinish != null && Number.isFinite(monthsToFinish) ? monthsToFinish : null,
      extendMonths:
        monthsToFinish != null && Number.isFinite(monthsToFinish)
          ? Math.max(0, monthsToFinish - s.monthsLeft)
          : null,
    })
  }
  rows.sort((a, b) => a.monthsLeft - b.monthsLeft)
  return rows
}

// ---------------------------------------------------------------------------
// Whole screen
// ---------------------------------------------------------------------------

export interface MoneySaverResult {
  asOf: string
  /** Recurring saving: Regular-plan leak estimate, per year. */
  heroRecurringPerYear: number
  /** One-off saving this FY: harvest tax saved + netted loss-booking
   *  saving. Kept separate from the recurring leak (fault 20) — adding a
   *  one-off to a per-year figure overstates every future year. */
  heroOneOffSaving: number
  /** @deprecated Alias of heroRecurringPerYear (the only true /yr figure). */
  heroEstSavingPerYear: number
  regularLeak: RegularLeak
  tax: TaxCalendar
  nominee: NomineeCheck
  fundHealth: FundHealthRow[]
  overlap: OverlapGroup[]
  maturity: MaturityAlerts
  emergency: EmergencyGap
  rescue: GoalRescueRow[]
}

export function computeMoneySaver(input: MoneySaverInput): MoneySaverResult {
  const asOf = input.asOf ?? localDateString()
  const regularLeak = regularDirectLeak(input.holdings, input.goals, input.allocations, input.buckets ?? [])
  const tax = taxCalendar(input, asOf)
  const heroOneOffSaving = tax.harvest.planTaxSaved + tax.estLossBookingSaving
  return {
    asOf,
    heroRecurringPerYear: regularLeak.totalEstLeakPerYear,
    heroOneOffSaving,
    heroEstSavingPerYear: regularLeak.totalEstLeakPerYear,
    regularLeak,
    tax,
    nominee: nomineeCheck(input),
    fundHealth: fundHealth(input, asOf),
    overlap: overlapGroups(input),
    maturity: maturityAlerts(input.holdings, asOf),
    emergency: emergencyGap(input),
    rescue: goalRescue(input),
  }
}
