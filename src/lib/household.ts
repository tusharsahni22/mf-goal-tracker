import type { Holding, HouseholdMember } from './types'

export function filterHoldingsByMember(holdings: Holding[], memberId: string | 'all'): Holding[] {
  if (memberId === 'all') return holdings
  return holdings.filter((h) => (h.memberId || 'self') === memberId)
}

export function moveHoldingToMember(
  holdings: Holding[],
  holdingId: string,
  toMemberId: string,
): Holding[] {
  return holdings.map((h) => (h.id === holdingId ? { ...h, memberId: toMemberId } : h))
}

export function memberTotals(
  holdings: Holding[],
  members: HouseholdMember[],
): {
  byMember: { memberId: string; name: string; relationship: string; invested: number; currentValue: number; count: number }[]
  householdInvested: number
  householdCurrentValue: number
} {
  const map = new Map<string, { name: string; relationship: string; invested: number; currentValue: number; count: number }>()
  map.set('self', { name: 'Primary (Self)', relationship: 'Self', invested: 0, currentValue: 0, count: 0 })
  for (const m of members) {
    map.set(m.id, { name: m.name, relationship: m.relationship, invested: 0, currentValue: 0, count: 0 })
  }

  for (const h of holdings) {
    const id = h.memberId && map.has(h.memberId) ? h.memberId : 'self'
    const row = map.get(id)!
    row.invested += h.invested
    row.currentValue += h.currentValue
    row.count += 1
  }

  const byMember = [...map.entries()].map(([memberId, v]) => ({ memberId, ...v }))
  const householdInvested = byMember.reduce((s, r) => s + r.invested, 0)
  const householdCurrentValue = byMember.reduce((s, r) => s + r.currentValue, 0)
  return { byMember, householdInvested, householdCurrentValue }
}
