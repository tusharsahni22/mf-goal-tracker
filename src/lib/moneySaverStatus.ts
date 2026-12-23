import type { MoneySaverResult } from './moneySaver'

export type MoneySaverStatus = 'act-now' | 'check-soon' | 'all-good'

export type MoneySaverSectionId =
  | 'plan'
  | 'tax'
  | 'nominee'
  | 'fund-health'
  | 'duplicates'
  | 'maturity'
  | 'safety'
  | 'behind-goals'

export type MoneySaverStatuses = Record<MoneySaverSectionId, MoneySaverStatus>

/**
 * Presentation-only status thresholds for the simple Money saver summary.
 * These read figures already computed by moneySaver.ts; they do not change
 * any saving, tax, goal or portfolio calculation.
 */
export const MONEY_SAVER_STATUS_THRESHOLDS = {
  /** Estimated yearly Regular-plan leak at/above this is "Act now". */
  planActNowLeakPerYear: 5_000,
  /** Tax opportunity at/above this is material when the FY deadline is near. */
  taxMaterialSaving: 1_000,
  taxActNowDaysToDeadline: 90,
  taxUrgentDaysToDeadline: 30,
  maturityActNowDays: 30,
  maturityCheckSoonDays: 90,
  safetyActNowMonthsCover: 3,
  safetyTargetMonthsCover: 6,
  /** Lower end of the labelled 10–15× annual-income rule of thumb. */
  termCoverCheckSoonMultiple: 10,
} as const

export function moneySaverStatuses(
  result: MoneySaverResult,
  termCover: number | null,
  termCoverMultiple: number | null,
  /** Protection assessment status (policies) — safety takes the worse of
   *  emergency cover and protection. Absent = legacy term-cover behaviour. */
  protectionStatus?: MoneySaverStatus,
): MoneySaverStatuses {
  const t = MONEY_SAVER_STATUS_THRESHOLDS

  const plan: MoneySaverStatus =
    result.regularLeak.rows.length === 0
      ? 'all-good'
      : result.regularLeak.totalEstLeakPerYear >= t.planActNowLeakPerYear
        ? 'act-now'
        : 'check-soon'

  const harvestSaving = result.tax.harvest.hasWorthwhileHarvest
    ? result.tax.harvest.planTaxSaved
    : 0
  const taxOpportunity = harvestSaving + result.tax.estLossBookingSaving
  const tax: MoneySaverStatus =
    taxOpportunity > 0 &&
    (result.tax.daysToFyEnd <= t.taxUrgentDaysToDeadline ||
      (taxOpportunity >= t.taxMaterialSaving &&
        result.tax.daysToFyEnd <= t.taxActNowDaysToDeadline))
      ? 'act-now'
      : taxOpportunity > 0 ||
          result.tax.losses.length > 0 ||
          result.tax.totalEstFdTds > 0 ||
          (result.tax.exemptionRemaining > 0 && result.tax.unrealisedLtcg > 0)
        ? 'check-soon'
        : 'all-good'

  const nominee: MoneySaverStatus = result.nominee.missing.length > 0 ? 'act-now' : 'all-good'

  const fundHealth: MoneySaverStatus = result.fundHealth.some(
    (row) => row.verdict === 'watch' || row.verdict === 'too-early' || row.verdict === 'no-history',
  )
    ? 'check-soon'
    : 'all-good'

  const duplicates: MoneySaverStatus = result.overlap.length > 0 ? 'check-soon' : 'all-good'

  const maturity: MoneySaverStatus = result.maturity.rows.some(
    (row) => row.daysLeft <= t.maturityActNowDays,
  )
    ? 'act-now'
    : result.maturity.missingDateCount > 0 ||
        result.maturity.rows.some((row) => row.daysLeft <= t.maturityCheckSoonDays)
      ? 'check-soon'
      : 'all-good'

  const monthsCover = result.emergency.monthsCover
  const legacySafety: MoneySaverStatus =
    termCover == null || (monthsCover != null && monthsCover < t.safetyActNowMonthsCover)
      ? 'act-now'
      : monthsCover == null ||
          monthsCover < t.safetyTargetMonthsCover ||
          (termCoverMultiple != null && termCoverMultiple < t.termCoverCheckSoonMultiple)
        ? 'check-soon'
        : 'all-good'
  const emergencySafety: MoneySaverStatus =
    monthsCover != null && monthsCover < t.safetyActNowMonthsCover
      ? 'act-now'
      : monthsCover == null || monthsCover < t.safetyTargetMonthsCover
        ? 'check-soon'
        : 'all-good'
  const rank: Record<MoneySaverStatus, number> = { 'act-now': 2, 'check-soon': 1, 'all-good': 0 }
  const safety: MoneySaverStatus =
    protectionStatus == null
      ? legacySafety
      : rank[protectionStatus] >= rank[emergencySafety]
        ? protectionStatus
        : emergencySafety

  const behindGoals: MoneySaverStatus = result.rescue.length > 0 ? 'act-now' : 'all-good'

  return {
    plan,
    tax,
    nominee,
    'fund-health': fundHealth,
    duplicates,
    maturity,
    safety,
    'behind-goals': behindGoals,
  }
}

export type MoneySaverHeroMode = 'recurring-and-one-off' | 'recurring' | 'one-off' | 'none'

/**
 * Hero headline choice (display only — amounts unchanged). A ₹0/yr
 * headline reads broken when a one-off saving exists, so the one-off
 * leads then; both zero gets positive "no savings" framing.
 */
export function moneySaverHeroMode(recurringPerYear: number, oneOffSaving: number): MoneySaverHeroMode {
  if (recurringPerYear > 0 && oneOffSaving > 0) return 'recurring-and-one-off'
  if (recurringPerYear > 0) return 'recurring'
  if (oneOffSaving > 0) return 'one-off'
  return 'none'
}
