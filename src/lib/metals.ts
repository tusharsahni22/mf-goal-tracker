export interface LiveMetalPrices {
  goldPerGramInr: number
  silverPerGramInr: number
  gold22kPerGramInr?: number
  gold18kPerGramInr?: number
  gold14kPerGramInr?: number
  xauUsd?: number
  xagUsd?: number
  usdInr?: number
  updatedAt: string
  source: string
}

let cached: { at: number; data: LiveMetalPrices } | null = null
const CACHE_TTL_MS = 5 * 60 * 1000

export async function fetchLiveMetalPrices(force = false): Promise<LiveMetalPrices> {
  if (!force && cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.data
  }
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 5000)
  let res: Response
  try {
    res = await fetch('/api/metals', { signal: ctrl.signal })
  } finally {
    clearTimeout(timer)
  }
  if (!res.ok) {
    throw new Error(`Could not fetch live metal prices (${res.status})`)
  }
  const data = (await res.json()) as LiveMetalPrices & { error?: string }
  if (data.error) throw new Error(data.error)
  cached = { at: Date.now(), data }
  return data
}
