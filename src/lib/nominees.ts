import type { Holding } from './types'

const NOMINEES_KEY = 'mf-goal-tracker-nominees'

export type NomineeMap = Record<string, string>

export function normalizeFolioKey(folio: string | undefined): string {
  return (folio ?? '').replace(/\s+/g, '').trim()
}

export function maskFolio(folio: string | undefined): string {
  const clean = normalizeFolioKey(folio)
  if (!clean) return 'No folio'
  return `…${clean.slice(-4)}`
}

export function getNominees(): NomineeMap {
  try {
    const raw = localStorage.getItem(NOMINEES_KEY)
    return raw ? (JSON.parse(raw) as NomineeMap) : {}
  } catch {
    return {}
  }
}

export function saveNominee(folio: string, name: string): NomineeMap {
  const key = normalizeFolioKey(folio)
  const map = getNominees()
  const trimmed = name.trim()
  if (key) {
    if (trimmed) map[key] = trimmed
    else delete map[key]
  }
  try {
    localStorage.setItem(NOMINEES_KEY, JSON.stringify(map))
  } catch {
    // ignore
  }
  return map
}

/**
 * The nominee to display/check for one holding (fault 41): the CAS
 * folio map first, then the nominee typed in Edit holding. Detail,
 * Money Saver and Family view must all use this — the detail screen
 * used to read the CAS map only, so a typed nominee still showed
 * "Missing" there while Money Saver counted it as recorded.
 */
export function nomineeForHolding(
  holding: Pick<Holding, 'folio' | 'nominee'>,
  nominees: NomineeMap,
): string | null {
  const key = normalizeFolioKey(holding.folio ?? undefined)
  const fromMap = key
    ? (nominees[key] ?? nominees[key.replace(/\/0+$/, '')])?.trim() || null
    : null
  return fromMap ?? (holding.nominee?.trim() || null)
}

export interface GroupedFolio {
  folioKey: string
  maskedFolio: string
  funds: string[]
  totalValue: number
  nominee: string | null
}

export function groupFoliosForFamily(holdings: Holding[], nominees: NomineeMap): GroupedFolio[] {
  const map = new Map<string, GroupedFolio>()
  for (const h of holdings) {
    if (h.valuePending || Math.round(h.currentValue) <= 0) continue
    const key = normalizeFolioKey(h.folio ?? undefined) || h.id
    const existing = map.get(key)
    const nominee = nomineeForHolding(h, nominees)
    if (existing) {
      if (!existing.funds.includes(h.name)) existing.funds.push(h.name)
      existing.totalValue += h.currentValue
      if (!existing.nominee && nominee) existing.nominee = nominee
    } else {
      map.set(key, {
        folioKey: key,
        maskedFolio: h.folio ? maskFolio(h.folio) : 'Manual',
        funds: [h.name],
        totalValue: h.currentValue,
        nominee,
      })
    }
  }
  return [...map.values()].sort((a, b) => b.totalValue - a.totalValue)
}
