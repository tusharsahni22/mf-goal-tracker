import type { Holding } from './types'
import { cleanNavHistory, type NavPoint } from './nav'
import { localDateString } from './format'

export interface SeriesPoint {
  x: number // ms epoch for dates, or a plain number (e.g. month index)
  y: number
}

export interface ValuePoint {
  date: string // YYYY-MM-DD
  value: number
  /** Cumulative invested from CAS transactions; null when no transactions exist. */
  invested: number | null
}

/** NAV on (or just before) a date, from a history sorted oldest-first. */
function navOnOrBefore(history: NavPoint[], date: string): number | null {
  let nav: number | null = null
  for (const p of history) {
    if (p.date <= date) nav = p.nav
    else break
  }
  return nav
}

function txUnits(t: NonNullable<Holding['transactions']>[number]): number {
  if (t.units != null && Number.isFinite(t.units)) return t.units
  if (t.nav != null && t.nav > 0) return t.amount / t.nav
  return 0
}

/** Units held for a holding on a given date (YYYY-MM-DD), accounting for CAS transactions. */
export function unitsOnDate(h: Holding, date: string): number {
  const currentUnits = h.units ?? 0
  const txns = h.transactions ?? []
  if (txns.length === 0) return currentUnits

  const totalTxUnits = txns.reduce((s, t) => s + txUnits(t), 0)
  // If the CAS has an opening balance before the first transaction in the statement,
  // preserve that opening balance; otherwise (full CAS) openingUnits is ~0.
  const openingUnits = Math.max(0, currentUnits - totalTxUnits)
  let held = openingUnits
  for (const t of txns) {
    if (t.date <= date) held += txUnits(t)
  }
  return Math.max(0, held)
}

/**
 * Remaining invested cost basis on `date` using FIFO lot matching.
 * When units are sold/redeemed, their original purchase cost is removed from
 * `invested` so Value - Invested accurately reflects unrealised Profit/Loss
 * and never goes negative after a full exit.
 */
export function investedCostBasisOnDate(h: Holding, date: string): number {
  const txns = [...(h.transactions ?? [])]
    .filter((t) => t.date <= date && t.amount !== 0)
    .sort((a, b) => a.date.localeCompare(b.date))
  if (txns.length === 0) return 0

  const lots: { units: number; cost: number }[] = []
  const currentUnits = h.units ?? 0
  const allTxUnits = (h.transactions ?? []).reduce((s, t) => s + txUnits(t), 0)
  const openingUnits = Math.max(0, currentUnits - allTxUnits)
  if (openingUnits > 1e-6 && currentUnits > 0 && h.invested > 0) {
    const estCostPerUnit = h.invested / currentUnits
    lots.push({ units: openingUnits, cost: openingUnits * estCostPerUnit })
  }

  for (const t of txns) {
    if (t.amount > 0) {
      const u = Math.max(0, txUnits(t))
      lots.push({ units: u > 0 ? u : t.amount, cost: t.amount })
    } else {
      let sellU = Math.abs(txUnits(t))
      if (sellU <= 0) {
        // Fallback if redemption has no unit count: reduce proportionally by amount
        let remAmt = Math.abs(t.amount)
        while (remAmt > 1e-6 && lots.length > 0) {
          const lot = lots[0]
          if (lot.cost <= remAmt) {
            remAmt -= lot.cost
            lots.shift()
          } else {
            const frac = remAmt / lot.cost
            lot.units *= 1 - frac
            lot.cost -= remAmt
            remAmt = 0
          }
        }
        continue
      }
      while (sellU > 1e-6 && lots.length > 0) {
        const lot = lots[0]
        if (lot.units <= sellU + 1e-9) {
          sellU -= lot.units
          lots.shift()
        } else {
          const frac = sellU / lot.units
          lot.cost *= 1 - frac
          lot.units -= sellU
          sellU = 0
        }
      }
    }
  }

  return lots.reduce((s, l) => s + Math.max(0, l.cost), 0)
}

/**
 * Portfolio value over time: units held on each date × NAV per holding, summed per date.
 * Invested = cumulative CAS cash flows (buys positive, redemptions negative);
 * null when the portfolio has no transactions at all.
 */
export function portfolioValueSeries(
  holdings: Holding[],
  histories: Record<number, NavPoint[]>,
): ValuePoint[] {
  const withUnits = holdings.filter(
    (h) => h.schemeCode != null && ((h.units ?? 0) > 0 || (h.transactions ?? []).length > 0),
  )
  if (withUnits.length === 0) return []
  const dates = new Set<string>()
  for (const h of withUnits) {
    for (const p of histories[h.schemeCode as number] ?? []) dates.add(p.date)
  }
  const sorted = [...dates].sort()
  const hasTxns = holdings.some((h) => (h.transactions ?? []).length > 0)
  const out = sorted.map((date) => {
    let value = 0
    for (const h of withUnits) {
      const held = unitsOnDate(h, date)
      if (held <= 0) continue
      const hist = histories[h.schemeCode as number] ?? []
      const nav = navOnOrBefore(hist, date)
      if (nav != null) {
        value += held * nav
      } else if (hist.length === 0) {
        // If this fund's NAV history failed to download, fall back to its invested cash flows
        // up to `date` (or latest known NAV) so the portfolio value line isn't artificially understated.
        if (h.nav != null) {
          value += held * h.nav
        } else {
          for (const t of h.transactions ?? []) {
            if (t.date <= date) value += t.amount
          }
        }
      }
    }
    let invested: number | null = null
    if (hasTxns) {
      invested = 0
      for (const h of holdings) {
        invested += investedCostBasisOnDate(h, date)
      }
    }
    return { date, value, invested }
  })
  // Trim leading empty points before the first holding/investment date (e.g. goal-filtered charts).
  while (out.length > 0 && out[0].value <= 0 && (out[0].invested == null || out[0].invested <= 0)) {
    out.shift()
  }
  return out
}

/** Daily portfolio change (₹) from NAV moves, last N days. */
export function dailyChangeSeries(
  holdings: Holding[],
  histories: Record<number, NavPoint[]>,
  days = 30,
): { date: string; change: number }[] {
  const withUnits = holdings.filter(
    (h) => h.schemeCode != null && ((h.units ?? 0) > 0 || (h.transactions ?? []).length > 0),
  )
  if (withUnits.length === 0) return []
  const out: { date: string; change: number }[] = []
  for (const h of withUnits) {
    const hist = histories[h.schemeCode as number] ?? []
    for (let i = 1; i < hist.length; i++) {
      const d = hist[i].date
      const change = (h.units as number) * (hist[i].nav - hist[i - 1].nav)
      const row = out.find((r) => r.date === d)
      if (row) row.change += change
      else out.push({ date: d, change })
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date)).slice(-days)
}

/** Per-month: net money in (SIPs/buys minus redemptions) vs growth from NAV moves. */
export function monthlyFlowSeries(
  holdings: Holding[],
  histories: Record<number, NavPoint[]>,
  months = 12,
): { month: string; invested: number; growth: number }[] {
  const series = portfolioValueSeries(holdings, histories)
  if (series.length === 0) return []
  const hasTxns = holdings.some((h) => (h.transactions ?? []).length > 0)
  if (!hasTxns) return []
  const byMonth = new Map<string, { invested: number; growth: number }>()
  const monthsList: string[] = []
  for (let i = 0; i < months; i++) {
    const d = new Date()
    d.setDate(1)
    d.setMonth(d.getMonth() - (months - 1 - i))
    const m = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    monthsList.push(m)
    byMonth.set(m, { invested: 0, growth: 0 })
  }
  // Flows per month from transactions.
  for (const h of holdings) {
    for (const t of h.transactions ?? []) {
      const m = t.date.slice(0, 7)
      const row = byMonth.get(m)
      if (row) row.invested += t.amount
    }
  }
  // Growth per month = value change minus flows (value at month-end boundaries).
  const valueAt = (date: string): number => {
    let v = 0
    for (const p of series) {
      if (p.date <= date) v = p.value
      else break
    }
    return v
  }
  for (const m of monthsList) {
    const [y, mo] = m.split('-').map(Number)
    const start = new Date(y, mo - 1, 1)
    const end = new Date(y, mo, 0) // last day of the month
    const prevEnd = new Date(y, mo - 1, 0)
    // Local dates — toISOString() on a local-midnight date shifts it back a day in IST.
    const startDate = localDateString(start)
    const endDate = localDateString(end)
    const prevDate = localDateString(prevEnd)
    const row = byMonth.get(m)!
    const vStart = valueAt(prevDate)
    const vEnd = valueAt(endDate)
    // Value at month start is the previous month-end value; growth excludes flows.
    void startDate
    row.growth = vEnd - vStart - row.invested
  }
  return monthsList.map((m) => ({ month: m, ...byMonth.get(m)! }))
}

export interface MonthlyCashflowPoint {
  ym: string
  label: string
  invested: number
  withdrawn: number
}

/**
 * Per-month gross investment (buys/SIPs > 0) and withdrawal (redemptions < 0 as positive ₹)
 * across the requested horizon (`months` count or `'all'` from earliest transaction).
 */
export function monthlyCashflowSeries(
  holdings: Holding[],
  months: number | 'all',
  asOf = new Date(),
): MonthlyCashflowPoint[] {
  const byMonth = new Map<string, { invested: number; withdrawn: number }>()
  let minYm = ''
  let maxYm = `${asOf.getFullYear()}-${String(asOf.getMonth() + 1).padStart(2, '0')}`

  for (const h of holdings) {
    for (const t of h.transactions ?? []) {
      const ym = t.date?.slice(0, 7)
      if (!ym || ym.length !== 7) continue
      if (!minYm || ym < minYm) minYm = ym
      if (ym > maxYm) maxYm = ym
      const row = byMonth.get(ym) ?? { invested: 0, withdrawn: 0 }
      if (t.amount > 0) row.invested += t.amount
      else if (t.amount < 0) row.withdrawn += Math.abs(t.amount)
      byMonth.set(ym, row)
    }
  }

  const ymList: string[] = []
  if (months === 'all') {
    if (!minYm) return []
    const [sy, sm] = minYm.split('-').map(Number)
    const [ey, em] = maxYm.split('-').map(Number)
    let y = sy
    let m = sm
    while (y < ey || (y === ey && m <= em)) {
      ymList.push(`${y}-${String(m).padStart(2, '0')}`)
      m += 1
      if (m > 12) {
        m = 1
        y += 1
      }
    }
  } else {
    for (let i = 0; i < months; i++) {
      const d = new Date(asOf.getFullYear(), asOf.getMonth() - (months - 1 - i), 1)
      ymList.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`)
    }
  }

  return ymList.map((ym) => {
    const [y, m] = ym.split('-').map(Number)
    const d = new Date(y, m - 1, 1)
    const label = d.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' })
    const row = byMonth.get(ym)
    return {
      ym,
      label,
      invested: row?.invested ?? 0,
      withdrawn: row?.withdrawn ?? 0,
    }
  })
}

/** Normalise a series to 100 at its first point (for benchmark comparison). */
export function normalizeTo100(points: SeriesPoint[]): SeriesPoint[] {
  if (points.length === 0 || points[0].y === 0) return points
  const base = points[0].y
  return points.map((p) => ({ x: p.x, y: (p.y / base) * 100 }))
}

/**
 * Time-Weighted Return (TWR) index (base 100) from units held × daily NAV moves.
 * Each day's return values the units held at the previous date at both the previous
 * and current NAV, so SIP deposits, new fund additions, and redemptions are
 * excluded by construction without cash-flow timing mismatches.
 */
export function twrSeries(
  holdings: Holding[],
  rawHistories: Record<number, NavPoint[]>,
): SeriesPoint[] {
  const withUnits = holdings.filter(
    (h) => h.schemeCode != null && ((h.units ?? 0) > 0 || (h.transactions ?? []).length > 0),
  )
  if (withUnits.length === 0) return []
  // Fault 29: TWR is return-based, so clean each NAV series once — a 100x
  // restatement must not permanently jump the index (and with it the
  // drawdown / rolling returns read off it).
  const histories: Record<number, NavPoint[]> = {}
  for (const h of withUnits) {
    const code = h.schemeCode as number
    if (!histories[code]) histories[code] = cleanNavHistory(rawHistories[code] ?? [])
  }

  const datesSet = new Set<string>()
  for (const h of withUnits) {
    for (const p of histories[h.schemeCode as number] ?? []) datesSet.add(p.date)
  }
  const dates = [...datesSet].sort()
  if (dates.length === 0) return []

  const out: SeriesPoint[] = []
  let index = 100
  let prevDate = ''

  for (const date of dates) {
    if (!prevDate) {
      let hasValue = false
      for (const h of withUnits) {
        if (unitsOnDate(h, date) > 0 && navOnOrBefore(histories[h.schemeCode as number] ?? [], date) != null) {
          hasValue = true
          break
        }
      }
      if (hasValue) {
        out.push({ x: toMs(date), y: index })
        prevDate = date
      }
      continue
    }

    let prevVal = 0
    let currVal = 0
    for (const h of withUnits) {
      const heldPrev = unitsOnDate(h, prevDate)
      if (heldPrev <= 0) continue
      const hist = histories[h.schemeCode as number] ?? []
      const navPrev = navOnOrBefore(hist, prevDate)
      const navCurr = navOnOrBefore(hist, date)
      if (navPrev != null && navPrev > 0 && navCurr != null && navCurr > 0) {
        prevVal += heldPrev * navPrev
        currVal += heldPrev * navCurr
      }
    }

    if (prevVal > 0 && currVal > 0) {
      index = index * (currVal / prevVal)
    }
    out.push({ x: toMs(date), y: index })
    prevDate = date
  }
  return out
}

/** Rolling return (%) over a window, from a value series. */
export function rollingReturns(points: SeriesPoint[], windowDays = 365): SeriesPoint[] {
  const out: SeriesPoint[] = []
  const ms = windowDays * 24 * 3600 * 1000
  for (let i = 0; i < points.length; i++) {
    const past = points.find((p) => p.x <= points[i].x - ms)
    const anchor = points.filter((p) => p.x <= points[i].x - ms).pop() ?? past
    if (anchor && anchor.y > 0) out.push({ x: points[i].x, y: ((points[i].y - anchor.y) / anchor.y) * 100 })
  }
  return out
}

/** Drawdown (%) from the running peak, from a value series. */
export function drawdownSeries(points: SeriesPoint[]): SeriesPoint[] {
  let peak = -Infinity
  return points.map((p) => {
    peak = Math.max(peak, p.y)
    return { x: p.x, y: peak > 0 ? ((p.y - peak) / peak) * 100 : 0 }
  })
}

/** Categorical palette for funds/goals — theme tokens (index.css), each
 *  >=4.5:1 against the card surface in both themes. Fixed hexes failed
 *  this in light theme (gold/green/amber on white were ~2-3:1). */
export const CHART_COLORS = [
  'var(--chart-cat-1)',
  'var(--chart-cat-2)',
  'var(--chart-cat-3)',
  'var(--chart-cat-4)',
  'var(--chart-cat-5)',
  'var(--chart-cat-6)',
  'var(--chart-cat-7)',
  'var(--chart-cat-8)',
  'var(--chart-cat-9)',
  'var(--chart-cat-10)',
]

export function toMs(date: string): number {
  return new Date(date + 'T00:00:00').getTime()
}
