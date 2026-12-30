import type { Holding } from './types'
import { mergeNavPoints, storedNavPoints, weekdayDatesBetween, type NavPoint } from './nav'
import { toMs, unitsOnDate } from './charts'
import { inrShort, signedInr } from './format'

/**
 * Daily-profit chart series (owner request, 22 Dec 2026): each point is
 * ONLY that day's profit — units held × (NAV that day − NAV previous
 * available day) — never the entire cumulative profit, and no principal.
 *
 * Convention: the units that earn a day's NAV move are the units held at
 * the PREVIOUS NAV day. Units bought on/after that day (SIP day included)
 * earn only from the next NAV move, so a purchase can never fake a profit
 * day; units redeemed after the previous NAV day still earn the move up
 * to their redemption NAV, then stop. A NAV move beyond ±50% is a data
 * glitch/restatement (fault 29), counted as 0 for that day.
 */

export type ProfitRange = '1W' | '1M' | '3M'

export const PROFIT_RANGES: { id: ProfitRange; label: string; days: number }[] = [
  { id: '1W', label: '1W', days: 7 },
  { id: '1M', label: '1M', days: 30 },
  { id: '3M', label: '3M', days: 90 },
]

export interface DailyProfitPoint {
  date: string // YYYY-MM-DD
  /** Previous NAV date this bar's move is measured from. When weekdays
   *  between prevDate and date have no NAV anywhere, the bar is a
   *  multi-day move and must be labelled "since <prevDate>", never as
   *  one day (SBI Midcap 24→29 Dec +₹545, 30 Dec 2026). */
  prevDate?: string
  /** Weekday dates between prevDate and date with no NAV bar. */
  missingWeekdays?: string[]
  /** That day's profit in ₹: units held at previous NAV day × NAV change.
   *  Negative means a loss day. */
  profit: number
  /** NAV move that day in %; null when the previous NAV is unusable. */
  navPct: number | null
  /** Holding value (₹) at the previous NAV day — units held then × that
   *  day's NAV. The first point's value is the period-start value the
   *  growth % is measured against. */
  valueAtPrevDay: number
}

/** Daily profit points from a holding and its NAV history (oldest first).
 *  Days with no units held at the previous NAV day are skipped — there was
 *  nothing invested to gain or lose that day. */
export function dailyProfitSeries(holding: Holding, history: NavPoint[]): DailyProfitPoint[] {
  // History source can lag the stored AMFI latest+prev pair by days
  // (mfapi ended 27 Dec, stored pair held 28–29 Dec, 30 Dec 2026) —
  // merge the stored pair in so the latest days get bars. Dates nobody
  // has are never invented; units rule below is unchanged, so a SIP on
  // an appended day still earns nothing that day.
  const deduped = mergeNavPoints(history, storedNavPoints(holding))
  const out: DailyProfitPoint[] = []
  for (let i = 1; i < deduped.length; i++) {
    const prev = deduped[i - 1]
    const curr = deduped[i]
    const units = unitsOnDate(holding, prev.date)
    if (units <= 0) continue
    const rawPct = (curr.nav / prev.nav - 1) * 100
    const glitch = Math.abs(rawPct) > 50
    out.push({
      date: curr.date,
      prevDate: prev.date,
      missingWeekdays: weekdayDatesBetween(prev.date, curr.date),
      profit: glitch ? 0 : units * (curr.nav - prev.nav),
      navPct: glitch ? 0 : rawPct,
      valueAtPrevDay: units * prev.nav,
    })
  }
  return out
}

export interface DailyProfitRangeSlice {
  /** Daily points inside the range, oldest first. No boundary anchor —
   *  each bar is one day's profit, so days outside the range stay out. */
  points: DailyProfitPoint[]
  /** True when the holding's history is shorter than the range, so the
   *  chart actually starts at the first investment, not the range start. */
  sinceFirstInvestment: boolean
  /** Largest gap between consecutive drawn NAV days, in days. Large gaps
   *  mean NAV history is missing — the UI labels that honestly instead of
   *  implying daily points that do not exist. */
  maxGapDays: number
}

/** Slice the daily profit series to a range ending at the latest point. */
export function sliceDailyProfitRange(
  all: DailyProfitPoint[],
  range: ProfitRange,
): DailyProfitRangeSlice {
  if (all.length === 0) return { points: [], sinceFirstInvestment: false, maxGapDays: 0 }
  const days = PROFIT_RANGES.find((r) => r.id === range)?.days ?? 7
  const lastMs = toMs(all[all.length - 1].date)
  const cutoffMs = lastMs - days * 24 * 3600 * 1000

  const points = all.filter((p) => toMs(p.date) > cutoffMs)
  const sinceFirstInvestment = !all.some((p) => toMs(p.date) <= cutoffMs)

  let maxGapDays = 0
  for (let i = 1; i < points.length; i++) {
    const gap = (toMs(points[i].date) - toMs(points[i - 1].date)) / (24 * 3600 * 1000)
    if (gap > maxGapDays) maxGapDays = gap
  }
  return { points, sinceFirstInvestment, maxGapDays }
}

export interface DailyProfitSummary {
  /** Sum of the daily profits inside the drawn range, in ₹. Negative
   *  means the period lost money overall. */
  total: number
  /** Latest day's profit in the range, in ₹. */
  latest: number
  /** Date of that latest day (YYYY-MM-DD). */
  latestDate: string
  /** When the latest bar spans missing weekdays, the date its move is
   *  measured from — label "since <date>", not "latest day". Else null. */
  latestSinceDate: string | null
  /** Total as % of the holding value at the period start (first point's
   *  valueAtPrevDay). Null when that start value is unknown/zero. */
  growthPct: number | null
  /** Best (largest profit) day in the period. */
  best: { date: string; profit: number }
  /** Worst (largest loss) day in the period. */
  worst: { date: string; profit: number }
  /** Honest words for the extremes: "Worst day" only when it lost money,
   *  otherwise "Lowest day" (a +₹93 day is not a worst day). Likewise
   *  "Best day" only when it made money, else "Highest day". */
  bestLabel: 'Best day' | 'Highest day'
  worstLabel: 'Worst day' | 'Lowest day'
  /** Days in the period that made money / lost money / were flat. */
  profitDays: number
  lossDays: number
  flatDays: number
  /** Sum of the profit days only, in ₹ (≥ 0). Shown in the chart legend
   *  so it carries a real period total, never a bare "₹0". */
  profitTotal: number
  /** Sum of the loss days only, in ₹ (≤ 0). 0 only when there were no
   *  loss days — the legend then says "No loss days" instead. */
  lossTotal: number
}

export function dailyProfitSummary(points: DailyProfitPoint[]): DailyProfitSummary | null {
  if (points.length === 0) return null
  const last = points[points.length - 1]
  const total = points.reduce((s, p) => s + p.profit, 0)
  const startValue = points[0].valueAtPrevDay
  let best = points[0]
  let worst = points[0]
  let profitDays = 0
  let lossDays = 0
  let flatDays = 0
  let profitTotal = 0
  let lossTotal = 0
  for (const p of points) {
    if (p.profit > best.profit) best = p
    if (p.profit < worst.profit) worst = p
    if (p.profit > 0) {
      profitDays++
      profitTotal += p.profit
    } else if (p.profit < 0) {
      lossDays++
      lossTotal += p.profit
    } else flatDays++
  }
  return {
    total,
    latest: last.profit,
    latestDate: last.date,
    latestSinceDate: (last.missingWeekdays?.length ?? 0) > 0 ? (last.prevDate ?? null) : null,
    growthPct:
      Number.isFinite(startValue) && startValue > 0 ? (total / startValue) * 100 : null,
    best: { date: best.date, profit: best.profit },
    worst: { date: worst.date, profit: worst.profit },
    bestLabel: best.profit > 0 ? 'Best day' : 'Highest day',
    worstLabel: worst.profit < 0 ? 'Worst day' : 'Lowest day',
    profitDays,
    lossDays,
    flatDays,
    profitTotal,
    lossTotal,
  }
}

/**
 * Legend strip under the Profit chart (owner, 22 Dec 2026): the old
 * "Day profit (> ₹0) · Day loss (< ₹0)" read as values stuck at zero.
 * The strip is now the chart key with real numbers — two balanced
 * halves, day count + total for each side of the selected period:
 * "● Profit days 2 · +₹1,050   ● Loss days 3 · −₹2,080".
 * Symmetric even when a side is empty ("Loss days 0 · ₹0" beside a
 * 0 count reads as a true total, not a stuck value).
 */
export interface ProfitLegendSide {
  words: string
  count: number
  /** Signed total for that side, formatted (₹0 when count is 0). */
  amount: string
}

/** Exact ₹ up to ₹9,999; compact (₹12.3k) above that so both halves
 *  always fit one row at phone width. The summary above the chart
 *  keeps the exact period total. */
const legendAmount = (n: number): string =>
  Math.abs(n) >= 10_000 ? `${n > 0 ? '+' : ''}${inrShort(n)}` : signedInr(n)

export function profitLegendParts(summary: DailyProfitSummary): {
  positive: ProfitLegendSide
  negative: ProfitLegendSide
} {
  return {
    positive: {
      words: 'Profit days',
      count: summary.profitDays,
      amount: legendAmount(summary.profitTotal),
    },
    negative: {
      words: 'Loss days',
      count: summary.lossDays,
      amount: legendAmount(summary.lossTotal),
    },
  }
}
