/**
 * EPF passbook PDF parser — SEPARATE module.
 * Does not touch any existing calculation logic. Pension (EPS) is reported
 * separately and is NEVER added to the EPF closing balance.
 */
import { extractPdfTextPages } from './cas'
import type { EpfPassbookAccount, EpfPassbookMeta, EpfPassbookTx } from './types'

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
  const clean = v.replace(/[^A-Za-z0-9]/g, '')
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
    // Real EPFO format is slash-separated, e.g. BG/BNG/0012345/000/0000678.
    const memberId = /Member\s*ID\s*[:\-]?\s*([A-Z0-9]+(?:\/[A-Z0-9]+)+|[A-Z]{2,5}\s?\d[\d\s]{6,})/i.exec(text)?.[1]?.replace(/\s/g, '')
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
        memberIdMasked: memberId ? maskTail(memberId) : undefined,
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
        accounts: [{
          memberIdMasked: memberId ? maskTail(memberId) : undefined,
          employer: employer || undefined,
          fy,
          employeeShare: Math.round(employeeShare),
          employerShare: Math.round(employerShare),
          pension: Math.round(pension ?? 0),
          interestCredited: Math.round(interestCredited),
          closingBalance: Math.round(employeeShare + employerShare),
        }],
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

function txKey(t: EpfPassbookTx, withMember = true): string {
  return [withMember ? (t.memberIdMasked ?? '') : '', t.wageMonth, t.date ?? '',
    t.employeeShare, t.employerShare, t.pension, (t.particulars ?? '').trim()].join('|')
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

/** Stable key for one Member ID account (fallback: employer + FY). */
function accountKey(a: Pick<EpfPassbookAccount, 'memberIdMasked' | 'employer' | 'fy'>): string {
  if (a.memberIdMasked) return `m:${a.memberIdMasked}`
  return `e:${(a.employer ?? 'unknown').trim().toLowerCase()}|${normFy(a.fy) ?? ''}`
}

/** Accounts in a meta; older saves (no accounts[]) synthesise one from top level. */
function accountsOf(meta: EpfPassbookMeta): EpfPassbookAccount[] {
  if (meta.accounts?.length) return meta.accounts
  const fy = effectiveFy(meta)
  return [{
    memberIdMasked: meta.memberIdMasked,
    employer: meta.employer,
    fy,
    employeeShare: meta.employeeShare,
    employerShare: meta.employerShare,
    pension: meta.pension,
    interestCredited: (fy && meta.interestByFy?.[fy]) || meta.interestCredited,
    closingBalance: meta.closingBalance,
    lastUpdated: meta.lastUpdated,
  }]
}

/**
 * Merge an incoming passbook into the stored one. Pure; never throws.
 * - Accounts are keyed by Member ID: a DIFFERENT Member ID (previous vs
 *   current employer) is KEPT alongside, and top-level shares / pension /
 *   closingBalance are the SUM across accounts — uploading a second
 *   employer's PDF never replaces the first employer's balance.
 * - Same Member ID: the later FY wins for that account only (ties ->
 *   incoming, so a same-FY re-upload refreshes); older-after-newer cannot
 *   regress that account.
 * - Transactions: union, dedupe including member key, chronological.
 *   Legacy untagged rows collapse into a tagged twin instead of doubling.
 * - Interest: tracked per account per FY, summed across accounts;
 *   re-uploading the same member+FY takes max, never double-counts.
 */
export function mergeEpfPassbookMeta(
  existing: EpfPassbookMeta | undefined,
  incoming: EpfPassbookMeta,
): EpfPassbookMeta {
  // --- transactions -------------------------------------------------------
  const tagged = (meta: EpfPassbookMeta | undefined): EpfPassbookTx[] =>
    (meta?.transactions ?? []).map((t) =>
      // Attribute untagged rows only for a single-account / single-FY meta;
      // legacy multi-FY saves may mix Member IDs, so leave those untagged
      // and let the twin-collapse below dedupe them on re-upload.
      t.memberIdMasked || !meta?.memberIdMasked
        || (meta.accounts?.length ?? 0) > 1
        || (!meta.accounts?.length && (meta.importedFys?.length ?? 1) > 1)
        ? t
        : { ...t, memberIdMasked: meta.memberIdMasked })
  const byKey = new Map<string, EpfPassbookTx>()
  const untaggedByKey = new Map<string, string>() // no-member key -> full key
  for (const t of [...tagged(existing), ...tagged(incoming)]) {
    const full = txKey(t)
    if (byKey.has(full)) continue
    if (t.memberIdMasked) {
      // Collapse a legacy untagged twin (same row, member unknown) into this.
      const legacyKey = untaggedByKey.get(txKey(t, false))
      if (legacyKey && legacyKey !== full) {
        byKey.delete(legacyKey)
        untaggedByKey.delete(txKey(t, false))
      }
    } else if ([...byKey.values()].some((x) => x.memberIdMasked && txKey(x, false) === txKey(t, false))) {
      continue // tagged twin already present
    } else {
      untaggedByKey.set(txKey(t, false), full)
    }
    byKey.set(full, t)
  }
  const transactions = [...byKey.values()].sort((a, b) =>
    txTime(a) - txTime(b) || (a.date ?? '').localeCompare(b.date ?? '')
    || (a.memberIdMasked ?? '').localeCompare(b.memberIdMasked ?? ''))

  // --- accounts -----------------------------------------------------------
  const accountsByKey = new Map<string, EpfPassbookAccount>()
  const putAccount = (a: EpfPassbookAccount, isIncoming: boolean) => {
    const key = accountKey(a)
    const prev = accountsByKey.get(key)
    if (!prev) { accountsByKey.set(key, a); return }
    const diff = fyEndYear(a.fy) - fyEndYear(prev.fy)
    if (diff > 0 || (diff === 0 && isIncoming)) accountsByKey.set(key, a)
  }
  for (const a of existing ? accountsOf(existing) : []) putAccount(a, false)
  for (const a of accountsOf(incoming)) {
    putAccount({ ...a, lastUpdated: a.lastUpdated ?? incoming.lastUpdated }, true)
  }
  const accounts = [...accountsByKey.values()].sort((a, b) =>
    fyEndYear(a.fy) - fyEndYear(b.fy)
    || (a.memberIdMasked ?? '').localeCompare(b.memberIdMasked ?? ''))

  // --- interest per account per FY ---------------------------------------
  const interestByAccountFy: Record<string, Record<string, number>> = {}
  const addInterest = (key: string, fy: string, v: number) => {
    if (!v) return
    const m = interestByAccountFy[key] ?? (interestByAccountFy[key] = {})
    m[fy] = Math.max(m[fy] ?? 0, v)
  }
  for (const meta of [existing, incoming]) {
    if (!meta) continue
    if (meta.interestByAccountFy && Object.keys(meta.interestByAccountFy).length) {
      for (const [key, byFy] of Object.entries(meta.interestByAccountFy)) {
        for (const [fy, v] of Object.entries(byFy)) addInterest(key, normFy(fy) ?? fy, v)
      }
    } else {
      // Seed: attribute this meta's per-FY interest to its (single) account.
      // Legacy saves (no accounts[]) may hold interest merged from another
      // Member ID under the later account; seed only its own latest FY so
      // re-uploading the older employer's PDF cannot double-count it.
      const key = accountKey(accountsOf(meta)[0])
      const ownFy = meta.accounts?.length ? null : effectiveFy(meta)
      for (const [fy, v] of Object.entries(interestMap(meta))) {
        if (ownFy && fy !== 'unknown' && fy !== ownFy) continue
        addInterest(key, fy, v)
      }
    }
  }
  const interestByFy: Record<string, number> = {}
  for (const byFy of Object.values(interestByAccountFy)) {
    for (const [fy, v] of Object.entries(byFy)) interestByFy[fy] = (interestByFy[fy] ?? 0) + v
  }

  const importedFys = [...new Set([
    ...(existing?.importedFys ?? []).map(normFy),
    ...(incoming.importedFys ?? []).map(normFy),
    ...accounts.map((a) => normFy(a.fy)),
    existing ? effectiveFy(existing) : undefined,
    effectiveFy(incoming),
  ].filter((f): f is string => !!f))].sort((a, b) => fyEndYear(a) - fyEndYear(b))

  // Drop the stale pre-multi-account warning if it was stored earlier.
  const warnings = [...new Set([...(existing?.warnings ?? []), ...(incoming.warnings ?? [])])]
    .filter((w) => !/balance shown is only the later employer/.test(w))
  if (accounts.length > 1) {
    warnings.push(
      `Different Member IDs (${accounts.map((a) => a.memberIdMasked ?? a.employer ?? 'account').join(' and ')}) — `
      + 'balances of all accounts are added together. If you already transferred '
      + 'the old PF into the new account, do not upload the old passbook.',
    )
  }

  const sum = (f: (a: EpfPassbookAccount) => number) => accounts.reduce((s, a) => s + f(a), 0)
  const latest = accounts[accounts.length - 1]
  return {
    memberIdMasked: latest?.memberIdMasked ?? incoming.memberIdMasked ?? existing?.memberIdMasked,
    uanMasked: incoming.uanMasked ?? existing?.uanMasked,
    employer: latest?.employer ?? incoming.employer ?? existing?.employer,
    employeeShare: sum((a) => a.employeeShare),
    employerShare: sum((a) => a.employerShare),
    pension: sum((a) => a.pension),
    closingBalance: sum((a) => a.closingBalance),
    fy: normFy(latest?.fy) ?? importedFys[importedFys.length - 1],
    lastUpdated: [existing?.lastUpdated, incoming.lastUpdated].filter(Boolean).sort().slice(-1)[0] ?? incoming.lastUpdated,
    transactions,
    interestByFy: Object.keys(interestByFy).length ? interestByFy : undefined,
    interestCredited: Object.values(interestByFy).reduce((s, v) => s + v, 0),
    importedFys: importedFys.length ? importedFys : undefined,
    warnings: warnings.length ? warnings : undefined,
    accounts,
    interestByAccountFy: Object.keys(interestByAccountFy).length ? interestByAccountFy : undefined,
  }
}

/** Minimal holding shape for EPF primary/display selection (display only). */
export interface EpfHoldingLike {
  assetType?: string
  currentValue: number
  invested: number
  hidden?: boolean
  valuePending?: boolean
  epfPassbook?: EpfPassbookMeta
}

/**
 * Primary EPF holding: the one carrying an imported passbook first (largest
 * closing balance), else the largest current value. An empty manual EPF
 * entry created before import must never shadow the imported holding.
 */
export function selectPrimaryEpfHolding<T extends EpfHoldingLike>(holdings: T[]): T | undefined {
  const epf = holdings.filter((h) => (h.assetType ?? 'mf') === 'epf')
  if (!epf.length) return undefined
  return [...epf].sort((a, b) => {
    const pa = a.epfPassbook ? 1 : 0
    const pb = b.epfPassbook ? 1 : 0
    if (pa !== pb) return pb - pa
    const ca = a.epfPassbook?.closingBalance ?? a.currentValue
    const cb = b.epfPassbook?.closingBalance ?? b.currentValue
    return cb - ca
  })[0]
}

/**
 * EPF detail hero figures. The asset aggregate excludes hidden/valuePending
 * holdings, so an imported passbook holding can exist while the aggregate
 * reads ₹0 — when a passbook exists the hero must reflect its closing
 * balance, invested (closing − interest) and interest, never ₹0.
 */
export function epfDetailDisplay(
  primary: EpfHoldingLike | undefined,
  assetBalance: number,
  assetInvested: number,
): { balance: number; invested: number; interest: number } {
  const pb = primary?.epfPassbook
  if (!pb || pb.closingBalance <= 0) {
    return { balance: assetBalance, invested: assetInvested, interest: assetBalance - assetInvested }
  }
  const balance = Math.max(assetBalance, pb.closingBalance)
  const passbookInvested = Math.max(0, pb.closingBalance - Math.max(0, pb.interestCredited))
  const invested = assetBalance >= pb.closingBalance && assetInvested > 0 ? assetInvested : passbookInvested
  return { balance, invested, interest: balance - invested }
}
