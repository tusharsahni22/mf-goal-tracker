import { computeGoalStats } from './goals'
import { fmtDate, inr, pct } from './format'
import { completeCashflowsForXirr, xirr } from './xirr'
import type { Allocations, Bucket, Goal, Holding } from './types'

export interface YearReviewSlide {
  id: string
  icon: 'layers' | 'chart' | 'target' | 'trophy'
  label: string
  big: string
  body: string
}

export interface YearReviewData {
  year: number
  investedInYear: number
  withdrawnInYear: number
  portfolioXirrPct: number | null
  bestFundName: string | null
  bestFundXirrPct: number | null
  slides: YearReviewSlide[]
}

export function buildYearReview(
  holdings: Holding[],
  goals: Goal[],
  allocations: Allocations,
  _buckets: Bucket[],
  opts?: { year?: number; asOf?: string },
): YearReviewData {
  const year = opts?.year ?? new Date().getFullYear() - 1
  const asOf = opts?.asOf ?? `${year}-12-31`
  const yStart = `${year}-01-01`
  const yEnd = `${year}-12-31`

  let investedInYear = 0
  let withdrawnInYear = 0
  for (const h of holdings) {
    for (const t of h.transactions ?? []) {
      if (t.date < yStart || t.date > yEnd) continue
      if (t.amount > 0) investedInYear += t.amount
      else if (t.amount < 0) withdrawnInYear += Math.abs(t.amount)
    }
  }

  const { txns: allTxns, total: totalCurrent } = completeCashflowsForXirr(holdings)
  const rawXirr = allTxns.length > 0 && totalCurrent > 0 ? xirr(allTxns, totalCurrent, asOf) : null
  const portfolioXirrPct = rawXirr != null ? rawXirr * 100 : null

  // Best fund: >= 12m history and invested >= ₹10,000
  let bestFundName: string | null = null
  let bestFundXirrPct: number | null = null
  const cutoff12m = `${year}-01-01`
  for (const h of holdings) {
    if (h.invested < 10000 || h.valuePending || h.currentValue <= 0) continue
    const txns = (h.transactions ?? []).filter((t) => t.amount !== 0)
    if (txns.length === 0) continue
    const earliest = txns.map((t) => t.date).sort()[0]
    if (!earliest || earliest > cutoff12m) continue
    const r = xirr(txns, h.currentValue, asOf)
    if (r != null) {
      const rp = r * 100
      if (bestFundXirrPct == null || rp > bestFundXirrPct) {
        bestFundXirrPct = rp
        bestFundName = h.name
      }
    }
  }

  const stats = computeGoalStats(goals, holdings, allocations)
  const reachedGoals = stats.filter((s) => s.goal.targetAmount > 0 && s.current >= s.goal.targetAmount)
  const closest = [...stats]
    .filter((s) => s.goal.targetAmount > 0 && s.current < s.goal.targetAmount)
    .sort((a, b) => b.progressPct - a.progressPct)[0]

  const slides: YearReviewSlide[] = [
    {
      id: 'invested',
      icon: 'layers',
      label: `You invested in ${year}`,
      big: inr(investedInYear),
      body:
        withdrawnInYear > 0
          ? `Withdrawn ${inr(withdrawnInYear)} across the year.`
          : 'Withdrawn ₹0 — you stayed invested all year.',
    },
  ]

  if (portfolioXirrPct != null) {
    const beatInflation = portfolioXirrPct > 6
    slides.push({
      id: 'xirr',
      icon: 'chart',
      label: 'Your money grew at',
      big: pct(portfolioXirrPct, 2),
      body: beatInflation
        ? 'Per year (XIRR) — ahead of 6% inflation.'
        : 'Per year (XIRR) — behind 6% inflation.',
    })
  }

  if (bestFundName && bestFundXirrPct != null) {
    slides.push({
      id: 'best',
      icon: 'trophy',
      label: `Best fund of ${year}`,
      big: pct(bestFundXirrPct, 2),
      body: `${bestFundName} led your holdings (with 12+ months of history).`,
    })
  }

  if (closest) {
    slides.push({
      id: 'closest',
      icon: 'target',
      label: 'Closest to done',
      big: `${Math.round(closest.progressPct)}%`,
      body: `${closest.goal.name} is ${Math.round(closest.progressPct)}% funded (due ${fmtDate(closest.goal.targetDate)}) — ${inr(closest.gap)} still to find.`,
    })
  }

  if (reachedGoals.length > 0) {
    const g = reachedGoals[0]
    slides.push({
      id: 'reached',
      icon: 'trophy',
      label: 'Goal reached',
      big: inr(g.goal.targetAmount),
      body: `${g.goal.name} reached its target.`,
    })
  }

  return {
    year,
    investedInYear,
    withdrawnInYear,
    portfolioXirrPct,
    bestFundName,
    bestFundXirrPct,
    slides,
  }
}
