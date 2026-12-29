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

let cachedAmfi: {
  at: number
  byCode: Map<number, AmfiEntry>
  byIsin: Map<string, AmfiEntry>
  list: AmfiEntry[]
} | null = null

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

async function getAmfiIndex() {
  if (cachedAmfi && Date.now() - cachedAmfi.at < 30 * 60 * 1000) {
    return cachedAmfi
  }
  const res = await fetch('https://www.amfiindia.com/spages/NAVAll.txt', {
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

export const handler: Handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return preflight()
  if (event.httpMethod !== 'GET') return json(405, { error: 'Method not allowed' })

  try {
    const isin = (event.queryStringParameters?.isin || '').trim().toUpperCase()
    const name = (event.queryStringParameters?.name || '').trim()
    const rawCode = event.queryStringParameters?.code

    // Resolve by ISIN or fuzzy name from AMFI NAVAll.txt when code is not yet known
    if (!rawCode && (isin || name)) {
      const idx = await getAmfiIndex()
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
      const r = await fetch(`https://api.mfapi.in/mf/${code}?startDate=${fmt(start)}&endDate=${fmt(end)}`)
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
    const idx = await getAmfiIndex()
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
