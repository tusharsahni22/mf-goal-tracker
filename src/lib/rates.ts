import type { InterestRateEntry, InterestRatesConfig } from './types'
import { STATUTORY_RATES } from './assets'
import { fmtDate, localDateString } from './format'

export function defaultInterestRates(): InterestRatesConfig {
  return {
    ppf: {
      rate: STATUTORY_RATES.ppf.ratePct,
      asOf: 'Oct–Dec 2026',
      lastChecked: '2026-12-12',
      nextReview: '2026-12-31',
    },
    epf: {
      rate: STATUTORY_RATES.epf.ratePct,
      asOf: 'FY 2025-26',
      lastChecked: '2026-12-12',
      nextReview: '2027-03-31',
    },
  }
}

export function resolveInterestRates(cfg?: InterestRatesConfig): InterestRatesConfig {
  const def = defaultInterestRates()
  return {
    ppf: cfg?.ppf ? { ...def.ppf, ...cfg.ppf } : def.ppf,
    epf: cfg?.epf ? { ...def.epf, ...cfg.epf } : def.epf,
  }
}

export function rateStale(entry: InterestRateEntry, today = localDateString()): boolean {
  return today > entry.nextReview && entry.lastChecked <= entry.nextReview
}

export function rateNote(key: 'ppf' | 'epf', entry: InterestRateEntry): string {
  return key === 'ppf'
    ? `Reviewed quarterly — next review ~${fmtDate(entry.nextReview)}`
    : 'Declared annually, usually March'
}

function addMonths(iso: string, months: number): string {
  const parts = iso.split('-').map(Number)
  if (parts.length !== 3 || parts.some(Number.isNaN)) return iso
  const [y, m, d] = parts
  const dt = new Date(y, m - 1 + months, 1)
  const last = new Date(dt.getFullYear(), dt.getMonth() + 1, 0).getDate()
  dt.setDate(Math.min(d, last))
  const yy = dt.getFullYear()
  const mm = String(dt.getMonth() + 1).padStart(2, '0')
  const dd = String(dt.getDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}

export function updateRateEntry(
  cfg: InterestRatesConfig | undefined,
  key: 'ppf' | 'epf',
  newRate: number,
  today = localDateString(),
): InterestRatesConfig {
  const resolved = resolveInterestRates(cfg)
  const cur = { ...resolved[key], rate: newRate, lastChecked: today }
  if (today > cur.nextReview) {
    const step = key === 'ppf' ? 3 : 12
    while (cur.nextReview < today) {
      cur.nextReview = addMonths(cur.nextReview, step)
    }
    const [y, m] = today.split('-').map(Number)
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    if (key === 'ppf') {
      const qStart = Math.floor((m - 1) / 3) * 3
      cur.asOf = `${months[qStart]}–${months[qStart + 2]} ${y}`
    } else {
      const fyStart = m >= 4 ? y : y - 1
      cur.asOf = `FY ${fyStart}-${String(fyStart + 1).slice(2)}`
    }
  }
  return { ...resolved, [key]: cur }
}
