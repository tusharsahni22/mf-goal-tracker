/**
 * EPF passbook PDF parser — SEPARATE module.
 * Does not touch any existing calculation logic. Pension (EPS) is reported
 * separately and is NEVER added to the EPF closing balance.
 */
import { extractPdfTextPages } from './cas'
import type { EpfPassbookMeta, EpfPassbookTx } from './types'

export interface EpfParseResult {
  ok: boolean
  meta: Omit<EpfPassbookMeta, 'lastUpdated'> | null
  warnings: string[]
}

const NUM = /-?\(?[\d,]+\.\d{2}\)?|-?\(?[\d,]{3,}\)?/g

export function parseIndianNumber(s: string): number {
  const neg = s.trim().startsWith('(') || s.trim().startsWith('-')
  const v = parseFloat(s.replace(/[(),₹\s]/g, ''))
  if (!Number.isFinite(v)) return 0
  return neg ? -Math.abs(v) : v
}

function numbersIn(line: string): number[] {
  return [...line.matchAll(NUM)].map((m) => parseIndianNumber(m[0])).filter((n) => Number.isFinite(n))
}

function maskTail(v: string): string {
  const clean = v.replace(/\s/g, '')
  return clean.length <= 4 ? clean : `••••${clean.slice(-4)}`
}

function amountAfter(text: string, label: RegExp): number | null {
  const m = label.exec(text)
  if (!m) return null
  const rest = text.slice(m.index + m[0].length, m.index + m[0].length + 120)
  const nums = numbersIn(rest.split('\n')[0])
  return nums.length ? nums[0] : null
}

/** Parse EPFO passbook text (pdfjs reading order). Never throws. */
export function parseEpfPassbookText(raw: string): EpfParseResult {
  const warnings: string[] = []
  try {
    const text = raw.replace(/\r/g, '')
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
    if (!/provident|passbook|UAN|member\s*id/i.test(text)) {
      return { ok: false, meta: null, warnings: ['This does not look like an EPFO passbook PDF.'] }
    }

    const uan = /\bUAN\s*[:\-]?\s*(\d{12})\b/i.exec(text)?.[1]
    const memberId = /Member\s*ID\s*[:\-]?\s*([A-Z]{2,5}\s?\d[\d\s]{6,})/i.exec(text)?.[1]?.replace(/\s/g, '')
    const employer =
      /Establishment\s*(?:Name)?\s*[:\-]\s*(.+)/i.exec(text)?.[1]?.split(/\s{2,}|Establishment ID/i)[0]?.trim() ||
      /Employer\s*[:\-]\s*(.+)/i.exec(text)?.[1]?.trim()

    // FY e.g. "Financial Year : 2025-2026" or from opening balance date 01/04/2025
    let fy = /Financial\s*Year\s*[:\-]?\s*(\d{4})\s*[-–]\s*(\d{2,4})/i.exec(text)
      ? (() => { const m = /Financial\s*Year\s*[:\-]?\s*(\d{4})\s*[-–]\s*(\d{2,4})/i.exec(text)!; return `${m[1]}-${m[2].slice(-2)}` })()
      : undefined
    if (!fy) {
      const ob = /Opening Balance as on\s*01[/.\-]04[/.\-](\d{4})/i.exec(text)
      if (ob) fy = `${ob[1]}-${String(Number(ob[1]) + 1).slice(-2)}`
    }

    // Opening / closing share blocks. Layouts vary; take labelled amounts
    // after the Closing Balance heading when present.
    const closingIdx = text.search(/Closing Balance/i)
    const closingBlock = closingIdx >= 0 ? text.slice(closingIdx, closingIdx + 600) : ''
    const openingIdx = text.search(/Opening Balance/i)
    const openingBlock = openingIdx >= 0 ? text.slice(openingIdx, openingIdx + 600) : ''

    const shareFrom = (block: string) => ({
      employee: amountAfter(block, /Employee(?:'s)?\s*Share\s*[:\-]?/i),
      employer: amountAfter(block, /Employer(?:'s)?\s*Share\s*[:\-]?/i),
      pension: amountAfter(block, /Pension(?:\s*Contribution)?\s*[:\-]?/i),
    })
    const closing = shareFrom(closingBlock)
    const opening = shareFrom(openingBlock)

    // Transactions: wage month + date + particulars + 3 amounts (emp, empr, pension)
    const transactions: EpfPassbookTx[] = []
    let interestCredited = 0
    const wageRe = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s*[-/ ]\s*(\d{4})\b/i
    const dateRe = /\b(\d{2})[/-](\d{2})[/-](\d{4})\b/
    for (const line of lines) {
      if (/opening balance|closing balance|total/i.test(line)) continue
      const wage = wageRe.exec(line)
      const isInterest = /interest\s*(credited|credit|for)/i.test(line)
      if (!wage && !isInterest) continue
      const cleaned = line.replace(new RegExp(dateRe, 'g'), '').replace(new RegExp(wageRe, 'gi'), '')
        .replace(/\b20\d{2}\s*[-/]\s*\d{2,4}\b/g, '')
      // Amounts in passbooks carry commas/decimals; bare years do not.
      const amounts = [...cleaned.matchAll(NUM)]
        .filter((m) => /[,.]/.test(m[0]))
        .map((m) => parseIndianNumber(m[0]))
      if (amounts.length < 1) continue
      const [employeeShare = 0, employerShare = 0, pension = 0] = amounts.slice(-3).length === 3
        ? amounts.slice(-3)
        : [...amounts, 0, 0, 0].slice(0, 3)
      const particulars = line
        .replace(wageRe, '').replace(dateRe, '')
        .replace(NUM, '').replace(/\s+/g, ' ').trim() || undefined
      if (isInterest) interestCredited += employeeShare + employerShare
      transactions.push({
        wageMonth: wage ? `${wage[1]}-${wage[2]}` : 'Interest',
        date: dateRe.exec(line) ? `${dateRe.exec(line)![3]}-${dateRe.exec(line)![2]}-${dateRe.exec(line)![1]}` : undefined,
        particulars,
        employeeShare, employerShare, pension,
      })
    }

    const txEmp = transactions.reduce((s, t) => s + t.employeeShare, 0)
    const txEmpr = transactions.reduce((s, t) => s + t.employerShare, 0)
    const txPension = transactions.reduce((s, t) => s + t.pension, 0)

    const employeeShare = closing.employee ?? ((opening.employee ?? 0) + txEmp || null)
    const employerShare = closing.employer ?? ((opening.employer ?? 0) + txEmpr || null)
    const pension = closing.pension ?? ((opening.pension ?? 0) + txPension || 0)

    if (employeeShare == null || employerShare == null) {
      warnings.push('Could not read employee/employer closing shares — check this is the full passbook PDF.')
      return { ok: false, meta: null, warnings }
    }
    if (!transactions.length) warnings.push('No wage-month transactions found; balance taken from closing shares only.')
    if (!closing.employee) warnings.push('Closing shares not labelled; derived from opening balance + transactions.')

    return {
      ok: true,
      warnings,
      meta: {
        memberIdMasked: memberId ? maskTail(memberId) : undefined,
        uanMasked: uan ? maskTail(uan) : undefined,
        employer: employer || undefined,
        employeeShare: Math.round(employeeShare),
        employerShare: Math.round(employerShare),
        pension: Math.round(pension ?? 0),
        interestCredited: Math.round(interestCredited),
        closingBalance: Math.round(employeeShare + employerShare), // pension excluded
        fy,
        transactions,
        interestByFy: fy && interestCredited ? { [fy]: Math.round(interestCredited) } : undefined,
        importedFys: fy ? [fy] : undefined,
      },
    }
  } catch {
    return { ok: false, meta: null, warnings: ['Could not parse this PDF. Try the passbook PDF downloaded from EPFO/UMANG.'] }
  }
}

export async function parseEpfPassbookPdf(file: File): Promise<EpfParseResult> {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const pages = await extractPdfTextPages({}, bytes)
    return parseEpfPassbookText(pages.join('\n'))
  } catch {
    return { ok: false, meta: null, warnings: ['Could not read this PDF (password-protected or damaged). Download a fresh passbook and retry.'] }
  }
}

// ---------------------------------------------------------------------------
// Multi-FY merge: user may upload one passbook PDF per financial year, in any
// order. Transactions union + dedupe; balance/shares always from the LATER
// passbook, so uploading an older FY after a newer one never regresses it.
// ---------------------------------------------------------------------------

const MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
}

/** Normalise "2025-2026" / "2025-26" to "2025-26". */
function normFy(fy?: string): string | undefined {
  const m = fy ? /(\d{4})\s*[-–]\s*(\d{2,4})/.exec(fy) : null
  return m ? `${m[1]}-${m[2].slice(-2)}` : undefined
}

/** FY end year: "2025-26" -> 2026. Unknown -> 0. */
function fyEndYear(fy?: string): number {
  const n = normFy(fy)
  return n ? Number(n.slice(0, 4)) + 1 : 0
}

/** Sortable timestamp for a wage month like "Apr-2025"; null if unparseable. */
function wageMonthTime(wageMonth: string): number | null {
  const m = /^([A-Za-z]{3})[a-z]*[-/ ](\d{4})$/.exec(wageMonth.trim())
  if (!m || !(m[1].toLowerCase() in MONTHS)) return null
  return Date.UTC(Number(m[2]), MONTHS[m[1].toLowerCase()], 1)
}

function txTime(t: EpfPassbookTx): number {
  const w = wageMonthTime(t.wageMonth)
  if (w != null) return w
  const d = t.date ? Date.parse(t.date) : NaN
  return Number.isFinite(d) ? d : 0
}

function latestTxDate(meta: EpfPassbookMeta): string {
  return meta.transactions.reduce((max, t) => (t.date && t.date > max ? t.date : max), '')
}

/** FY of a meta, inferred from its latest transaction when not labelled. */
function effectiveFy(meta: EpfPassbookMeta): string | undefined {
  const labelled = normFy(meta.fy)
  if (labelled) return labelled
  const latest = meta.transactions.reduce<EpfPassbookTx | null>(
    (best, t) => (!best || txTime(t) > txTime(best) ? t : best), null)
  if (!latest) return undefined
  const t = txTime(latest)
  if (!t) return undefined
  const d = new Date(t)
  const startYear = d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1
  return `${startYear}-${String(startYear + 1).slice(-2)}`
}

function txKey(t: EpfPassbookTx): string {
  return [t.wageMonth, t.date ?? '', t.employeeShare, t.employerShare, t.pension,
    (t.particulars ?? '').trim()].join('|')
}

/** Per-FY interest map, seeding from the single-FY fields of older saves. */
function interestMap(meta: EpfPassbookMeta): Record<string, number> {
  const map: Record<string, number> = {}
  for (const [fy, v] of Object.entries(meta.interestByFy ?? {})) {
    const n = normFy(fy)
    if (n && v) map[n] = Math.max(map[n] ?? 0, v)
  }
  if (!Object.keys(map).length && meta.interestCredited) {
    map[effectiveFy(meta) ?? 'unknown'] = meta.interestCredited
  }
  return map
}

/**
 * Merge an incoming passbook into the stored one. Pure; never throws.
 * - Transactions: union, exact-key dedupe, chronological.
 * - Balance/shares/pension/employer/member: from the later passbook
 *   (FY end year, then latest transaction date; ties -> incoming, so a
 *   same-FY re-upload refreshes). Older-after-newer cannot regress balance.
 * - Interest: per-FY map, same FY takes max (no double count on re-upload);
 *   interestCredited is the sum across FYs.
 */
export function mergeEpfPassbookMeta(
  existing: EpfPassbookMeta | undefined,
  incoming: EpfPassbookMeta,
): EpfPassbookMeta {
  const byKey = new Map<string, EpfPassbookTx>()
  for (const t of [...(existing?.transactions ?? []), ...incoming.transactions]) {
    if (!byKey.has(txKey(t))) byKey.set(txKey(t), t)
  }
  const transactions = [...byKey.values()].sort((a, b) =>
    txTime(a) - txTime(b) || (a.date ?? '').localeCompare(b.date ?? ''))

  const interestByFy: Record<string, number> = {}
  for (const meta of [existing, incoming]) {
    if (!meta) continue
    for (const [fy, v] of Object.entries(interestMap(meta))) {
      interestByFy[fy] = Math.max(interestByFy[fy] ?? 0, v)
    }
  }

  const importedFys = [...new Set([
    ...(existing?.importedFys ?? []).map(normFy),
    effectiveFy(existing ?? incoming),
    ...(incoming.importedFys ?? []).map(normFy),
    effectiveFy(incoming),
  ].filter((f): f is string => !!f))].sort((a, b) => fyEndYear(a) - fyEndYear(b))

  const warnings = [...new Set([...(existing?.warnings ?? []), ...(incoming.warnings ?? [])])]

  if (!existing) {
    return {
      ...incoming,
      fy: effectiveFy(incoming),
      transactions,
      interestByFy: Object.keys(interestByFy).length ? interestByFy : undefined,
      interestCredited: Object.values(interestByFy).reduce((s, v) => s + v, 0) || incoming.interestCredited,
      importedFys: importedFys.length ? importedFys : undefined,
      warnings: warnings.length ? warnings : undefined,
    }
  }

  const fyDiff = fyEndYear(effectiveFy(incoming)) - fyEndYear(effectiveFy(existing))
  const incomingIsLater = fyDiff > 0
    || (fyDiff === 0 && latestTxDate(incoming) >= latestTxDate(existing))
  const later = incomingIsLater ? incoming : existing
  const earlier = incomingIsLater ? existing : incoming

  return {
    memberIdMasked: later.memberIdMasked ?? earlier.memberIdMasked,
    uanMasked: later.uanMasked ?? earlier.uanMasked,
    employer: later.employer ?? earlier.employer,
    employeeShare: later.employeeShare,
    employerShare: later.employerShare,
    pension: later.pension,
    closingBalance: later.closingBalance,
    fy: effectiveFy(later) ?? effectiveFy(earlier),
    lastUpdated: [existing.lastUpdated, incoming.lastUpdated].sort().slice(-1)[0],
    transactions,
    interestByFy: Object.keys(interestByFy).length ? interestByFy : undefined,
    interestCredited: Object.values(interestByFy).reduce((s, v) => s + v, 0),
    importedFys: importedFys.length ? importedFys : undefined,
    warnings: warnings.length ? warnings : undefined,
  }
}
