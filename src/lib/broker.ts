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

/** Friendly broker name for the UI, or null when there is nothing to show. */
export function brokerDisplayName(raw: string | null | undefined): string | null {
  const name = brokerNameFromAdvisor(raw)
  if (!name) return null
  if (/^direct$/i.test(name)) return 'Direct'
  // Code-only advisor (the ARN repeated as the name, or a bare number) carries
  // no distributor name — the plan is effectively direct.
  if (/^(ARN|INA|INZ)[-\s]?\d+$/i.test(name) || /^\d+$/.test(name)) return 'Direct'
  if (/indmoney/i.test(name)) return 'INDmoney'
  if (/nextbillion/i.test(name)) return 'Groww'
  if (/indstocks/i.test(name)) return 'INDstocks'
  return name
}
