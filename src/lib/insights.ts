import type { Allocations, Goal, Holding } from './types'
import { fmtDate, inr, localDateDaysAgo, localDateString, pct } from './format'
import { dayChangeForHolding } from './analysis'
import { computeGoalStats } from './goals'
import { shortHoldingName } from './activity'

/** One plain-language insight per day, picked deterministically from real data. */
export function todayInsight(
  holdings: Holding[],
  goals: Goal[],
  allocations: Allocations,
): string | null {
  const candidates: string[] = []
  // Biggest mover today.
  const movers = holdings
    .map((h) => ({ h, dc: dayChangeForHolding(h) }))
    .filter((r): r is { h: Holding; dc: { amount: number; pct: number } } => r.dc != null)
    .sort((a, b) => Math.abs(b.dc.amount) - Math.abs(a.dc.amount))
  if (movers.length > 0) {
    const top = movers[0]
    const total = movers.reduce((s, m) => s + m.dc.amount, 0)
    candidates.push(
      `Your funds are ${total >= 0 ? 'up' : 'down'} ${inr(Math.abs(total))} today, driven by ${shortHoldingName(top.h.name)} (${top.dc.amount >= 0 ? '+' : ''}${inr(top.dc.amount)}, ${top.dc.pct >= 0 ? '+' : ''}${pct(top.dc.pct)}).`,
    )
  }
  // Biggest SIP in the last 30 days.
  const thirtyDaysAgo = localDateDaysAgo(30)
  let biggest: { amount: number; name: string; date: string } | null = null
  for (const h of holdings) {
    for (const t of h.transactions ?? []) {
      if (t.amount > 0 && t.date >= thirtyDaysAgo && (!biggest || t.amount > biggest.amount)) {
        biggest = { amount: t.amount, name: shortHoldingName(h.name), date: t.date }
      }
    }
  }
  if (biggest) {
    candidates.push(
      `Your biggest investment in the last 30 days was ${inr(biggest.amount)} into ${biggest.name} on ${fmtDate(biggest.date)}.`,
    )
  }
  // Goal nearest its target.
  const stats = computeGoalStats(goals, holdings, allocations)
  const nearest = [...stats].filter((s) => s.progressPct < 100).sort((a, b) => b.progressPct - a.progressPct)[0]
  if (nearest) {
    candidates.push(
      `${nearest.goal.name} is your closest goal — ${pct(nearest.progressPct)} there, ${inr(nearest.gap)} to go.`,
    )
  }
  if (candidates.length === 0) return null
  const dayOfYear = Math.floor((Date.now() - new Date(new Date().getFullYear(), 0, 0).getTime()) / 86400000)
  return candidates[dayOfYear % candidates.length]
}

export interface Milestone {
  date: string
  text: string
}

/** Milestones from real data only: goal thresholds, SIP anniversaries, new highs. */
export function milestones(
  holdings: Holding[],
  goals: Goal[],
  allocations: Allocations,
  currentTotal: number,
  allTimeHigh: number | null,
): Milestone[] {
  const out: Milestone[] = []
  const today = localDateString()
  const stats = computeGoalStats(goals, holdings, allocations)
  for (const s of stats) {
    for (const t of [25, 50, 75, 100]) {
      if (s.progressPct >= t) {
        out.push({
          date: today,
          text: `${s.goal.name} crossed ${t}% — ${inr(s.current)} of ${inr(s.goal.targetAmount)}.`,
        })
      }
    }
  }
  // SIP anniversaries: first transaction per holding, whole years since.
  for (const h of holdings) {
    const txns = (h.transactions ?? []).filter((t) => t.amount > 0).sort((a, b) => a.date.localeCompare(b.date))
    if (txns.length === 0) continue
    const first = new Date(txns[0].date + 'T00:00:00')
    const now = new Date()
    const years = now.getFullYear() - first.getFullYear()
    if (years >= 1) {
      const anniv = new Date(now.getFullYear(), first.getMonth(), first.getDate())
      if (anniv <= now) {
        out.push({
          date: localDateString(anniv),
          text: `${years} year${years === 1 ? '' : 's'} of investing in ${shortHoldingName(h.name)} — started ${fmtDate(txns[0].date)}.`,
        })
      }
    }
  }
  if (allTimeHigh != null && currentTotal > 0 && currentTotal >= allTimeHigh && allTimeHigh > 0) {
    out.push({ date: today, text: `New all-time high — your portfolio is worth ${inr(currentTotal)}, the most it has ever been.` })
  }
  return out.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8)
}

/**
 * Consecutive-day check-in streak from locally stored check-in dates.
 * Check-ins are stamped with the DEVICE-local date (see App.refreshNav), so
 * the walk must use local dates too — the UTC slice is yesterday in IST
 * evenings, which made every early-morning check-in invisible and the streak
 * never started (Dec 2026 bug).
 */
export function streak(checkIns: string[]): { days: number; last: string | null } {
  if (checkIns.length === 0) return { days: 0, last: null }
  const set = new Set(checkIns)
  const last = [...checkIns].sort().pop() as string
  let days = 0
  const d = new Date()
  // If today isn't checked in yet, the streak counts up to yesterday.
  if (!set.has(localDateString(d))) d.setDate(d.getDate() - 1)
  while (set.has(localDateString(d))) {
    days += 1
    d.setDate(d.getDate() - 1)
  }
  return { days, last }
}
