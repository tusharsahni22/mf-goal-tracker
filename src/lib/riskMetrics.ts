import type { AppState, Holding } from './types'
import { localDateString } from './format'

export const DEFAULT_TBILL_91D_PCT = 6.5 // 91-day India T-bill indicative yield (configurable)

/**
 * Sharpe ratio from monthly return decimals (e.g. 0.01 = 1%).
 * V7: mean = 0.01, sd = 0.02, rf = 0.005 → monthly = 0.25, annualised = 0.25 * sqrt(12) ≈ 0.87.
 */
export function sharpeRatio(
  monthlyReturns: number[],
  monthlyRiskFree = DEFAULT_TBILL_91D_PCT / 100 / 12,
): { monthly: number; annualised: number } | null {
  if (monthlyReturns.length < 2) return null
  const mean = monthlyReturns.reduce((s, r) => s + r, 0) / monthlyReturns.length
  const variance =
    monthlyReturns.reduce((s, r) => s + (r - mean) ** 2, 0) / (monthlyReturns.length - 1)
  const sd = Math.sqrt(variance)
  if (sd <= 0) return null
  const monthly = (mean - monthlyRiskFree) / sd
  return { monthly, annualised: monthly * Math.sqrt(12) }
}

/**
 * Sortino ratio from monthly return decimals.
 * V8: mean = 0.01, downsideDeviation = 0.012, mar = 0.005 → monthly ≈ 0.42.
 */
export function sortinoRatio(
  monthlyReturns: number[],
  monthlyMar = DEFAULT_TBILL_91D_PCT / 100 / 12,
): { monthly: number; annualised: number } | null {
  if (monthlyReturns.length < 2) return null
  const mean = monthlyReturns.reduce((s, r) => s + r, 0) / monthlyReturns.length
  const downsideSq =
    monthlyReturns.reduce((s, r) => {
      const diff = Math.min(0, r - monthlyMar)
      return s + diff * diff
    }, 0) / monthlyReturns.length
  const dd = Math.sqrt(downsideSq)
  if (dd <= 0) return null
  const monthly = (mean - monthlyMar) / dd
  return { monthly, annualised: monthly * Math.sqrt(12) }
}

/** SGB coupon: 2.5% p.a. on issue price, paid half-yearly (1.25% every 6 months). */
export function sgbHalfYearlyCoupon(issuePriceTotal: number): number {
  return Math.max(0, issuePriceTotal) * 0.025 * 0.5
}

/** US share valuation & 1-day change in USD and INR. */
export function usShareMetrics(h: Holding): {
  valueUsd: number
  valueInr: number
  dayChangeUsd: number | null
  dayChangeInr: number | null
} {
  const units = h.units ?? 0
  const price = h.usdPrice ?? 0
  const fx = h.fxRate ?? 84
  const valueUsd = units * price
  const valueInr = valueUsd * fx
  const dayChangeUsd = h.usdPrevPrice != null ? units * (price - h.usdPrevPrice) : null
  const dayChangeInr = dayChangeUsd != null ? dayChangeUsd * fx : null
  return { valueUsd, valueInr, dayChangeUsd, dayChangeInr }
}

/** Spreadsheet (CSV/Excel-compatible) round-trip export for assets. */
export function exportSpreadsheetCsv(state: AppState): string {
  const rows: string[] = ['Kind,Id,Name,CategoryOrType,AmountOrValue,Extra1,Extra2,Extra3']
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`

  for (const h of state.holdings) {
    rows.push(
      [
        'ASSET',
        esc(h.id),
        esc(h.name),
        esc(h.assetType ?? 'mf'),
        h.currentValue,
        h.invested,
        esc(h.snapshotDate),
        esc(h.memberId ?? 'self'),
      ].join(','),
    )
  }
  return rows.join('\n')
}

export function importSpreadsheetCsv(csvText: string): {
  holdings: Holding[]
} {
  const lines = csvText.split(/\r?\n/).filter(Boolean)
  const holdings: Holding[] = []

  const parseLine = (line: string) => {
    const out: string[] = []
    let cur = ''
    let q = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      if (ch === '"') {
        if (q && line[i + 1] === '"') {
          cur += '"'
          i++
        } else {
          q = !q
        }
      } else if (ch === ',' && !q) {
        out.push(cur)
        cur = ''
      } else {
        cur += ch
      }
    }
    out.push(cur)
    return out
  }

  for (let i = 1; i < lines.length; i++) {
    const cols = parseLine(lines[i])
    const kind = cols[0]
    if (kind === 'ASSET') {
      holdings.push({
        id: cols[1],
        name: cols[2],
        assetType: (cols[3] || 'mf') as Holding['assetType'],
        currentValue: Number(cols[4]) || 0,
        invested: Number(cols[5]) || 0,
        snapshotDate: cols[6] || localDateString(),
        source: 'manual',
        memberId: cols[7] || 'self',
      })
    }
  }
  return { holdings }
}
