import { useMemo, useState } from 'react'
import type { Holding, ParsedCas } from '../lib/types'
import { parseCasPdf } from '../lib/cas'
import { inr, pct, uid } from '../lib/format'
import { xirr } from '../lib/xirr'
import { haptics } from '../lib/haptics'

export default function CasTab({
  holdings,
  onApplyParsed,
}: {
  holdings: Holding[]
  onApplyParsed: (parsed: ParsedCas, mode: 'replace' | 'merge') => void
}) {
  const [file, setFile] = useState<File | null>(null)
  const [password, setPassword] = useState('')
  const [parsing, setParsing] = useState(false)
  const [error, setError] = useState('')
  const [needsPassword, setNeedsPassword] = useState(false)
  const [parsed, setParsed] = useState<ParsedCas | null>(null)

  // Password is OPTIONAL: most MFCentral Detailed CAS files are not encrypted
  // and need no password at all. Always try first; only ask for the password
  // if the parse fails with a password/encryption error.
  const runParse = async (fileToParse?: File) => {
    const f = fileToParse ?? file
    if (!f) return
    setParsing(true)
    setError('')
    setNeedsPassword(false)
    setParsed(null)
    try {
      const result = await parseCasPdf(f, password.trim())
      setParsed(result)
      haptics.success()
    } catch (e) {
      haptics.error()
      const msg = e instanceof Error ? e.message : 'Parsing failed.'
      if (/password|encrypted/i.test(msg)) {
        setNeedsPassword(true)
        setError('This file is protected — enter its password, usually your PAN in capitals, then tap Parse CAS again.')
      } else if (/issuer|identify/i.test(msg)) {
        setError('This file is not a Detailed CAS — download the Detailed CAS from MFCentral, then upload it here.')
      } else {
        setError(`We couldn't read this PDF — check it's a Detailed CAS PDF and try again. (${msg})`)
      }
    } finally {
      setParsing(false)
      setPassword('') // never keep the password around
    }
  }

  // Per-folio XIRR from the parsed transactions — InvestApps' per-folio XIRR.
  const folioXirr = useMemo(() => {
    if (!parsed) return []
    return parsed.folios.map((f) => {
      const txns = f.schemes.flatMap((s) => s.transactions)
      const value = f.schemes.reduce((s, x) => s + (x.currentValue ?? 0), 0)
      return {
        folio: f.folio,
        amc: f.amc,
        schemes: f.schemes.length,
        value,
        x: txns.length > 0 ? xirr(txns, value, new Date().toISOString().slice(0, 10)) : null,
      }
    })
  }, [parsed])

  const apply = (mode: 'replace' | 'merge') => {
    if (!parsed) return
    haptics.success()
    onApplyParsed(parsed, mode)
    setParsed(null)
    setFile(null)
  }

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-base font-semibold text-slate-900">Import a Detailed CAS</h2>
        <p className="mt-1 text-sm leading-relaxed text-slate-600">
          Download a <strong>Detailed CAS</strong> from{' '}
          <a href="https://www.mfcentral.com" target="_blank" rel="noreferrer" className="font-medium text-indigo-600 underline">
            mfcentral.com
          </a>{' '}
          (PAN + OTP login → Statements → Detailed CAS). The PDF is parsed <strong>entirely in your
          browser</strong> with the open-source casparser library — nothing is uploaded, and your password
          is never stored. This gives the tracker real units and every transaction, which is what makes the
          XIRR live and the NAV refresh able to revalue each holding.
        </p>
        <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm text-slate-600">
          <li>Download the Detailed CAS from MFCentral (CAMS / KFintech).</li>
          <li>Choose the PDF below. If it asks for a password, enter your PAN — most MFCentral files need none.</li>
          <li>Review the parsed holdings, then Replace or Merge them into your tracker.</li>
          <li>Re-import monthly, or whenever a new SIP lands — units only change when money moves.</li>
        </ol>

        <div className="mt-5 space-y-3">
          <label className="block">
            <span className="text-xs font-medium text-slate-500">CAS PDF file</span>
            <input
              type="file"
              accept="application/pdf"
              onChange={(e) => {
                const f = e.target.files?.[0] ?? null
                setFile(f)
                setParsed(null)
                setError('')
                // Parse straight away — no extra tap. Only a protected file
                // needs the password field below.
                if (f) void runParse(f)
              }}
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-slate-500">
              CAS password — only if the file is protected (usually PAN) · never stored
            </span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="e.g. ABCDE1234F — leave blank for most MFCentral files"
              autoComplete="off"
              className={`mt-1 block w-full rounded-lg border px-3 py-2 text-sm ${needsPassword ? 'border-rose-400' : 'border-slate-300'}`}
            />
          </label>
          <button
            onClick={() => {
              haptics.primary()
              void runParse()
            }}
            disabled={!file || parsing}
            className="w-full rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50 sm:w-auto"
          >
            {parsing ? 'Parsing in your browser…' : 'Parse CAS'}
          </button>
          {error && (
            <p className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>
          )}
          {parsing && (
            <div className="space-y-2" aria-label="Parsing your CAS file…">
              <div className="shimmer h-4 w-2/3 rounded" />
              <div className="shimmer h-4 w-1/2 rounded" />
              <div className="shimmer h-4 w-3/5 rounded" />
            </div>
          )}
        </div>
      </div>

      {parsed && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h3 className="text-base font-semibold text-slate-900">
            Parsed: {parsed.holdings.length} schemes across {parsed.folios.length} folio(s)
          </h3>
          <p className="mt-1 text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            Total value {inr(parsed.holdings.reduce((s, p) => s + (p.currentValue ?? 0), 0))} ·{' '}
            {parsed.holdings.reduce((s, p) => s + p.transactions.length, 0)} transactions
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Check the names and units below before applying. Holdings already in your tracker (
            {holdings.length}) are matched by scheme name where possible.
          </p>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {folioXirr.map((f) => (
              <div key={f.folio} className="rounded-xl bg-slate-50 p-3">
                <p className="text-sm font-semibold text-slate-900">
                  Folio {f.folio} <span className="text-xs font-normal text-slate-500">· {f.amc ?? ''} · {f.schemes} scheme{f.schemes === 1 ? '' : 's'}</span>
                </p>
                <p className="mt-1 text-sm">
                  Value {inr(f.value)} · XIRR{' '}
                  <span className="font-bold">{f.x != null ? pct(f.x * 100, 2) : '— (no transactions parsed)'}</span>
                </p>
              </div>
            ))}
          </div>
          <div className="mt-4 space-y-2 md:hidden">
            {parsed.holdings.map((p, i) => (
              <div key={`${p.folio ?? ''}-${i}`} className="rounded-xl border border-slate-200 p-3">
                <p className="font-medium text-slate-900">{p.name}</p>
                <p className="text-xs text-slate-500">Folio {p.folio ?? '—'} · {p.transactions.length} transactions</p>
                <p className="mt-1 text-sm">
                  {p.units.toLocaleString('en-IN', { maximumFractionDigits: 3 })} units · {p.currentValue != null ? inr(p.currentValue) : '—'}
                </p>
              </div>
            ))}
          </div>
          <div className="mt-4 hidden overflow-x-auto md:block">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                  <th className="py-2 pr-3 font-semibold">Scheme</th>
                  <th className="py-2 pr-3 font-semibold">Folio</th>
                  <th className="py-2 pr-3 font-semibold">Units</th>
                  <th className="py-2 pr-3 font-semibold">Value</th>
                  <th className="py-2 font-semibold">Txns</th>
                </tr>
              </thead>
              <tbody>
                {parsed.holdings.map((p, i) => (
                  <tr key={`${p.folio ?? ''}-${i}`} className="border-b border-slate-100 last:border-0">
                    <td className="py-2 pr-3 font-medium text-slate-900">{p.name}</td>
                    <td className="py-2 pr-3 text-slate-600">{p.folio ?? '—'}</td>
                    <td className="py-2 pr-3 text-slate-700">{p.units.toLocaleString('en-IN', { maximumFractionDigits: 3 })}</td>
                    <td className="py-2 pr-3 text-slate-700">{p.currentValue != null ? inr(p.currentValue) : '—'}</td>
                    <td className="py-2 text-slate-700">{p.transactions.length}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-5 flex flex-wrap gap-2">
            <button
              onClick={() => apply('replace')}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white"
            >
              Replace holdings with CAS
            </button>
            <button
              onClick={() => apply('merge')}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700"
            >
              Merge — keep existing, add new ones
            </button>
            <button
              onClick={() => setParsed(null)}
              className="rounded-lg px-4 py-2 text-sm font-medium text-slate-500"
            >
              Discard
            </button>
          </div>
          <p className="mt-3 text-xs leading-relaxed text-slate-500">
            Replace: your current holdings are swapped for the CAS ones (allocations reset to 100%
            Retirement for equity funds, Emergency for liquid, Gold Reserve for gold — re-link them on the
            Holdings tab). Merge: CAS schemes not already present are added; existing ones are updated with
            CAS units and transactions. Either way, your old data is only replaced after you click one of
            these buttons — a failed parse changes nothing.
          </p>
        </div>
      )}
    </div>
  )
}

export function parsedToHoldings(parsed: ParsedCas): Holding[] {
  return parsed.holdings.map((p) => ({
    id: uid('h'),
    name: p.name,
    amc: p.amc,
    schemeCode: p.schemeCode ?? null,
    isin: p.isin ?? null,
    broker: p.broker ?? null,
    folio: p.folio ?? null,
    units: p.units,
    invested: p.invested ?? p.currentValue ?? 0,
    currentValue: p.currentValue ?? p.invested ?? 0,
    snapshotDate: new Date().toISOString().slice(0, 10),
    source: 'cas' as const,
    nav: p.nav ?? null,
    navDate: p.navDate ?? null,
    transactions: p.transactions,
  }))
}
