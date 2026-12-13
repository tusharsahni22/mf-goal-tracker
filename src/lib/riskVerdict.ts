// Plain-language verdict for the per-fund volatility & drawdown rows
// (Analysis → Risk). Read-only: it only interprets the volatility and
// worst-drawdown figures already computed for display by
// riskFromNavHistory — it changes no calculation. Approved by Tushar
// 13 Dec 2026: a normal user sees "Volatility 18.6%" and learns nothing,
// so each fund gets one plain line saying which goal horizon it suits.

export type RiskVerdictBand = 'very-jumpy' | 'jumpy' | 'moderate' | 'calm'

export interface RiskVerdict {
  band: RiskVerdictBand
  label: string
  /** Severity tone for the dot; colour plus words, never colour alone. */
  tone: 'red' | 'amber' | 'neutral' | 'green'
}

/**
 * Band rules (volatility = annualised %, worst drawdown = signed %,
 * e.g. -31.6). Either figure can push a fund into a jumpier band.
 * Returns null when there is not enough data to judge — the row then
 * shows no verdict line rather than a guessed one.
 */
export function riskVerdict(
  volatilityPct: number | null | undefined,
  maxDrawdownPct: number | null | undefined,
): RiskVerdict | null {
  const vol = volatilityPct != null && Number.isFinite(volatilityPct) ? volatilityPct : null
  const dd = maxDrawdownPct != null && Number.isFinite(maxDrawdownPct) ? maxDrawdownPct : null
  if (vol == null && dd == null) return null

  if ((vol != null && vol >= 17) || (dd != null && dd <= -25)) {
    return { band: 'very-jumpy', label: 'Very jumpy — long goals only (3+ years)', tone: 'red' }
  }
  if ((vol != null && vol >= 13) || (dd != null && dd <= -15)) {
    return { band: 'jumpy', label: 'Jumpy — goals 2+ years away', tone: 'amber' }
  }
  // Moderate/calm are volatility judgements; a shallow drawdown alone
  // (with no volatility figure) is not enough data to call a fund calm.
  if (vol == null) return null
  if (vol >= 5) {
    return { band: 'moderate', label: 'Moderate — goals 1+ year away', tone: 'neutral' }
  }
  return { band: 'calm', label: 'Calm — safe for near goals', tone: 'green' }
}
