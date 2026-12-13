import type { Holding, Tx } from './types'

/**
 * Collect dated cashflows and matching current value for portfolio XIRR / real XIRR.
 * Excludes pending-NAV, ₹0-value, undated, and opening-balance-gap holdings so
 * missing purchase cashflows never inflate XIRR.
 */
export function completeCashflowsForXirr(holdings: Holding[]): {
  txns: Tx[]
  total: number
  /** Holdings whose cashflows are included / excluded — for honest scope labels. */
  included: number
  excluded: number
} {
  const txns: Tx[] = []
  let total = 0
  let included = 0
  let excluded = 0
  for (const h of holdings) {
    if (h.valuePending || Math.round(h.currentValue) <= 0) continue
    const hTxns = h.transactions ?? []
    if (hTxns.length > 0) {
      const txUnitsSum = hTxns.reduce((s, t) => s + (t.units ?? 0), 0)
      const hasOpeningGap = h.units != null && h.units > txUnitsSum + 0.05
      if (hasOpeningGap) {
        excluded += 1
        continue
      }
      txns.push(...hTxns)
      total += h.currentValue
      included += 1
    } else if (h.purchaseDate && h.invested > 0) {
      txns.push({ date: h.purchaseDate, amount: h.invested })
      total += h.currentValue
      included += 1
    } else {
      excluded += 1
    }
  }
  return { txns, total, included, excluded }
}

/**
 * XIRR by Newton–Raphson on dated cash flows.
 * `txns`: purchases/SIPs are negative (money out), redemptions positive.
 * `finalValue` + `finalDate`: current value treated as a redemption on that date.
 * Returns annualised rate as a decimal (0.0843 = 8.43%), or null if it cannot converge.
 */
function parseFlowDate(s: string): Date {
  if (!s) return new Date(NaN)
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return new Date(s.slice(0, 10) + 'T00:00:00')
  return new Date(s)
}

export function xirr(txns: Tx[], finalValue: number, finalDate: string): number | null {
  const flows: { date: Date; amount: number }[] = txns
    .map((t) => ({ date: parseFlowDate(t.date), amount: -Number(t.amount) }))
    .filter((f) => Number.isFinite(f.amount) && f.amount !== 0 && !Number.isNaN(f.date.getTime()))
  const end = parseFlowDate(finalDate)
  if (Number.isNaN(end.getTime()) || !Number.isFinite(finalValue) || finalValue <= 0) return null
  flows.push({ date: end, amount: finalValue })
  if (flows.length < 2) return null

  flows.sort((a, b) => a.date.getTime() - b.date.getTime())
  const d0 = flows[0].date.getTime()
  // Holdings younger than 7 days have too short a window for meaningful annualised XIRR (prevents -97% noise).
  if ((flows[flows.length - 1].date.getTime() - d0) / 86400000 < 7) return null
  const npv = (r: number) =>
    flows.reduce(
      (sum, f) => sum + f.amount / Math.pow(1 + r, (f.date.getTime() - d0) / 31557600000),
      0,
    )
  const dNpv = (r: number) =>
    flows.reduce(
      (sum, f) =>
        sum -
        ((f.date.getTime() - d0) / 31557600000) *
          f.amount /
          Math.pow(1 + r, (f.date.getTime() - d0) / 31557600000 + 1),
      0,
    )

  for (const startR of [0.1, 0.0, 0.25, -0.15]) {
    let r = startR
    for (let i = 0; i < 80; i++) {
      const v = npv(r)
      const d = dNpv(r)
      if (!Number.isFinite(v) || !Number.isFinite(d) || d === 0) break
      const next = r - v / d
      if (Math.abs(next - r) < 1e-7 && next > -0.9999 && next <= 100) return next
      r = next
      if (r <= -0.9999 || r > 100) break
    }
  }

  // Multi-bracket bisection fallback when Newton-Raphson overshoots or flows oscillate
  const grid = [-0.99, -0.95, -0.9, -0.8, -0.6, -0.4, -0.2, -0.1, 0, 0.05, 0.1, 0.15, 0.2, 0.3, 0.5, 1, 2, 5, 10, 50, 100]
  for (let g = 0; g < grid.length - 1; g++) {
    let lo = grid[g]
    let hi = grid[g + 1]
    let fLo = npv(lo)
    const fHi = npv(hi)
    if (!Number.isFinite(fLo) || !Number.isFinite(fHi) || fLo * fHi > 0) continue
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2
      const fMid = npv(mid)
      if (!Number.isFinite(fMid)) break
      if (Math.abs(fMid) < 1e-6 || (hi - lo) / 2 < 1e-7) return mid
      if (fLo * fMid <= 0) {
        hi = mid
      } else {
        lo = mid
        fLo = fMid
      }
    }
    return (lo + hi) / 2
  }
  return null
}
