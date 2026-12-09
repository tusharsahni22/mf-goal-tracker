import { localDateString } from './format'
import { classifyHolding } from './analysis'
import {
  EQUITY_LTCG_RATE,
  LTCG_EXEMPTION,
  priceOf,
  realisedGainsYTD,
  redeemPreview,
  taxTypeOf,
  type FundTaxType,
} from './tax'
import type { Allocations, Bucket, Goal, Holding } from './types'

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
        },
        ltcgUsed: type === 'equity' || type === 'gold' ? Math.max(0, prev.ltcgGain) : 0,
      }
    }
  }

  // Fallback for manual holdings without lot history: average cost estimate
  const ratio = h.currentValue > 0 ? Math.max(0, (h.currentValue - h.invested) / h.currentValue) : 0
  const gain = redeemAmt * ratio
  const tax = type === 'debt' ? gain * opts.slabRate : Math.max(0, gain - opts.exemptionRemaining) * EQUITY_LTCG_RATE
  return {
    step: {
      holdingId: h.id,
      name: h.name,
      folio: h.folio ?? '',
      taxType: type,
      amount: redeemAmt,
      units,
      gain,
      stcg: type === 'debt' ? gain : 0,
      ltcg: type === 'debt' ? 0 : gain,
      tax,
      exitLoad: 0,
      settlesIn: settleTimeFor(h),
      estimated: true,
      bucketLabel: opts.bucketLabel,
    },
    ltcgUsed: type === 'debt' ? 0 : Math.max(0, gain),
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
  const initialExemption = Math.max(0, LTCG_EXEMPTION - Math.min(ytd.ltcg, LTCG_EXEMPTION))

  const linked = opts.holdings
    .map((h) => {
      const pct = goalSlicePct(h, opts.goal.id, opts.allocations, buckets)
      const val = h.valuePending ? 0 : (h.currentValue * pct) / 100
      return { holding: h, pct, linkedValue: val }
    })
    .filter((x) => x.pct > 0 && x.linkedValue > 0)

  const readyToWithdraw = linked.reduce((s, x) => s + x.linkedValue, 0)
  const targetNeed = opts.amountNeeded ?? opts.goal.targetAmount
  const amountRequested = Math.min(readyToWithdraw, Math.max(0, targetNeed))
  const shortfall = Math.max(0, opts.goal.targetAmount - readyToWithdraw)

  // Order: debt/liquid first (cheapest tax / fastest T+1), then largest value descending
  const ordered = [...linked].sort((a, b) => {
    const ta = taxTypeOf(a.holding) === 'debt' ? 0 : 1
    const tb = taxTypeOf(b.holding) === 'debt' ? 0 : 1
    if (ta !== tb) return ta - tb
    return b.linkedValue - a.linkedValue
  })

  const buildSteps = (exemptionLimit: number): { steps: CashOutStep[]; totalTax: number; totalExitLoad: number } => {
    let remaining = amountRequested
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
    return { steps, totalTax, totalExitLoad }
  }

  const singleFy = buildSteps(initialExemption)
  const splitFy = buildSteps(initialExemption + LTCG_EXEMPTION)
  const allDebt = ordered.length > 0 && ordered.every((x) => taxTypeOf(x.holding) === 'debt')
  const fySaving = allDebt ? 0 : Math.max(0, singleFy.totalTax - splitFy.totalTax)
  const active = opts.splitAcrossFy ? splitFy : singleFy
  const netKept = Math.max(0, amountRequested - active.totalTax - active.totalExitLoad)

  const fyNote = allDebt
    ? 'Splitting across financial years saves ₹0 for debt funds — taxed at your slab rate either way.'
    : fySaving > 0
      ? `Splitting across 31 Mar / 1 Apr uses two ₹1.25L exemptions and saves about ${Math.round(fySaving).toLocaleString('en-IN')}.`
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
  let exLeft = Math.max(0, LTCG_EXEMPTION - Math.min(ytd.ltcg, LTCG_EXEMPTION))

  const emergencyGoal = opts.goals.find((g) => /emerg/i.test(g.name))
  const retirementGoal = opts.goals.find((g) => /retire/i.test(g.name))

  const isEmergency = (h: Holding) =>
    emergencyGoal ? goalSlicePct(h, emergencyGoal.id, opts.allocations, buckets) > 0 : false
  const isRetirement = (h: Holding) =>
    retirementGoal ? goalSlicePct(h, retirementGoal.id, opts.allocations, buckets) >= 50 : false

  const activeHoldings = opts.holdings.filter((h) => !h.valuePending && Math.round(h.currentValue) > 0)

  // Tier 1: Emergency-linked liquid; Tier 2: Other liquid/debt (largest first);
  // Tier 3: Non-retirement equity/gold; Tier 4: Retirement-linked holdings (if confirmed).
  const ranked = [...activeHoldings].sort((a, b) => {
    const tier = (h: Holding) => {
      const cls = classifyHolding(h)
      if (isEmergency(h) && cls === 'debt') return 0
      if (cls === 'debt' && !isRetirement(h)) return 1
      if (!isRetirement(h)) return 2
      return 3
    }
    const ta = tier(a)
    const tb = tier(b)
    if (ta !== tb) return ta - tb
    return b.currentValue - a.currentValue
  })

  const nonRetirementTotal = ranked
    .filter((h) => !isRetirement(h))
    .reduce((s, h) => s + h.currentValue, 0)
  const totalAvailable = ranked.reduce((s, h) => s + h.currentValue, 0)
  const needsRetirementConfirm = !opts.includeRetirement && opts.amountNeeded > nonRetirementTotal
  const retirementAmountNeeded = Math.max(0, Math.min(totalAvailable, opts.amountNeeded) - nonRetirementTotal)

  const usable = opts.includeRetirement ? ranked : ranked.filter((h) => !isRetirement(h))
  let remaining = Math.min(opts.amountNeeded, usable.reduce((s, h) => s + h.currentValue, 0))
  const steps: CashOutStep[] = []

  for (const h of usable) {
    if (remaining <= 1) break
    const take = Math.min(h.currentValue, remaining)
    const label = isEmergency(h) ? 'Emergency' : isRetirement(h) ? 'Retirement' : undefined
    const { step, ltcgUsed } = stepFromHolding(h, take, {
      asOf,
      slabRate,
      exemptionRemaining: exLeft,
      bucketLabel: label,
    })
    exLeft = Math.max(0, exLeft - ltcgUsed)
    steps.push(step)
    remaining = Math.max(0, remaining - take)
  }

  const totalTax = steps.reduce((s, st) => s + st.tax, 0)
  const totalExitLoad = steps.reduce((s, st) => s + st.exitLoad, 0)
  const raised = steps.reduce((s, st) => s + st.amount, 0)

  return {
    readyToWithdraw: totalAvailable,
    shortfall: Math.max(0, opts.amountNeeded - raised),
    amountRequested: raised,
    steps,
    totalTax,
    totalExitLoad,
    netKept: Math.max(0, raised - totalTax - totalExitLoad),
    fySaving: 0,
    fyNote: '',
    allDebt: steps.every((s) => s.taxType === 'debt'),
    needsRetirementConfirm,
    retirementAmountNeeded,
    equityUntouched: steps.every((s) => s.taxType === 'debt'),
  }
}
