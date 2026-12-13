import type { Allocations, Goal, Holding } from './types'
import { brokerDisplayName } from './broker'
import { inr } from './format'

/**
 * Redeem-preview input rules (fault 34). The preview used to default to
 * ₹50,000 against a ₹10,111 holding and silently cap the units while the
 * field still read 50000. Now every entry point — default, fund switch,
 * typing, deep link — goes through this cap, and the caller shows the
 * capped amount in the field plus a visible message.
 */
export interface CappedRedeem {
  /** Amount the field must show (never above the holding's value). */
  amount: number
  /** True when the requested amount was cut down to the holding's value. */
  capped: boolean
  /** Plain-language message when capped, else null. */
  message: string | null
}

export function capRedeemAmount(requested: number, holdingValue: number): CappedRedeem {
  const max = Math.max(0, Math.round(holdingValue))
  if (!Number.isFinite(requested) || requested <= 0) {
    return { amount: 0, capped: false, message: null }
  }
  if (requested > max) {
    return {
      amount: max,
      capped: true,
      message: `Capped at your available balance of ${inr(max)} — this holding is worth ${inr(max)}, so the preview uses ${inr(max)}.`,
    }
  }
  return { amount: Math.round(requested), capped: false, message: null }
}

/** Default preview amount: ₹50,000, or the whole holding when it is worth less. */
export function defaultRedeemAmount(holdingValue: number): number {
  return capRedeemAmount(50_000, holdingValue).amount
}

export function capRedeemUnits(requested: number, availableUnits: number): CappedRedeem {
  const max = Math.max(0, availableUnits)
  if (!Number.isFinite(requested) || requested <= 0) {
    return { amount: 0, capped: false, message: null }
  }
  if (requested > max) {
    return {
      amount: max,
      capped: true,
      message: `Capped at your available ${max.toLocaleString('en-IN', { maximumFractionDigits: 3 })} units.`,
    }
  }
  return { amount: requested, capped: false, message: null }
}

/**
 * Dropdown label identifying a holding by goal and platform — never by
 * folio number (owner's rule: folios only on the holding's own detail
 * screen). Value sits right after the fund name so a truncated closed
 * select still shows the amount, not "…· ₹1" (fault 34).
 * e.g. "HDFC Liquid Fund · ₹10,111 · Emergency · Groww"
 */
export function redeemOptionLabel(
  holding: Holding,
  allocations: Allocations,
  goals: Goal[],
): string {
  const shortName = holding.name.split(' — ')[0].split(' - ')[0].trim()
  const goalNames = Object.entries(allocations[holding.id] ?? {})
    .filter(([, p]) => p > 0)
    .map(([goalId]) => goals.find((g) => g.id === goalId)?.name)
    .filter((n): n is string => Boolean(n))
  const platform = brokerDisplayName(holding.broker)
  return [
    shortName,
    inr(holding.currentValue),
    goalNames.length > 0 ? goalNames.join(' + ') : 'Unassigned',
    platform ?? 'Platform not set',
  ].join(' · ')
}
