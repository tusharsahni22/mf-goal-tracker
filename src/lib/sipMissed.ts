import { localDateString } from './format'
import { isStpDescription, nextInstalmentDate, totalMonthlySip } from './sips'
import type { Holding, SipEntry } from './types'

const EXCLUDED_KEY = 'mf-goal-tracker-excluded-sips'

export function getExcludedSipIds(): string[] {
  try {
    const raw = localStorage.getItem(EXCLUDED_KEY)
    const parsed = raw ? (JSON.parse(raw) as unknown) : []
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

export function setSipExcluded(holdingId: string, excluded: boolean): string[] {
  const cur = new Set(getExcludedSipIds())
  if (excluded) cur.add(holdingId)
  else cur.delete(holdingId)
  const next = [...cur]
  try {
    localStorage.setItem(EXCLUDED_KEY, JSON.stringify(next))
  } catch {
    // ignore
  }
  return next
}

export type SipMatchStatus = 'done' | 'missed' | 'due-today' | 'upcoming' | 'unknown'

export interface SipCheckItem {
  sip: SipEntry
  /** The instalment being checked (most recent expected date). */
  expectedDate: string
  /** Next instalment still to come — what "next 30 days" lists show.
   *  Never a past Done date: a paid instalment rolls to the next one. */
  nextDueDate: string
  status: SipMatchStatus
  receivedDate: string | null
  receivedAmount: number | null
  catchUpLumpSum: number
  catchUpSpread4: number
}

export interface MissedSipSummary {
  items: SipCheckItem[]
  missed: SipCheckItem[]
  staleCas: boolean
  casAgeDays: number | null
  totalMonthlyCommitment: number
}

function addDaysIso(iso: string, delta: number): string {
  const d = new Date(`${iso}T00:00:00`)
  d.setDate(d.getDate() + delta)
  return localDateString(d)
}

function daysBetween(aIso: string, bIso: string): number {
  const a = new Date(`${aIso}T00:00:00`).getTime()
  const b = new Date(`${bIso}T00:00:00`).getTime()
  return Math.round((b - a) / 86_400_000)
}

export function detectMissedSips(
  holdings: Holding[],
  sips: SipEntry[],
  opts?: { asOf?: string; excludedHoldingIds?: string[] },
): MissedSipSummary {
  const asOf = opts?.asOf ?? localDateString()
  const excluded = new Set(opts?.excludedHoldingIds ?? getExcludedSipIds())

  let latestCasDate: string | null = null
  for (const h of holdings) {
    if (h.snapshotDate && (!latestCasDate || h.snapshotDate > latestCasDate)) {
      latestCasDate = h.snapshotDate
    }
    for (const t of h.transactions ?? []) {
      if (!latestCasDate || t.date > latestCasDate) latestCasDate = t.date
    }
  }

  const casAgeDays = latestCasDate ? Math.max(0, daysBetween(latestCasDate, asOf)) : null
  const staleCas = casAgeDays == null || casAgeDays > 35

  const activeSips = sips.filter((s) => s.active && s.amount > 0 && (!s.holdingId || !excluded.has(s.holdingId)))
  const yyyyMm = asOf.slice(0, 7)

  const items: SipCheckItem[] = activeSips.map((sip) => {
    const instalment = sip.instalmentAmount ?? sip.amount
    // Expected instalment: the stream's next expected date when known
    // (weekly/fortnightly/quarterly streams have no fixed day-of-month),
    // else this month's day-of-month for manual/monthly SIPs.
    const dayStr = String(Math.min(28, Math.max(1, sip.dayOfMonth))).padStart(2, '0')
    const expectedDate = sip.nextDueDate ?? `${yyyyMm}-${dayStr}`
    const h = holdings.find((x) => x.id === sip.holdingId)
    const txns = (h?.transactions ?? []).filter(
      (t) => t.amount > 0 && !isStpDescription(t.description),
    )

    const winStart = addDaysIso(expectedDate, -2)
    const winEnd = addDaysIso(expectedDate, 3)
    const match = txns.find((t) => {
      if (t.date < winStart || t.date > winEnd) return false
      const tol = Math.max(5, instalment * 0.01)
      return Math.abs(t.amount - instalment) <= tol
    })

    let status: SipMatchStatus
    if (match) {
      status = 'done'
    } else if (expectedDate > asOf) {
      status = 'upcoming'
    } else if (staleCas) {
      status = 'unknown'
    } else {
      const graceEnd = addDaysIso(expectedDate, 3)
      if (asOf > graceEnd && latestCasDate != null && latestCasDate >= expectedDate) {
        status = 'missed'
      } else if (asOf === expectedDate) {
        status = 'due-today'
      } else {
        status = 'upcoming'
      }
    }

    // Next instalment still to come: paid or past-expected streams roll
    // forward so lists never show a past Done date as "upcoming".
    let nextDueDate = status === 'done' ? nextInstalmentDate(expectedDate, sip.frequency) : expectedDate
    let guard = 0
    while (nextDueDate < asOf && status !== 'missed' && guard++ < 60) {
      nextDueDate = nextInstalmentDate(nextDueDate, sip.frequency)
    }

    return {
      sip,
      expectedDate,
      nextDueDate,
      status,
      receivedDate: match?.date ?? null,
      receivedAmount: match ? match.amount : null,
      catchUpLumpSum: instalment,
      catchUpSpread4: Math.ceil(instalment / 4 / 100) * 100,
    }
  })

  return {
    items,
    missed: items.filter((x) => x.status === 'missed'),
    staleCas,
    casAgeDays,
    // Monthly-normalised commitment (weekly x52/12 etc. — fault 19).
    totalMonthlyCommitment: totalMonthlySip(activeSips),
  }
}
