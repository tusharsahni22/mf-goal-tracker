export interface ExitLoadTier {
  pct: number
  minDays: number
  maxDays: number
}

export interface ExitLoadRule {
  text: string
  source: string
  tiers: ExitLoadTier[]
  /** Percentage of units/investment exempt from exit load (e.g. 10 for "above 10%"). */
  freePct: number
  isLiquidGraded?: boolean
}

function toDays(num: number, unit: string): number {
  const u = unit.toLowerCase()
  if (u.startsWith('year')) return num * 365
  if (u.startsWith('month')) return num * 30
  return num
}

export function parseExitLoadText(rawText: string, source = 'Groww'): ExitLoadRule {
  const text = rawText.trim()
  if (!text || /^(nil|none|no exit load|zero)\.?$/i.test(text)) {
    return { text: text || 'Nil', source, tiers: [], freePct: 0 }
  }

  // SEBI 7-day graded liquid fund exit load
  if (/0\.0070%|0\.0065%|0\.0045%/i.test(text) || (/liquid/i.test(text) && /7\s*days?/i.test(text))) {
    return { text, source, tiers: [], freePct: 0, isLiquidGraded: true }
  }

  let freePct = 0
  const freeMatch = text.match(/(?:above|excess of|upto|up to)\s+(\d+(?:\.\d+)?)%/i)
  if (freeMatch && /above|excess of|free/i.test(text)) {
    freePct = Number(freeMatch[1]) || 0
  }

  // Strip the free-allowance clause ("above 10% of investment", "up to 10%
  // of units free") BEFORE tier matching — otherwise its percentage is read
  // as the load itself ("1% above 10% of investment if redeemed within
  // 1 year" parsed as a 10% exit load).
  const tierText = text
    .replace(
      /(?:for\s+)?(?:units\s+)?(?:above|in\s+excess\s+of|excess\s+of)\s+\d+(?:\.\d+)?%\s*(?:of\s+(?:the\s+)?(?:investment|units|holding|amount))?/gi,
      ' ',
    )
    .replace(/(?:up\s*to|upto)\s+\d+(?:\.\d+)?%[^.;]*?\bfree\b/gi, ' ')
    .replace(/\bfree\b[^.;]*?(?:up\s*to|upto)\s+\d+(?:\.\d+)?%/gi, ' ')

  const tiers: ExitLoadTier[] = []
  // Match patterns like:
  // "2% if redeemed within 365 days"
  // "1% if redeemed after 365 days but on or before 730 days"
  // "1% will be charged for redemption within 180 days"
  // Use [^.;%]*? so an earlier percentage (like "above 10% of the investment") cannot jump past the actual load %.
  const re =
    /(\d+(?:\.\d+)?)%\s*(?:if\s+redeemed|will\s+be\s+charged|exit\s+load)?[^.;%]*?(?:after\s+(\d+)\s*(days?|months?|years?)\s*(?:but\s*)?)?(?:within|on\s+or\s+before|upto|up\s+to|<=?)\s*(\d+)\s*(days?|months?|years?)/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(tierText)) !== null) {
    const pct = Number(m[1])
    const minDays = m[2] && m[3] ? toDays(Number(m[2]), m[3]) : 0
    const maxDays = toDays(Number(m[4]), m[5])
    if (Number.isFinite(pct) && pct > 0 && Number.isFinite(maxDays) && maxDays > minDays) {
      tiers.push({ pct, minDays, maxDays })
    }
  }

  return { text, source, tiers, freePct }
}

export function rateForDaysHeld(rule: ExitLoadRule, daysHeld: number): number {
  if (rule.isLiquidGraded) {
    if (daysHeld <= 1) return 0.007
    if (daysHeld === 2) return 0.0065
    if (daysHeld === 3) return 0.006
    if (daysHeld === 4) return 0.0055
    if (daysHeld === 5) return 0.005
    if (daysHeld === 6) return 0.0045
    return 0
  }
  for (const t of rule.tiers) {
    if (daysHeld > t.minDays && daysHeld <= t.maxDays) return t.pct
    if (t.minDays === 0 && daysHeld <= t.maxDays) return t.pct
  }
  return 0
}

const cache = new Map<string, ExitLoadRule>()

export async function fetchSchemeExitLoad(
  schemeCode: number | null | undefined,
  name: string,
): Promise<ExitLoadRule> {
  const key = `${schemeCode ?? ''}:${name.trim().toLowerCase()}`
  const hit = cache.get(key)
  if (hit) return hit

  const params = new URLSearchParams()
  if (schemeCode != null) params.set('schemeCode', String(schemeCode))
  if (name) params.set('name', name)

  const res = await fetch(`/api/exit-load?${params.toString()}`)
  if (!res.ok) {
    throw new Error(`Exit load fetch failed (${res.status})`)
  }
  const data = (await res.json()) as { exitLoadText?: string; source?: string; error?: string }
  if (data.error) throw new Error(data.error)
  const parsed = parseExitLoadText(data.exitLoadText ?? 'Nil', data.source ?? 'Groww')
  cache.set(key, parsed)
  return parsed
}
