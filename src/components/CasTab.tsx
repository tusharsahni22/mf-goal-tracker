import { useState } from 'react'
import type { Holding, ParsedCas } from '../lib/types'
import { parseCasPdf } from '../lib/cas'
import { inr, uid } from '../lib/format'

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
  const [parsed, setParsed] = useState<ParsedCas | null>(null)

  const runParse = async () => {
    if (!file) return
    if (!password.trim()) {
      setError('Enter the CAS password — usually your PAN in capitals. It is used only for this parse and is never stored.')
      return
    }
    setParsing(true)
    setError('')
    setParsed(null)
    try {
      const result = await parseCasPdf(file, password.trim())
      setParsed(result)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Parsing failed.')
    } finally {
      setParsing(false)
      setPassword('') // never keep the password around
    }
  }

  const apply = (mode: 'replace' | 'merge') => {
    if (!parsed) return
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
          <li>Choose the PDF below and enter its password (usually your PAN in capitals).</li>
          <li>Review the parsed holdings, then Replace or Merge them into your tracker.</li>
          <li>Re-import monthly, or whenever a new SIP lands — units only change when money moves.</li>
        </ol>

        <div className="mt-5 space-y-3">
          <label className="block">
            <span className="text-xs font-medium text-slate-500">CAS PDF file</span>
            <input
              type="file"
              accept="application/pdf"
              onChange={(e) => { setFile(e.target.files?.[0] ?? null); setParsed(null); setError('') }}
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-slate-500">CAS password (usually PAN) — never stored</span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="e.g. ABCDE1234F"
              autoComplete="off"
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>
          <button
            onClick={runParse}
            disabled={!file || parsing}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
          >
            {parsing ? 'Parsing in your browser…' : 'Parse CAS'}
          </button>
          {error && (
            <p className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>
          )}
        </div>
      </div>

      {parsed && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h3 className="text-base font-semibold text-slate-900">
            Parsed: {parsed.holdings.length} schemes across {parsed.folios.length} folio(s)
          </h3>
          <p className="mt-1 text-xs text-slate-500">
            Check the names and units below before applying. Holdings already in your tracker (
            {holdings.length}) are matched by scheme name where possible.
          </p>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm">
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
