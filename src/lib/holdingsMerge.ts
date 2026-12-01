import type { Allocations, Goal, Holding } from './types'

/**
 * Normalize a fund name so Demat and Non-Demat folios of the same scheme match
 * immediately — even if one folio has a schemeCode and another does not yet.
 */
export function normalizeFundKey(h: Holding): string {
  const cleaned = h.name
    .replace(/\(\s*(non[\s-]*)?demat\s*\)/gi, '')
    .replace(/([a-zA-Z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-zA-Z])/g, '$1 $2')
    .replace(/[-–—]+/g, ' ')
    .replace(/\boption\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
  return `name:${cleaned}`
}

export function countDuplicateGroups(holdings: Holding[]): number {
  const counts = new Map<string, number>()
  for (const h of holdings) {
    const k = normalizeFundKey(h)
    counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  let dupes = 0
  for (const c of counts.values()) if (c > 1) dupes++
  return dupes
}

/**
 * Merge duplicate holdings (e.g. Demat + Non-Demat folios of the same fund):
 * - Sums units, invested, currentValue
 * - Combines folios & transactions (sorted by date)
 * - Computes value-weighted goal allocation splits summing to 100% (when sources did)
 */
export function combineSameHoldings(
  holdings: Holding[],
  allocations: Allocations,
  goals: Goal[],
): { holdings: Holding[]; allocations: Allocations; idMap: Record<string, string> } {
  const groups = new Map<string, Holding[]>()
  for (const h of holdings) {
    const k = normalizeFundKey(h)
    const list = groups.get(k)
    if (list) list.push(h)
    else groups.set(k, [h])
  }

  const nextHoldings: Holding[] = []
  const nextAllocations: Allocations = {}
  // Old holding id → merged holding id (identity for unmerged holdings), so
  // bucket members can be remapped through a combine instead of silently
  // pointing at holdings that no longer exist.
  const idMap: Record<string, string> = {}

  for (const group of groups.values()) {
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
    const brokers = [...new Set(group.map((h) => h.broker).filter(Boolean))]
    const txns = group
      .flatMap((h) => h.transactions ?? [])
      .sort((a, b) => a.date.localeCompare(b.date))

    const cleanName = primary.name.replace(/\s*\(\s*(non[\s-]*)?demat\s*\)/gi, '').trim()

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
      broker: brokers.length > 0 ? brokers.join(', ') : primary.broker,
      transactions: txns,
    }
    nextHoldings.push(merged)
    for (const h of group) idMap[h.id] = merged.id

    // Value-weighted allocation across goals
    const row: Record<string, number> = {}
    const denom = totalCurrent > 0 ? totalCurrent : group.length
    for (const g of goals) {
      let weighted = 0
      for (const h of group) {
        const w = totalCurrent > 0 ? h.currentValue : 1
        weighted += w * (allocations[h.id]?.[g.id] ?? 0)
      }
      row[g.id] = Math.round(weighted / denom)
    }
    nextAllocations[merged.id] = row
  }

  return { holdings: nextHoldings, allocations: nextAllocations, idMap }
}
