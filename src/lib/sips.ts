import { localDateString, uid } from './format'
import type { Holding, SipEntry } from './types'

/**
 * Extract active SIPs from CAS transactions:
 * Looks for systematic/SIP descriptions or repeated equal-amount purchases in the last 90 days.
 */
export function cleanSipFundName(name: string): string {
  return name.replace(/(\d)(Index\b)/g, '$1 $2')
}

export function extractSipsFromHoldings(holdings: Holding[], asOfDate = new Date()): SipEntry[] {
  const cutoff = new Date(asOfDate)
  cutoff.setDate(cutoff.getDate() - 120)
  const cutoffIso = localDateString(cutoff)
  const out: SipEntry[] = []

  for (const h of holdings) {
    const txns = (h.transactions ?? [])
      .filter((t) => t.amount > 0 && t.date >= cutoffIso)
      .sort((a, b) => a.date.localeCompare(b.date))
    if (txns.length === 0) continue

    const sipTxns = txns.filter((t) => /systematic|sip/i.test(t.description ?? ''))
    const candidate = sipTxns[sipTxns.length - 1]
    if (candidate) {
      const day = parseInt(candidate.date.slice(8, 10), 10) || 1
      out.push({
        id: uid('sip'),
        holdingId: h.id,
        name: cleanSipFundName(h.name),
        amount: Math.round(candidate.amount),
        dayOfMonth: Math.min(28, Math.max(1, day)),
        active: true,
        source: 'cas',
      })
      continue
    }

    // Fallback: repeated equal-amount purchases that follow a regular SIP-like cadence
    // (either 3+ purchases with median gap 5-35 days, or 2 purchases ~1 month apart [25-35 days]).
    // This avoids mistaking two irregular lump-sum transfers (e.g. ₹49,998) for a monthly SIP.
    const byAmt = new Map<number, string[]>()
    for (const t of txns) {
      const amt = Math.round(t.amount)
      if (amt <= 0) continue
      const dates = byAmt.get(amt) ?? []
      dates.push(t.date)
      byAmt.set(amt, dates)
    }
    for (const [amt, rawDates] of byAmt.entries()) {
      const uniqueDates = Array.from(new Set(rawDates)).sort()
      if (uniqueDates.length < 2) continue
      const gaps: number[] = []
      for (let i = 1; i < uniqueDates.length; i++) {
        gaps.push(daysBetweenIso(uniqueDates[i - 1], uniqueDates[i]))
      }
      gaps.sort((a, b) => a - b)
      const mid = Math.floor(gaps.length / 2)
      const medianGap = gaps.length % 2 === 1 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2
      const looksLikeSip =
        uniqueDates.length >= 3
          ? medianGap >= 5 && medianGap <= 35
          : medianGap >= 25 && medianGap <= 35
      if (looksLikeSip) {
        const lastDate = uniqueDates[uniqueDates.length - 1]
        const day = parseInt(lastDate.slice(8, 10), 10) || 1
        out.push({
          id: uid('sip'),
          holdingId: h.id,
          name: cleanSipFundName(h.name),
          amount: amt,
          dayOfMonth: Math.min(28, Math.max(1, day)),
          active: true,
          source: 'cas',
        })
        break
      }
    }
  }
  return out
}

export function totalMonthlySip(sips: SipEntry[]): number {
  return sips.filter((s) => s.active).reduce((sum, s) => sum + Math.max(0, s.amount), 0)
}

export interface UpcomingSip {
  sip: SipEntry
  dueDate: string // YYYY-MM-DD
  daysAway: number
}

/** Upcoming active SIPs due within the next 30 days from `fromDate`. */
export function upcomingSipsNext30Days(sips: SipEntry[], fromDate = new Date()): UpcomingSip[] {
  const start = new Date(fromDate.getFullYear(), fromDate.getMonth(), fromDate.getDate())
  const end = new Date(start)
  end.setDate(end.getDate() + 30)

  const out: UpcomingSip[] = []
  for (const s of sips) {
    if (!s.active || s.amount <= 0) continue
    const day = Math.min(28, Math.max(1, s.dayOfMonth))
    let candidate = new Date(start.getFullYear(), start.getMonth(), day)
    if (candidate < start) {
      candidate = new Date(start.getFullYear(), start.getMonth() + 1, day)
    }
    if (candidate <= end) {
      const daysAway = Math.round((candidate.getTime() - start.getTime()) / (24 * 3600 * 1000))
      const dueDate = `${candidate.getFullYear()}-${String(candidate.getMonth() + 1).padStart(2, '0')}-${String(candidate.getDate()).padStart(2, '0')}`
      out.push({ sip: s, dueDate, daysAway })
    }
  }
  return out.sort((a, b) => a.dueDate.localeCompare(b.dueDate))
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
      .filter((t) => t.amount > 0)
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
    } else if (buys.some((t) => /systematic|sip/i.test(t.description ?? ''))) {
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
