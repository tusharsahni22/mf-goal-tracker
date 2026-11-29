export function inr(n: number): string {
  return '₹' + Math.round(n).toLocaleString('en-IN')
}

export function inrPrecise(n: number): string {
  return (
    '₹' +
    n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  )
}

export function inrShort(n: number): string {
  if (Math.abs(n) >= 1e7) return `₹${(n / 1e7).toFixed(2)} Cr`
  if (Math.abs(n) >= 1e5) return `₹${(n / 1e5).toFixed(2)} L`
  if (Math.abs(n) >= 1e3) return `₹${(n / 1e3).toFixed(1)}k`
  return inr(n)
}

/**
 * Format a PERCENT value (0–100 scale) with a % sign. xirr() returns a decimal
 * (0.2077 = 20.77%), so XIRR call sites must pass `x * 100` — passing the raw
 * decimal shows "0.2%" instead of "20.8%" (bug fixed 30 Nov 2026).
 */
export function pct(n: number, digits = 1): string {
  return `${n.toFixed(digits)}%`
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
  const months =
    (t.getFullYear() - from.getFullYear()) * 12 +
    (t.getMonth() - from.getMonth()) +
    (t.getDate() >= from.getDate() ? 0 : -1)
  return Math.max(0, months)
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
