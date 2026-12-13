import { cleanNavHistory, type NavPoint } from './nav'

export type RebalanceFreq = 'never' | 'quarterly' | 'half-yearly' | 'yearly'

function annualisedVolatilityPct(history: NavPoint[]): number | null {
  if (history.length < 20) return null
  const rets: number[] = []
  for (let i = 1; i < history.length; i++) {
    if (history[i - 1].nav > 0) rets.push((history[i].nav - history[i - 1].nav) / history[i - 1].nav)
  }
  if (rets.length < 10) return null
  const mean = rets.reduce((s, r) => s + r, 0) / rets.length
  const variance = rets.reduce((s, r) => s + (r - mean) ** 2, 0) / (rets.length - 1)
  return Math.sqrt(variance) * Math.sqrt(252) * 100
}

function worstDrawdownPct(history: NavPoint[]): number | null {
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

/**
 * Pearson correlation coefficient between two equal-length return series.
 * V9: identical series → 1.00; exact opposite → -1.00.
 */
export function pearsonCorrelation(xs: number[], ys: number[]): number {
  const n = Math.min(xs.length, ys.length)
  if (n < 2) return 0
  let sx = 0
  let sy = 0
  for (let i = 0; i < n; i++) {
    sx += xs[i]
    sy += ys[i]
  }
  const mx = sx / n
  const my = sy / n
  let num = 0
  let dx = 0
  let dy = 0
  for (let i = 0; i < n; i++) {
    const ax = xs[i] - mx
    const ay = ys[i] - my
    num += ax * ay
    dx += ax * ax
    dy += ay * ay
  }
  const denom = Math.sqrt(dx * dy)
  if (denom === 0) return 0
  return num / denom
}

export function correlationMatrix(
  seriesList: { name: string; returns: number[] }[],
): { names: string[]; matrix: number[][] } {
  const names = seriesList.map((s) => s.name)
  const matrix = seriesList.map((a, i) =>
    seriesList.map((b, j) => (i === j ? 1 : pearsonCorrelation(a.returns, b.returns))),
  )
  return { names, matrix }
}

export interface GroupSimulationResult {
  cagrPct: number | null
  volatilityPct: number | null
  worstDrawdownPct: number | null
  sipInvested: number
  sipFinalValue: number
  syntheticHistory: NavPoint[]
}

/**
 * Simulate a weighted fund group: builds a normalised NAV curve (base 100) from
 * overlapping monthly points and runs a ₹10,000/month SIP with the chosen rebalance frequency.
 */
export function simulateFundGroup(
  members: { name: string; weightPct: number; history: NavPoint[] }[],
  rebalance: RebalanceFreq = 'yearly',
  monthlySip = 10_000,
): GroupSimulationResult {
  // Fault 29: clean each member's NAV series once — volatility,
  // drawdown, CAGR and the synthetic index must not read a 100x
  // restatement as a -99% crash.
  const active = members
    .filter((m) => m.weightPct > 0 && m.history.length >= 2)
    .map((m) => ({ ...m, history: cleanNavHistory(m.history) }))
    .filter((m) => m.history.length >= 2)
  if (active.length === 0) {
    return {
      cagrPct: null,
      volatilityPct: null,
      worstDrawdownPct: null,
      sipInvested: 0,
      sipFinalValue: 0,
      syntheticHistory: [],
    }
  }
  const totalW = active.reduce((s, m) => s + m.weightPct, 0)
  const weights = active.map((m) => m.weightPct / totalW)

  // Single-member fast path: matches that fund's exact own stats
  if (active.length === 1) {
    const h = active[0].history
    const first = h[0]
    const last = h[h.length - 1]
    const years =
      (new Date(last.date + 'T00:00:00').getTime() - new Date(first.date + 'T00:00:00').getTime()) /
      (365.25 * 24 * 3600 * 1000)
    const cagrPct = years > 0.1 && first.nav > 0 ? (Math.pow(last.nav / first.nav, 1 / years) - 1) * 100 : null

    // Monthly SIP on single fund
    const byMonth = new Map<string, NavPoint>()
    for (const p of h) {
      const ym = p.date.slice(0, 7)
      if (!byMonth.has(ym)) byMonth.set(ym, p)
    }
    const monthly = [...byMonth.values()].sort((a, b) => a.date.localeCompare(b.date))
    let units = 0
    for (const p of monthly) units += monthlySip / p.nav
    return {
      cagrPct,
      volatilityPct: annualisedVolatilityPct(h),
      worstDrawdownPct: worstDrawdownPct(h),
      sipInvested: monthly.length * monthlySip,
      sipFinalValue: units * last.nav,
      syntheticHistory: h,
    }
  }

  // Multi-member: align by YYYY-MM
  const monthMaps = active.map((m) => {
    const map = new Map<string, number>()
    for (const p of m.history) {
      const ym = p.date.slice(0, 7)
      if (!map.has(ym)) map.set(ym, p.nav)
    }
    return map
  })
  const commonMonths = [...monthMaps[0].keys()]
    .filter((ym) => monthMaps.every((mp) => mp.has(ym)))
    .sort()

  if (commonMonths.length < 2) {
    return {
      cagrPct: null,
      volatilityPct: null,
      worstDrawdownPct: null,
      sipInvested: 0,
      sipFinalValue: 0,
      syntheticHistory: [],
    }
  }

  // Simulate SIP + synthetic NAV index (base 100)
  const units = new Array(active.length).fill(0)
  const idxUnits = weights.map((w, i) => (100 * w) / monthMaps[i].get(commonMonths[0])!)
  const syntheticHistory: NavPoint[] = []

  const shouldRebalance = (mIdx: number): boolean => {
    if (mIdx === 0 || rebalance === 'never') return false
    if (rebalance === 'quarterly') return mIdx % 3 === 0
    if (rebalance === 'half-yearly') return mIdx % 6 === 0
    return mIdx % 12 === 0
  }

  for (let mIdx = 0; mIdx < commonMonths.length; mIdx++) {
    const ym = commonMonths[mIdx]
    const navs = monthMaps.map((mp) => mp.get(ym)!)

    // Rebalance if scheduled
    if (shouldRebalance(mIdx)) {
      const totalSipVal = units.reduce((s, u, i) => s + u * navs[i], 0)
      if (totalSipVal > 0) {
        for (let i = 0; i < active.length; i++) {
          units[i] = (totalSipVal * weights[i]) / navs[i]
        }
      }
      const totalIdxVal = idxUnits.reduce((s, u, i) => s + u * navs[i], 0)
      for (let i = 0; i < active.length; i++) {
        idxUnits[i] = (totalIdxVal * weights[i]) / navs[i]
      }
    }

    // Buy monthly SIP according to target weights
    for (let i = 0; i < active.length; i++) {
      units[i] += (monthlySip * weights[i]) / navs[i]
    }

    const idxVal = idxUnits.reduce((s, u, i) => s + u * navs[i], 0)
    syntheticHistory.push({ date: `${ym}-01`, nav: idxVal })
  }

  const lastNavs = monthMaps.map((mp) => mp.get(commonMonths[commonMonths.length - 1])!)
  const sipFinalValue = units.reduce((s, u, i) => s + u * lastNavs[i], 0)
  const first = syntheticHistory[0]
  const last = syntheticHistory[syntheticHistory.length - 1]
  const years = (commonMonths.length - 1) / 12
  const cagrPct = years > 0 ? (Math.pow(last.nav / first.nav, 1 / years) - 1) * 100 : null

  // Monthly volatility annualised by sqrt(12)
  const mRets: number[] = []
  for (let i = 1; i < syntheticHistory.length; i++) {
    mRets.push((syntheticHistory[i].nav - syntheticHistory[i - 1].nav) / syntheticHistory[i - 1].nav)
  }
  const mean = mRets.reduce((s, r) => s + r, 0) / Math.max(1, mRets.length)
  const vol =
    mRets.length > 1
      ? Math.sqrt(mRets.reduce((s, r) => s + (r - mean) ** 2, 0) / (mRets.length - 1)) * Math.sqrt(12) * 100
      : null

  return {
    cagrPct,
    volatilityPct: vol,
    worstDrawdownPct: worstDrawdownPct(syntheticHistory),
    sipInvested: commonMonths.length * monthlySip,
    sipFinalValue,
    syntheticHistory,
  }
}
