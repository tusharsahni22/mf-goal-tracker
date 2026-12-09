export type InvestBroker = 'groww' | 'indmoney'

const LINKS_KEY = 'mf-goal-tracker-invest-links'
const BROKER_KEY = 'mf-goal-tracker-preferred-broker'

type LinkMap = Record<string, Partial<Record<InvestBroker, string>>>

function loadLinks(): LinkMap {
  try {
    const raw = localStorage.getItem(LINKS_KEY)
    return raw ? (JSON.parse(raw) as LinkMap) : {}
  } catch {
    return {}
  }
}

export function getPreferredBroker(): InvestBroker {
  try {
    return localStorage.getItem(BROKER_KEY) === 'indmoney' ? 'indmoney' : 'groww'
  } catch {
    return 'groww'
  }
}

export function setPreferredBroker(broker: InvestBroker): void {
  try {
    localStorage.setItem(BROKER_KEY, broker)
  } catch {
    // ignore
  }
}

export interface ResolvedInvestLink {
  url: string
  broker: InvestBroker
  isFallback: boolean
  host: string
}

export function getInvestLink(
  schemeCode: number | null | undefined,
  fundName: string,
  preferredBroker: InvestBroker = getPreferredBroker(),
): ResolvedInvestLink | null {
  const map = loadLinks()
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

export function saveInvestLink(
  schemeCode: number | null | undefined,
  fundName: string,
  broker: InvestBroker,
  rawUrl: string,
): boolean {
  let url: URL
  try {
    url = new URL(rawUrl.trim())
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false

  const map = loadLinks()
  const key = schemeCode != null ? String(schemeCode) : fundName
  map[key] = { ...(map[key] ?? {}), [broker]: url.toString() }
  if (schemeCode != null) {
    map[fundName] = { ...(map[fundName] ?? {}), [broker]: url.toString() }
  }
  try {
    localStorage.setItem(LINKS_KEY, JSON.stringify(map))
  } catch {
    // ignore
  }
  return true
}
