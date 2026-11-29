import type { ParsedCas, ParsedHolding, Tx } from './types'

/**
 * Parse a CAMS / KFintech Detailed CAS PDF entirely in the browser with
 * @chikatina/casparser-js (JS port of Python `casparser`) + pdfjs-dist.
 * The PDF bytes and the password (usually your PAN) never leave this device
 * and are never stored — the password is passed only to the parser call.
 *
 * If parsing fails, the caller keeps the old holdings untouched.
 */

function toNum(v: unknown): number | null {
  if (v == null) return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string') {
    const n = parseFloat(v.replace(/,/g, ''))
    return Number.isFinite(n) ? n : null
  }
  // Decimal.js-style objects from casparser
  if (typeof v === 'object' && 'toString' in (v as Record<string, unknown>)) {
    const n = parseFloat(String(v))
    return Number.isFinite(n) ? n : null
  }
  return null
}

function toDate(v: unknown): string {
  if (!v) return ''
  const s = String(v)
  // casparser dates are usually already YYYY-MM-DD; normalise DD-MMM-YYYY too.
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10)
  const d = new Date(s)
  if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10)
  return s
}

function parseTx(raw: Record<string, unknown>): Tx | null {
  const date = toDate(raw.date ?? raw.transaction_date)
  const amount = toNum(raw.amount ?? raw.value)
  if (!date || amount === null) return null
  return {
    date,
    amount,
    units: toNum(raw.units ?? raw.balance),
    nav: toNum(raw.nav),
    description: typeof raw.description === 'string' ? raw.description : undefined,
  }
}

export async function parseCasPdf(file: File, password: string): Promise<ParsedCas> {
  const bytes = new Uint8Array(await file.arrayBuffer())

  // Dynamic imports keep the heavy PDF libs out of the first paint.
  const pdfjs = (await import('pdfjs-dist')) as unknown as Record<string, unknown>
  const cas = (await import('@chikatina/casparser-js')) as Record<string, unknown>

  // Point pdf.js at its worker (bundled by Vite).
  try {
    const workerMod = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
    const workerUrl = (workerMod as { default: string }).default
    const gwo = pdfjs.GlobalWorkerOptions as { workerSrc?: string } | undefined
    if (gwo) gwo.workerSrc = workerUrl
  } catch {
    // Worker setup is best-effort; the backend may still work without it.
  }

  const setPdfBackend = cas.setPdfBackend as
    | ((b: unknown) => void)
    | undefined
  const createPdfjsBackend = cas.createPdfjsBackend as
    | ((lib: unknown) => unknown)
    | undefined
  const readCasPdf = cas.readCasPdf as
    | ((src: unknown, pwd: string) => Promise<unknown>)
    | undefined
  if (!setPdfBackend || !createPdfjsBackend || !readCasPdf) {
    throw new Error(
      'CAS parser library did not load correctly (missing readCasPdf). Try reloading the page.',
    )
  }
  setPdfBackend(createPdfjsBackend(pdfjs))

  let data: unknown
  try {
    data = await readCasPdf(bytes, password)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    throw new Error(
      `Could not parse this CAS PDF (${msg}). Check the password (usually your PAN in capitals) and that this is an original CAMS / KFintech Detailed CAS — reprinted or edited PDFs are rejected by the parser. Your existing holdings were not changed.`,
    )
  }

  const root = data as Record<string, unknown>
  const foliosRaw = (root.folios ?? root.folio) as unknown[]
  const holdings: ParsedHolding[] = []
  const folios: ParsedCas['folios'] = []

  const readScheme = (s: Record<string, unknown>, folioNo: string): ParsedHolding => {
    const valuation = (s.valuation ?? {}) as Record<string, unknown>
    const txnsRaw = (s.transactions ?? []) as Record<string, unknown>[]
    const txns = txnsRaw
      .map(parseTx)
      .filter((t): t is Tx => t !== null)
    return {
      name: String(s.scheme ?? s.scheme_name ?? 'Unknown scheme'),
      amc: typeof s.amc === 'string' ? s.amc : undefined,
      folio: folioNo,
      units: toNum(s.close ?? s.units ?? valuation.units) ?? 0,
      // CAS footer cost = cost of the closing balance; replaced by the sum of
      // purchase cash flows below when transactions are present.
      invested: toNum(valuation.cost),
      currentValue: toNum(valuation.value ?? s.value),
      nav: toNum(valuation.nav ?? s.nav),
      navDate: valuation.date ? toDate(valuation.date) : undefined,
      isin: typeof s.isin === 'string' ? s.isin : undefined,
      transactions: txns,
    }
  }

  if (Array.isArray(foliosRaw)) {
    for (const f of foliosRaw) {
      const folio = f as Record<string, unknown>
      const schemes = (folio.schemes ?? []) as Record<string, unknown>[]
      const folioNo = String(folio.folio ?? folio.number ?? '')
      const parsed = schemes.map((s) => readScheme(s, folioNo))
      // Invested = sum of purchase cash flows, when transactions are present.
      for (const p of parsed) {
        const buys = p.transactions.filter((t) => t.amount > 0)
        if (buys.length > 0) {
          p.invested = buys.reduce((sum, t) => sum + t.amount, 0)
        }
      }
      folios.push({ folio: folioNo, amc: typeof folio.amc === 'string' ? folio.amc : undefined, schemes: parsed })
      holdings.push(...parsed)
    }
  }

  // Demat CAS shape (NSDL/CDSL): holdings listed directly, no transactions.
  const mfRaw = (root.mutual_funds ?? root.mutualFunds) as Record<string, unknown> | undefined
  if (holdings.length === 0 && mfRaw && typeof mfRaw === 'object') {
    for (const [isin, v] of Object.entries(mfRaw)) {
      const item = v as Record<string, unknown>
      holdings.push({
        name: String(item.name ?? isin),
        isin,
        units: toNum(item.units ?? item.balance) ?? 0,
        currentValue: toNum(item.value),
        transactions: [],
      })
    }
  }

  if (holdings.length === 0) {
    throw new Error(
      'The PDF parsed but no mutual-fund holdings were found in it. Make sure this is a Detailed CAS (not a summary or a demat-only statement). Your existing holdings were not changed.',
    )
  }

  return { folios, holdings, rawJson: JSON.stringify(data, null, 2).slice(0, 20000) }
}
