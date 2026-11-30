import type { NavPoint } from './nav'

export const BENCHMARK_NIFTY50_FUND = {
  schemeCode: 120716,
  name: 'UTI Nifty 50 Index Fund - Direct Plan - Growth',
} as const

export function planTypeOf(schemeName: string): 'Direct' | 'Regular' {
  return /\bdirect\b/i.test(schemeName) ? 'Direct' : 'Regular'
}

function addYearsISO(iso: string, deltaYears: number): string {
  const d = new Date(iso + 'T00:00:00')
  d.setFullYear(d.getFullYear() + deltaYears)
  return d.toISOString().slice(0, 10)
}

function navOnOrBefore(history: NavPoint[], date: string): NavPoint | null {
  let found: NavPoint | null = null
  for (const p of history) {
    if (p.date <= date) found = p
    else break
  }
  return found
}

/** Trailing CAGR (%) over `years` ending at the latest NAV. Returns null if history is shorter than `years`. */
export function trailingReturnPct(history: NavPoint[], years: 1 | 3 | 5): number | null {
  if (history.length < 2) return null
  const latest = history[history.length - 1]
  const startTarget = addYearsISO(latest.date, -years)
  if (history[0].date > startTarget) return null
  const startPt = navOnOrBefore(history, startTarget)
  if (!startPt || startPt.nav <= 0) return null
  const cagr = Math.pow(latest.nav / startPt.nav, 1 / years) - 1
  return cagr * 100
}

/** Rolling CAGR (%) computed from EVERY possible start month in `history`. */
export function allMonthlyRollingReturns(
  history: NavPoint[],
  windowYears: 1 | 3 | 5,
): { startDate: string; endDate: string; cagrPct: number }[] {
  if (history.length < 2) return []
  // Pick one NAV point per YYYY-MM (first available in that month)
  const byMonth = new Map<string, NavPoint>()
  for (const p of history) {
    const ym = p.date.slice(0, 7)
    if (!byMonth.has(ym)) byMonth.set(ym, p)
  }
  const monthly = [...byMonth.values()].sort((a, b) => a.date.localeCompare(b.date))
  const stepMonths = windowYears * 12
  const out: { startDate: string; endDate: string; cagrPct: number }[] = []
  for (let i = 0; i + stepMonths < monthly.length; i++) {
    const start = monthly[i]
    const end = monthly[i + stepMonths]
    if (start.nav > 0) {
      const cagr = Math.pow(end.nav / start.nav, 1 / windowYears) - 1
      out.push({ startDate: start.date, endDate: end.date, cagrPct: cagr * 100 })
    }
  }
  return out
}

/** Annualised volatility (%) from daily log/simple returns. */
export function annualisedVolatilityPct(history: NavPoint[]): number | null {
  if (history.length < 20) return null
  const rets: number[] = []
  for (let i = 1; i < history.length; i++) {
    if (history[i - 1].nav > 0) {
      rets.push((history[i].nav - history[i - 1].nav) / history[i - 1].nav)
    }
  }
  if (rets.length < 10) return null
  const mean = rets.reduce((s, r) => s + r, 0) / rets.length
  const variance = rets.reduce((s, r) => s + (r - mean) ** 2, 0) / (rets.length - 1)
  return Math.sqrt(variance) * Math.sqrt(252) * 100
}

/** Worst peak-to-trough drawdown (%) — returns negative or 0. */
export function worstDrawdownPct(history: NavPoint[]): number | null {
  if (history.length < 2) return null
  let peak = history[0].nav
  let worst = 0
  for (const p of history) {
    if (p.nav > peak) peak = p.nav
    if (peak > 0) {
      const dd = ((p.nav - peak) / peak) * 100
      if (dd < worst) worst = dd
    }
  }
  return worst
}

export function compareWithBenchmark(
  fundHistory: NavPoint[],
  benchHistory: NavPoint[],
  years: 1 | 3 | 5,
): { ok: true; fundPct: number; benchPct: number; excessPct: number } | { ok: false; reason: string } {
  if (benchHistory.length < 2) {
    return { ok: false, reason: 'Benchmark index fund NAV history could not be loaded.' }
  }
  const benchLatest = benchHistory[benchHistory.length - 1]
  const benchNeededStart = addYearsISO(benchLatest.date, -years)
  if (benchHistory[0].date > benchNeededStart) {
    return {
      ok: false,
      reason: `Benchmark fund is younger than ${years} year${years > 1 ? 's' : ''} (starts ${benchHistory[0].date}) — comparison refused instead of shortening the window.`,
    }
  }
  const fPct = trailingReturnPct(fundHistory, years)
  const bPct = trailingReturnPct(benchHistory, years)
  if (fPct == null) {
    return { ok: false, reason: `Selected fund does not have ${years} year${years > 1 ? 's' : ''} of NAV history.` }
  }
  if (bPct == null) {
    return { ok: false, reason: `Benchmark fund does not have ${years} year${years > 1 ? 's' : ''} of NAV history.` }
  }
  return { ok: true, fundPct: fPct, benchPct: bPct, excessPct: fPct - bPct }
}
