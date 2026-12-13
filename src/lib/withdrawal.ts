export type BucketStrategy = 'three-bucket' | 'five-bucket'

export interface WithdrawalConfig {
  strategy: BucketStrategy
  initialCorpus: number
  /** Locked retirement assets (EPF/NPS) unlocked at `unlockAge`. */
  lockedEpfNpsCorpus?: number
  unlockAge?: number
  retirementAge: number
  planToAge: number
  annualLivingExpense: number
  annualHealthcareExpense: number
  livingInflationPct: number
  healthcareInflationPct: number
  /** Annual return assumptions (%) per bucket. */
  growthReturnPct: number
  incomeReturnPct: number
  safetyReturnPct: number
  /** Effective annual tax drag (%) on withdrawals/gains per bucket. */
  growthTaxDragPct: number
  incomeTaxDragPct: number
  safetyTaxDragPct: number
  /** Years of expenses to hold in Safety bucket (3-bucket) before refilling from Income/Growth. */
  safetyTargetYears?: number
}

export interface WithdrawalYearRow {
  year: number
  age: number
  withdrawal: number
  /**
   * Tax drag embedded in this year's returns, in ₹: exactly
   * Σ bucket balance (after withdrawal) × gross return × tax-drag %,
   * i.e. gross gain minus the net gain the simulation actually credits
   * (net return = gross × (1 − drag)). It is NOT an extra charge on top
   * of the returns — the drag is already netted into bucket growth, and
   * this column only makes that embedded amount visible. Negative only
   * if a gross return assumption is negative (drag then cushions the
   * loss in this model).
   */
  taxPaid: number
  buckets: number[]
  totalCorpus: number
}

export interface WithdrawalPlanResult {
  rows: WithdrawalYearRow[]
  depletedAge: number | null
  survivedAllYears: boolean
  /** Basis label for `taxPaid`, for display next to the column. */
  taxBasis: string
}

export const WITHDRAWAL_TAX_BASIS =
  'Tax shown is the drag already netted into each bucket’s return (balance × gross return × drag %) — not an extra charge.'

export function simulateWithdrawalPlan(cfg: WithdrawalConfig): WithdrawalPlanResult {
  const totalYears = Math.max(1, cfg.planToAge - cfg.retirementAge)
  const safetyYears = cfg.safetyTargetYears ?? 3

  // Initialize buckets
  let buckets: number[]
  if (cfg.strategy === 'five-bucket') {
    // 5 time-segmented buckets: 0-3y (20%), 3-6y (20%), 6-10y (20%), 10-15y (20%), 15y+ (20%)
    const part = cfg.initialCorpus / 5
    buckets = [part, part, part, part, part]
  } else {
    // 3-bucket: Safety (up to safetyYears of expenses), Income (30% of remainder), Growth (70% of remainder)
    const initialExpense = cfg.annualLivingExpense + cfg.annualHealthcareExpense
    const safety = Math.min(cfg.initialCorpus, initialExpense * safetyYears)
    const rem = Math.max(0, cfg.initialCorpus - safety)
    const income = rem * 0.3
    const growth = rem - income
    buckets = [safety, income, growth]
  }

  let locked = Math.max(0, cfg.lockedEpfNpsCorpus ?? 0)
  const unlockAge = cfg.unlockAge ?? 60

  let living = cfg.annualLivingExpense
  let health = cfg.annualHealthcareExpense
  let depletedAge: number | null = null
  const rows: WithdrawalYearRow[] = []

  const gSafety = cfg.safetyReturnPct / 100
  const gIncome = cfg.incomeReturnPct / 100
  const gGrowth = cfg.growthReturnPct / 100
  const rSafety = gSafety * (1 - cfg.safetyTaxDragPct / 100)
  const rIncome = gIncome * (1 - cfg.incomeTaxDragPct / 100)
  const rGrowth = gGrowth * (1 - cfg.growthTaxDragPct / 100)
  const bucketReturns =
    cfg.strategy === 'five-bucket'
      ? [rSafety, (rSafety + rIncome) / 2, rIncome, (rIncome + rGrowth) / 2, rGrowth]
      : [rSafety, rIncome, rGrowth]
  // Gross (pre-drag) return per bucket, blended the same way. The tax
  // embedded in a bucket-year is balance × (gross − net), which for the
  // 3-bucket strategy is exactly balance × gross return × drag %.
  const bucketGrossReturns =
    cfg.strategy === 'five-bucket'
      ? [gSafety, (gSafety + gIncome) / 2, gIncome, (gIncome + gGrowth) / 2, gGrowth]
      : [gSafety, gIncome, gGrowth]

  for (let y = 0; y < totalYears; y++) {
    const age = cfg.retirementAge + y
    // Tax drag embedded in this year's returns (fault 25 — replaces the
    // fabricated corpus × avg-drag/300 × 0.01 formula, which understated
    // the embedded tax ~10x and double-presented it).
    let taxPaid = 0

    // Unlock EPF/NPS into Income/Safety once unlockAge is reached
    if (locked > 0 && age >= unlockAge) {
      buckets[1] += locked
      locked = 0
    } else if (locked > 0) {
      taxPaid += locked * (gIncome - rIncome)
      locked *= 1 + rIncome
    }

    const needed = living + health
    let withdrawn = 0
    let remainingNeed = needed

    // Withdraw sequentially from safest bucket upward
    for (let b = 0; b < buckets.length && remainingNeed > 0; b++) {
      const take = Math.min(buckets[b], remainingNeed)
      buckets[b] -= take
      withdrawn += take
      remainingNeed -= take
    }

    // Apply returns to remaining balances; record the drag embedded in
    // each bucket's net return (balance × gross × drag, via gross − net).
    for (let b = 0; b < buckets.length; b++) {
      taxPaid += buckets[b] * (bucketGrossReturns[b] - bucketReturns[b])
      buckets[b] = Math.max(0, buckets[b] * (1 + bucketReturns[b]))
    }

    // Refill safety bucket from higher buckets (if 3-bucket)
    if (cfg.strategy === 'three-bucket') {
      const desiredSafety = needed * safetyYears
      if (buckets[0] < desiredSafety) {
        const refillNeed = desiredSafety - buckets[0]
        const fromIncome = Math.min(buckets[1], refillNeed)
        buckets[1] -= fromIncome
        buckets[0] += fromIncome
        const stillNeed = refillNeed - fromIncome
        if (stillNeed > 0) {
          const fromGrowth = Math.min(buckets[2], stillNeed)
          buckets[2] -= fromGrowth
          buckets[0] += fromGrowth
        }
      }
    }

    const totalCorpus = buckets.reduce((s, v) => s + v, 0)
    if (remainingNeed > 1e-6 && depletedAge == null) {
      depletedAge = age
    }

    rows.push({
      year: y + 1,
      age,
      withdrawal: withdrawn,
      taxPaid,
      buckets: [...buckets],
      totalCorpus,
    })

    living *= 1 + cfg.livingInflationPct / 100
    health *= 1 + cfg.healthcareInflationPct / 100
  }

  return {
    rows,
    depletedAge,
    survivedAllYears: depletedAge == null,
    taxBasis: WITHDRAWAL_TAX_BASIS,
  }
}
