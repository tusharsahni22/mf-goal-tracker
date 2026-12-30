/**
 * NAV via mfapi.in — free, public, no key. Data is AMFI's own NAV file.
 * MF NAV is published once a day by ~11pm IST, not intraday live.
 * Docs: https://www.mfapi.in — GET /mf/{schemeCode} returns { meta, data: [{date, nav}] }
 * (data[0] is the latest NAV, data[1] the previous business day). Search: GET /mf/search?q=<name>.
 */

import { localDateString } from './format'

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
 * Merge extra NAV points into a history by date, oldest first.
 *
 * The chart history source (mfapi.in) can lag the latest-NAV source
 * (AMFI batch) by days — 30 Dec 2026 mfapi history ended 27 Dec while
 * the stored AMFI pair already held 28 + 29 Dec, so the daily-profit
 * chart stopped at 27 Dec even though Home showed 28–29 Dec prices.
 * The stored latest+prev pair is real published NAV, so it belongs in
 * the series. Extra points win on a duplicate date (AMFI official over
 * mfapi republication); a date nobody has is never invented.
 */
export function mergeNavPoints(history: NavPoint[], extra: NavPoint[]): NavPoint[] {
  const byDate = new Map<string, NavPoint>()
  for (const p of [...history, ...extra]) {
    if (p && p.date && Number.isFinite(p.nav) && p.nav > 0) byDate.set(p.date, p)
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date))
}

/** A holding's stored latest+prev NAV pair as history points. */
export function storedNavPoints(h: {
  nav?: number | null
  navDate?: string | null
  prevNav?: number | null
  prevNavDate?: string | null
}): NavPoint[] {
  const out: NavPoint[] = []
  if (h.prevNavDate && h.prevNav != null) out.push({ date: h.prevNavDate, nav: h.prevNav })
  if (h.navDate && h.nav != null) out.push({ date: h.navDate, nav: h.nav })
  return out
}

/** Persisted daily NAV snapshots: schemeCode -> { YYYY-MM-DD: nav }. */
export type NavSnapshots = Record<string, Record<string, number>>

export const NAV_SNAPSHOT_CAP = 400

/** Record seen NAV points into snapshots (newest 400 dates per scheme). */
export function recordNavSnapshots(
  existing: NavSnapshots | undefined,
  pointsByCode: Iterable<readonly [number, NavPoint[]]>,
): NavSnapshots {
  const out: NavSnapshots = {}
  for (const [code, byDate] of Object.entries(existing ?? {})) out[code] = { ...byDate }
  for (const [code, points] of pointsByCode) {
    if (!Number.isFinite(code) || code <= 0) continue
    const byDate = { ...(out[String(code)] ?? {}) }
    for (const pt of points) {
      if (pt.date && Number.isFinite(pt.nav) && pt.nav > 0) byDate[pt.date] = pt.nav
    }
    const dates = Object.keys(byDate).sort()
    for (const d of dates.slice(0, Math.max(0, dates.length - NAV_SNAPSHOT_CAP))) delete byDate[d]
    if (Object.keys(byDate).length > 0) out[String(code)] = byDate
  }
  return out
}

export function snapshotNavPoints(
  snapshots: NavSnapshots | undefined,
  schemeCode: number | null | undefined,
): NavPoint[] {
  if (schemeCode == null) return []
  const byDate = snapshots?.[String(schemeCode)] ?? {}
  return Object.entries(byDate)
    .filter(([, nav]) => Number.isFinite(nav) && nav > 0)
    .map(([date, nav]) => ({ date, nav }))
    .sort((a, b) => a.date.localeCompare(b.date))
}

/** Weekday dates strictly between two ISO dates (holidays unknown — a
 *  backfill attempt that returns nothing proves it was a holiday). */
export function weekdayDatesBetween(fromIso: string, toIso: string): string[] {
  const out: string[] = []
  const d = new Date(`${fromIso}T00:00:00Z`)
  const end = new Date(`${toIso}T00:00:00Z`)
  if (Number.isNaN(d.getTime()) || Number.isNaN(end.getTime())) return out
  d.setUTCDate(d.getUTCDate() + 1)
  while (d < end) {
    const day = d.getUTCDay()
    if (day !== 0 && day !== 6) out.push(d.toISOString().slice(0, 10))
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return out
}

/**
 * Missing weekday NAV dates between the oldest and newest known point
 * in the recent window. Only gaps after `sinceIso` count, so an old
 * history hole never triggers endless backfill attempts.
 */
export function missingNavWeekdays(knownDates: string[], sinceIso: string): string[] {
  const dates = [...new Set(knownDates.filter(Boolean))].sort()
  if (dates.length < 2) return []
  const known = new Set(dates)
  const missing: string[] = []
  for (let i = 1; i < dates.length; i++) {
    for (const d of weekdayDatesBetween(dates[i - 1], dates[i])) {
      if (d >= sinceIso && !known.has(d)) missing.push(d)
    }
  }
  return missing
}

/**
 * Backfill historical NAV points for missing dates from AMFI's official
 * NAV history report (server-side, cached). mfapi history can lag by
 * days; AMFI history had 28 Dec 2026 while mfapi ended 24 Dec.
 * Returns schemeCode -> points in [fromIso, toIso]. Throws on failure
 * so the caller can label the gap honestly instead of spinning.
 */
export async function fetchNavBackfill(
  schemeCodes: number[],
  fromIso: string,
  toIso: string,
  timeoutMs = 20000,
): Promise<Map<number, NavPoint[]>> {
  const codes = [...new Set(schemeCodes)].filter((c) => Number.isFinite(c) && c > 0)
  const out = new Map<number, NavPoint[]>()
  if (codes.length === 0) return out
  const res = await fetchWithTimeout(
    `/api/nav?codes=${codes.join(',')}&from=${fromIso}&to=${toIso}`,
    timeoutMs,
  )
  if (!res.ok) throw new Error(`NAV history service returned ${res.status}`)
  const data = (await res.json()) as {
    history?: Array<{ schemeCode: number; points: NavPoint[] }>
  }
  for (const row of data.history ?? []) {
    const pts = (row.points ?? []).filter(
      (pt) => pt.date && Number.isFinite(pt.nav) && pt.nav > 0,
    )
    if (pts.length > 0) out.set(row.schemeCode, pts)
  }
  return out
}

/**
 * Clean a NAV history ONCE for return-based maths (volatility, drawdown,
 * period/rolling returns, group simulation, TWR) — fault 29.
 *
 * mfapi.in histories contain data glitches and face-value restatements
 * (e.g. HDFC Liquid 119091, 2015-08-30: NAV 28.56 -> 2857.24, a 100x
 * restatement, not a market move). A real mutual fund never moves more
 * than ~25% in a day (worst crash days are ~-13%), so a daily move beyond
 * +/-50% is a data error: that day's return is dropped (treated as 0) and
 * the series is chain-linked from there, so later genuine moves still
 * count and a permanent 100x restatement neither inflates volatility nor
 * shows up as a -99% drawdown / period return. A one-day spike that
 * reverts the next day is neutralised the same way.
 *
 * The cleaned levels are on the ORIGINAL scale, so this is for returns
 * only — never for valuing units held today (units x raw NAV), where the
 * post-restatement NAV level is the real one.
 */
export function cleanNavHistory(history: NavPoint[]): NavPoint[] {
  // Histories are oldest-first (fetchNavHistory sorts); preserve that
  // order — chain-linking is sequential.
  const rows = history.filter((p) => p && p.date && Number.isFinite(p.nav) && p.nav > 0)
  // Duplicate dates: keep the last row for that date.
  const deduped = rows.filter((p, i) => i === rows.length - 1 || rows[i + 1].date !== p.date)
  const out: NavPoint[] = []
  let prevRaw: number | null = null
  let level = 0
  for (const p of deduped) {
    if (prevRaw == null || level <= 0) {
      level = p.nav
    } else {
      const r = p.nav / prevRaw - 1
      level = level * (1 + (Math.abs(r) > 0.5 ? 0 : r))
    }
    out.push({ date: p.date, nav: level })
    prevRaw = p.nav
  }
  return out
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
async function fetchJson(url: string, attempts = 3, timeoutMs = 30_000): Promise<unknown> {
  let lastError: unknown = null
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const ctrl = new AbortController()
    const timer = window.setTimeout(() => ctrl.abort(), timeoutMs)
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

/** Plain fetch with a hard timeout — no retry. Used for /api/nav calls,
 *  which previously had NO timeout: a hung AMFI download on the server
 *  left the phone on "Refreshing NAV..." indefinitely (30 Dec 2026). */
export async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  const ctrl = new AbortController()
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    return await fetch(url, { signal: ctrl.signal })
  } finally {
    window.clearTimeout(timer)
  }
}

export interface NavBatchResult {
  /** schemeCode -> latest NAV (only schemes AMFI knows). */
  byCode: Map<number, NavResult>
  /** Scheme codes AMFI did not return — partial failure, others still apply. */
  missing: number[]
}

/**
 * Latest NAV for many schemes in ONE request: the server downloads AMFI's
 * NAVAll.txt once and answers for every code. This replaces the per-fund
 * mfapi race in the refresh path — mfapi.in took 62s for one scheme on
 * 30 Dec 2026 (30s client timeout x 3 retries = up to 93s) and, because
 * updates applied only after every fund finished, no values ever landed.
 * AMFI is the official source mfapi republishes, and it was fresher.
 * Hard 9s budget; throws on timeout/network so the caller can end the
 * refreshing state with a plain error instead of spinning forever.
 */
export async function fetchLatestNavBatch(
  schemeCodes: number[],
  timeoutMs = 9000,
): Promise<NavBatchResult> {
  const codes = [...new Set(schemeCodes)].filter((c) => Number.isFinite(c) && c > 0)
  if (codes.length === 0) return { byCode: new Map(), missing: [] }
  const res = await fetchWithTimeout(`/api/nav?codes=${codes.join(',')}`, timeoutMs)
  if (!res.ok) throw new Error(`NAV service returned ${res.status}`)
  const data = (await res.json()) as {
    results?: Array<NavResult & { schemeCode: number }>
    missing?: number[]
  }
  const byCode = new Map<number, NavResult>()
  for (const r of data.results ?? []) {
    if (Number.isFinite(r.nav) && r.date) byCode.set(r.schemeCode, r)
  }
  const missing = codes.filter((c) => !byCode.has(c))
  return { byCode, missing }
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

/** In-memory cache & deduplication for latest NAV (15m TTL) so duplicate folios share 1 request. */
const latestCache = new Map<number, { at: number; data: NavResult }>()
const latestInflight = new Map<number, Promise<NavResult>>()


/**
 * Latest NAV date that should exist by now (IST): NAV dated D publishes
 * ~23:00 IST on D, so before 23:00 the newest dated NAV is yesterday's;
 * weekends roll back to Friday. Market holidays are not modelled — the
 * AMFI cross-check below simply returns the older date then, harmless.
 */
export function expectedLatestNavDate(now = new Date()): string {
  const ist = new Date(now.getTime() + 5.5 * 3600 * 1000)
  const d = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()))
  if (ist.getUTCHours() < 23) d.setUTCDate(d.getUTCDate() - 1)
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}

/**
 * Should the app auto-refresh NAV on load?
 *
 * The old gate only compared the last-refresh TIMESTAMP with the latest
 * 23:00 IST publish — so a refresh that fetched stale prices (mfapi.in
 * stuck at 24 Dec on 29 Dec 2026) stamped "refreshed today" and the app
 * never refetched, even after the AMFI cross-check shipped. Stored NAV
 * DATES are the ground truth: if any fund's NAV is dated well before the
 * latest expected publish, refresh again regardless of when the last
 * refresh ran. The 2-day tolerance absorbs market holidays (expected
 * Friday, actual Thursday) without refetching all weekend; the 15-minute
 * cooldown stops a genuinely-down source causing a fetch on every load.
 */
export function navRefreshNeeded(input: {
  lastRefreshIso: string | null | undefined
  /** When an auto-refresh was last ATTEMPTED (success or failure). A failed
   *  or abandoned refresh must not re-trigger on every app open. */
  lastAttemptIso?: string | null
  /** navDate of every MF holding (null/undefined = missing). */
  mfNavDates: Array<string | null | undefined>
  /** Any MF holding missing schemeCode or nav entirely. */
  hasMissing: boolean
  now?: Date
}): boolean {
  const now = input.now ?? new Date()
  const attemptedAt = input.lastAttemptIso ? new Date(input.lastAttemptIso).getTime() : NaN
  if (Number.isFinite(attemptedAt) && now.getTime() - attemptedAt < 15 * 60 * 1000) return false
  if (input.hasMissing || input.mfNavDates.some((d) => !d)) return true
  const refreshedAt = input.lastRefreshIso ? new Date(input.lastRefreshIso).getTime() : NaN
  if (!Number.isFinite(refreshedAt)) return true

  // Latest 23:00 IST publish timestamp already passed.
  const istOffsetMs = 5.5 * 3600 * 1000
  const istNow = new Date(now.getTime() + istOffsetMs)
  const cutoffIst =
    Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate(), 23, 0, 0) -
    istOffsetMs
  const latestPublishMs = now.getTime() >= cutoffIst ? cutoffIst : cutoffIst - 24 * 3600 * 1000
  if (refreshedAt < latestPublishMs) return true

  // Refreshed since the last publish, but the prices it fetched are dated
  // well before that publish (stale-source success) — fetch again.
  const expected = expectedLatestNavDate(now)
  const threshold = new Date(`${expected}T00:00:00Z`)
  threshold.setUTCDate(threshold.getUTCDate() - 2)
  const thresholdIso = threshold.toISOString().slice(0, 10)
  const hasStaleDate = input.mfNavDates.some((d) => d != null && d < thresholdIso)
  if (!hasStaleDate) return false
  return now.getTime() - refreshedAt >= 15 * 60 * 1000
}

/** Take the newer-dated NAV; the older one becomes prev when it predates it. */
export function pickNewerNav(a: NavResult, b: NavResult | null): NavResult {
  if (!b || b.date <= a.date) return a
  return { ...b, prevNav: a.nav, prevDate: a.date }
}

async function fetchAmfiNav(schemeCode: number): Promise<NavResult | null> {
  try {
    const res = await fetchWithTimeout(`/api/nav?code=${schemeCode}&prefer=amfi`, 9000)
    if (!res.ok) return null
    const data = (await res.json()) as NavResult
    return Number.isFinite(data.nav) && data.date ? data : null
  } catch {
    return null
  }
}

async function fetchLatestNavDirect(schemeCode: number): Promise<NavResult> {
  // Fetch only the last 14 days (~400 bytes) instead of the full multi-year history,
  // so every fund gets both latest NAV and previous-day NAV fast without dropped downloads.
  const end = new Date()
  const start = new Date(end.getTime() - 14 * 24 * 3600 * 1000)
  const fmt = (d: Date) => localDateString(d)

  try {
    const recentJson = (await fetchJson(
      `https://api.mfapi.in/mf/${schemeCode}?startDate=${fmt(start)}&endDate=${fmt(end)}`,
      1,
      4000,
    )) as {
      meta?: { scheme_name?: string }
      data?: { date: string; nav: string }[]
    }

    const rows = (recentJson.data ?? [])
      .map((d) => ({ date: toISODate(d.date), nav: parseFloat(d.nav) }))
      .filter((d) => Number.isFinite(d.nav) && d.date)
      .sort((a, b) => a.date.localeCompare(b.date))

    if (rows.length > 0) {
      const latest = rows[rows.length - 1]
      const prev = rows.length >= 2 ? rows[rows.length - 2] : null
      const result: NavResult = {
        nav: latest.nav,
        date: latest.date,
        schemeName: recentJson.meta?.scheme_name ?? '',
        prevNav: prev ? prev.nav : null,
        prevDate: prev ? prev.date : null,
      }
      // mfapi.in can lag AMFI by days while still succeeding (29 Dec 2026:
      // mfapi stuck at 24 Dec, AMFI had 28 Dec) — a stale success must not
      // block the AMFI fallback. Cross-check when older than expected.
      if (result.date < expectedLatestNavDate()) {
        return pickNewerNav(result, await fetchAmfiNav(schemeCode))
      }
      return result
    }
  } catch {
    // Fall through to /latest and server-side AMFI fallback
  }

  try {
    const json = (await fetchJson(`https://api.mfapi.in/mf/${schemeCode}/latest`, 1, 4000)) as {
      meta?: { scheme_name?: string }
      data?: { date: string; nav: string }[]
    }
    const row = json.data?.[0]
    const nav = row ? parseFloat(row.nav) : NaN
    if (row && Number.isFinite(nav)) {
      return {
        nav,
        date: toISODate(row.date),
        schemeName: json.meta?.scheme_name ?? '',
        prevNav: null,
        prevDate: null,
      }
    }
  } catch {
    // Fall through to server-side /api/nav (AMFI NAVAll.txt fallback)
  }

  const res = await fetchWithTimeout(`/api/nav?code=${schemeCode}`, 9000)
  if (!res.ok) throw new Error(`No NAV found for scheme ${schemeCode}`)
  const data = (await res.json()) as NavResult
  if (!Number.isFinite(data.nav)) throw new Error(`No NAV found for scheme ${schemeCode}`)
  return data
}

export async function fetchLatestNav(schemeCode: number): Promise<NavResult> {
  const hit = latestCache.get(schemeCode)
  if (hit && Date.now() - hit.at < 15 * 60 * 1000) return hit.data
  const pending = latestInflight.get(schemeCode)
  if (pending) return pending
  const p = fetchLatestNavDirect(schemeCode).then((data) => {
    latestCache.set(schemeCode, { at: Date.now(), data })
    return data
  })
  latestInflight.set(schemeCode, p)
  void p.then(
    () => {
      if (latestInflight.get(schemeCode) === p) latestInflight.delete(schemeCode)
    },
    () => {
      if (latestInflight.get(schemeCode) === p) latestInflight.delete(schemeCode)
    },
  )
  return p
}

/** Full NAV history (up to 5Y), oldest first. Uses startDate/endDate to avoid dropped downloads on mfapi.in. */
export async function fetchNavHistory(schemeCode: number): Promise<NavPoint[]> {
  const end = new Date()
  const start = new Date(end.getTime() - 5 * 365 * 24 * 3600 * 1000)
  const fmt = (d: Date) => localDateString(d)
  let json = (await fetchJson(
    `https://api.mfapi.in/mf/${schemeCode}?startDate=${fmt(start)}&endDate=${fmt(end)}`,
  )) as {
    data?: { date: string; nav: string }[]
  }
  if (!json.data || json.data.length === 0) {
    json = (await fetchJson(`https://api.mfapi.in/mf/${schemeCode}`)) as {
      data?: { date: string; nav: string }[]
    }
  }
  const rows = (json.data ?? [])
    .map((d) => ({ date: toISODate(d.date), nav: parseFloat(d.nav) }))
    .filter((d) => Number.isFinite(d.nav) && d.date)
    .sort((a, b) => a.date.localeCompare(b.date))
  return rows
}

const schemeSearchCache = new Map<string, SchemeSearchResult[]>()

export async function searchSchemes(query: string): Promise<SchemeSearchResult[]> {
  const key = query.trim().toLowerCase()
  if (!key) return []
  const cached = schemeSearchCache.get(key)
  if (cached) return cached
  const json = (await fetchJson(
    `https://api.mfapi.in/mf/search?q=${encodeURIComponent(query)}`,
    1,
    7_000,
  )) as { schemeCode: number; schemeName: string }[]
  if (!Array.isArray(json)) return []
  const results = json.slice(0, 12).map((s) => ({ schemeCode: s.schemeCode, schemeName: s.schemeName }))
  schemeSearchCache.set(key, results)
  return results
}

/**
 * Auto-resolve an AMFI schemeCode from a CAS scheme ISIN or name.
 * 1) Tries /api/nav?isin=...&name=... (exact ISIN + space-normalized AMFI NAVAll.txt match)
 * 2) Falls back to mfapi.in search with space/hyphen normalization.
 */
export async function resolveSchemeCodeByName(
  rawName: string,
  isin?: string | null,
): Promise<number | null> {
  // 1) Try AMFI ISIN + fuzzy name endpoint first (handles Nifty50Index, SMALLCAP250INDEX, JioBlackRock, etc.)
  try {
    const params = new URLSearchParams()
    if (isin) params.set('isin', isin)
    if (rawName) params.set('name', rawName)
    const res = await fetchWithTimeout(`/api/nav?${params.toString()}`, 9000)
    if (res.ok) {
      const data = (await res.json()) as { schemeCode?: number }
      if (typeof data.schemeCode === 'number' && data.schemeCode > 0) {
        return data.schemeCode
      }
    }
  } catch {
    // Fall through to mfapi.in search
  }

  // 2) Normalize spaces around digits and strip plan/option suffixes for mfapi.in search
  const cleaned = rawName
    .replace(/\([^)]*\)/g, '')
    .replace(/([a-zA-Z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-zA-Z])/g, '$1 $2')
    .replace(/[-–—]+/g, ' ')
    .replace(/\b(direct|regular)\s*(plan|growth|option|idcw|dividend)?\b.*$/i, '')
    .replace(/\b(growth|idcw|dividend)\s*(plan|option)?\b.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
  const query = cleaned.length >= 4 ? cleaned : rawName.trim().slice(0, 40)
  if (query.length < 3) return null

  try {
    const results = await searchSchemes(query)
    if (results.length === 0) return null
    const wantDirect = /direct/i.test(rawName)
    const wantGrowth = /growth/i.test(rawName) || !/idcw|dividend/i.test(rawName)

    let best: SchemeSearchResult | null = null
    let bestScore = -1
    for (const r of results) {
      let score = 0
      const isDirect = /direct/i.test(r.schemeName)
      const isGrowth = /growth/i.test(r.schemeName) && !/idcw|dividend/i.test(r.schemeName)
      if (wantDirect === isDirect) score += 4
      if (wantGrowth === isGrowth) score += 3
      if (r.schemeName.toLowerCase().includes(cleaned.toLowerCase())) score += 2
      if (score > bestScore) {
        bestScore = score
        best = r
      }
    }
    return best?.schemeCode ?? results[0].schemeCode
  } catch {
    return null
  }
}
