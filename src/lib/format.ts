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

/**
 * Fractional months until a target date — THE value for maths (fault 30).
 * Rounding to whole months first distorted near-term goals: 15 days read as
 * 0 months (SIP needed = the whole gap) and 44 vs 46 days flipped 1 → 2
 * months, halving the SIP needed overnight. Fractional months move smoothly
 * day by day, so every derived figure does too.
 */
export function monthsUntilFractional(targetDate: string, from = new Date()): number {
  const t = new Date(targetDate + 'T00:00:00')
  if (Number.isNaN(t.getTime())) return 0
  const start = new Date(from.getFullYear(), from.getMonth(), from.getDate())
  const days = (t.getTime() - start.getTime()) / 86_400_000
  return Math.max(0, days / 30.4375)
}

/**
 * Whole months until a target date — for DISPLAY only ("3 months left"),
 * always rounded UP so a goal 15 days away never reads "0 months" and every
 * screen rounds the same way (fault 30). Maths must use
 * monthsUntilFractional instead.
 */
export function monthsUntil(targetDate: string, from = new Date()): number {
  return Math.ceil(monthsUntilFractional(targetDate, from))
}

/** Display months for a fractional maths value: ceil, never below 0. */
export function displayMonths(fractionalMonths: number): number {
  return Math.max(0, Math.ceil(fractionalMonths))
}

/**
 * Add whole months to a date, clamping the day to the target month's last
 * day. Plain `new Date(y, m + n, 31)` overflows: 31 Jan + 1 month lands on
 * 3 Mar, so a finish date could jump a whole extra month (fault 30).
 */
export function addMonthsClamped(from: Date, months: number): Date {
  const whole = Math.trunc(months)
  const first = new Date(from.getFullYear(), from.getMonth() + whole, 1)
  const lastDay = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  return new Date(first.getFullYear(), first.getMonth(), Math.min(from.getDate(), lastDay))
}

/** ISO date `months` whole months from `from`, month-end clamped (fault 30). */
export function finishDateISO(months: number, from = new Date()): string | null {
  if (!Number.isFinite(months)) return null
  return localDateString(addMonthsClamped(from, months))
}

/**
 * Monthly SIP needed to reach `gap` in `months` at `annualRate` (assumed return).
 * FV of an annuity-due: SIP = gap * r / ((1+r)^n - 1) / (1+r), r = monthly rate.
 * Falls back to gap / months when rate or months are 0. Illustrative only.
 */
export function sipNeeded(gap: number, months: number, annualRate = 0.1): number {
  if (gap <= 0) return 0
  if (months <= 0) return gap
  // Under one month there is at most one instalment to pay, so the monthly
  // SIP can never need to exceed the gap itself (fractional-months maths,
  // fault 30 — the raw annuity formula overshoots past the gap as n → 0).
  if (annualRate <= 0) return Math.min(gap, gap / months)
  const r = annualRate / 12
  return Math.min(gap, (gap * r) / ((Math.pow(1 + r, months) - 1) * (1 + r)))
}

export function uid(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

/** Human time left: "2 months 15 days", long horizons "22 years 17 days". */
export function fmtTimeLeft(months: number): string {
  if (!Number.isFinite(months) || months <= 0) return 'due now'
  const totalDays = Math.round(months * 30.4375)
  const years = Math.floor(totalDays / 365.25)
  const remAfterYears = totalDays - Math.round(years * 365.25)
  const m = Math.floor(remAfterYears / 30.4375)
  const d = Math.max(0, remAfterYears - Math.round(m * 30.4375))
  const parts: string[] = []
  if (years > 0) parts.push(`${years} year${years === 1 ? '' : 's'}`)
  if (m > 0) parts.push(`${m} month${m === 1 ? '' : 's'}`)
  if (d > 0 || parts.length === 0) parts.push(`${d} day${d === 1 ? '' : 's'}`)
  return parts.join(' ') + ' left'
}
