export function computeEmi(principal: number, annualRatePct: number, tenureMonths: number): number {
  if (principal <= 0 || tenureMonths <= 0) return 0
  const r = annualRatePct / 1200
  if (r <= 0) return principal / tenureMonths
  const pow = Math.pow(1 + r, tenureMonths)
  return (principal * r * pow) / (pow - 1)
}

export interface AmortisationRow {
  month: number
  emiPaid: number
  principalPaid: number
  interestPaid: number
  remainingBalance: number
}

export interface AmortisationSchedule {
  emi: number
  rows: AmortisationRow[]
  totalPrincipal: number
  totalInterest: number
  effectiveMonths: number
}

export function buildAmortisationSchedule({
  principal,
  annualRatePct,
  tenureMonths,
  prepayment = 0,
  prepaymentMode = 'reduce-tenure',
  prepayAtMonth = 1,
}: {
  principal: number
  annualRatePct: number
  tenureMonths: number
  prepayment?: number
  prepaymentMode?: 'reduce-tenure' | 'reduce-emi'
  prepayAtMonth?: number
}): AmortisationSchedule {
  const r = annualRatePct / 1200
  let emi = computeEmi(principal, annualRatePct, tenureMonths)
  let balance = Math.max(0, principal)
  const rows: AmortisationRow[] = []
  let totalPrincipal = 0
  let totalInterest = 0
  let prepaidDone = false

  for (let m = 1; m <= tenureMonths && balance > 1e-6; m++) {
    if (!prepaidDone && prepayment > 0 && m === prepayAtMonth) {
      const prepay = Math.min(balance, prepayment)
      balance -= prepay
      totalPrincipal += prepay
      prepaidDone = true
      if (balance <= 1e-6) {
        rows.push({
          month: m,
          emiPaid: prepay,
          principalPaid: prepay,
          interestPaid: 0,
          remainingBalance: 0,
        })
        break
      }
      if (prepaymentMode === 'reduce-emi') {
        const remMonths = Math.max(1, tenureMonths - m + 1)
        emi = computeEmi(balance, annualRatePct, remMonths)
      }
    }

    const interest = balance * r
    let principalPart = emi - interest
    if (principalPart > balance || m === tenureMonths) {
      principalPart = balance
    }
    const emiPaid = principalPart + interest
    balance = Math.max(0, balance - principalPart)
    totalPrincipal += principalPart
    totalInterest += interest

    rows.push({
      month: m,
      emiPaid,
      principalPaid: principalPart,
      interestPaid: interest,
      remainingBalance: balance,
    })
  }

  return {
    emi,
    rows,
    totalPrincipal,
    totalInterest,
    effectiveMonths: rows.length,
  }
}

export function budgetWithCarryover(monthlyBudget: number, previousMonthSpent: number): {
  baseBudget: number
  carryover: number
  totalAvailable: number
} {
  const baseBudget = Math.max(0, monthlyBudget)
  const carryover = Math.max(0, baseBudget - Math.max(0, previousMonthSpent))
  return {
    baseBudget,
    carryover,
    totalAvailable: baseBudget + carryover,
  }
}
