/** Normalise -0 to 0 — Math.round(-0.4) is -0, which formats as "₹-0" / "-0.0%". */
const nz = (n: number): number => (n === 0 ? 0 : n)

export function inr(n: number): string {
  const rounded = Math.round(nz(n))
  if (rounded === 0) return '₹0'
  return (rounded < 0 ? '−₹' : '₹') + Math.abs(rounded).toLocaleString('en-IN')
}

export function signedInr(n: number): string {
  const rounded = Math.round(nz(n))
  if (rounded > 0) return `+₹${rounded.toLocaleString('en-IN')}`
  if (rounded < 0) return `−₹${Math.abs(rounded).toLocaleString('en-IN')}`
  return '₹0'
}

export function inrPrecise(n: number): string {
  const v = nz(n)
  return (
    (v < 0 ? '−₹' : '₹') +
    Math.abs(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  )
}

export function inrShort(n: number): string {
  const v = nz(n)
  const sign = v < 0 ? '−' : ''
  const abs = Math.abs(v)
  if (abs >= 1e7) return `${sign}₹${(abs / 1e7).toFixed(2)} Cr`
  if (abs >= 1e5) return `${sign}₹${(abs / 1e5).toFixed(2)} L`
  if (abs >= 1e3) return `${sign}₹${(abs / 1e3).toFixed(1)}k`
  return inr(v)
}

/**
 * Format a PERCENT value (0–100 scale) with a % sign. xirr() returns a decimal
 * (0.2077 = 20.77%), so XIRR call sites must pass `x * 100` — passing the raw
 * decimal shows "0.2%" instead of "20.8%" (bug fixed 30 Nov 2026).
 */
export function pct(n: number, digits = 1): string {
  // (-0.04).toFixed(1) is "-0.0" — collapse a rounded-to-zero value to plain 0.
  let s = n.toFixed(digits)
  if (Number(s) === 0) s = (0).toFixed(digits)
  return `${s}%`
}

/**
 * Device-local YYYY-MM-DD. The UTC slice of an ISO timestamp is yesterday in
 * IST evenings, so never use toISOString().slice(0, 10) for dates the user
 * reads or for "today" comparisons (Dec 2026 bugs: feed dated 30 Nov for
 * 1 Dec 02:00 IST actions; check-in streak never started).
 */
export function localDateString(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** Device-local YYYY-MM-DD, `days` days ago (e.g. a 30-day look-back cutoff). */
export function localDateDaysAgo(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() - days)
  return localDateString(d)
}

export function fmtDate(iso: string): string {
  if (!iso) return '—'
  const d = new Date(iso + 'T00:00:00')
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}

export function monthsUntil(targetDate: string, from = new Date()): number {
  const t = new Date(targetDate + 'T00:00:00')
  if (Number.isNaN(t.getTime())) return 0
  const start = new Date(from.getFullYear(), from.getMonth(), from.getDate())
  const days = (t.getTime() - start.getTime()) / 86_400_000
  return Math.max(0, Math.round(days / 30.4375))
}

/**
 * Monthly SIP needed to reach `gap` in `months` at `annualRate` (assumed return).
 * FV of an annuity-due: SIP = gap * r / ((1+r)^n - 1) / (1+r), r = monthly rate.
 * Falls back to gap / months when rate or months are 0. Illustrative only.
 */
export function sipNeeded(gap: number, months: number, annualRate = 0.1): number {
  if (gap <= 0) return 0
  if (months <= 0) return gap
  if (annualRate <= 0) return gap / months
  const r = annualRate / 12
  return (gap * r) / ((Math.pow(1 + r, months) - 1) * (1 + r))
}

export function uid(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}
