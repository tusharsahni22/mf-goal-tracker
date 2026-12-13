import { localDateString } from './format'
import { classifyHolding } from './analysis'
import {
  computeTax,
  exemptionRemainingFromRealised,
  LTCG_EXEMPTION,
  priceOf,
  realisedGainsYTD,
  redeemPreview,
  taxTypeOf,
  type FundTaxType,
} from './tax'
import type { Allocations, Bucket, Goal, Holding } from './types'
import { findEmergencyGoal, findRetirementGoal } from './goals'

export interface CashOutStep {
  holdingId: string
  name: string
  folio: string
  taxType: FundTaxType
  amount: number
  units: number
  gain: number
  stcg: number
  ltcg: number
  tax: number
  exitLoad: number
  settlesIn: string
  estimated: boolean
  bucketLabel?: string
  /** Portion of this step allocated to the Retirement goal (₹). */
  retirementAmount?: number
}

export interface CashOutPlan {
  readyToWithdraw: number
  shortfall: number
  amountRequested: number
  steps: CashOutStep[]
  totalTax: number
  totalExitLoad: number
  netKept: number
  fySaving: number
  fyNote: string
  allDebt: boolean
  needsRetirementConfirm: boolean
  retirementAmountNeeded: number
  /** Retirement-allocated money this plan actually uses (₹). */
  retirementAmountUsed: number
  /** Slab rate assumed for debt/short-term gains (before cess). */
  slabRate: number
  equityUntouched: boolean
}

function settleTimeFor(h: Holding): string {
  const t = taxTypeOf(h)
  if (t === 'debt') return 'Settles in 1 working day (usually)'
  return 'Settles in 2–3 working days (usually)'
}

function goalSlicePct(
  h: Holding,
  goalId: string,
  allocations: Allocations,
  buckets: Bucket[],
): number {
  let pct = 0
  for (const b of buckets) {
    if (b.goalId !== goalId) continue
    const m = (b.members ?? []).find((x) => x.holdingId === h.id)
    if (m && m.percent > 0) pct += m.percent
  }
  if (pct > 0) return Math.min(100, pct)
  return Math.min(100, Math.max(0, allocations[h.id]?.[goalId] ?? 0))
}

function stepFromHolding(
  h: Holding,
  redeemAmt: number,
  opts: {
    asOf: string
    slabRate: number
    exemptionRemaining: number
    bucketLabel?: string
    retirementAmount?: number
  },
): { step: CashOutStep; ltcgUsed: number } {
  const price = priceOf(h)
  const type = taxTypeOf(h)
  const units = price > 0 ? Math.min(h.units ?? redeemAmt / price, redeemAmt / price) : 0
  const hasTxns = (h.transactions ?? []).length > 0 && h.units != null && h.units > 0

  if (hasTxns && units > 0) {
    const prev = redeemPreview(h, units, {
      asOf: opts.asOf,
      slabRate: opts.slabRate,
      exemptionRemaining: opts.exemptionRemaining,
    })
    if (prev) {
      return {
        step: {
          holdingId: h.id,
          name: h.name,
          folio: h.folio ?? '',
          taxType: type,
          amount: prev.value,
          units: prev.units,
          gain: prev.totalGain,
          stcg: prev.stcgGain,
          ltcg: prev.ltcgGain,
          tax: prev.totalTax,
          exitLoad: prev.exitLoad,
          settlesIn: settleTimeFor(h),
          estimated: false,
          bucketLabel: opts.bucketLabel,
          retirementAmount: opts.retirementAmount ?? 0,
        },
        // Only equity LTCG (net of ST losses in the same redemption)
        // consumes the ₹1.25L exemption. Gold never does.
        ltcgUsed:
          type === 'equity'
            ? Math.min(
                opts.exemptionRemaining,
                Math.max(0, prev.ltcgGain - Math.max(0, -prev.stcgGain)),
              )
            : 0,
      }
    }
  }

  // Fallback for manual holdings without lot history: average-cost estimate,
  // signed (a loss stays a loss). Type-aware: debt at slab+cess, equity LTCG
  // with exemption, gold/international/hybrid LTCG 13% with NO exemption.
  const ratio = h.currentValue > 0 ? (h.currentValue - h.invested) / h.currentValue : 0
  const gain = redeemAmt * ratio
  const stcg = type === 'debt' ? gain : 0
  const ltcg = type === 'debt' ? 0 : gain
  const { totalTax: tax, exemptionUsed } = computeTax(type, stcg, ltcg, {
    slabRate: opts.slabRate,
    exemptionRemaining: opts.exemptionRemaining,
  })
  return {
    step: {
      holdingId: h.id,
      name: h.name,
      folio: h.folio ?? '',
      taxType: type,
      amount: redeemAmt,
      units,
      gain,
      stcg,
      ltcg,
      tax,
      exitLoad: 0,
      settlesIn: settleTimeFor(h),
      estimated: true,
      bucketLabel: opts.bucketLabel,
      retirementAmount: opts.retirementAmount ?? 0,
    },
    ltcgUsed: exemptionUsed,
  }
}

export function planCashOut(opts: {
  goal: Goal
  holdings: Holding[]
  allocations: Allocations
  buckets?: Bucket[]
  amountNeeded?: number
  slabRate?: number
  splitAcrossFy?: boolean
  asOf?: string
}): CashOutPlan {
  const asOf = opts.asOf ?? localDateString()
  const slabRate = opts.slabRate ?? 0.3
  const buckets = opts.buckets ?? []
  const ytd = realisedGainsYTD(opts.holdings, asOf)
  const initialExemption = exemptionRemainingFromRealised(ytd)

  const linked = opts.holdings
    .map((h) => {
      const pct = goalSlicePct(h, opts.goal.id, opts.allocations, buckets)
      const val = h.valuePending ? 0 : (h.currentValue * pct) / 100
      return { holding: h, pct, linkedValue: val }
    })
    .filter((x) => x.pct > 0 && x.linkedValue > 0)

  const readyToWithdraw = linked.reduce((s, x) => s + x.linkedValue, 0)
  const targetNeed = Math.max(0, opts.amountNeeded ?? opts.goal.targetAmount)

  // Order: debt/liquid first (cheapest tax / fastest T+1), then largest value descending
  const ordered = [...linked].sort((a, b) => {
    const ta = taxTypeOf(a.holding) === 'debt' ? 0 : 1
    const tb = taxTypeOf(b.holding) === 'debt' ? 0 : 1
    if (ta !== tb) return ta - tb
    return b.linkedValue - a.linkedValue
  })

  const buildSteps = (
    grossTarget: number,
    exemptionLimit: number,
  ): { steps: CashOutStep[]; totalTax: number; totalExitLoad: number; gross: number } => {
    let remaining = grossTarget
    let exLeft = exemptionLimit
    const steps: CashOutStep[] = []
    for (let i = 0; i < ordered.length && remaining > 1; i++) {
      const item = ordered[i]
      let take = Math.min(item.linkedValue, remaining)
      // Avoid leaving < ₹100 dust in the slice
      if (item.linkedValue - take > 0 && item.linkedValue - take < 100 && remaining >= item.linkedValue - 100) {
        take = item.linkedValue
      }
      const { step, ltcgUsed } = stepFromHolding(item.holding, take, {
        asOf,
        slabRate,
        exemptionRemaining: exLeft,
      })
      exLeft = Math.max(0, exLeft - ltcgUsed)
      steps.push(step)
      remaining = Math.max(0, remaining - take)
    }
    const totalTax = steps.reduce((s, st) => s + st.tax, 0)
    const totalExitLoad = steps.reduce((s, st) => s + st.exitLoad, 0)
    const gross = steps.reduce((s, st) => s + st.amount, 0)
    return { steps, totalTax, totalExitLoad, gross }
  }

  // Gross up: redeem enough that net after tax + exit load equals the need
  // (capped at what is linked). Iterate because tax depends on the amount.
  const grossedUp = (exemptionLimit: number) => {
    let grossTarget = Math.min(readyToWithdraw, targetNeed)
    let built = buildSteps(grossTarget, exemptionLimit)
    for (let i = 0; i < 6; i++) {
      const net = built.gross - built.totalTax - built.totalExitLoad
      if (net >= targetNeed - 1 || grossTarget >= readyToWithdraw - 1) break
      grossTarget = Math.min(readyToWithdraw, grossTarget + (targetNeed - net))
      built = buildSteps(grossTarget, exemptionLimit)
    }
    return built
  }

  const singleFy = grossedUp(initialExemption)
  const splitFy = grossedUp(initialExemption + LTCG_EXEMPTION)
  const allDebt = ordered.length > 0 && ordered.every((x) => taxTypeOf(x.holding) === 'debt')
  const fySaving = allDebt
    ? 0
    : Math.max(
        0,
        singleFy.totalTax + singleFy.totalExitLoad - (splitFy.totalTax + splitFy.totalExitLoad),
      )
  const active = opts.splitAcrossFy ? splitFy : singleFy
  const netKept = Math.max(0, active.gross - active.totalTax - active.totalExitLoad)
  const amountRequested = active.gross
  const shortfall = Math.max(0, targetNeed - netKept)

  const fyNote = allDebt
    ? 'Splitting across financial years saves ₹0 for debt funds — taxed at your slab rate either way.'
    : fySaving > 0
      ? `Splitting across 31 Mar / 1 Apr uses two ₹1.25L equity exemptions and saves about ₹${Math.round(fySaving).toLocaleString('en-IN')}.`
      : 'Splitting across financial years does not reduce tax for this amount.'

  return {
    readyToWithdraw,
    shortfall,
    amountRequested,
    steps: active.steps,
    totalTax: active.totalTax,
    totalExitLoad: active.totalExitLoad,
    netKept,
    fySaving,
    fyNote,
    allDebt,
    needsRetirementConfirm: false,
    retirementAmountNeeded: 0,
    retirementAmountUsed: 0,
    slabRate,
    equityUntouched: active.steps.every((s) => s.taxType === 'debt'),
  }
}

export function planBreakGlass(opts: {
  holdings: Holding[]
  goals: Goal[]
  allocations: Allocations
  buckets?: Bucket[]
  amountNeeded: number
  includeRetirement?: boolean
  slabRate?: number
  asOf?: string
}): CashOutPlan {
  const asOf = opts.asOf ?? localDateString()
  const slabRate = opts.slabRate ?? 0.3
  const buckets = opts.buckets ?? []
  const ytd = realisedGainsYTD(opts.holdings, asOf)
  const initialExemption = exemptionRemainingFromRealised(ytd)

  const emergencyGoal = findEmergencyGoal(opts.goals)
  const retirementGoal = findRetirementGoal(opts.goals)

  const retirementPct = (h: Holding) =>
    retirementGoal ? goalSlicePct(h, retirementGoal.id, opts.allocations, buckets) : 0
  const isEmergency = (h: Holding) =>
    emergencyGoal ? goalSlicePct(h, emergencyGoal.id, opts.allocations, buckets) > 0 : false

  const activeHoldings = opts.holdings.filter((h) => !h.valuePending && Math.round(h.currentValue) > 0)

  // Usable value per holding: without explicit confirmation, only the
  // NON-retirement slice counts — a holding 49% allocated to Retirement
  // contributes 51% of its value, never the whole holding.
  const usableOf = (h: Holding) =>
    opts.includeRetirement ? h.currentValue : (h.currentValue * (100 - retirementPct(h))) / 100

  // Tier 1: Emergency-linked liquid; Tier 2: other liquid/debt;
  // Tier 3: equity/gold with a usable slice; Tier 4: retirement-only
  // holdings (reachable only when retirement use is confirmed).
  const ranked = [...activeHoldings].sort((a, b) => {
    const tier = (h: Holding) => {
      const cls = classifyHolding(h)
      if (usableOf(h) <= 0) return 3
      if (isEmergency(h) && cls === 'debt') return 0
      if (cls === 'debt') return 1
      return 2
    }
    const ta = tier(a)
    const tb = tier(b)
    if (ta !== tb) return ta - tb
    return usableOf(b) - usableOf(a)
  })

  const nonRetirementTotal = ranked.reduce(
    (s, h) => s + (h.currentValue * (100 - retirementPct(h))) / 100,
    0,
  )
  const totalAvailable = ranked.reduce((s, h) => s + h.currentValue, 0)
  const usableTotal = ranked.reduce((s, h) => s + usableOf(h), 0)
  const needsRetirementConfirm = !opts.includeRetirement && opts.amountNeeded > nonRetirementTotal
  const retirementAmountNeeded = Math.max(
    0,
    Math.min(totalAvailable, opts.amountNeeded) - nonRetirementTotal,
  )

  const buildSteps = (grossTarget: number) => {
    let remaining = grossTarget
    let exLeft = initialExemption
    const steps: CashOutStep[] = []
    for (const h of ranked) {
      if (remaining <= 1) break
      const usable = usableOf(h)
      if (usable <= 0) continue
      const take = Math.min(usable, remaining)
      // Retirement money used = amount beyond the non-retirement slice.
      const retirementAmount = Math.max(
        0,
        take - (h.currentValue * (100 - retirementPct(h))) / 100,
      )
      const label = isEmergency(h)
        ? 'Emergency'
        : retirementAmount > 0
          ? 'Retirement'
          : undefined
      const { step, ltcgUsed } = stepFromHolding(h, take, {
        asOf,
        slabRate,
        exemptionRemaining: exLeft,
        bucketLabel: label,
        retirementAmount,
      })
      exLeft = Math.max(0, exLeft - ltcgUsed)
      steps.push(step)
      remaining = Math.max(0, remaining - take)
    }
    const totalTax = steps.reduce((s, st) => s + st.tax, 0)
    const totalExitLoad = steps.reduce((s, st) => s + st.exitLoad, 0)
    const gross = steps.reduce((s, st) => s + st.amount, 0)
    return { steps, totalTax, totalExitLoad, gross }
  }

  // Gross up so net after tax + exit load equals the amount needed.
  let grossTarget = Math.min(opts.amountNeeded, usableTotal)
  let built = buildSteps(grossTarget)
  for (let i = 0; i < 6; i++) {
    const net = built.gross - built.totalTax - built.totalExitLoad
    if (net >= opts.amountNeeded - 1 || grossTarget >= usableTotal - 1) break
    grossTarget = Math.min(usableTotal, grossTarget + (opts.amountNeeded - net))
    built = buildSteps(grossTarget)
  }

  const { steps, totalTax, totalExitLoad, gross: raised } = built
  const netKept = Math.max(0, raised - totalTax - totalExitLoad)
  const retirementAmountUsed = steps.reduce((s, st) => s + (st.retirementAmount ?? 0), 0)

  return {
    readyToWithdraw: totalAvailable,
    shortfall: Math.max(0, opts.amountNeeded - netKept),
    amountRequested: raised,
    steps,
    totalTax,
    totalExitLoad,
    netKept,
    fySaving: 0,
    fyNote: '',
    allDebt: steps.every((s) => s.taxType === 'debt'),
    needsRetirementConfirm,
    retirementAmountNeeded,
    retirementAmountUsed,
    slabRate,
    equityUntouched: steps.every((s) => s.taxType === 'debt'),
  }
}
