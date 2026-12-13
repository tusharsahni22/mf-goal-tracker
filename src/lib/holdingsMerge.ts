import type { Allocations, Goal, Holding } from './types'
import { brokerDisplayName } from './broker'

/**
 * Plan variant of a scheme from its name (fault 28): Direct vs Regular and
 * Growth vs IDCW are different schemes with different NAVs — merging them
 * mixes units priced differently. Returns e.g. "direct|growth",
 * "regular|idcw-payout", "unknown|unknown" when the name says neither.
 */
export function planVariantOf(name: string): string {
  const n = ` ${name.toLowerCase()} `
  const plan = /\bdirect\b/.test(n) ? 'direct' : /\bregular\b/.test(n) ? 'regular' : 'unknown'
  const option = /\bidcw\b|\bdividend\b/.test(n)
    ? /reinvest/.test(n)
      ? 'idcw-reinvest'
      : /payout/.test(n)
        ? 'idcw-payout'
        : 'idcw'
    : /\bbonus\b/.test(n)
      ? 'bonus'
      : /\bgrowth\b/.test(n)
        ? 'growth'
        : 'unknown'
  return `${plan}|${option}`
}

/**
 * Grouping key for "same fund" combining (fault 28). Folios merge only when
 * they are the same scheme variant AND belong to the same household member:
 * - member: two members' folios of one scheme never merge.
 * - variant: Direct/Regular and Growth/IDCW never merge (see planVariantOf).
 * - base name: variant words and Demat markers stripped, so Demat and
 *   Non-Demat folios of the same scheme still match even if one folio has a
 *   scheme code and another does not yet.
 * combineSameHoldings additionally splits a group whose folios carry
 * conflicting scheme codes (the code is the definitive variant identity).
 */
export function normalizeFundKey(h: Holding): string {
  const cleaned = h.name
    .replace(/\(\s*(non[\s-]*)?demat\s*\)/gi, '')
    .replace(/([a-zA-Z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-zA-Z])/g, '$1 $2')
    .replace(/[-–—]+/g, ' ')
    .replace(/\b(direct|regular|plan|growth|idcw|dividend|payout|reinvestment|bonus|option)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
  return `member:${h.memberId ?? ''}|${planVariantOf(h.name)}|name:${cleaned}`
}

function groupHoldings(holdings: Holding[]): Holding[][] {
  const byKey = new Map<string, Holding[]>()
  for (const h of holdings) {
    const k = normalizeFundKey(h)
    const list = byKey.get(k)
    if (list) list.push(h)
    else byKey.set(k, [h])
  }
  const groups: Holding[][] = []
  for (const group of byKey.values()) {
    // Conflicting scheme codes inside one name group = different variants
    // the name parsing missed; split by code. Code-less folios join the
    // first coded sub-group (Demat/Non-Demat of the same scheme).
    const codes = [...new Set(group.map((h) => h.schemeCode).filter((c): c is number => c != null))]
    if (codes.length <= 1) {
      groups.push(group)
      continue
    }
    const byCode = new Map<number, Holding[]>()
    for (const h of group) {
      const code = h.schemeCode ?? codes[0]
      const list = byCode.get(code)
      if (list) list.push(h)
      else byCode.set(code, [h])
    }
    groups.push(...byCode.values())
  }
  return groups
}

export function countDuplicateGroups(holdings: Holding[]): number {
  return groupHoldings(holdings).filter((g) => g.length > 1).length
}

/**
 * Platform label covering ALL folios of a (possibly combined) holding
 * (fault 28): a combined row spanning Groww and INDmoney folios must read
 * "Groww + INDmoney", not just the primary folio's platform. Distinct
 * friendly names, in folio order; null when no folio names a platform.
 */
export function platformLabelForHoldings(holdings: Holding[]): string | null {
  const labels: string[] = []
  for (const h of holdings) {
    const label = brokerDisplayName(h.broker)
    if (label && !labels.includes(label)) labels.push(label)
  }
  return labels.length > 0 ? labels.join(' + ') : null
}

/** Header count that matches the rows actually shown (fault 28). */
export function holdingsCountLabel(shown: number, total: number, unit: string): string {
  return shown === total ? `${total} ${unit}` : `${shown} of ${total} ${unit} shown`
}

/** Empty-list heading that names the actual reason nothing shows (fault 28). */
export function noMatchHeading(query: string, filterActive: boolean): { title: string; sub: string } {
  const q = query.trim()
  if (q) {
    return {
      title: `No funds match “${q}”`,
      sub: filterActive
        ? 'Try a different search, or clear the category filter.'
        : 'Try a shorter fund, goal or platform name.',
    }
  }
  if (filterActive) {
    return { title: 'No funds in this filter', sub: 'Try a different category, or clear the filter.' }
  }
  return { title: 'No funds to show', sub: 'Add a fund or import a Detailed CAS to see holdings here.' }
}

/**
 * Merge duplicate holdings (e.g. Demat + Non-Demat folios of the same fund):
 * - Only same member + same plan variant folios merge (fault 28)
 * - Sums units, invested, currentValue
 * - Combines folios & transactions (sorted by date)
 * - Computes value-weighted goal allocation splits summing to ≤100%
 * - Broker label covers every folio's platform ("Groww + INDmoney")
 */
export function combineSameHoldings(
  holdings: Holding[],
  allocations: Allocations,
  goals: Goal[],
): { holdings: Holding[]; allocations: Allocations; idMap: Record<string, string> } {
  const nextHoldings: Holding[] = []
  const nextAllocations: Allocations = {}
  // Old holding id → merged holding id (identity for unmerged holdings), so
  // bucket members can be remapped through a combine instead of silently
  // pointing at holdings that no longer exist.
  const idMap: Record<string, string> = {}

  for (const group of groupHoldings(holdings)) {
    if (group.length === 1) {
      const only = group[0]
      nextHoldings.push(only)
      idMap[only.id] = only.id
      if (allocations[only.id]) nextAllocations[only.id] = { ...allocations[only.id] }
      continue
    }

    // Pick primary record (prefer one with schemeCode and cleanest name without "(Non Demat)")
    const primary =
      group.find((h) => h.schemeCode != null && !/\(\s*(non[\s-]*)?demat\s*\)/i.test(h.name)) ??
      group.find((h) => h.schemeCode != null) ??
      group[0]

    const totalInvested = group.reduce((s, h) => s + h.invested, 0)
    const totalCurrent = group.reduce((s, h) => s + h.currentValue, 0)
    const hasUnits = group.some((h) => h.units != null)
    const totalUnits = hasUnits ? group.reduce((s, h) => s + (h.units ?? 0), 0) : null
    const folios = [...new Set(group.map((h) => h.folio).filter(Boolean))]
    const txns = group
      .flatMap((h) => h.transactions ?? [])
      .sort((a, b) => a.date.localeCompare(b.date))

    const cleanName = primary.name.replace(/\s*\(\s*(non[\s-]*)?demat\s*\)/gi, '').trim()
    // NAV fields from the primary, or the first folio that has them.
    const navSource = group.find((h) => h.nav != null) ?? primary

    const merged: Holding = {
      ...primary,
      name: cleanName,
      invested: totalInvested,
      currentValue: totalCurrent,
      // Pending if ANY folio is pending — the merged value is only fully known
      // once every part has a real NAV.
      valuePending: group.some((h) => h.valuePending),
      units: totalUnits,
      folio: folios.length > 0 ? folios.join(', ') : primary.folio,
      // All platforms, not just the primary folio's (fault 28).
      broker: platformLabelForHoldings(group) ?? primary.broker,
      nav: navSource.nav ?? primary.nav,
      navDate: navSource.navDate ?? primary.navDate,
      prevNav: navSource.prevNav ?? primary.prevNav,
      prevNavDate: navSource.prevNavDate ?? primary.prevNavDate,
      transactions: txns,
    }
    nextHoldings.push(merged)
    for (const h of group) idMap[h.id] = merged.id

    // Value-weighted allocation across goals. One decimal, and scaled down
    // if rounding would push the total past 100% — folio A 100% to Goal 1 +
    // folio B 100% to Goal 2 is 50/50 of the combined holding (equal
    // values), never 100% claimed in both goals.
    const row: Record<string, number> = {}
    const denom = totalCurrent > 0 ? totalCurrent : group.length
    for (const g of goals) {
      let weighted = 0
      for (const h of group) {
        const w = totalCurrent > 0 ? h.currentValue : 1
        weighted += w * (allocations[h.id]?.[g.id] ?? 0)
      }
      row[g.id] = Math.round((weighted / denom) * 10) / 10
    }
    const rowTotal = Object.values(row).reduce((s, v) => s + v, 0)
    if (rowTotal > 100) {
      for (const g of goals) row[g.id] = Math.round(((row[g.id] * 100) / rowTotal) * 10) / 10
    }
    nextAllocations[merged.id] = row
  }

  return { holdings: nextHoldings, allocations: nextAllocations, idMap }
}
