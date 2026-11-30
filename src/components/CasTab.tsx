import { useEffect, useMemo, useState } from 'react'
import type { User } from 'firebase/auth'
import type { Holding, ParsedCas } from '../lib/types'
import { parseCasPdf } from '../lib/cas'
import { fmtDate, inr, pct, uid } from '../lib/format'
import { xirr } from '../lib/xirr'
import { haptics } from '../lib/haptics'
import {
  deleteCasSnapshot,
  fetchCasHistory,
  type ArchivedAssetRecord,
  type CasSnapshotRecord,
} from '../lib/api'

export default function CasTab({
  holdings,
  onApplyParsed,
  user,
  onOpenAuth,
  casRefreshKey = 0,
  isCombined = false,
  onUndoCombine,
}: {
  holdings: Holding[]
  onApplyParsed: (parsed: ParsedCas, mode: 'replace' | 'merge') => void
  user?: User | null
  onOpenAuth?: () => void
  casRefreshKey?: number
  isCombined?: boolean
  onUndoCombine?: () => void
}) {
  const [file, setFile] = useState<File | null>(null)
  const [password, setPassword] = useState('')
  const [parsing, setParsing] = useState(false)
  const [error, setError] = useState('')
  const [needsPassword, setNeedsPassword] = useState(false)
  const [parsed, setParsed] = useState<ParsedCas | null>(null)
  const [snapshots, setSnapshots] = useState<CasSnapshotRecord[]>([])
  const [archivedAssets, setArchivedAssets] = useState<ArchivedAssetRecord[]>([])
  const [loadingHistory, setLoadingHistory] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [expandedSnapId, setExpandedSnapId] = useState<string | null>(null)

  useEffect(() => {
    if (!user) {
      setSnapshots([])
      setArchivedAssets([])
      setHistoryError('')
      return
    }
    let cancelled = false
    setLoadingHistory(true)
    setHistoryError('')
    fetchCasHistory()
      .then((res) => {
        if (cancelled) return
        setSnapshots(res.snapshots)
        setArchivedAssets(res.archivedAssets)
      })
      .catch((err) => {
        if (cancelled) return
        setHistoryError(err instanceof Error ? err.message : 'Could not load CAS history.')
      })
      .finally(() => {
        if (!cancelled) setLoadingHistory(false)
      })
    return () => {
      cancelled = true
    }
  }, [user, casRefreshKey])

  const handleDeleteSnapshot = async (id: string) => {
    try {
      await deleteCasSnapshot(id)
      setSnapshots((prev) => prev.filter((s) => s.id !== id))
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : 'Failed to delete snapshot.')
    }
  }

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
    if (mode === 'merge' && isCombined) {
      haptics.error()
      setError('Please separate (undo) combined funds first before merging a CAS file.')
      return
    }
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
          {isCombined && (
            <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
              <p className="font-semibold">
                Combined funds detected — undo combine before merging CAS
              </p>
              <p className="mt-1">
                Some holdings currently have combined folios (Demat + Non-Demat). Merging a CAS file while funds are combined can duplicate or overwrite values. Please separate combined funds first before merging.
              </p>
              {onUndoCombine && (
                <button
                  type="button"
                  onClick={() => {
                    onUndoCombine()
                    haptics.tap()
                  }}
                  className="mt-2 rounded-lg border border-amber-400 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                >
                  Separate combined funds (Undo)
                </button>
              )}
            </div>
          )}
          <div className="mt-5 flex flex-wrap gap-2">
            <button
              onClick={() => apply('replace')}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white"
            >
              Replace holdings with CAS
            </button>
            <button
              onClick={() => apply('merge')}
              disabled={isCombined}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 disabled:cursor-not-allowed disabled:opacity-45"
              title={isCombined ? 'Separate combined funds first before merging' : undefined}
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

      {/* MongoDB CAS History & Older Assets */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Saved CAS History &amp; Older Assets</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Every CAS import is archived to MongoDB so you keep historical CAS values and older/exited funds.
            </p>
          </div>
          {!user && onOpenAuth && (
            <button onClick={onOpenAuth} className="btn-primary text-xs">
              Sign in to save &amp; view history
            </button>
          )}
        </div>

        {user && loadingHistory && (
          <p className="mt-4 text-xs text-slate-500">Loading saved CAS snapshots from MongoDB…</p>
        )}
        {user && historyError && (
          <p className="mt-4 rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-700">{historyError}</p>
        )}

        {user && !loadingHistory && snapshots.length === 0 && archivedAssets.length === 0 && !historyError && (
          <p className="mt-4 text-xs text-slate-500">
            No CAS snapshots saved yet. Import a Detailed CAS above to start recording your history.
          </p>
        )}

        {user && snapshots.length > 0 && (
          <div className="mt-4 space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              CAS Snapshots ({snapshots.length})
            </h3>
            <div className="grid gap-3 lg:grid-cols-2 xl:grid-cols-3">
              {snapshots.map((snap) => {
                const gain = snap.totalCurrentValue - snap.totalInvested
                const expanded = expandedSnapId === snap.id
                return (
                  <div key={snap.id} className="rounded-xl border border-slate-200 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-semibold text-slate-900">
                          CAS on {fmtDate(snap.statementDate)}
                        </div>
                        <div className="text-xs text-slate-500">
                          Uploaded {new Date(snap.uploadedAt).toLocaleString('en-IN')} · {snap.holdingsCount} funds ·{' '}
                          <span className="uppercase">{snap.mode}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => setExpandedSnapId(expanded ? null : snap.id)}
                          className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700"
                        >
                          {expanded ? 'Hide funds' : 'View funds'}
                        </button>
                        <button
                          onClick={() => void handleDeleteSnapshot(snap.id)}
                          className="rounded-lg px-2 py-1 text-xs text-rose-600 hover:bg-rose-50"
                          title="Delete snapshot"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                    <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
                      <div>
                        <span className="text-slate-500">Invested</span>
                        <div className="font-semibold text-slate-900">{inr(snap.totalInvested)}</div>
                      </div>
                      <div>
                        <span className="text-slate-500">CAS Value</span>
                        <div className="font-semibold text-slate-900">{inr(snap.totalCurrentValue)}</div>
                      </div>
                      <div>
                        <span className="text-slate-500">Gain / Loss</span>
                        <div className={`font-semibold ${gain >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                          {gain >= 0 ? '+' : ''}{inr(gain)}
                        </div>
                      </div>
                    </div>

                    {expanded && snap.holdings.length > 0 && (
                      <div className="mt-3 overflow-x-auto border-t border-slate-100 pt-3">
                        <table className="w-full text-left text-xs">
                          <thead>
                            <tr className="text-slate-500">
                              <th className="pb-1.5 pr-2 font-medium">Scheme</th>
                              <th className="pb-1.5 pr-2 font-medium">Units</th>
                              <th className="pb-1.5 pr-2 font-medium">Invested</th>
                              <th className="pb-1.5 font-medium">Value</th>
                            </tr>
                          </thead>
                          <tbody>
                            {snap.holdings.map((h, idx) => (
                              <tr key={`${h.folio ?? ''}-${idx}`} className="border-t border-slate-100">
                                <td className="py-1.5 pr-2 font-medium text-slate-800">{h.name}</td>
                                <td className="py-1.5 pr-2 text-slate-600">
                                  {(h.units ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 3 })}
                                </td>
                                <td className="py-1.5 pr-2 text-slate-600">{h.invested != null ? inr(h.invested) : '—'}</td>
                                <td className="py-1.5 font-medium text-slate-800">
                                  {h.currentValue != null ? inr(h.currentValue) : '—'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {user && archivedAssets.length > 0 && (
          <div className="mt-6 space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Older / Archived Assets ({archivedAssets.length})
            </h3>
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="px-3 py-2 font-medium">Scheme</th>
                    <th className="px-3 py-2 font-medium">Folio</th>
                    <th className="px-3 py-2 font-medium">Last Units</th>
                    <th className="px-3 py-2 font-medium">Invested</th>
                    <th className="px-3 py-2 font-medium">Last CAS Value</th>
                    <th className="px-3 py-2 font-medium">As of</th>
                  </tr>
                </thead>
                <tbody>
                  {archivedAssets.map((a) => (
                    <tr key={a.assetKey} className="border-b border-slate-100 last:border-0">
                      <td className="px-3 py-2 font-medium text-slate-900">{a.name}</td>
                      <td className="px-3 py-2 text-slate-600">{a.folio ?? '—'}</td>
                      <td className="px-3 py-2 text-slate-700">
                        {a.units.toLocaleString('en-IN', { maximumFractionDigits: 3 })}
                      </td>
                      <td className="px-3 py-2 text-slate-700">{inr(a.invested)}</td>
                      <td className="px-3 py-2 font-medium text-slate-900">{inr(a.currentValue)}</td>
                      <td className="px-3 py-2 text-slate-500">{fmtDate(a.snapshotDate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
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
