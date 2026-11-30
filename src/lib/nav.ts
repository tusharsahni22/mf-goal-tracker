/**
 * NAV via mfapi.in — free, public, no key. Data is AMFI's own NAV file.
 * MF NAV is published once a day by ~11pm IST, not intraday live.
 * Docs: https://www.mfapi.in — GET /mf/{schemeCode} returns { meta, data: [{date, nav}] }
 * (data[0] is the latest NAV, data[1] the previous business day). Search: GET /mf/search?q=<name>.
 */

export interface NavResult {
  nav: number
  date: string
  schemeName: string
  prevNav?: number | null
  prevDate?: string | null
}

export interface SchemeSearchResult {
  schemeCode: number
  schemeName: string
}

export interface NavPoint {
  date: string
  nav: number
}

/**
 * Fetch with retries for transient failures. On a phone the mfapi.in download
 * for a long-lived fund (UTI Nifty 50: 3,421 rows / ~135 KB) is the one most
 * likely to drop mid-flight — Safari reports that as a bare "Load failed".
 * One dropped download used to fail the whole fund's refresh; now it retries
 * twice (1s, then 2s) before giving up. Only network errors and 5xx/429 are
 * retried — a 4xx (e.g. wrong scheme code) fails fast, no point retrying.
 * Each attempt also gets a 30s timeout so a hung request can't stall a refresh.
 */
async function fetchJson(url: string, attempts = 3): Promise<unknown> {
  let lastError: unknown = null
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const ctrl = new AbortController()
    const timer = window.setTimeout(() => ctrl.abort(), 30_000)
    try {
      const res = await fetch(url, { signal: ctrl.signal })
      if (!res.ok) {
        const retryable = res.status === 429 || res.status >= 500
        if (!retryable || attempt === attempts) {
          throw new Error(`mfapi.in returned ${res.status}`)
        }
        lastError = new Error(`mfapi.in returned ${res.status}`)
      } else {
        return (await res.json()) as unknown
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') {
        lastError = new Error('Request timed out')
      } else if (e instanceof Error && e.message.startsWith('mfapi.in returned')) {
        throw e
      } else {
        // Network failure (Safari: "Load failed", Chrome: "Failed to fetch").
        lastError = e
      }
      if (attempt === attempts) break
    } finally {
      window.clearTimeout(timer)
    }
    await new Promise((r) => window.setTimeout(r, attempt === 1 ? 1000 : 2000))
  }
  throw lastError instanceof Error ? lastError : new Error('Network request failed')
}

/** mfapi.in dates are DD-MM-YYYY — normalise to ISO YYYY-MM-DD for sorting/display. */
export function toISODate(d: string): string {
  const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(d.trim())
  if (m) return `${m[3]}-${m[2]}-${m[1]}`
  return d
}

/**
 * mfapi.in chokes on many parallel full-history downloads — every /mf/{code}
 * returns the scheme's ENTIRE NAV history, and the app used to fire ~15 of
 * them at once (9 latest-NAV + 6 chart histories, plus AnalysisTab's own
 * uncached copies), so the history calls failed while the latest-NAV calls
 * succeeded. Two guards:
 *  1. At most 2 fetches run at once, with a 150ms gap between starts.
 *  2. In-flight fetches are shared per scheme code, so the refresh and the
 *     charts never download the same scheme twice (the 3 HDFC Liquid folios
 *     share one code — one fetch, not three).
 * Latest NAV reuses the history fetch (same endpoint, same payload) instead
 * of downloading the same scheme a second time. NAV is published once a day,
 * so the 1h cache is harmless.
 */
const MAX_CONCURRENT = 2
const START_GAP_MS = 150
let running = 0
const queue: Array<() => void> = []
function runLimited<T>(fn: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const task = () => {
      running++
      fn().then(resolve, reject).finally(() => {
        running--
        const next = queue.shift()
        if (next) setTimeout(next, START_GAP_MS)
      })
    }
    if (running < MAX_CONCURRENT) task()
    else queue.push(task)
  })
}

/** In-memory cache for NAV histories (1h TTL) so several charts share one fetch. */
const historyCache = new Map<number, { at: number; data: NavPoint[] }>()
/** Fetches already in flight, per scheme code — concurrent callers share one. */
const historyInflight = new Map<number, Promise<NavPoint[]>>()

export async function fetchNavHistoryCached(schemeCode: number): Promise<NavPoint[]> {
  const hit = historyCache.get(schemeCode)
  if (hit && Date.now() - hit.at < 60 * 60 * 1000) return hit.data
  const pending = historyInflight.get(schemeCode)
  if (pending) return pending
  const p = runLimited(() => fetchNavHistory(schemeCode)).then((data) => {
    historyCache.set(schemeCode, { at: Date.now(), data })
    return data
  })
  historyInflight.set(schemeCode, p)
  // Clear the in-flight entry once settled so a later retry can start fresh.
  void p.then(
    () => {
      if (historyInflight.get(schemeCode) === p) historyInflight.delete(schemeCode)
    },
    () => {
      if (historyInflight.get(schemeCode) === p) historyInflight.delete(schemeCode)
    },
  )
  return p
}

export async function fetchLatestNav(schemeCode: number): Promise<NavResult> {
  try {
    // Same endpoint and payload as the history fetch — reuse it so charts share the cache.
    const hist = await fetchNavHistoryCached(schemeCode)
    const latest = hist[hist.length - 1]
    if (!latest) throw new Error(`No NAV found for scheme ${schemeCode}`)
    const prev = hist[hist.length - 2]
    return {
      nav: latest.nav,
      date: latest.date,
      schemeName: '',
      prevNav: prev ? prev.nav : null,
      prevDate: prev ? prev.date : null,
    }
  } catch (err) {
    // Fallback to the lightweight /latest endpoint (~300 bytes) if the full-history
    // download was dropped or timed out on mfapi.in.
    const json = (await fetchJson(`https://api.mfapi.in/mf/${schemeCode}/latest`)) as {
      meta?: { scheme_name?: string }
      data?: { date: string; nav: string }[]
    }
    const row = json.data?.[0]
    const nav = row ? parseFloat(row.nav) : NaN
    if (!row || !Number.isFinite(nav)) {
      throw err instanceof Error ? err : new Error(`No NAV found for scheme ${schemeCode}`)
    }
    return {
      nav,
      date: toISODate(row.date),
      schemeName: json.meta?.scheme_name ?? '',
      prevNav: null,
      prevDate: null,
    }
  }
}

/** Full NAV history, oldest first. Can be long — callers should slice what they need. */
export async function fetchNavHistory(schemeCode: number): Promise<NavPoint[]> {
  const json = (await fetchJson(`https://api.mfapi.in/mf/${schemeCode}`)) as {
    data?: { date: string; nav: string }[]
  }
  const rows = (json.data ?? [])
    .map((d) => ({ date: toISODate(d.date), nav: parseFloat(d.nav) }))
    .filter((d) => Number.isFinite(d.nav) && d.date)
    .sort((a, b) => a.date.localeCompare(b.date))
  return rows
}

export async function searchSchemes(query: string): Promise<SchemeSearchResult[]> {
  const json = (await fetchJson(
    `https://api.mfapi.in/mf/search?q=${encodeURIComponent(query)}`,
  )) as { schemeCode: number; schemeName: string }[]
  if (!Array.isArray(json)) return []
  return json.slice(0, 12).map((s) => ({ schemeCode: s.schemeCode, schemeName: s.schemeName }))
}
