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

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`mfapi.in returned ${res.status}`)
  return (await res.json()) as unknown
}

/** mfapi.in dates are DD-MM-YYYY — normalise to ISO YYYY-MM-DD for sorting/display. */
export function toISODate(d: string): string {
  const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(d.trim())
  if (m) return `${m[3]}-${m[2]}-${m[1]}`
  return d
}

export async function fetchLatestNav(schemeCode: number): Promise<NavResult> {
  const json = (await fetchJson(`https://api.mfapi.in/mf/${schemeCode}`)) as {
    meta?: { scheme_name?: string }
    data?: { date: string; nav: string }[]
  }
  const latest = json.data?.[0]
  if (!latest || !latest.nav) throw new Error(`No NAV found for scheme ${schemeCode}`)
  const prev = json.data?.[1]
  return {
    nav: parseFloat(latest.nav),
    date: toISODate(latest.date),
    schemeName: json.meta?.scheme_name ?? '',
    prevNav: prev ? parseFloat(prev.nav) : null,
    prevDate: prev ? toISODate(prev.date) : null,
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
