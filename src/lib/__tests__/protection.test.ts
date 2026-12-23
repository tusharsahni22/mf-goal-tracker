import { describe, expect, it } from 'vitest'
import type { InsurancePolicy } from '../types'
import {
  coverShort,
  daysToRenewal,
  draftToPolicy,
  emptyPolicyDraft,
  normalizePolicies,
  policyStatus,
  protectionAssessment,
  urgentPolicies,
  validatePolicyDraft,
} from '../protection'
import { normalizeAppState, importJson, exportJson } from '../store'
import { moneySaverStatuses } from '../moneySaverStatus'
import { computeMoneySaver } from '../moneySaver'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const AS_OF = '2026-12-24'
const term: InsurancePolicy = {
  id: 'p-term',
  type: 'term',
  insurer: 'HDFC Life',
  cover: 10_000_000,
  premium: 1250,
  frequency: 'monthly',
  startDate: '2024-08-14',
  renewalDate: '2027-08-14',
  nominee: 'Mother',
  policyNumber: 'HL-123',
}
const health: InsurancePolicy = {
  id: 'p-health',
  type: 'health',
  insurer: 'Star Health',
  cover: 1_000_000,
  premium: 22_200,
  frequency: 'yearly',
  renewalDate: '2027-01-05',
}

describe('Protection — policy status', () => {
  it('active / renewal-due (≤30d) / expired / no date', () => {
    expect(policyStatus(term, AS_OF)).toBe('active')
    expect(policyStatus(health, AS_OF)).toBe('renewal-due')
    expect(daysToRenewal(health, AS_OF)).toBe(12)
    expect(policyStatus({ ...health, renewalDate: '2026-12-24' }, AS_OF)).toBe('renewal-due')
    expect(policyStatus({ ...health, renewalDate: '2026-12-23' }, AS_OF)).toBe('expired')
    expect(policyStatus({ ...health, renewalDate: undefined }, AS_OF)).toBe('no-renewal-date')
    expect(daysToRenewal({ ...health, renewalDate: undefined }, AS_OF)).toBeNull()
  })

  it('urgent policies soonest first, expired before due', () => {
    const urgent = urgentPolicies(
      [term, health, { ...health, id: 'p-old', renewalDate: '2026-12-01' }],
      AS_OF,
    )
    expect(urgent.map((u) => u.policy.id)).toEqual(['p-old', 'p-health'])
  })

  it('coverShort formats Cr / L / plain', () => {
    expect(coverShort(10_000_000)).toBe('₹1 Cr')
    expect(coverShort(15_000_000)).toBe('₹1.5 Cr')
    expect(coverShort(1_000_000)).toBe('₹10 L')
    expect(coverShort(50_000)).toBe('₹50,000')
  })
})

describe('Protection — Money Saver assessment states', () => {
  it('no policy → no-policy act-now', () => {
    const a = protectionAssessment({ policies: [], monthlyTakeHome: 85_000, asOf: AS_OF })
    expect(a.state).toBe('no-policy')
    expect(a.status).toBe('act-now')
    expect(a.hasTerm).toBe(false)
    expect(a.hasHealth).toBe(false)
  })

  it('legacy term-cover field counts until a term policy exists', () => {
    const a = protectionAssessment({
      policies: [health],
      legacyTermCover: 10_000_000,
      monthlyTakeHome: 85_000,
      asOf: '2026-11-01',
    })
    expect(a.hasTerm).toBe(true)
    expect(a.termFromLegacyField).toBe(true)
    expect(a.termCover).toBe(10_000_000)
  })

  it('renewal due beats cover-low', () => {
    const a = protectionAssessment({
      policies: [{ ...term, cover: 2_500_000 }, health],
      monthlyTakeHome: 85_000,
      asOf: AS_OF,
    })
    expect(a.state).toBe('renewal-due')
    expect(a.status).toBe('act-now')
  })

  it('cover low vs 15× aim with gap', () => {
    const a = protectionAssessment({
      policies: [{ ...term, cover: 2_500_000 }, { ...health, renewalDate: '2027-06-01' }],
      monthlyTakeHome: 100_000,
      asOf: AS_OF,
    })
    expect(a.state).toBe('cover-low')
    expect(a.status).toBe('check-soon')
    expect(a.termAim).toBe(18_000_000)
    expect(a.termGap).toBe(15_500_000)
  })

  it('aim multiple is editable', () => {
    const a = protectionAssessment({
      policies: [term, { ...health, renewalDate: '2027-06-01' }],
      monthlyTakeHome: 100_000,
      aimMultiple: 10,
      asOf: AS_OF,
    })
    expect(a.termAim).toBe(12_000_000)
    expect(a.state).toBe('cover-low')
    const b = protectionAssessment({
      policies: [{ ...term, cover: 12_000_000 }, { ...health, renewalDate: '2027-06-01' }],
      monthlyTakeHome: 100_000,
      aimMultiple: 10,
      asOf: AS_OF,
    })
    expect(b.state).toBe('all-good')
    expect(b.status).toBe('all-good')
  })

  it('safety status takes worse of emergency and protection', () => {
    const result = computeMoneySaver({ holdings: [], goals: [], allocations: {}, asOf: AS_OF })
    expect(moneySaverStatuses(result, 10_000_000, 12, 'act-now').safety).toBe('act-now')
    expect(moneySaverStatuses(result, null, null).safety).toBe('act-now')
  })
})

describe('Protection — draft validation', () => {
  it('plain errors for missing insurer/cover and bad dates', () => {
    const draft = { ...emptyPolicyDraft('term'), renewalDate: '2024-01-01', startDate: '2025-01-01' }
    const errors = validatePolicyDraft(draft)
    expect(errors.insurer).toBeTruthy()
    expect(errors.cover).toBeTruthy()
    expect(errors.renewalDate).toContain('before the start date')
    expect(draftToPolicy(draft, 'x')).toBeNull()
  })

  it('valid draft becomes a policy; optional fields omitted when blank', () => {
    const draft = {
      ...emptyPolicyDraft('health'),
      insurer: ' Star Health ',
      cover: '1000000',
      premium: '22200',
      renewalDate: '2027-01-05',
    }
    const p = draftToPolicy(draft, 'p1')
    expect(p).toMatchObject({ id: 'p1', type: 'health', insurer: 'Star Health', cover: 1_000_000 })
    expect(p?.policyNumber).toBeUndefined()
  })
})

describe('Protection — state normalize / backup', () => {
  it('normalizePolicies drops malformed and duplicate ids', () => {
    const out = normalizePolicies([
      term,
      term,
      { id: 'bad', type: 'term', insurer: '', cover: 100 },
      { id: 'bad2', type: 'nope', insurer: 'X', cover: 100 },
      'junk',
    ])
    expect(out.map((p) => p.id)).toEqual(['p-term'])
    expect(normalizePolicies(undefined)).toEqual([])
  })

  it('old save without policies loads with empty list; backup round-trips policies', () => {
    const base = { version: 1, holdings: [], goals: [], allocations: {}, snapshotXirr: 0 }
    expect(normalizeAppState(base)?.policies).toEqual([])
    const withPolicies = normalizeAppState({ ...base, policies: [term, health] })
    expect(withPolicies?.policies).toHaveLength(2)
    const restored = importJson(exportJson(withPolicies!))
    expect(restored.policies?.map((p) => p.id)).toEqual(['p-term', 'p-health'])
  })

  it('cover never enters holdings totals (source guard)', () => {
    const src = (rel: string) => readFileSync(join(process.cwd(), 'src', rel), 'utf8')
    // Policies are not holdings: no asset type, no total reads policies.
    expect(src('lib/types.ts')).not.toContain("'insurance'")
    expect(src('components/HoldingsTab.tsx')).toContain('ProtectionSection')
    expect(src('components/ProtectionSection.tsx')).toContain('not counted')
    expect(src('components/ProtectionSection.tsx')).toContain('never in lists')
  })
})
