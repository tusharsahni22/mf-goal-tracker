import { localDateString } from './format'
import type { Holding, SipEntry } from './types'

/**
 * SIP detection (fault 19).
 *
 * A stream is only an active SIP when ALL of these hold:
 * - at least 2 instalments of the same amount (one systematic purchase —
 *   e.g. a stopped SIP's last instalment — is not an active SIP);
 * - the instalments follow a recognisable cadence (weekly / fortnightly /
 *   monthly / quarterly), detected from the median gap;
 * - it has not expired: today is within ~45 days after the last expected
 *   instalment (last instalment + one cadence interval).
 *
 * Separate streams on the same holding (different amounts and/or dates)
 * are detected and summed separately. STP-in rows (systematic transfer /
 * STP) never count as SIP instalments.
 *
 * `SipEntry.amount` is the MONTHLY-normalised amount (weekly x52/12,
 * fortnightly x26/12, quarterly /3) so every screen that sums `amount`
 * gets a true monthly commitment. The per-instalment figure lives in
 * `instalmentAmount`.
 */

export type SipFrequency = 'weekly' | 'fortnightly' | 'monthly' | 'quarterly'

declare module './types' {
  interface SipEntry {
    /** Per-instalment amount (amount is monthly-normalised). */
    instalmentAmount?: number
    frequency?: SipFrequency
    /** Most recent instalment seen in the statement (YYYY-MM-DD). */
    lastInstalmentDate?: string
    /** Next expected instalment date (YYYY-MM-DD); may be in the past if
     *  the instalment is missing from the latest statement. */
    nextDueDate?: string
  }
}

export function cleanSipFundName(name: string): string {
  return name.replace(/(\d)(Index\b)/g, '$1 $2')
}

/** STP-in is a transfer between schemes, not fresh SIP money. */
export function isStpDescription(description: string | undefined | null): boolean {
  return /systematic\s+transfer|\bstp\b/i.test(description ?? '')
}

function isSipDescription(description: string | undefined | null): boolean {
  return /systematic|\bsip\b/i.test(description ?? '') && !isStpDescription(description)
}

const CADENCE: Record<
  SipFrequency,
  { minGap: number; maxGap: number; monthlyFactor: number; label: string }
> = {
  weekly: { minGap: 5, maxGap: 10, monthlyFactor: 52 / 12, label: 'Weekly' },
  fortnightly: { minGap: 11, maxGap: 20, monthlyFactor: 26 / 12, label: 'Fortnightly' },
  monthly: { minGap: 21, maxGap: 45, monthlyFactor: 1, label: 'Monthly' },
  quarterly: { minGap: 71, maxGap: 120, monthlyFactor: 1 / 3, label: 'Quarterly' },
}

export function sipFrequencyLabel(f: SipFrequency | undefined): string {
  return f ? CADENCE[f].label : 'Monthly'
}

function classifyCadence(medianGap: number): SipFrequency | null {
  for (const f of Object.keys(CADENCE) as SipFrequency[]) {
    if (medianGap >= CADENCE[f].minGap && medianGap <= CADENCE[f].maxGap) return f
  }
  return null
}

function addDaysIso(iso: string, delta: number): string {
  const d = new Date(`${iso}T00:00:00`)
  d.setDate(d.getDate() + delta)
  return localDateString(d)
}

/** Add whole months, clamping the day to 28 so Feb never overflows. */
function addMonthsIso(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  const total = y * 12 + (m - 1) + months
  const ny = Math.floor(total / 12)
  const nm = (total % 12) + 1
  return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(28, d)).padStart(2, '0')}`
}

/** Date of the instalment one cadence step after `iso`. */
export function nextInstalmentDate(iso: string, frequency: SipFrequency | undefined): string {
  switch (frequency) {
    case 'weekly':
      return addDaysIso(iso, 7)
    case 'fortnightly':
      return addDaysIso(iso, 14)
    case 'quarterly':
      return addMonthsIso(iso, 3)
    default:
      return addMonthsIso(iso, 1)
  }
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

export function extractSipsFromHoldings(holdings: Holding[], asOfDate = new Date()): SipEntry[] {
  const asOfIso = localDateString(asOfDate)
  // Long look-back so quarterly streams (and the expiry rule) have history;
  // expiry below decides what is still active, not the window.
  const cutoffIso = addDaysIso(asOfIso, -540)
  const out: SipEntry[] = []

  for (const h of holdings) {
    const txns = (h.transactions ?? [])
      .filter(
        (t) =>
          t.amount > 0 &&
          t.date >= cutoffIso &&
          t.date <= asOfIso &&
          !isStpDescription(t.description),
      )
      .sort((a, b) => a.date.localeCompare(b.date))
    if (txns.length < 2) continue

    // One stream per instalment amount: Rs5,000 + Rs3,000 SIPs on the same
    // holding are two streams and both count.
    const byAmount = new Map<number, { dates: string[]; labelled: number }>()
    for (const t of txns) {
      const amt = Math.round(t.amount)
      if (amt <= 0) continue
      const entry = byAmount.get(amt) ?? { dates: [], labelled: 0 }
      entry.dates.push(t.date)
      if (isSipDescription(t.description)) entry.labelled += 1
      byAmount.set(amt, entry)
    }

    for (const [amt, { dates, labelled }] of byAmount.entries()) {
      if (dates.length < 2) continue
      // Cadence from the most recent instalments (an old amount/cadence
      // change should not poison the current stream's rhythm).
      const recent = dates.slice(-6)
      const gaps: number[] = []
      for (let i = 1; i < recent.length; i++) {
        const gap = daysBetweenIso(recent[i - 1], recent[i])
        if (gap > 0) gaps.push(gap)
      }
      if (gaps.length === 0) continue
      const frequency = classifyCadence(median(gaps))
      if (!frequency) continue
      // Unlabelled repeats must actually follow the cadence: at least half
      // the recent gaps inside the band. (Two lump sums 3 days apart have
      // no cadence at all and never reach here.)
      const inBand = gaps.filter(
        (g) => g >= CADENCE[frequency].minGap && g <= CADENCE[frequency].maxGap,
      ).length
      if (labelled < 2 && inBand * 2 < gaps.length) continue

      const lastDate = dates[dates.length - 1]
      const nextDueDate = nextInstalmentDate(lastDate, frequency)
      // Expire ~45 days after the last expected instalment.
      if (asOfIso > addDaysIso(nextDueDate, 45)) continue

      // Anchor day = the most common instalment day (clamped to 28), NOT
      // the last instalment's day: a weekend/holiday shift (5th -> 7th)
      // must not mint a new id and orphan buy-list done-ticks (fault 37).
      const dayCounts = new Map<number, number>()
      for (const d of recent) {
        const dd = Math.min(28, Math.max(1, parseInt(d.slice(8, 10), 10) || 1))
        dayCounts.set(dd, (dayCounts.get(dd) ?? 0) + 1)
      }
      const day = [...dayCounts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 1
      out.push({
        // Stable id (holding + amount + cadence + anchor day) so buy-list
        // done-ticks and exclusions survive re-extraction.
        id: `sip-${h.id}-${amt}-${frequency}-${day}`,
        holdingId: h.id,
        name: cleanSipFundName(h.name),
        amount: Math.round(amt * CADENCE[frequency].monthlyFactor),
        instalmentAmount: amt,
        frequency,
        lastInstalmentDate: lastDate,
        nextDueDate,
        dayOfMonth: day,
        active: true,
        source: 'cas',
      })
    }
  }
  return out.sort((a, b) =>
    (a.nextDueDate ?? '').localeCompare(b.nextDueDate ?? '') || a.name.localeCompare(b.name),
  )
}

export function totalMonthlySip(sips: SipEntry[]): number {
  return sips.filter((s) => s.active).reduce((sum, s) => sum + Math.max(0, s.amount), 0)
}

export interface UpcomingSip {
  sip: SipEntry
  dueDate: string // YYYY-MM-DD
  daysAway: number
  /** Per-instalment amount due on dueDate. */
  amount: number
}

/**
 * Every instalment due in the next 30 days (today .. today+30), one entry
 * per instalment — a weekly SIP contributes 4-5 entries. The Home headline
 * sums exactly these entries, so headline and list always agree. Past
 * (already-done or missed) dates never appear: a stream whose expected
 * date has passed rolls forward to its next future instalment (missed
 * instalments are reported separately by detectMissedSips).
 */
export function upcomingSipsNext30Days(sips: SipEntry[], fromDate = new Date()): UpcomingSip[] {
  const startIso = localDateString(fromDate)
  const endIso = addDaysIso(startIso, 30)
  const out: UpcomingSip[] = []

  for (const s of sips) {
    if (!s.active || s.amount <= 0) continue
    const instalment = s.instalmentAmount ?? s.amount
    let due = s.nextDueDate
    if (!due) {
      const day = Math.min(28, Math.max(1, s.dayOfMonth))
      due = `${startIso.slice(0, 8)}${String(day).padStart(2, '0')}`
      if (due < startIso) due = addMonthsIso(due, 1)
    }
    // Roll past expected dates forward to the next future instalment.
    let guard = 0
    while (due < startIso && guard++ < 60) due = nextInstalmentDate(due, s.frequency)
    guard = 0
    while (due <= endIso && guard++ < 10) {
      out.push({ sip: s, dueDate: due, daysAway: daysBetweenIso(startIso, due), amount: instalment })
      due = nextInstalmentDate(due, s.frequency)
    }
  }
  return out.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.sip.name.localeCompare(b.sip.name))
}

export type OrderFrequency = 'daily' | 'weekly' | 'fortnightly' | 'monthly' | 'quarterly' | 'none'

export interface RefreshReminderInfo {
  frequency: OrderFrequency
  frequencyLabel: string
  matchingHoldingsCount: number
  latestOrderDate: string | null
  orderPossiblyDue: boolean
  navStale: boolean
  shouldShow: boolean
}

const FREQ_META: Record<Exclude<OrderFrequency, 'none'>, { rank: number; intervalDays: number; label: string }> = {
  daily: { rank: 1, intervalDays: 1, label: 'daily' },
  weekly: { rank: 2, intervalDays: 7, label: 'weekly' },
  fortnightly: { rank: 3, intervalDays: 14, label: 'fortnightly' },
  monthly: { rank: 4, intervalDays: 31, label: 'monthly' },
  quarterly: { rank: 5, intervalDays: 92, label: 'quarterly' },
}

function classifyGapDays(medianGap: number): OrderFrequency {
  if (medianGap <= 2) return 'daily'
  if (medianGap <= 10) return 'weekly'
  if (medianGap <= 18) return 'fortnightly'
  if (medianGap <= 40) return 'monthly'
  if (medianGap <= 105) return 'quarterly'
  return 'none'
}

function daysBetweenIso(fromIso: string, toIso: string): number {
  const a = new Date(`${fromIso}T00:00:00`).getTime()
  const b = new Date(`${toIso}T00:00:00`).getTime()
  return Math.round((b - a) / 86_400_000)
}

/**
 * Inspect order history across holdings to detect recurring purchase frequency
 * (daily / weekly / fortnightly / monthly / quarterly) and determine whether
 * live NAV prices or a fresh CAS/order sync should be prompted on Home.
 */
export function analyzeRefreshReminder(
  holdings: Holding[],
  lastNavRefresh?: string | null,
  asOfDate = new Date(),
): RefreshReminderInfo {
  if (holdings.length === 0) {
    return {
      frequency: 'none',
      frequencyLabel: '',
      matchingHoldingsCount: 0,
      latestOrderDate: null,
      orderPossiblyDue: false,
      navStale: false,
      shouldShow: false,
    }
  }

  const todayIso = localDateString(asOfDate)
  const cutoff = new Date(asOfDate)
  cutoff.setDate(cutoff.getDate() - 365)
  const cutoffIso = localDateString(cutoff)

  let bestFreq: OrderFrequency = 'none'
  let matchingHoldingsCount = 0
  let latestCadenceOrderDate: string | null = null
  let overallLatestOrderDate: string | null = null

  for (const h of holdings) {
    const buys = (h.transactions ?? [])
      .filter((t) => t.amount > 0 && !isStpDescription(t.description))
      .sort((a, b) => a.date.localeCompare(b.date))
    if (buys.length === 0) continue

    const lastBuyDate = buys[buys.length - 1].date
    if (!overallLatestOrderDate || lastBuyDate > overallLatestOrderDate) {
      overallLatestOrderDate = lastBuyDate
    }

    const recentDates = Array.from(
      new Set(buys.filter((t) => t.date >= cutoffIso).map((t) => t.date)),
    ).slice(-6)

    let detected: OrderFrequency = 'none'
    if (recentDates.length >= 2) {
      const gaps: number[] = []
      for (let i = 1; i < recentDates.length; i++) {
        const gap = daysBetweenIso(recentDates[i - 1], recentDates[i])
        if (gap > 0) gaps.push(gap)
      }
      if (gaps.length > 0) {
        gaps.sort((a, b) => a - b)
        const mid = Math.floor(gaps.length / 2)
        const median = gaps.length % 2 === 1 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2
        detected = classifyGapDays(median)
      }
    } else if (buys.filter((t) => isSipDescription(t.description)).length >= 2) {
      detected = 'monthly'
    }

    if (detected === 'none') continue
    matchingHoldingsCount++

    if (
      bestFreq === 'none' ||
      FREQ_META[detected].rank < FREQ_META[bestFreq].rank
    ) {
      bestFreq = detected
      latestCadenceOrderDate = lastBuyDate
    } else if (
      detected === bestFreq &&
      (!latestCadenceOrderDate || lastBuyDate > latestCadenceOrderDate)
    ) {
      latestCadenceOrderDate = lastBuyDate
    }
  }

  const latestOrderDate = latestCadenceOrderDate ?? overallLatestOrderDate
  const orderPossiblyDue =
    bestFreq !== 'none' &&
    latestCadenceOrderDate != null &&
    daysBetweenIso(latestCadenceOrderDate, todayIso) >= FREQ_META[bestFreq].intervalDays

  let navStale = !lastNavRefresh
  if (lastNavRefresh) {
    const parsed = new Date(lastNavRefresh)
    if (Number.isNaN(parsed.getTime()) || localDateString(parsed) !== todayIso) {
      navStale = true
    }
  }
  if (holdings.some((h) => h.valuePending === true)) {
    navStale = true
  }

  return {
    frequency: bestFreq,
    frequencyLabel: bestFreq === 'none' ? '' : FREQ_META[bestFreq].label,
    matchingHoldingsCount,
    latestOrderDate,
    orderPossiblyDue,
    navStale,
    shouldShow: navStale || orderPossiblyDue,
  }
}
