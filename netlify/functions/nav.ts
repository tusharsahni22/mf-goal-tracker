import type { Handler } from '@netlify/functions'
import { errorResponse, json, preflight } from './_lib/http'

interface AmfiEntry {
  schemeCode: number
  schemeName: string
  isinGrowth: string
  isinReinvest: string
  nav: number
  date: string
  normName: string
}

type AmfiIndex = {
  at: number
  byCode: Map<number, AmfiEntry>
  byIsin: Map<string, AmfiEntry>
  list: AmfiEntry[]
}
let cachedAmfi: AmfiIndex | null = null
let amfiInflight: Promise<AmfiIndex> | null = null

// Hard timeouts: a hung source must never hang the function (30 Dec 2026:
// mfapi took 62s for one scheme client-side and >30s server-side, hitting
// Netlify's 30s function limit with a 502 while the phone sat on
// "Refreshing NAV..." and no values ever landed).
const MFAPI_TIMEOUT_MS = 4000
const AMFI_TIMEOUT_MS = 9000
const AMFI_HISTORY_TIMEOUT_MS = 20000

async function fetchWithTimeout(url: string, timeoutMs: number, init?: RequestInit): Promise<Response> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    return await fetch(url, { ...init, signal: ctrl.signal })
  } finally {
    clearTimeout(timer)
  }
}

const MONTHS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
}

function amfiDateToIso(raw: string): string {
  const m = /^(\d{2})-([A-Za-z]{3})-(\d{4})$/.exec(raw.trim())
  if (!m) return raw.trim()
  const mo = MONTHS[m[2].toLowerCase()]
  return mo ? `${m[3]}-${mo}-${m[1]}` : raw.trim()
}

function normAlnum(s: string): string {
  return s
    .replace(/\([^)]*\)/g, '')
    .replace(/\b(direct|regular)\b/gi, '')
    .replace(/\b(plan|growth|option|idcw|dividend)\b/gi, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

async function getAmfiIndex(): Promise<AmfiIndex> {
  if (cachedAmfi && Date.now() - cachedAmfi.at < 30 * 60 * 1000) {
    return cachedAmfi
  }
  // One download shared by every concurrent caller on this instance —
  // parallel per-fund requests used to each pull the 1.5 MB file.
  if (amfiInflight) return amfiInflight
  amfiInflight = downloadAmfiIndex().finally(() => {
    amfiInflight = null
  })
  return amfiInflight
}

async function downloadAmfiIndex(): Promise<AmfiIndex> {
  // portal.* is where www.amfiindia.com 302-redirects; go direct, one hop less.
  const res = await fetchWithTimeout('https://portal.amfiindia.com/spages/NAVAll.txt', AMFI_TIMEOUT_MS, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
  })
  if (!res.ok) throw new Error(`AMFI returned ${res.status}`)
  const text = await res.text()
  const byCode = new Map<number, AmfiEntry>()
  const byIsin = new Map<string, AmfiEntry>()
  const list: AmfiEntry[] = []

  for (const line of text.split(/\r?\n/)) {
    const parts = line.split(';')
    if (parts.length < 6) continue
    const code = Number(parts[0])
    const nav = parseFloat(parts[parts.length - 2])
    const dateRaw = parts[parts.length - 1]
    if (!Number.isFinite(code) || !Number.isFinite(nav)) continue
    const isinGrowth = (parts[1] || '').trim().toUpperCase()
    const isinReinvest = (parts[2] || '').trim().toUpperCase()
    const schemeName = parts
      .slice(3, parts.length - 2)
      .map((s) => s.trim())
      .filter(Boolean)
      .join(' - ')
    const entry: AmfiEntry = {
      schemeCode: code,
      schemeName,
      isinGrowth,
      isinReinvest,
      nav,
      date: amfiDateToIso(dateRaw),
      normName: normAlnum(schemeName),
    }
    byCode.set(code, entry)
    if (isinGrowth.startsWith('INF')) byIsin.set(isinGrowth, entry)
    if (isinReinvest.startsWith('INF')) byIsin.set(isinReinvest, entry)
    list.push(entry)
  }
  cachedAmfi = { at: Date.now(), byCode, byIsin, list }
  return cachedAmfi
}

/** AMFI index, or the stale cached copy if the download fails/times out. */
async function getAmfiIndexOrStale(): Promise<AmfiIndex> {
  try {
    return await getAmfiIndex()
  } catch (err) {
    if (cachedAmfi) return cachedAmfi
    throw err
  }
}

// AMFI historical NAV report cache, per date range (30 min). The report
// is all-schemes (~40k lines for 2 days) and slow, so it is fetched only
// when the client detects a missing weekday, never on routine refresh.
const historyCache = new Map<string, { at: number; byCode: Map<number, { date: string; nav: number }[]> }>()
const historyInflight = new Map<string, Promise<Map<number, { date: string; nav: number }[]>>>()

const MONTH_NAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
function isoToAmfiDate(iso: string): string {
  const [y, m, d] = iso.split('-')
  return `${d}-${MONTH_NAMES[Number(m) - 1]}-${y}`
}

async function getAmfiHistory(
  fromIso: string,
  toIso: string,
): Promise<Map<number, { date: string; nav: number }[]>> {
  const key = `${fromIso}..${toIso}`
  const hit = historyCache.get(key)
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.byCode
  const pending = historyInflight.get(key)
  if (pending) return pending
  const p = (async () => {
    const url =
      'https://portal.amfiindia.com/DownloadNAVHistoryReport_Po.aspx?tp=1' +
      `&frmdt=${isoToAmfiDate(fromIso)}&todt=${isoToAmfiDate(toIso)}`
    const res = await fetchWithTimeout(url, AMFI_HISTORY_TIMEOUT_MS, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
    })
    if (!res.ok) throw new Error(`AMFI history returned ${res.status}`)
    const text = await res.text()
    const byCode = new Map<number, { date: string; nav: number }[]>()
    for (const line of text.split(/\r?\n/)) {
      const parts = line.split(';')
      // code;name;plan;option;isinGrowth;isinReinvest;nav;date
      if (parts.length < 8) continue
      const code = Number(parts[0])
      const nav = parseFloat(parts[parts.length - 2])
      const date = amfiDateToIso(parts[parts.length - 1])
      if (!Number.isFinite(code) || !Number.isFinite(nav) || nav <= 0) continue
      if (date < fromIso || date > toIso) continue
      const rows = byCode.get(code) ?? []
      rows.push({ date, nav })
      byCode.set(code, rows)
    }
    for (const rows of byCode.values()) rows.sort((a, b) => a.date.localeCompare(b.date))
    historyCache.set(key, { at: Date.now(), byCode })
    return byCode
  })().finally(() => historyInflight.delete(key))
  historyInflight.set(key, p)
  return p
}

export const handler: Handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return preflight()
  if (event.httpMethod !== 'GET') return json(405, { error: 'Method not allowed' })

  try {
    // Batch: ?codes=119091,120594,... — ONE AMFI download for every fund.
    // The client refresh used to fire a request per fund, each racing a
    // slow mfapi call; one 62s scheme blocked all values from landing.
    const rawCodes = event.queryStringParameters?.codes
    if (rawCodes) {
      const codes = [...new Set(rawCodes.split(',').map((c) => Number(c.trim())))]
        .filter((c) => Number.isFinite(c) && c > 0)
        .slice(0, 100)
      if (codes.length === 0) return json(400, { error: 'Valid scheme codes are required' })
      // Historical backfill: ?codes=..&from=YYYY-MM-DD&to=YYYY-MM-DD
      // (max 14 days) — official AMFI NAV history report, cached.
      const from = event.queryStringParameters?.from
      const to = event.queryStringParameters?.to
      if (from && to) {
        const iso = /^\d{4}-\d{2}-\d{2}$/
        const spanDays =
          (new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) /
          86_400_000
        if (!iso.test(from) || !iso.test(to) || !(spanDays >= 0 && spanDays <= 14)) {
          return json(400, { error: 'Valid from/to dates within 14 days are required' })
        }
        const byCode = await getAmfiHistory(from, to)
        return json(200, {
          history: codes.map((code) => ({ schemeCode: code, points: byCode.get(code) ?? [] })),
        })
      }
      const idx = await getAmfiIndexOrStale()
      const results = []
      const missing: number[] = []
      for (const code of codes) {
        const entry = idx.byCode.get(code)
        if (!entry) {
          missing.push(code)
          continue
        }
        results.push({
          schemeCode: code,
          nav: entry.nav,
          date: entry.date,
          schemeName: entry.schemeName,
          prevNav: null,
          prevDate: null,
          source: 'amfi',
        })
      }
      return json(200, { results, missing })
    }

    const isin = (event.queryStringParameters?.isin || '').trim().toUpperCase()
    const name = (event.queryStringParameters?.name || '').trim()
    const rawCode = event.queryStringParameters?.code

    // Resolve by ISIN or fuzzy name from AMFI NAVAll.txt when code is not yet known
    if (!rawCode && (isin || name)) {
      const idx = await getAmfiIndexOrStale()
      let match: AmfiEntry | undefined = isin ? idx.byIsin.get(isin) : undefined
      if (!match && name) {
        const target = normAlnum(name)
        const wantDirect = /direct/i.test(name)
        const candidates = idx.list.filter(
          (e) => e.normName === target || (target.length >= 8 && e.normName.includes(target)),
        )
        match =
          candidates.find(
            (e) =>
              /direct/i.test(e.schemeName) === wantDirect &&
              /growth/i.test(e.schemeName) &&
              !/idcw|dividend/i.test(e.schemeName),
          ) ??
          candidates.find((e) => /direct/i.test(e.schemeName) === wantDirect) ??
          candidates[0]
      }
      if (!match) return json(404, { error: 'Scheme not found in AMFI' })
      return json(200, {
        schemeCode: match.schemeCode,
        schemeName: match.schemeName,
        nav: match.nav,
        date: match.date,
        source: 'amfi',
      })
    }

    const code = Number(rawCode)
    if (!Number.isFinite(code) || code <= 0) {
      return json(400, { error: 'Valid scheme code, isin, or name is required' })
    }

    // 1) Try mfapi.in server-side (14-day range), unless caller wants AMFI
    //    directly (mfapi stale-success cross-check from the client).
    if (event.queryStringParameters?.prefer !== 'amfi') try {
      const end = new Date()
      const start = new Date(end.getTime() - 14 * 24 * 3600 * 1000)
      const fmt = (d: Date) => d.toISOString().slice(0, 10)
      const r = await fetchWithTimeout(
        `https://api.mfapi.in/mf/${code}?startDate=${fmt(start)}&endDate=${fmt(end)}`,
        MFAPI_TIMEOUT_MS,
      )
      if (r.ok) {
        const data = (await r.json()) as {
          meta?: { scheme_name?: string }
          data?: { date: string; nav: string }[]
        }
        const rows = (data.data ?? [])
          .map((d) => ({ date: d.date.split('-').reverse().join('-'), nav: parseFloat(d.nav) }))
          .filter((d) => Number.isFinite(d.nav))
          .sort((a, b) => a.date.localeCompare(b.date))
        if (rows.length > 0) {
          const latest = rows[rows.length - 1]
          const prev = rows.length >= 2 ? rows[rows.length - 2] : null
          return json(200, {
            schemeCode: code,
            nav: latest.nav,
            date: latest.date,
            schemeName: data.meta?.scheme_name ?? '',
            prevNav: prev ? prev.nav : null,
            prevDate: prev ? prev.date : null,
            source: 'mfapi',
          })
        }
      }
    } catch {
      // Fall through to official AMFI NAVAll.txt
    }

    // 2) Alternative source: official AMFI NAVAll.txt
    const idx = await getAmfiIndexOrStale()
    const entry = idx.byCode.get(code)
    if (!entry) return json(404, { error: `Scheme ${code} not found in AMFI` })
    return json(200, {
      schemeCode: code,
      nav: entry.nav,
      date: entry.date,
      schemeName: entry.schemeName,
      prevNav: null,
      prevDate: null,
      source: 'amfi',
    })
  } catch (err) {
    return errorResponse(err)
  }
}
