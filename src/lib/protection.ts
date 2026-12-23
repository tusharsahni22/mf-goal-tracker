import type { InsurancePolicy, PolicyFrequency, PolicyType } from './types'
import { localDateString } from './format'

/**
 * Protection (insurance) — pure logic.
 *
 * Cover is protection, never wealth: policies live OUTSIDE holdings, so
 * portfolio total / XIRR / goal progress can never include a sum assured.
 * This module only reads policies; the single write path is AppState.
 */

export const POLICY_TYPES: { id: PolicyType; label: string; short: string }[] = [
  { id: 'term', label: 'Term insurance', short: 'Term' },
  { id: 'health', label: 'Health insurance', short: 'Health' },
  { id: 'vehicle', label: 'Vehicle insurance', short: 'Vehicle' },
  { id: 'home', label: 'Home insurance', short: 'Home' },
  { id: 'other', label: 'Other insurance', short: 'Other' },
]

export const POLICY_FREQUENCIES: { id: PolicyFrequency; label: string; suffix: string }[] = [
  { id: 'monthly', label: 'Monthly', suffix: '/mo' },
  { id: 'quarterly', label: 'Quarterly', suffix: '/qtr' },
  { id: 'half-yearly', label: 'Half-yearly', suffix: '/6 mo' },
  { id: 'yearly', label: 'Yearly', suffix: '/yr' },
  { id: 'one-time', label: 'One-time', suffix: ' one-time' },
]

export function policyTypeLabel(type: PolicyType): string {
  return POLICY_TYPES.find((t) => t.id === type)?.label ?? 'Insurance'
}

export function premiumSuffix(freq: PolicyFrequency): string {
  return POLICY_FREQUENCIES.find((f) => f.id === freq)?.suffix ?? ''
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function cleanStr(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const s = v.trim()
  return s ? s : undefined
}

function cleanMoney(v: unknown): number | null {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null
}

/**
 * Sanitize policies from a save / cloud doc / backup. Anything malformed
 * is dropped rather than guessed; absent stays absent (empty list) so old
 * saves load cleanly.
 */
export function normalizePolicies(input: unknown): InsurancePolicy[] {
  if (!Array.isArray(input)) return []
  const seen = new Set<string>()
  const out: InsurancePolicy[] = []
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    const id = cleanStr(r.id)
    const type = POLICY_TYPES.some((t) => t.id === r.type) ? (r.type as PolicyType) : null
    const insurer = cleanStr(r.insurer)
    const cover = cleanMoney(r.cover)
    if (!id || seen.has(id) || !type || !insurer || cover == null) continue
    seen.add(id)
    const premium = cleanMoney(r.premium)
    const frequency = POLICY_FREQUENCIES.some((f) => f.id === r.frequency)
      ? (r.frequency as PolicyFrequency)
      : 'yearly'
    const startDate = typeof r.startDate === 'string' && DATE_RE.test(r.startDate) ? r.startDate : undefined
    const renewalDate =
      typeof r.renewalDate === 'string' && DATE_RE.test(r.renewalDate) ? r.renewalDate : undefined
    out.push({
      id,
      type,
      insurer,
      cover,
      ...(premium != null ? { premium, frequency } : {}),
      ...(startDate ? { startDate } : {}),
      ...(renewalDate ? { renewalDate } : {}),
      ...(cleanStr(r.nominee) ? { nominee: cleanStr(r.nominee) } : {}),
      ...(cleanStr(r.policyNumber) ? { policyNumber: cleanStr(r.policyNumber) } : {}),
      ...(cleanStr(r.claimContact) ? { claimContact: cleanStr(r.claimContact) } : {}),
      ...(cleanStr(r.documentNote) ? { documentNote: cleanStr(r.documentNote) } : {}),
    })
  }
  return out
}

export type PolicyStatus = 'active' | 'renewal-due' | 'expired' | 'no-renewal-date'

export const RENEWAL_DUE_DAYS = 30

/** Whole days from asOf to the renewal date; null when no renewal date. */
export function daysToRenewal(policy: InsurancePolicy, asOf: string = localDateString()): number | null {
  if (!policy.renewalDate || !DATE_RE.test(policy.renewalDate)) return null
  const a = new Date(`${asOf}T00:00:00`).getTime()
  const b = new Date(`${policy.renewalDate}T00:00:00`).getTime()
  if (Number.isNaN(a) || Number.isNaN(b)) return null
  return Math.round((b - a) / 86400000)
}

export function policyStatus(policy: InsurancePolicy, asOf: string = localDateString()): PolicyStatus {
  const days = daysToRenewal(policy, asOf)
  if (days == null) return 'no-renewal-date'
  if (days < 0) return 'expired'
  if (days <= RENEWAL_DUE_DAYS) return 'renewal-due'
  return 'active'
}

export const POLICY_STATUS_LABEL: Record<PolicyStatus, string> = {
  active: 'Active',
  'renewal-due': 'Renewal due',
  expired: 'Expired',
  'no-renewal-date': 'No renewal date',
}

export function coverByType(policies: InsurancePolicy[], type: PolicyType): number {
  return policies.filter((p) => p.type === type).reduce((s, p) => s + p.cover, 0)
}

export function policiesOfType(policies: InsurancePolicy[], type: PolicyType): InsurancePolicy[] {
  return policies.filter((p) => p.type === type)
}

/** Policies needing action soonest-first: expired, then renewal ≤30 days. */
export function urgentPolicies(
  policies: InsurancePolicy[],
  asOf: string = localDateString(),
): { policy: InsurancePolicy; days: number; status: PolicyStatus }[] {
  return policies
    .map((policy) => ({ policy, days: daysToRenewal(policy, asOf), status: policyStatus(policy, asOf) }))
    .filter(
      (x): x is { policy: InsurancePolicy; days: number; status: PolicyStatus } =>
        x.days != null && (x.status === 'expired' || x.status === 'renewal-due'),
    )
    .sort((a, b) => a.days - b.days)
}

export type ProtectionState = 'no-policy' | 'cover-low' | 'renewal-due' | 'all-good'

export interface ProtectionAssessment {
  state: ProtectionState
  /** Money Saver pill for the safety section's insurance part. */
  status: 'act-now' | 'check-soon' | 'all-good'
  termCover: number
  healthCover: number
  hasTerm: boolean
  hasHealth: boolean
  /** True when term cover came only from the old planner field, no policy. */
  termFromLegacyField: boolean
  /** Income-based term aim (aimMultiple × annual take-home); null without income. */
  termAim: number | null
  aimMultiple: number
  /** termAim − termCover when positive. */
  termGap: number
  multiple: number | null
  urgent: ReturnType<typeof urgentPolicies>
}

/**
 * The four Money Saver protection states, in priority order:
 * renewal/expired first (time-critical), then missing cover, then low
 * cover vs the income aim, else all good.
 *
 * Aim basis (labelled wherever shown): term cover aim = aimMultiple ×
 * annual take-home pay, default 15× (common 10–20× rule of thumb),
 * user-editable. Health cover has no income formula — presence is checked,
 * adequacy is left to the information screen, never invented.
 */
export function protectionAssessment(input: {
  policies: InsurancePolicy[]
  /** Old planner term-cover field — counted until a term policy exists. */
  legacyTermCover?: number | null
  monthlyTakeHome?: number | null
  aimMultiple?: number | null
  asOf?: string
}): ProtectionAssessment {
  const asOf = input.asOf ?? localDateString()
  const policies = input.policies ?? []
  const aimMultiple =
    input.aimMultiple != null && Number.isFinite(input.aimMultiple) && input.aimMultiple > 0
      ? input.aimMultiple
      : 15
  const policyTermCover = coverByType(policies, 'term')
  const legacy = input.legacyTermCover != null && input.legacyTermCover > 0 ? input.legacyTermCover : 0
  const termCover = policyTermCover > 0 ? policyTermCover : legacy
  const healthCover = coverByType(policies, 'health')
  const hasTerm = termCover > 0
  const hasHealth = healthCover > 0
  const annualTakeHome =
    input.monthlyTakeHome != null && input.monthlyTakeHome > 0 ? input.monthlyTakeHome * 12 : null
  const termAim = annualTakeHome != null ? Math.round(annualTakeHome * aimMultiple) : null
  const termGap = termAim != null ? Math.max(0, termAim - termCover) : 0
  const multiple = annualTakeHome != null && termCover > 0 ? termCover / annualTakeHome : null
  const urgent = urgentPolicies(policies, asOf)

  let state: ProtectionState
  let status: ProtectionAssessment['status']
  if (urgent.length > 0) {
    state = 'renewal-due'
    status = 'act-now'
  } else if (!hasTerm || !hasHealth) {
    state = 'no-policy'
    status = 'act-now'
  } else if (termGap > 0) {
    state = 'cover-low'
    status = 'check-soon'
  } else {
    state = 'all-good'
    status = 'all-good'
  }

  return {
    state,
    status,
    termCover,
    healthCover,
    hasTerm,
    hasHealth,
    termFromLegacyField: policyTermCover === 0 && legacy > 0,
    termAim,
    aimMultiple,
    termGap,
    multiple,
    urgent,
  }
}

export interface PolicyDraft {
  type: PolicyType
  insurer: string
  cover: string
  premium: string
  frequency: PolicyFrequency
  startDate: string
  renewalDate: string
  nominee: string
  policyNumber: string
  claimContact: string
  documentNote: string
}

export function emptyPolicyDraft(type: PolicyType = 'term'): PolicyDraft {
  return {
    type,
    insurer: '',
    cover: '',
    premium: '',
    frequency: type === 'term' ? 'monthly' : 'yearly',
    startDate: '',
    renewalDate: '',
    nominee: '',
    policyNumber: '',
    claimContact: '',
    documentNote: '',
  }
}

export function policyToDraft(p: InsurancePolicy): PolicyDraft {
  return {
    type: p.type,
    insurer: p.insurer,
    cover: String(p.cover),
    premium: p.premium != null ? String(p.premium) : '',
    frequency: p.frequency ?? 'yearly',
    startDate: p.startDate ?? '',
    renewalDate: p.renewalDate ?? '',
    nominee: p.nominee ?? '',
    policyNumber: p.policyNumber ?? '',
    claimContact: p.claimContact ?? '',
    documentNote: p.documentNote ?? '',
  }
}

function parseMoneyInput(s: string): number | null {
  const cleaned = s.replace(/[^0-9.]/g, '')
  if (!cleaned) return null
  const n = Number(cleaned)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null
}

/** Plain-language validation; returns field → message (empty = valid). */
export function validatePolicyDraft(draft: PolicyDraft): Partial<Record<keyof PolicyDraft, string>> {
  const errors: Partial<Record<keyof PolicyDraft, string>> = {}
  if (!draft.insurer.trim()) errors.insurer = 'Add the insurer name, e.g. HDFC Life.'
  if (parseMoneyInput(draft.cover) == null) {
    errors.cover = 'Add the cover amount in ₹, e.g. 10000000 for ₹1 Cr.'
  }
  if (draft.premium.trim() && parseMoneyInput(draft.premium) == null) {
    errors.premium = 'Premium must be an amount in ₹, or leave it blank.'
  }
  if (draft.startDate && !DATE_RE.test(draft.startDate)) {
    errors.startDate = 'Pick the start date.'
  }
  if (draft.renewalDate && !DATE_RE.test(draft.renewalDate)) {
    errors.renewalDate = 'Pick the next renewal date.'
  }
  if (
    draft.startDate &&
    draft.renewalDate &&
    DATE_RE.test(draft.startDate) &&
    DATE_RE.test(draft.renewalDate) &&
    draft.renewalDate < draft.startDate
  ) {
    errors.renewalDate = 'Renewal date is before the start date — check both dates.'
  }
  return errors
}

export function draftToPolicy(draft: PolicyDraft, id: string): InsurancePolicy | null {
  if (Object.keys(validatePolicyDraft(draft)).length > 0) return null
  const cover = parseMoneyInput(draft.cover)
  if (cover == null) return null
  const premium = parseMoneyInput(draft.premium)
  return {
    id,
    type: draft.type,
    insurer: draft.insurer.trim(),
    cover,
    ...(premium != null ? { premium, frequency: draft.frequency } : {}),
    ...(draft.startDate ? { startDate: draft.startDate } : {}),
    ...(draft.renewalDate ? { renewalDate: draft.renewalDate } : {}),
    ...(draft.nominee.trim() ? { nominee: draft.nominee.trim() } : {}),
    ...(draft.policyNumber.trim() ? { policyNumber: draft.policyNumber.trim() } : {}),
    ...(draft.claimContact.trim() ? { claimContact: draft.claimContact.trim() } : {}),
    ...(draft.documentNote.trim() ? { documentNote: draft.documentNote.trim() } : {}),
  }
}

/** Compact cover for rows: ₹1 Cr · ₹10 L · ₹50,000. */
export function coverShort(cover: number): string {
  if (cover >= 10_000_000) {
    const cr = cover / 10_000_000
    return `₹${Number.isInteger(cr) ? cr : cr.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')} Cr`
  }
  if (cover >= 100_000) {
    const l = cover / 100_000
    return `₹${Number.isInteger(l) ? l : l.toFixed(1).replace(/\.0$/, '')} L`
  }
  return `₹${cover.toLocaleString('en-IN')}`
}
