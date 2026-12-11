// Broker / distributor behind a CAS holding, from the "(Advisor: <ARN>/<name>)"
// annotation on each scheme line. The raw advisor string is kept in the data;
// the UI shows the friendly name. Nothing is ever invented: unknown → null.

/** Raw advisor string → the distributor name part ("ARN-xxx/Name" → "Name"). */
export function brokerNameFromAdvisor(advisor: string | null | undefined): string | null {
  if (!advisor) return null
  const s = advisor.trim()
  if (!s) return null
  const afterSlash = s.includes('/') ? s.split('/').slice(1).join('/').trim() : s
  return afterSlash || null
}

const KNOWN_ADVISOR_CODES: Array<[RegExp, string]> = [
  [/\b(INZ000208032|ARN[-\s]?111569)\b|nextbillion|\bgroww\b/i, 'Groww'],
  [/\b(INZ000305337|INA100012190|INZ000303235|INA100014326|ARN[-\s]?165789)\b|indmoney|indstocks|finzoom/i, 'INDmoney'],
  [/\b(INZ000038238|ARN[-\s]?147908)\b|zerodha/i, 'Zerodha Coin'],
  [/\b(INZ000240532|ARN[-\s]?135648)\b|paytm/i, 'Paytm Money'],
  [/\b(INA000006040|ARN[-\s]?112340)\b|kuvera|arevuk/i, 'Kuvera'],
  [/\b(INZ000178034|ARN[-\s]?101460)\b|et\s?money/i, 'ET Money'],
  [/\bINZ000161333\b|upstox/i, 'Upstox'],
  [/\bINZ000205937\b|angel\s?one|angel\s?broking/i, 'Angel One'],
  [/\bINZ000163138\b|\bdhan\b/i, 'Dhan'],
  [/indstocks/i, 'INDstocks'],
]

/** Friendly broker name for the UI, or null when there is nothing to show. */
export function brokerDisplayName(raw: string | null | undefined): string | null {
  if (!raw) return null
  const full = raw.trim()
  if (!full) return null
  for (const [pattern, label] of KNOWN_ADVISOR_CODES) {
    if (pattern.test(full)) return label
  }
  const name = brokerNameFromAdvisor(full)
  if (!name) return null
  if (/^direct$/i.test(name)) return 'Direct'
  // Code-only advisor (the ARN repeated as the name, or a bare number) carries
  // no known distributor name — the plan is effectively direct.
  if (/^(ARN|INA|INZ)[-\s]?\d+$/i.test(name) || /^\d+$/.test(name)) return 'Direct'
  return name
}
