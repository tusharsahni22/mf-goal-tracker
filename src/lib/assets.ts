import type { AssetType, Holding } from './types'

export const ASSET_TYPE_LABELS: Record<AssetType, string> = {
  mf: 'Mutual Fund',
  bank: 'Bank Account',
  gold: 'Gold (Physical / Digital)',
  silver: 'Silver',
  epf: 'EPF',
  ppf: 'PPF',
  nps: 'NPS',
  fd: 'Fixed Deposit (FD)',
  rd: 'Recurring Deposit (RD)',
  stock: 'Stocks',
  bond: 'Bonds / SGB',
}

export const GOLD_PURITIES = [
  { value: '24K', label: '24K (99.9% Pure)', factor: 1 },
  { value: '22K', label: '22K (91.6%)', factor: 22 / 24 },
  { value: '18K', label: '18K (75.0%)', factor: 18 / 24 },
  { value: '14K', label: '14K (58.3%)', factor: 14 / 24 },
] as const

export const SILVER_PURITIES = [
  { value: '999', label: '999 (99.9% Fine)', factor: 0.999 },
  { value: '925', label: '925 (Sterling 92.5%)', factor: 0.925 },
  { value: '900', label: '900 (90.0%)', factor: 0.9 },
] as const

export function metalPurityFactor(assetType: 'gold' | 'silver', purity?: string | null): number {
  if (assetType === 'gold') {
    return GOLD_PURITIES.find((p) => p.value === purity)?.factor ?? 1
  }
  return SILVER_PURITIES.find((p) => p.value === purity)?.factor ?? 0.999
}

export function metalCurrentValue(
  grams: number,
  spotPerGram24kOr999: number,
  assetType: 'gold' | 'silver',
  purity?: string | null,
): number {
  if (grams <= 0 || spotPerGram24kOr999 <= 0) return 0
  return Math.round(grams * spotPerGram24kOr999 * metalPurityFactor(assetType, purity))
}

export const STATUTORY_RATES = {
  epf: { ratePct: 8.25, verifiedAsOf: '2026-11-30', source: 'EPFO FY 2024-25 notified rate (configurable)' },
  ppf: { ratePct: 7.1, verifiedAsOf: '2026-11-30', source: 'Ministry of Finance Q3/Q4 small savings rate (configurable)' },
} as const

/**
 * FD maturity value: P * (1 + r/n)^(n * years)
 * V4 check: ₹1,00,000 @ 7% p.a. compounded quarterly (n=4) for 1 year → ₹1,07,185.90.
 */
export function fdMaturityValue(
  principal: number,
  annualRatePct: number,
  years: number,
  compoundingPerYear = 4,
): number {
  if (principal <= 0 || years <= 0) return Math.max(0, principal)
  const r = Math.max(0, annualRatePct) / 100
  const n = Math.max(1, compoundingPerYear)
  return principal * Math.pow(1 + r / n, n * years)
}

/**
 * RD maturity value using standard quarterly-compounded recurring deposit formula:
 * Each monthly instalment i (1..months) compounds for (months - i + 1) months at quarterly rate.
 */
export function rdMaturityValue(
  monthlyInstalment: number,
  annualRatePct: number,
  months: number,
  compoundingPerYear = 4,
): number {
  if (monthlyInstalment <= 0 || months <= 0) return 0
  const r = Math.max(0, annualRatePct) / 100
  const n = Math.max(1, compoundingPerYear)
  let total = 0
  for (let m = 0; m < months; m++) {
    const remYears = (months - m) / 12
    total += monthlyInstalment * Math.pow(1 + r / n, n * remYears)
  }
  return total
}

/**
 * PPF annual interest:
 * Interest accrues monthly on the minimum balance between the 5th and last day of each month,
 * and is credited once at the end of the financial year.
 * V6 check: ₹1,50,000 held all 12 months @ 7.1% → ₹10,650 interest.
 */
export function ppfAnnualInterest(
  monthlyMinBalances: number[],
  annualRatePct: number = STATUTORY_RATES.ppf.ratePct,
): number {
  const r = Math.max(0, annualRatePct) / 100
  let interest = 0
  for (let i = 0; i < Math.min(12, monthlyMinBalances.length); i++) {
    const bal = Math.max(0, monthlyMinBalances[i] || 0)
    interest += (bal * r) / 12
  }
  return interest
}

/** Convenience: project PPF balance over `years` given starting balance and yearly contribution (deposited before 5th April). */
export function projectPpfBalance(
  openingBalance: number,
  yearlyContribution: number,
  annualRatePct: number,
  years: number,
): number {
  let bal = Math.max(0, openingBalance)
  for (let y = 0; y < years; y++) {
    const effective = bal + Math.max(0, yearlyContribution)
    const interest = ppfAnnualInterest(Array(12).fill(effective), annualRatePct)
    bal = effective + interest
  }
  return bal
}

export function nonMfAssetCurrentValue(h: Holding): number {
  const t = h.assetType ?? 'mf'
  if (t === 'stock' && h.units != null && h.stockPrice != null) {
    return Math.max(0, h.units * h.stockPrice)
  }
  if ((t === 'gold' || t === 'silver') && h.metalGrams != null && h.metalPricePerGram != null) {
    return metalCurrentValue(h.metalGrams, h.metalPricePerGram, t, h.metalPurity)
  }
  return Math.max(0, h.currentValue)
}

/**
 * FD/RD terms must be entered by the user (fault 60): the forms used to
 * prefill invented rates/tenures (7.1%/6.5%, 1 year/12 months) as real
 * values, so an untouched save recorded terms nobody entered. Returns a
 * plain-words error, or null when both terms were actually entered.
 */
export function fdRdTermsError(
  kind: 'fd' | 'rd',
  rateText: string,
  tenureMonths: number,
): string | null {
  const name = kind === 'fd' ? 'FD' : 'RD'
  const rate = Number(rateText)
  if (rateText.trim() === '' || !Number.isFinite(rate) || rate <= 0) {
    return `Enter the ${name} interest rate from your deposit receipt — it is not prefilled, so nothing invented gets saved.`
  }
  if (!Number.isFinite(tenureMonths) || tenureMonths <= 0) {
    return `Enter the ${name} tenure from your deposit receipt — it is not prefilled, so nothing invented gets saved.`
  }
  return null
}
