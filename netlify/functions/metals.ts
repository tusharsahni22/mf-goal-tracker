import type { Handler } from '@netlify/functions'

const TROY_OUNCE_IN_GRAMS = 31.1034768

function extractNextData(html: string): Record<string, unknown> {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)
  if (!m) throw new Error('Groww __NEXT_DATA__ not found')
  return JSON.parse(m[1]) as Record<string, unknown>
}

async function fetchGrowwIndiaRates() {
  const headers = {
    'User-Agent': 'Mozilla/5.0 (compatible; MFGoalTracker/1.0)',
    Accept: 'text/html',
  }
  const [goldRes, silverRes] = await Promise.all([
    fetch('https://groww.in/gold-rates', { headers }),
    fetch('https://groww.in/silver-rates', { headers }),
  ])
  if (!goldRes.ok || !silverRes.ok) {
    throw new Error(`Groww HTTP ${goldRes.status}/${silverRes.status}`)
  }
  const [goldHtml, silverHtml] = await Promise.all([goldRes.text(), silverRes.text()])

  const goldNext = extractNextData(goldHtml) as {
    props?: {
      pageProps?: {
        goldRateData?: {
          physicalGoldRate?: {
            india?: {
              date?: string
              price?: { TWENTY_FOUR?: number; TWENTY_TWO?: number; EIGHTEEN?: number }
            }
          }
        }
      }
    }
  }
  const indiaGold = goldNext.props?.pageProps?.goldRateData?.physicalGoldRate?.india
  const gold24 = Number(indiaGold?.price?.TWENTY_FOUR)
  const gold22 = Number(indiaGold?.price?.TWENTY_TWO)
  const gold18 = Number(indiaGold?.price?.EIGHTEEN)

  const silverNext = extractNextData(silverHtml) as {
    props?: {
      pageProps?: {
        silverItem?: { spotPrice?: number }
      }
    }
  }
  const silverPerKg = Number(silverNext.props?.pageProps?.silverItem?.spotPrice)
  const silverPerGram = Number.isFinite(silverPerKg) && silverPerKg > 0 ? silverPerKg / 1000 : NaN

  if (!Number.isFinite(gold24) || gold24 <= 0 || !Number.isFinite(silverPerGram) || silverPerGram <= 0) {
    throw new Error('Could not parse Groww Gold/Silver rates')
  }

  return {
    goldPerGramInr: gold24,
    silverPerGramInr: silverPerGram,
    gold22kPerGramInr: Number.isFinite(gold22) && gold22 > 0 ? gold22 : undefined,
    gold18kPerGramInr: Number.isFinite(gold18) && gold18 > 0 ? gold18 : undefined,
    updatedAt: indiaGold?.date ? `${indiaGold.date}T00:00:00+05:30` : new Date().toISOString(),
    source: 'Groww (India live spot)',
  }
}

function extractSpanNumber(html: string, id: string): number | null {
  const re = new RegExp(`id="${id}"[^>]*>\\s*([0-9,]+(?:\\.[0-9]+)?)\\s*<`, 'i')
  const m = html.match(re)
  if (!m) return null
  const num = Number(m[1].replace(/,/g, ''))
  return Number.isFinite(num) && num > 0 ? num : null
}

async function fetchIbjaIndiaRates() {
  const res = await fetch('https://ibjarates.com/', {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; MFGoalTracker/1.0)',
      Accept: 'text/html',
    },
  })
  if (!res.ok) throw new Error(`IBJA HTTP ${res.status}`)
  const html = await res.text()

  const gold999Per10g = extractSpanNumber(html, 'lblGold999_PM') ?? extractSpanNumber(html, 'lblGold999_AM')
  const gold999PerGram = extractSpanNumber(html, 'GoldRatesCompare999') ?? (gold999Per10g ? gold999Per10g / 10 : null)
  const silver999PerKg = extractSpanNumber(html, 'lblSilver999_PM') ?? extractSpanNumber(html, 'lblSilver999_AM')
  const silver999PerGram = silver999PerKg ? silver999PerKg / 1000 : null

  if (!gold999PerGram || !silver999PerGram) {
    throw new Error('Could not parse IBJA Gold/Silver rates')
  }

  return {
    goldPerGramInr: gold999PerGram,
    silverPerGramInr: silver999PerGram,
    gold22kPerGramInr: extractSpanNumber(html, 'GoldRatesCompare916') ?? undefined,
    gold18kPerGramInr: extractSpanNumber(html, 'GoldRatesCompare750') ?? undefined,
    gold14kPerGramInr: extractSpanNumber(html, 'GoldRatesCompare585') ?? undefined,
    updatedAt: new Date().toISOString(),
    source: 'IBJA (India Bullion & Jewellers Association)',
  }
}

async function fetchFallbackGlobalSpot() {
  const [xauRes, xagRes, fxRes] = await Promise.all([
    fetch('https://api.gold-api.com/price/XAU', { headers: { Accept: 'application/json' } }),
    fetch('https://api.gold-api.com/price/XAG', { headers: { Accept: 'application/json' } }),
    fetch('https://open.er-api.com/v6/latest/USD', { headers: { Accept: 'application/json' } }),
  ])
  if (!xauRes.ok || !xagRes.ok || !fxRes.ok) {
    throw new Error(`Upstream metal/FX error (${xauRes.status}/${xagRes.status}/${fxRes.status})`)
  }
  const [xau, xag, fx] = (await Promise.all([xauRes.json(), xagRes.json(), fxRes.json()])) as [
    { price?: number; updatedAt?: string },
    { price?: number; updatedAt?: string },
    { rates?: Record<string, number> },
  ]
  const xauUsd = Number(xau.price)
  const xagUsd = Number(xag.price)
  const usdInr = Number(fx.rates?.INR)
  if (!Number.isFinite(xauUsd) || !Number.isFinite(xagUsd) || !Number.isFinite(usdInr) || usdInr <= 0) {
    throw new Error('Invalid metal/FX quote payload')
  }
  return {
    goldPerGramInr: (xauUsd * usdInr) / TROY_OUNCE_IN_GRAMS,
    silverPerGramInr: (xagUsd * usdInr) / TROY_OUNCE_IN_GRAMS,
    updatedAt: xau.updatedAt ?? new Date().toISOString(),
    source: 'Global spot fallback (gold-api.com + open.er-api.com)',
  }
}

export const handler: Handler = async () => {
  try {
    let payload
    try {
      payload = await fetchGrowwIndiaRates()
    } catch {
      try {
        payload = await fetchIbjaIndiaRates()
      } catch {
        payload = await fetchFallbackGlobalSpot()
      }
    }
    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=300',
      },
      body: JSON.stringify(payload),
    }
  } catch (err) {
    return {
      statusCode: 502,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: err instanceof Error ? err.message : 'Failed to fetch live Indian metal prices' }),
    }
  }
}
