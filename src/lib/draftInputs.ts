import type { McAssumptions, PlannerSettings } from './types'

/**
 * Draft-based planner inputs (fault 43).
 *
 * Retirement inputs used to auto-save on every keystroke: clearing
 * Inflation instantly committed 0% and flipped the survival verdict, and
 * clearing an age snapped it to 50. Inputs now edit a text draft and only
 * commit on an explicit Save; Cancel discards. Clearing a field can never
 * commit 0/50, and an invalid draft shows one plain message naming the
 * field instead of silently clamping.
 */

export interface RetirementDraft {
  dateOfBirth: string
  retireAge: string
  planToAge: string
  monthlyExpense: string
  /** Monthly SIP ₹. Empty = use the detected/planned SIP (no override). */
  monthlySip: string
  inflationPct: string
  mc: Record<'equity' | 'debt' | 'gold', { returnPct: string; volPct: string }>
}

export interface RetirementCommitted {
  dateOfBirth: string
  retireAge: number
  planToAge: number
  monthlyExpense: number
  /** null = no override, use detected/planned. */
  retirementSipOverride: number | null
  inflationPct: number
  mcAssumptions: McAssumptions
}

export function retirementDraftFrom(c: {
  dateOfBirth: string
  retireAge: number
  planToAge: number
  monthlyExpense: number
  sipOverride: number | null
  detectedOrPlannedSip: number
  inflationPct: number
  mcAssumptions: McAssumptions
}): RetirementDraft {
  // The SIP field shows the amount the planner is actually using — the
  // override when set, else the detected/planned amount. It is a plain
  // text draft (no step), so a detected ₹2,600 can never flag itself
  // invalid the way step=500 did.
  const sipShown = c.sipOverride ?? c.detectedOrPlannedSip
  return {
    dateOfBirth: c.dateOfBirth,
    retireAge: String(c.retireAge),
    planToAge: String(c.planToAge),
    monthlyExpense: String(c.monthlyExpense),
    monthlySip: String(sipShown),
    inflationPct: String(c.inflationPct),
    mc: {
      equity: { returnPct: String(c.mcAssumptions.equity.returnPct), volPct: String(c.mcAssumptions.equity.volPct) },
      debt: { returnPct: String(c.mcAssumptions.debt.returnPct), volPct: String(c.mcAssumptions.debt.volPct) },
      gold: { returnPct: String(c.mcAssumptions.gold.returnPct), volPct: String(c.mcAssumptions.gold.volPct) },
    },
  }
}

type Parsed = { ok: true; value: number } | { ok: false; error: string }

function parseField(raw: string, label: string, min: number, max: number, unit: string): Parsed {
  const cleaned = raw.replace(/[₹,\s%]/g, '')
  if (cleaned === '') return { ok: false, error: `${label} is empty — type a value${unit} or tap Cancel to keep the saved one.` }
  const v = Number(cleaned)
  if (!Number.isFinite(v)) return { ok: false, error: `${label} must be a number${unit}.` }
  if (v < min || v > max) return { ok: false, error: `${label} must be between ${min} and ${max}${unit}.` }
  return { ok: true, value: v }
}

export type RetirementDraftResult =
  | { ok: true; value: RetirementCommitted }
  | { ok: false; error: string }

/**
 * Validate a whole draft. `currentAge` bounds the retire age;
 * `detectedOrPlannedSip` decides whether the SIP draft is an override:
 * leaving it at the detected/planned amount keeps "no override", so the
 * field never freezes a detected value into a stale override.
 */
export function validateRetirementDraft(
  draft: RetirementDraft,
  opts: { currentAge: number; detectedOrPlannedSip: number; todayIso: string },
): RetirementDraftResult {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.dateOfBirth)) {
    return { ok: false, error: 'Date of birth is empty — pick a date or tap Cancel to keep the saved one.' }
  }
  if (draft.dateOfBirth > opts.todayIso) {
    return { ok: false, error: 'Date of birth cannot be in the future.' }
  }
  const retireAge = parseField(draft.retireAge, 'Retire age', Math.max(30, opts.currentAge + 1), 90, ' years')
  if (!retireAge.ok) return retireAge
  const planToAge = parseField(draft.planToAge, 'Plan until age', Math.round(retireAge.value) + 1, 110, ' years')
  if (!planToAge.ok) return planToAge
  const monthlyExpense = parseField(draft.monthlyExpense, 'Monthly spend', 0, 10_000_000, ' rupees a month')
  if (!monthlyExpense.ok) return monthlyExpense
  const inflationPct = parseField(draft.inflationPct, 'Inflation', 0, 20, '% a year')
  if (!inflationPct.ok) return inflationPct

  let retirementSipOverride: number | null = null
  if (draft.monthlySip.replace(/[₹,\s]/g, '') !== '') {
    const sip = parseField(draft.monthlySip, 'Monthly SIP', 0, 10_000_000, ' rupees a month')
    if (!sip.ok) return sip
    const sipRounded = Math.round(sip.value)
    retirementSipOverride = sipRounded === Math.round(opts.detectedOrPlannedSip) ? null : sipRounded
  }

  const mc = {} as McAssumptions
  for (const cls of ['equity', 'debt', 'gold'] as const) {
    const label = cls === 'equity' ? 'Equity' : cls === 'debt' ? 'Debt' : 'Gold'
    const ret = parseField(draft.mc[cls].returnPct, `${label} return`, -20, 40, '% a year')
    if (!ret.ok) return ret
    const vol = parseField(draft.mc[cls].volPct, `${label} swings`, 0, 80, '%')
    if (!vol.ok) return vol
    mc[cls] = { returnPct: ret.value, volPct: vol.value }
  }

  return {
    ok: true,
    value: {
      dateOfBirth: draft.dateOfBirth,
      retireAge: Math.round(retireAge.value),
      planToAge: Math.round(planToAge.value),
      monthlyExpense: Math.round(monthlyExpense.value),
      retirementSipOverride,
      inflationPct: inflationPct.value,
      mcAssumptions: mc,
    },
  }
}

/** Planner patch for a committed retirement draft. */
export function plannerPatchFromRetirement(c: RetirementCommitted): Partial<PlannerSettings> {
  return {
    retireAge: c.retireAge,
    planToAge: c.planToAge,
    monthlyExpense: c.monthlyExpense,
    retirementSipOverride: c.retirementSipOverride,
    inflationPct: c.inflationPct,
    mcAssumptions: c.mcAssumptions,
  }
}
