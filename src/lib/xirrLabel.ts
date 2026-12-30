import { pct } from './format'

/**
 * The one XIRR labelling rule, app-wide (owner, 30 Dec 2026):
 * nominal XIRR is always the primary figure, real (after inflation) is
 * secondary in parentheses, and the scope is stated. Never real-only —
 * a liquid fund earning 6–7% must not headline as "XIRR 2.3% · real".
 *
 * Values are decimals (0.068 = 6.8%), matching xirr()/realXirr().
 */
export function xirrLabel(opts: {
  nominal: number | null | undefined
  real?: number | null | undefined
  scope?: string
  decimals?: number
}): string {
  const d = opts.decimals ?? 1
  const scope = opts.scope ? ` · ${opts.scope}` : ''
  if (opts.nominal == null || !Number.isFinite(opts.nominal)) return `XIRR —${scope}`
  const real =
    opts.real != null && Number.isFinite(opts.real)
      ? ` (real ${pct(opts.real * 100, d)} after inflation)`
      : ''
  return `XIRR ${pct(opts.nominal * 100, d)} p.a.${real}${scope}`
}

/** Same rule for figures already on the percent scale (5.68 = 5.68%). */
export function xirrPctLabel(opts: {
  nominalPct: number | null | undefined
  realPct?: number | null | undefined
  scope?: string
  decimals?: number
}): string {
  return xirrLabel({
    nominal: opts.nominalPct == null ? null : opts.nominalPct / 100,
    real: opts.realPct == null ? null : opts.realPct / 100,
    scope: opts.scope,
    decimals: opts.decimals,
  })
}
