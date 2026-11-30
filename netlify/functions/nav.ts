import type { Handler } from '@netlify/functions'
import { errorResponse, json, preflight } from './_lib/http'

interface AmfiEntry {
  schemeCode: number
  schemeName: string
  nav: number
  date: string
}

let cachedAmfi: { at: number; byCode: Map<number, AmfiEntry> } | null = null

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

async function getAmfiMap(): Promise<Map<number, AmfiEntry>> {
  if (cachedAmfi && Date.now() - cachedAmfi.at < 30 * 60 * 1000) {
    return cachedAmfi.byCode
  }
  const res = await fetch('https://www.amfiindia.com/spages/NAVAll.txt', {
    headers: { 'User-Agent': 'Mozilla/5.0' },
  })
  if (!res.ok) throw new Error(`AMFI returned ${res.status}`)
  const text = await res.text()
  const byCode = new Map<number, AmfiEntry>()
  for (const line of text.split(/\r?\n/)) {
    const parts = line.split(';')
    if (parts.length < 6) continue
    const code = Number(parts[0])
    const nav = parseFloat(parts[4])
    if (!Number.isFinite(code) || !Number.isFinite(nav)) continue
    byCode.set(code, {
      schemeCode: code,
      schemeName: parts[3].trim(),
      nav,
      date: amfiDateToIso(parts[5]),
    })
  }
  cachedAmfi = { at: Date.now(), byCode }
  return byCode
}

export const handler: Handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return preflight()
  if (event.httpMethod !== 'GET') return json(405, { error: 'Method not allowed' })

  try {
    const code = Number(event.queryStringParameters?.code)
    if (!Number.isFinite(code) || code <= 0) {
      return json(400, { error: 'Valid scheme code is required' })
    }

    // 1) Try mfapi.in server-side (14-day range)
    try {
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
    const map = await getAmfiMap()
    const entry = map.get(code)
    if (!entry) return json(404, { error: `Scheme ${code} not found in AMFI` })
    return json(200, {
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
