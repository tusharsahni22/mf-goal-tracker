import type { InsurancePolicy } from './types'
import { coverByType, coverShort, daysToRenewal, policyStatus, policyTypeLabel } from './protection'

/**
 * Holdings sections (owner 24 Dec 2026, v5) — existing order Other
 * assets → Mutual funds → Protection last, existing gold-bar heading
 * style. Other assets always open with NO accordion, exactly as live.
 * Mutual funds shows the top 4 funds by default with a See-all button
 * on the heading line, so a 20-fund list can never bury Protection
 * below it. Protection is like Mutual funds (owner 24 Dec 2026):
 * OPEN by default, up to 4 policies, See-all pill on heading when
 * more. See-all choices are remembered.
 */


export interface HoldingsAccordionState {
  protectionSeeAll: boolean
  mfSeeAll: boolean
}

export const MF_PREVIEW_COUNT = 4
export const PROTECTION_PREVIEW_COUNT = 4

export const HOLDINGS_ACCORDION_DEFAULT: HoldingsAccordionState = {
  protectionSeeAll: false,
  mfSeeAll: false,
}

export const HOLDINGS_ACCORDION_STORAGE_KEY = 'mf-goal-tracker-holdings-accordions'

/** Parse remembered state; malformed falls back to defaults. Old
 * saved mf/other keys are ignored — those sections no longer fold. */
export function parseHoldingsAccordionState(raw: string | null | undefined): HoldingsAccordionState {
  if (!raw) return { ...HOLDINGS_ACCORDION_DEFAULT }
  try {
    const parsed = JSON.parse(raw) as Partial<Record<'protectionSeeAll' | 'mfSeeAll', unknown>>
    return {
      protectionSeeAll: parsed.protectionSeeAll === true,
      mfSeeAll: parsed.mfSeeAll === true,
    }
  } catch {
    return { ...HOLDINGS_ACCORDION_DEFAULT }
  }
}

/** Funds visible in the MF section: top-4 preview until See all. */
export function mfVisibleCount(total: number, seeAll: boolean): number {
  return seeAll ? total : Math.min(total, MF_PREVIEW_COUNT)
}

export function mfSeeAllLabel(total: number, seeAll: boolean): string {
  return seeAll ? 'Show less' : `See all ${total} funds`
}

/** Policies visible in Protection: up to 4 until See all. */
export function protectionVisibleCount(total: number, seeAll: boolean): number {
  return seeAll ? total : Math.min(total, PROTECTION_PREVIEW_COUNT)
}

export function protectionSeeAllLabel(total: number, seeAll: boolean): string {
  return seeAll ? 'Show less' : `See all ${total} policies`
}

export interface ProtectionAccordionSummary {
  text: string
  /** Renewal due / expired — shown as a warning pill even while closed. */
  warning: string | null
}

export function protectionAccordionSummary(
  policies: InsurancePolicy[],
  asOf?: string,
): ProtectionAccordionSummary {
  if (policies.length === 0) return { text: 'No policies added', warning: null }

  const urgent = policies
    .map((policy) => ({ policy, days: daysToRenewal(policy, asOf), status: policyStatus(policy, asOf) }))
    .filter((x) => x.status === 'expired' || x.status === 'renewal-due')
    .sort((a, b) => (a.days ?? 0) - (b.days ?? 0))[0]

  const warning = urgent
    ? urgent.status === 'expired'
      ? `${policyTypeLabel(urgent.policy.type).replace(' insurance', '')} expired`
      : 'Renewal due'
    : null

  const parts: string[] = []
  const termCover = coverByType(policies, 'term')
  const healthCover = coverByType(policies, 'health')
  if (termCover > 0) parts.push(`Term ${coverShort(termCover)}`)
  if (urgent && urgent.policy.type === 'health') {
    parts.push(
      urgent.status === 'expired'
        ? 'Health expired'
        : `Health renewal in ${urgent.days} day${urgent.days === 1 ? '' : 's'}`,
    )
  } else if (healthCover > 0) {
    parts.push(`Health ${coverShort(healthCover)}`)
  }
  if (parts.length === 0) {
    parts.push(`${policies.length} polic${policies.length === 1 ? 'y' : 'ies'} · ${coverShort(policies.reduce((s, p) => s + p.cover, 0))} cover`)
  } else if (urgent && urgent.policy.type !== 'health') {
    parts.push(
      urgent.status === 'expired'
        ? `${policyTypeLabel(urgent.policy.type).replace(' insurance', '')} expired`
        : `${policyTypeLabel(urgent.policy.type).replace(' insurance', '')} renewal in ${urgent.days} day${urgent.days === 1 ? '' : 's'}`,
    )
  }
  return { text: parts.join(' · '), warning }
}
