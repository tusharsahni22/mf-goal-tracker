import type { Allocations, Holding } from './types'
import { extractSipsFromHoldings } from './sips'

/**
 * Retirement planner helpers — one retirement date, honest SIP assumption,
 * plain-language verdict. Pure functions so the screen's maths is testable
 * without rendering.
 */

/**
 * The planner's single retirement date: the day the user turns `retireAge`.
 * The goal's stored target date is NOT changed and may differ — the screen
 * shows both and states that this date drives every planner figure
 * (months left, withdrawal start, pot at retirement, shortfall age).
 * Feb 29 birthdays clamp to Feb 28 in non-leap years.
 */
export function retirementDateFor(dateOfBirth: string, retireAge: number): string {
  const [y, m, d] = dateOfBirth.split('-').map(Number)
  if (!y || !m || !d) return dateOfBirth
  const year = y + Math.max(0, Math.round(retireAge))
  const lastDay = new Date(year, m, 0).getDate()
  const day = Math.min(d, lastDay)
  const mm = String(m).padStart(2, '0')
  const dd = String(day).padStart(2, '0')
  return `${year}-${mm}-${dd}`
}

/**
 * Goal-picker state for "Set as retirement goal": the control preselects the
 * current retirement goal, and the button only enables once a DIFFERENT
 * goal is chosen.
 */
export function goalPickerState(
  currentGoalId: string | undefined,
  pickGoalId: string,
): { selectedId: string; canSet: boolean } {
  return {
    selectedId: pickGoalId || currentGoalId || '',
    canSet: Boolean(pickGoalId) && pickGoalId !== currentGoalId,
  }
}

export interface DetectedGoalSip {
  /** Allocation-weighted monthly SIP total into this goal (₹/mo, rounded). */
  total: number
  entries: { name: string; amount: number; sharePct: number; counted: number }[]
}

/**
 * Monthly SIPs actually running into a goal's holdings — same detection
 * source as the SIPs list (extractSipsFromHoldings), weighted by each
 * holding's allocation share to the goal. A holding 50% linked to the goal
 * counts half its SIP.
 */
export function detectedMonthlySipForGoal(
  holdings: Holding[],
  allocations: Allocations,
  goalId: string,
  asOfDate = new Date(),
): DetectedGoalSip {
  const entries: DetectedGoalSip['entries'] = []
  let total = 0
  for (const sip of extractSipsFromHoldings(holdings, asOfDate)) {
    if (!sip.active || !sip.holdingId || sip.amount <= 0) continue
    const sharePct = allocations[sip.holdingId]?.[goalId] ?? 0
    if (sharePct <= 0) continue
    const counted = (sip.amount * sharePct) / 100
    total += counted
    entries.push({ name: sip.name, amount: sip.amount, sharePct, counted: Math.round(counted) })
  }
  return { total: Math.round(total), entries }
}

export type SipSource = 'override' | 'detected' | 'planned' | 'none'

/**
 * The monthly contribution the planner assumes until retirement.
 * An explicit user override wins. Otherwise the larger of the goal's
 * planned SIP and the detected running SIPs — never the sum, because the
 * planned figure usually describes the same SIPs that are already running.
 */
export function effectiveMonthlySip({
  planned,
  detected,
  override,
}: {
  planned: number
  detected: number
  override: number | null
}): { amount: number; source: SipSource } {
  if (override != null) return { amount: Math.max(0, override), source: 'override' }
  if (detected > 0 && detected >= planned) return { amount: detected, source: 'detected' }
  if (planned > 0) return { amount: planned, source: 'planned' }
  return { amount: 0, source: 'none' }
}

/**
 * One plain sentence at the top of the results: what the simulation means
 * and which lever moves it. Computed from the results, never hard-coded.
 */
export function retirementVerdictLine({
  survivalPct,
  medianShortfallAge,
  planToAge,
  retireAge,
}: {
  survivalPct: number
  medianShortfallAge: number | null
  planToAge: number
  retireAge: number
}): string {
  if (survivalPct >= 80) {
    return `On track — in most futures the money lasts to age ${planToAge}. Keep the SIP going and re-check once a year.`
  }
  if (survivalPct >= 50) {
    return `Close, but not safe yet — about half the futures run out before age ${planToAge}. A little more per month, or retiring a year later, tips it over.`
  }
  if (medianShortfallAge != null) {
    const runsOut = Math.max(retireAge, Math.round(medianShortfallAge))
    return `At this pace the money runs out around age ${runsOut} — retiring later, spending less, or investing more per month closes the gap.`
  }
  return `At this pace the money does not last to age ${planToAge} — retiring later, spending less, or investing more per month closes the gap.`
}
