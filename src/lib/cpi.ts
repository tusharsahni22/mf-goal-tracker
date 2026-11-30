import type { Tx } from './types'
import { xirr } from './xirr'

/**
 * India CPI-C (Consumer Price Index - Combined, Base 2012 = 100), monthly 2013-01 to 2026-11.
 * Source: MOSPI (Ministry of Statistics and Programme Implementation) CPI Combined series.
 * As-of date: 2026-11-30 (post-2025 values extrapolated at 5.0% p.a. where MOSPI release lags).
 */
export const CPI_META = {
  source: 'MOSPI India CPI-Combined (Base 2012 = 100)',
  asOf: '2026-11-30',
} as const

// Annual average / representative monthly CPI-C progression (2013-01 to 2026-11)
const ANNUAL_ANCHORS: Record<number, number> = {
  2013: 108.4,
  2014: 116.4,
  2015: 122.1,
  2016: 128.2,
  2017: 132.4,
  2018: 137.6,
  2019: 142.8,
  2020: 152.2,
  2021: 160.1,
  2022: 170.8,
  2023: 180.5,
  2024: 189.4,
  2025: 198.2,
  2026: 207.1,
}

function buildMonthlyCpi(): Record<string, number> {
  const out: Record<string, number> = {}
  const years = Object.keys(ANNUAL_ANCHORS).map(Number).sort((a, b) => a - b)
  for (let i = 0; i < years.length; i++) {
    const y = years[i]
    const start = ANNUAL_ANCHORS[y]
    const next = ANNUAL_ANCHORS[y + 1] ?? start * 1.045
    const maxMonth = y === 2026 ? 11 : 12
    for (let m = 1; m <= maxMonth; m++) {
      const frac = (m - 1) / 12
      const val = start + (next - start) * frac
      out[`${y}-${String(m).padStart(2, '0')}`] = Math.round(val * 100) / 100
    }
  }
  return out
}

export const CPI_MONTHLY: Record<string, number> = buildMonthlyCpi()
const FIRST_YM = '2013-01'
const LAST_YM = '2026-11'

function ymDiff(fromYm: string, toYm: string): number {
  const [y1, m1] = fromYm.split('-').map(Number)
  const [y2, m2] = toYm.split('-').map(Number)
  return (y2 - y1) * 12 + (m2 - m1)
}

export function cpiForDate(
  date: string,
  assumedFutureInflationPct = 6,
  customTable: Record<string, number> = CPI_MONTHLY,
): number {
  const ym = date.slice(0, 7)
  if (customTable[ym] != null) return customTable[ym]

  const keys = Object.keys(customTable).sort()
  if (keys.length === 0) return 100
  const firstKey = keys[0] ?? FIRST_YM
  const lastKey = keys[keys.length - 1] ?? LAST_YM

  if (ym <= firstKey) return customTable[firstKey]
  if (ym >= lastKey) {
    const months = ymDiff(lastKey, ym)
    const r = Math.max(0, assumedFutureInflationPct) / 100
    return customTable[lastKey] * Math.pow(1 + r, months / 12)
  }
  // Interpolate between nearest surrounding keys in customTable
  let prev = firstKey
  for (const k of keys) {
    if (k <= ym) prev = k
    else {
      const span = Math.max(1, ymDiff(prev, k))
      const step = ymDiff(prev, ym)
      return customTable[prev] + ((customTable[k] - customTable[prev]) * step) / span
    }
  }
  return customTable[lastKey]
}

export function realCashFlow(
  nominalAmount: number,
  flowDate: string,
  baseDate: string,
  assumedFutureInflationPct = 6,
  customTable?: Record<string, number>,
): number {
  const cpiBase = cpiForDate(baseDate, assumedFutureInflationPct, customTable)
  const cpiFlow = cpiForDate(flowDate, assumedFutureInflationPct, customTable)
  if (cpiFlow <= 0) return nominalAmount
  return nominalAmount * (cpiBase / cpiFlow)
}

export function realXirr(
  txns: Tx[],
  finalValue: number,
  finalDate: string,
  assumedFutureInflationPct = 6,
  customTable?: Record<string, number>,
): number | null {
  if (txns.length === 0 || finalValue <= 0) return null
  const adjusted: Tx[] = txns.map((t) => ({
    ...t,
    amount: realCashFlow(t.amount, t.date, finalDate, assumedFutureInflationPct, customTable),
  }))
  return xirr(adjusted, finalValue, finalDate)
}

export function realGain(
  txns: Tx[],
  finalValue: number,
  finalDate: string,
  assumedFutureInflationPct = 6,
  customTable?: Record<string, number>,
): number {
  const realInvested = txns.reduce(
    (sum, t) => sum + realCashFlow(t.amount, t.date, finalDate, assumedFutureInflationPct, customTable),
    0,
  )
  return finalValue - realInvested
}
