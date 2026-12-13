import type { Bucket, Goal, Holding } from './types'
import { brokerDisplayName } from './broker'
import { fmtDate, inr } from './format'

/**
 * Picker labels that tell same-scheme folios apart (fault 45).
 *
 * Bucket-editor and cash-out rows used to read "HDFC Liquid Fund · ₹X"
 * twice with no way to know which folio was which, so splits landed on
 * the wrong record. Labels now carry platform + linked goal/bucket +
 * amount. Folio numbers NEVER appear in lists (owner's rule) — platform,
 * goal and amount are the distinguishing facts.
 */

/** Goal/bucket names a holding is sliced into, largest slice first. */
export function holdingLinkNames(
  holdingId: string,
  buckets: Bucket[],
  goals: Goal[],
): string[] {
  const names: { name: string; percent: number }[] = []
  for (const b of buckets) {
    const member = (b.members ?? []).find((m) => m.holdingId === holdingId && m.percent > 0)
    if (!member) continue
    const goal = b.goalId ? goals.find((g) => g.id === b.goalId) : undefined
    names.push({ name: goal ? goal.name : b.name, percent: member.percent })
  }
  return [...new Set(names.sort((a, b) => b.percent - a.percent).map((n) => n.name))]
}

/**
 * "HDFC Liquid Fund · Groww · Emergency · ₹3,01,234" — name, platform,
 * linked goal/bucket, current value. Pending-NAV holdings say so instead
 * of showing the placeholder amount.
 */
export function holdingPickerLabel(
  holding: Holding,
  buckets: Bucket[] = [],
  goals: Goal[] = [],
): string {
  const parts = [holding.name]
  const platform = brokerDisplayName(holding.broker)
  if (platform) parts.push(platform)
  const links = holdingLinkNames(holding.id, buckets, goals)
  parts.push(links.length > 0 ? links.join(' + ') : 'Unassigned')
  parts.push(holding.valuePending ? 'value pending NAV' : inr(holding.currentValue))
  return parts.join(' · ')
}

/** Sub-line for fund-picker options: platform · goal · amount. */
export function holdingPickerSub(
  holding: Holding,
  buckets: Bucket[] = [],
  goals: Goal[] = [],
): string {
  const parts: string[] = []
  const platform = brokerDisplayName(holding.broker)
  if (platform) parts.push(platform)
  const links = holdingLinkNames(holding.id, buckets, goals)
  parts.push(links.length > 0 ? links.join(' + ') : 'Unassigned')
  parts.push(holding.valuePending ? 'value pending NAV' : inr(holding.currentValue))
  return parts.join(' · ')
}

/**
 * Goal label for selects (fault 45): duplicate goal names are allowed, so
 * a select showing name only cannot tell two "Marriage" goals apart.
 * Duplicates gain target + date; unique names stay clean.
 */
export function goalSelectLabel(goal: Goal, goals: Goal[]): string {
  const dupes = goals.filter(
    (g) => g.name.trim().toLowerCase() === goal.name.trim().toLowerCase(),
  )
  if (dupes.length <= 1) return goal.name
  const bits = [goal.name]
  if (goal.targetAmount > 0) bits.push(inr(goal.targetAmount))
  if (goal.targetDate) bits.push(`by ${fmtDate(goal.targetDate)}`)
  return bits.join(' · ')
}
