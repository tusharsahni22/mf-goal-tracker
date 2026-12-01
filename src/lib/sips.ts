import { localDateString, uid } from './format'
import type { Holding, SipEntry } from './types'

/**
 * Extract active SIPs from CAS transactions:
 * Looks for systematic/SIP descriptions or repeated equal-amount purchases in the last 90 days.
 */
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
        name: h.name,
        amount: Math.round(candidate.amount),
        dayOfMonth: Math.min(28, Math.max(1, day)),
        active: true,
        source: 'cas',
      })
      continue
    }

    // Fallback: two+ purchases of the exact same amount in the last 120 days
    const counts = new Map<number, { count: number; lastDate: string }>()
    for (const t of txns) {
      const amt = Math.round(t.amount)
      const cur = counts.get(amt)
      counts.set(amt, { count: (cur?.count ?? 0) + 1, lastDate: t.date })
    }
    for (const [amt, info] of counts.entries()) {
      if (info.count >= 2 && amt > 0) {
        const day = parseInt(info.lastDate.slice(8, 10), 10) || 1
        out.push({
          id: uid('sip'),
          holdingId: h.id,
          name: h.name,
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
