export type InvestBroker = 'groww' | 'indmoney'

/** Saved broker fund links, stored in AppState (fault 46): synced and
 *  backed up with everything else, cleared on sign-out/restore. */
export type InvestLinkMap = Record<string, Partial<Record<InvestBroker, string>>>

export interface ResolvedInvestLink {
  url: string
  broker: InvestBroker
  isFallback: boolean
  host: string
}

export function getInvestLinkFrom(
  map: InvestLinkMap,
  schemeCode: number | null | undefined,
  fundName: string,
  preferredBroker: InvestBroker = 'groww',
): ResolvedInvestLink | null {
  const codeKey = schemeCode != null ? String(schemeCode) : null
  const entry = (codeKey ? map[codeKey] : undefined) ?? map[fundName]
  if (!entry) return null

  const other: InvestBroker = preferredBroker === 'groww' ? 'indmoney' : 'groww'
  const directUrl = entry[preferredBroker]
  if (directUrl) {
    try {
      return { url: directUrl, broker: preferredBroker, isFallback: false, host: new URL(directUrl).hostname }
    } catch {
      return null
    }
  }
  const fallbackUrl = entry[other]
  if (fallbackUrl) {
    try {
      return { url: fallbackUrl, broker: other, isFallback: true, host: new URL(fallbackUrl).hostname }
    } catch {
      return null
    }
  }
  return null
}

/** Returns the updated map, or null when the URL is not a valid http(s) link. */
export function saveInvestLinkTo(
  map: InvestLinkMap,
  schemeCode: number | null | undefined,
  fundName: string,
  broker: InvestBroker,
  rawUrl: string,
): InvestLinkMap | null {
  let url: URL
  try {
    url = new URL(rawUrl.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null

  const next: InvestLinkMap = { ...map }
  const key = schemeCode != null ? String(schemeCode) : fundName
  next[key] = { ...(next[key] ?? {}), [broker]: url.toString() }
  if (schemeCode != null) {
    next[fundName] = { ...(next[fundName] ?? {}), [broker]: url.toString() }
  }
  return next
}
