import type { ValuePoint } from './charts'
import { toMs } from './charts'

/**
 * Profit-only chart series (owner request, 22 Dec 2026): daily profit =
 * value − cumulative invested cost basis, with NO principal line. Because
 * invested is the FIFO cost basis of units still held, a SIP addition moves
 * value and invested by the same amount on the day it lands, so it cannot
 * fake a profit jump — only market movement changes the profit line.
 */

export type ProfitRange = '1W' | '1M' | '1Y' | '3Y' | '5Y'

export const PROFIT_RANGES: { id: ProfitRange; label: string; days: number }[] = [
  { id: '1W', label: '1W', days: 7 },
  { id: '1M', label: '1M', days: 30 },
  { id: '1Y', label: '1Y', days: 365 },
  { id: '3Y', label: '3Y', days: 365 * 3 },
  { id: '5Y', label: '5Y', days: 365 * 5 },
]

export interface ProfitPoint {
  date: string // YYYY-MM-DD
  /** value − invested cost basis, in ₹. Negative means loss. */
  profit: number
  /** Profit as % of invested cost basis; null when nothing invested. */
  pct: number | null
}

/** Daily profit points from value/invested points. Points with no invested
 *  basis (no transactions) are dropped — profit is unknowable there. */
export function profitSeries(points: ValuePoint[]): ProfitPoint[] {
  const out: ProfitPoint[] = []
  for (const p of points) {
    if (p.invested == null) continue
    const profit = p.value - p.invested
    out.push({
      date: p.date,
      profit,
      pct: p.invested > 0 ? (profit / p.invested) * 100 : null,
    })
  }
  return out
}

export interface ProfitRangeSlice {
  /** Points to draw, oldest first. Includes the last point on/before the
   *  range start as an anchor when one exists, so the line and the range
   *  change start from the true profit at the range boundary. */
  points: ProfitPoint[]
  /** True when the holding's history is shorter than the range, so the
   *  chart actually starts at the first investment, not the range start. */
  sinceFirstInvestment: boolean
  /** Largest gap between consecutive drawn NAV days, in days. Large gaps
   *  mean NAV history is missing — the UI labels that honestly instead of
   *  implying daily points that do not exist. */
  maxGapDays: number
}

/** Slice the profit series to a range ending at the latest point. */
export function sliceProfitRange(all: ProfitPoint[], range: ProfitRange): ProfitRangeSlice {
  if (all.length === 0) return { points: [], sinceFirstInvestment: false, maxGapDays: 0 }
  const days = PROFIT_RANGES.find((r) => r.id === range)?.days ?? 365
  const lastMs = toMs(all[all.length - 1].date)
  const cutoffMs = lastMs - days * 24 * 3600 * 1000

  let anchorIdx = -1
  for (let i = 0; i < all.length; i++) {
    if (toMs(all[i].date) <= cutoffMs) anchorIdx = i
    else break
  }
  const startIdx = anchorIdx >= 0 ? anchorIdx : 0
  const points = all.slice(startIdx)
  const sinceFirstInvestment = anchorIdx < 0

  let maxGapDays = 0
  for (let i = 1; i < points.length; i++) {
    const gap = (toMs(points[i].date) - toMs(points[i - 1].date)) / (24 * 3600 * 1000)
    if (gap > maxGapDays) maxGapDays = gap
  }
  return { points, sinceFirstInvestment, maxGapDays }
}

/**
 * Day-over-day profit difference for the tooltip (owner request, 22 Dec
 * 2026: "also add difference"): profit on `date` minus profit on the
 * previous available day in the series. Null when there is no previous
 * day (first point, or date not in series) — the UI omits the line
 * honestly instead of inventing a comparison.
 */
export function profitDayDifference(points: ProfitPoint[], date: string): number | null {
  const idx = points.findIndex((p) => p.date === date)
  if (idx <= 0) return null
  return points[idx].profit - points[idx - 1].profit
}

export interface ProfitRangeSummary {
  /** Change in total profit across the drawn range, in ₹. */
  change: number
  /** Latest total profit, in ₹. */
  current: number
  /** Latest profit as % of invested; null when nothing invested. */
  currentPct: number | null
}

export function profitRangeSummary(points: ProfitPoint[]): ProfitRangeSummary | null {
  if (points.length === 0) return null
  const first = points[0]
  const last = points[points.length - 1]
  return {
    change: last.profit - first.profit,
    current: last.profit,
    currentPct: last.pct,
  }
}
