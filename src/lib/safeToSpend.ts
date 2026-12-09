export interface SafeToSpendInput {
  takeHome: number | null
  monthlyInvesting: number
  fixedOutflows: number | null
}

export interface SafeToSpendResult {
  isConfigured: boolean
  safe: number
  over: number
  isOverCommitted: boolean
}

export function computeSafeToSpend({
  takeHome,
  monthlyInvesting,
  fixedOutflows,
}: SafeToSpendInput): SafeToSpendResult {
  if (
    takeHome == null ||
    fixedOutflows == null ||
    !Number.isFinite(takeHome) ||
    !Number.isFinite(fixedOutflows) ||
    takeHome <= 0
  ) {
    return { isConfigured: false, safe: 0, over: 0, isOverCommitted: false }
  }
  const raw = takeHome - Math.max(0, monthlyInvesting) - Math.max(0, fixedOutflows)
  if (raw < 0) {
    return {
      isConfigured: true,
      safe: 0,
      over: Math.abs(Math.round(raw)),
      isOverCommitted: true,
    }
  }
  return {
    isConfigured: true,
    safe: Math.round(raw),
    over: 0,
    isOverCommitted: false,
  }
}
