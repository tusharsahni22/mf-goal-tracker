import type { Handler } from '@netlify/functions'

function cleanSearchQuery(name: string): string {
  return name
    .replace(/\(non\s*demat\)/gi, '')
    .replace(/-\s*direct\s*plan\s*-?\s*growth\s*option/gi, '')
    .replace(/-\s*direct\s*plan\s*-?\s*growth/gi, '')
    .replace(/\bdirect\b|\bplan\b|\bgrowth\b|\boption\b|\bregular\b/gi, ' ')
    .replace(/[-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export const handler: Handler = async (event) => {
  const schemeCode = event.queryStringParameters?.schemeCode?.trim() || ''
  const rawName = event.queryStringParameters?.name?.trim() || ''
  if (!rawName && !schemeCode) {
    return {
      statusCode: 400,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Provide schemeCode or name' }),
    }
  }

  try {
    const headers = {
      'User-Agent': 'Mozilla/5.0 (compatible; MFGoalTracker/1.0)',
      Accept: 'application/json',
    }
    const q = cleanSearchQuery(rawName) || schemeCode
    const searchUrl = `https://groww.in/v1/api/search/v1/entity?q=${encodeURIComponent(q)}&page=0&size=10&entity_type=scheme`
    const sRes = await fetch(searchUrl, { headers })
    if (!sRes.ok) throw new Error(`Groww search HTTP ${sRes.status}`)
    const sJson = (await sRes.json()) as {
      content?: { scheme_code?: string | number; search_id?: string; title?: string }[]
    }
    const items = sJson.content ?? []
    const match =
      (schemeCode ? items.find((i) => String(i.scheme_code ?? '') === schemeCode) : undefined) ??
      items.find((i) => (i.search_id ?? '').includes('direct')) ??
      items[0]

    if (!match?.search_id) {
      return {
        statusCode: 404,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'Scheme not found on Groww' }),
      }
    }

    const detailUrl = `https://groww.in/v1/api/data/mf/web/v4/scheme/search/${encodeURIComponent(match.search_id)}`
    const dRes = await fetch(detailUrl, { headers })
    if (!dRes.ok) throw new Error(`Groww detail HTTP ${dRes.status}`)
    const dJson = (await dRes.json()) as {
      exit_load?: string | null
      scheme_name?: string
      scheme_code?: string | number
    }

    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=86400',
      },
      body: JSON.stringify({
        schemeCode: String(dJson.scheme_code ?? match.scheme_code ?? schemeCode),
        searchId: match.search_id,
        schemeName: dJson.scheme_name ?? match.title ?? rawName,
        exitLoadText: (dJson.exit_load ?? '').trim() || 'Nil',
        source: 'Groww',
      }),
    }
  } catch (err) {
    return {
      statusCode: 502,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: err instanceof Error ? err.message : 'Failed to fetch exit load' }),
    }
  }
}
