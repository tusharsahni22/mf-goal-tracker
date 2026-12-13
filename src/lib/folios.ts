import type { Holding } from './types'

/**
 * THE folio-count rule (fault 52) — one rule on every screen.
 * Dashboard, More and Profile used three different rules and showed
 * 10/9/11 folios for the same user. The rule: mutual-fund holdings only
 * (a bank account reference stored in `folio` is not a folio), combined
 * holdings carry comma-joined folio numbers and each one counts, the
 * same folio number held across schemes counts once.
 */
export function countFolios(holdings: Pick<Holding, 'assetType' | 'folio'>[]): number {
  const set = new Set<string>()
  for (const h of holdings) {
    if ((h.assetType ?? 'mf') !== 'mf' || !h.folio) continue
    for (const part of h.folio.split(',')) {
      const trimmed = part.trim()
      if (trimmed) set.add(trimmed)
    }
  }
  return set.size
}

/** Remove any "· Folio …1234" fragment from a list-row tag (fault 53). */
export function stripFolioFromTag(tag: string): string {
  return tag.replace(/\s*·\s*Folio\s*…[^\s·]+/i, '')
}
