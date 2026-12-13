import { useEffect, useMemo, useState } from 'react'
import type { User } from 'firebase/auth'
import type { Holding, ParsedCas } from '../lib/types'
import { parseCasPdf } from '../lib/cas'
import { fmtDate, inr, pct, uid, localDateString} from '../lib/format'
import { xirr } from '../lib/xirr'
import { haptics } from '../lib/haptics'
import CasAutoImportCard from './CasAutoImportCard'
import {
  deleteCasSnapshot,
  fetchCasHistory,
  type ArchivedAssetRecord,
  type CasSnapshotRecord,
} from '../lib/api'

/** Folio numbers belong on a holding's own detail screen only — lists show …last4. */
function maskedFolio(folio: string | null | undefined): string {
  if (!folio) return '—'
  const clean = folio.replace(/\s+/g, '')
  return clean.length > 4 ? `…${clean.slice(-4)}` : clean
}

export default function CasTab({
  holdings,
  onApplyParsed,
  user,
  onOpenAuth,
  casRefreshKey = 0,
  isCombined = false,
}: {
  holdings: Holding[]
  onApplyParsed: (parsed: ParsedCas, mode: 'replace' | 'merge') => void
  user?: User | null
  onOpenAuth?: () => void
  casRefreshKey?: number
  isCombined?: boolean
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
  const [isDragOver, setIsDragOver] = useState(false)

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
        setSnapshots(Array.isArray(res?.snapshots) ? res.snapshots : [])
        setArchivedAssets(Array.isArray(res?.archivedAssets) ? res.archivedAssets : [])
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

  // Shared by the file picker and the drop zone: take a file, clear the old
  // preview, and parse straight away — no extra tap. Only a protected file
  // needs the password field below.
  const takeFile = (f: File | null) => {
    setFile(f)
    setParsed(null)
    setError('')
    if (f) void runParse(f)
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
        x: txns.length > 0 ? xirr(txns, value, localDateString()) : null,
      }
    })
  }, [parsed])

  // Home-basis mutual-fund total for snapshot reconciliation: counted
  // holdings at latest NAV (the holdings prop is already the counted set).
  const homeMfCurrent = holdings
    .filter((h) => (h.assetType ?? 'mf') === 'mf' && !h.valuePending)
    .reduce((sum, h) => sum + h.currentValue, 0)

  const apply = (mode: 'replace' | 'merge') => {
    if (!parsed) return
    haptics.success()
    onApplyParsed(parsed, mode)
    setParsed(null)
    setFile(null)
  }

  return (
    <div className="space-y-4">
      <CasAutoImportCard />
      <div>
        <div className="gt-sec-head">
          <h3>Manual upload</h3>
        </div>
        <p className="gt-sub">
          Download a <strong>Detailed CAS</strong> from{' '}
          <a href="https://www.mfcentral.com" target="_blank" rel="noreferrer" className="font-medium underline" style={{ color: 'var(--primary)' }}>
            mfcentral.com
          </a>{' '}
          (CAMS / KFintech). The PDF is parsed <strong>entirely in your browser</strong> — the file
          itself and its password are never uploaded or stored.
        </p>
        <p className="gt-sub" style={{ marginTop: 6 }}>
          {user
            ? 'You are signed in: when you apply an import below, the parsed holdings (fund names, folios, units, invested/current values and transactions) are saved to your account in MongoDB as a CAS snapshot, and your tracker data syncs there too — that is what the history below reads. Nothing is saved until you tap Merge or Replace.'
            : 'You are not signed in: parsed holdings stay on this device only. If you sign in and apply an import, the parsed holdings are saved to your account in MongoDB as a CAS snapshot so history can be shown across devices.'}
        </p>

        <div>
          <label
            onDragOver={(e) => {
              e.preventDefault()
              setIsDragOver(true)
            }}
            onDragLeave={() => setIsDragOver(false)}
            onDrop={(e) => {
              e.preventDefault()
              setIsDragOver(false)
              takeFile(e.dataTransfer.files?.[0] ?? null)
            }}
            className="gt-dropzone cursor-pointer"
            style={{
              borderColor: isDragOver ? 'var(--primary)' : 'var(--border)',
              background: isDragOver ? 'var(--primary-soft)' : 'transparent',
            }}
          >
            <input
              type="file"
              accept="application/pdf"
              className="sr-only"
              onChange={(e) => takeFile(e.target.files?.[0] ?? null)}
            />
            <span className="ic" aria-hidden style={{ width: 56, height: 56, borderRadius: '50%', background: 'var(--primary-soft)', color: 'var(--primary)', display: 'grid', placeItems: 'center', margin: '0 auto 14px' }}>
              <svg width="26" height="26" style={{ width: 26, height: 26 }} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 16V4m0 0 4 4m-4-4L8 8M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" />
              </svg>
            </span>
            <b>
              {file
                ? `${file.name} (${Math.max(1, Math.round(file.size / 1024)).toLocaleString('en-IN')} KB)`
                : isDragOver
                  ? 'Drop the PDF to parse it'
                  : 'Drop a CAS PDF here'}
            </b>
            <p>CAMS or KFintech consolidated statement. The PDF is parsed on this device; only parsed holdings are saved, and only when you apply an import while signed in.</p>
          </label>
          <div className="gt-field">
            <label htmlFor="cas-pw-input">PDF password (if any)</label>
            <input
              id="cas-pw-input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Usually your PAN"
              autoComplete="off"
              style={{ borderColor: needsPassword ? 'var(--red)' : 'var(--border)' }}
            />
          </div>
          <button
            type="button"
            onClick={() => {
              haptics.primary()
              void runParse()
            }}
            disabled={!file || parsing}
            title={!file ? 'Choose a file first' : undefined}
            className="gt-btn"
          >
            {parsing ? 'Parsing in your browser…' : 'Parse CAS'}
          </button>
          {!file && !parsing && (
            <p className="gt-sub" style={{ marginTop: 8 }}>Choose your CAS PDF above first — then Parse turns on.</p>
          )}
          {error && (
            <div className="gt-banner red">
              <b>Could not parse PDF</b>
              <p>{error}</p>
            </div>
          )}
          {parsing && (
            <div className="mt-3 space-y-2" aria-label="Parsing your CAS file…">
              <div className="shimmer h-4 w-2/3 rounded" />
              <div className="shimmer h-4 w-1/2 rounded" />
              <div className="shimmer h-4 w-3/5 rounded" />
            </div>
          )}
        </div>
      </div>

      {parsed && (
        <div className="card p-5">
          <h3 className="text-base font-semibold" style={{ color: 'var(--text)' }}>
            Parsed: {parsed.holdings.length} schemes across {parsed.folios.length} folio(s)
          </h3>
          <p className="mt-1 text-sm font-semibold" style={{ color: 'var(--text)' }}>
            Total value {inr(parsed.holdings.reduce((s, p) => s + (p.currentValue ?? 0), 0))} ·{' '}
            {parsed.holdings.reduce((s, p) => s + p.transactions.length, 0)} transactions
          </p>
          <p className="mt-1 text-xs" style={{ color: 'var(--muted)' }}>
            Check the names and units below before applying. Holdings already in your tracker (
            {holdings.length}) are matched by scheme name where possible.
          </p>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {folioXirr.map((f) => (
              <div key={f.folio} className="rounded-xl border p-3" style={{ borderColor: 'var(--border)', background: 'var(--card)' }}>
                <p className="text-sm font-semibold" style={{ color: 'var(--text)' }}>
                  Folio {maskedFolio(f.folio)} <span className="text-xs font-normal" style={{ color: 'var(--muted)' }}>· {f.amc ?? ''} · {f.schemes} scheme{f.schemes === 1 ? '' : 's'}</span>
                </p>
                <p className="mt-1 text-sm" style={{ color: 'var(--text-2)' }}>
                  Value {inr(f.value)} · XIRR{' '}
                  <span className="font-bold">{f.x != null ? pct(f.x * 100, 2) : '— (no transactions parsed)'}</span>
                </p>
              </div>
            ))}
          </div>
          <div className="mt-4 space-y-2 md:hidden">
            {parsed.holdings.map((p, i) => (
              <div key={`${p.folio ?? ''}-${i}`} className="rounded-xl border p-3" style={{ borderColor: 'var(--border)', background: 'var(--card)' }}>
                <p className="font-medium" style={{ color: 'var(--text)' }}>{p.name}</p>
                <p className="text-xs" style={{ color: 'var(--muted)' }}>Folio {maskedFolio(p.folio)} · {p.transactions.length} transactions</p>
                <p className="mt-1 text-sm" style={{ color: 'var(--text-2)' }}>
                  {p.units.toLocaleString('en-IN', { maximumFractionDigits: 3 })} units · {p.currentValue != null ? inr(p.currentValue) : '—'}
                </p>
              </div>
            ))}
          </div>
          <div className="mt-4 hidden overflow-x-auto md:block">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b text-xs uppercase tracking-wide" style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}>
                  <th className="py-2 pr-3 font-semibold">Scheme</th>
                  <th className="py-2 pr-3 font-semibold">Folio</th>
                  <th className="py-2 pr-3 font-semibold">Units</th>
                  <th className="py-2 pr-3 font-semibold">Value</th>
                  <th className="py-2 font-semibold">Txns</th>
                </tr>
              </thead>
              <tbody>
                {parsed.holdings.map((p, i) => (
                  <tr key={`${p.folio ?? ''}-${i}`} className="border-b last:border-0" style={{ borderColor: 'var(--border)' }}>
                    <td className="py-2 pr-3 font-medium" style={{ color: 'var(--text)' }}>{p.name}</td>
                    <td className="py-2 pr-3" style={{ color: 'var(--text-2)' }}>{maskedFolio(p.folio)}</td>
                    <td className="py-2 pr-3" style={{ color: 'var(--text-2)' }}>{p.units.toLocaleString('en-IN', { maximumFractionDigits: 3 })}</td>
                    <td className="py-2 pr-3" style={{ color: 'var(--text-2)' }}>{p.currentValue != null ? inr(p.currentValue) : '—'}</td>
                    <td className="py-2" style={{ color: 'var(--text-2)' }}>{p.transactions.length}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {isCombined && (
            <div className="mt-4 rounded-xl border p-3 text-xs" style={{ borderColor: 'var(--border)', background: 'var(--input-bg)', color: 'var(--text-secondary)' }}>
              Combined funds detected — <strong>Merge</strong> will automatically match incoming folios to your combined funds and preserve all prior transactions without duplicating funds.
            </div>
          )}
          <div className="mt-5 flex flex-wrap gap-2">
            {holdings.length > 0 ? (
              <>
                <button
                  onClick={() => apply('merge')}
                  className="btn-primary text-sm"
                >
                  Merge — keep history, add/update from CAS
                </button>
                <button
                  onClick={() => apply('replace')}
                  className="btn-ghost text-sm font-semibold"
                >
                  Replace mutual funds with CAS
                </button>
              </>
            ) : (
              <button
                onClick={() => apply('replace')}
                className="btn-primary text-sm"
              >
                Import holdings from CAS
              </button>
            )}
            <button
              onClick={() => setParsed(null)}
              className="rounded-lg px-4 py-2 text-sm font-medium"
              style={{ color: 'var(--muted)' }}
            >
              Discard
            </button>
          </div>
          <p className="mt-3 text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
            Replace: only mutual funds from an earlier CAS import are swapped for this CAS. Your PPF, EPF,
            FD, RD, gold, stocks and manually added holdings stay. Funds that match an existing CAS fund keep
            their goal links; genuinely new funds are linked by type where a matching goal exists, and any
            that cannot be linked are left unassigned and named in the result message. Merge: CAS schemes not
            already present are added; existing ones are updated with CAS units and transactions. Either way,
            nothing changes until you tap one of these buttons — a failed parse changes nothing.
          </p>
        </div>
      )}

      {/* MongoDB CAS History & Older Assets */}
      <div className="card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold" style={{ color: 'var(--text)' }}>Saved CAS History &amp; Older Assets</h2>
            <p className="mt-0.5 text-xs" style={{ color: 'var(--muted)' }}>
              When you are signed in and apply a CAS import, the parsed holdings are archived to
              MongoDB under your account (the PDF and its password are not). Snapshot figures are
              the values printed in that CAS at import time — they will differ from Home, which uses
              the latest NAV and also counts non-mutual-fund assets.
            </p>
          </div>
          {!user && onOpenAuth && (
            <button onClick={onOpenAuth} className="btn-primary text-xs">
              Sign in to save &amp; view history
            </button>
          )}
        </div>

        {user && loadingHistory && (
          <p className="mt-4 text-xs" style={{ color: 'var(--muted)' }}>Loading saved CAS snapshots from MongoDB…</p>
        )}
        {user && historyError && (
          <p className="mt-4 rounded-xl px-3 py-2 text-xs" style={{ background: 'var(--rose-soft)', color: 'var(--rose)' }}>{historyError}</p>
        )}

        {user && !loadingHistory && snapshots.length === 0 && archivedAssets.length === 0 && !historyError && (
          <p className="mt-4 text-xs" style={{ color: 'var(--muted)' }}>
            No CAS snapshots saved yet. Import a Detailed CAS above to start recording your history.
          </p>
        )}

        {user && snapshots.length > 0 && (
          <div className="mt-4 space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--muted)' }}>
              CAS Snapshots ({snapshots.length})
            </h3>
            <div className="grid gap-3 lg:grid-cols-2 xl:grid-cols-3">
              {snapshots.map((snap) => {
                const gain = snap.totalCurrentValue - snap.totalInvested
                const expanded = expandedSnapId === snap.id
                return (
                  <div key={snap.id} className="rounded-xl border p-4" style={{ borderColor: 'var(--border)', background: 'var(--card)' }}>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-semibold" style={{ color: 'var(--text)' }}>
                          CAS imported {fmtDate(snap.statementDate)}
                        </div>
                        <div className="text-xs" style={{ color: 'var(--muted)' }}>
                          Uploaded {new Date(snap.uploadedAt).toLocaleString('en-IN')} · {snap.holdingsCount} funds ·{' '}
                          <span className="uppercase">{snap.mode}</span>
                        </div>
                        <div className="text-xs" style={{ color: 'var(--muted)', marginTop: 2 }}>
                          Figures below are as printed in that CAS — not today&rsquo;s Home value.
                          Home mutual funds at latest NAV: {inr(homeMfCurrent)}.
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => setExpandedSnapId(expanded ? null : snap.id)}
                          className="btn-ghost px-2.5 py-1 text-xs font-medium"
                        >
                          {expanded ? 'Hide funds' : 'View funds'}
                        </button>
                        <button
                          onClick={() => void handleDeleteSnapshot(snap.id)}
                          className="rounded-lg px-2 py-1 text-xs"
                          style={{ color: 'var(--rose)' }}
                          title="Delete snapshot"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                    <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
                      <div>
                        <span style={{ color: 'var(--muted)' }}>Invested</span>
                        <div className="font-semibold" style={{ color: 'var(--text)' }}>{inr(snap.totalInvested)}</div>
                      </div>
                      <div>
                        <span style={{ color: 'var(--muted)' }}>Value in that CAS</span>
                        <div className="font-semibold" style={{ color: 'var(--text)' }}>{inr(snap.totalCurrentValue)}</div>
                      </div>
                      <div>
                        <span style={{ color: 'var(--muted)' }}>Gain / Loss</span>
                        <div className="font-semibold" style={{ color: gain >= 0 ? 'var(--green)' : 'var(--rose)' }}>
                          {gain >= 0 ? '+' : ''}{inr(gain)}
                        </div>
                      </div>
                    </div>

                    {expanded && snap.holdings.length > 0 && (
                      <div className="mt-3 overflow-x-auto border-t pt-3" style={{ borderColor: 'var(--border)' }}>
                        <table className="w-full text-left text-xs">
                          <thead>
                            <tr style={{ color: 'var(--muted)' }}>
                              <th className="pb-1.5 pr-2 font-medium">Scheme</th>
                              <th className="pb-1.5 pr-2 font-medium">Units</th>
                              <th className="pb-1.5 pr-2 font-medium">Invested</th>
                              <th className="pb-1.5 font-medium">Value</th>
                            </tr>
                          </thead>
                          <tbody>
                            {snap.holdings.map((h, idx) => (
                              <tr key={`${h.folio ?? ''}-${idx}`} className="border-t" style={{ borderColor: 'var(--border)' }}>
                                <td className="py-1.5 pr-2 font-medium" style={{ color: 'var(--text)' }}>{h.name}</td>
                                <td className="py-1.5 pr-2" style={{ color: 'var(--text-2)' }}>
                                  {(h.units ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 3 })}
                                </td>
                                <td className="py-1.5 pr-2" style={{ color: 'var(--text-2)' }}>{h.invested != null ? inr(h.invested) : '—'}</td>
                                <td className="py-1.5 font-medium" style={{ color: 'var(--text)' }}>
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
            <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--muted)' }}>
              Older / Archived Assets ({archivedAssets.length})
            </h3>
            <div className="overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--border)' }}>
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b" style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}>
                    <th className="px-3 py-2 font-medium">Scheme</th>
                    <th className="px-3 py-2 font-medium">Folio</th>
                    <th className="px-3 py-2 font-medium">Last Units</th>
                    <th className="px-3 py-2 font-medium">Invested</th>
                    <th className="px-3 py-2 font-medium">Value in last CAS (not today)</th>
                    <th className="px-3 py-2 font-medium">As of</th>
                  </tr>
                </thead>
                <tbody>
                  {archivedAssets.map((a) => (
                    <tr key={a.assetKey} className="border-b last:border-0" style={{ borderColor: 'var(--border)' }}>
                      <td className="px-3 py-2 font-medium" style={{ color: 'var(--text)' }}>{a.name}</td>
                      <td className="px-3 py-2" style={{ color: 'var(--text-2)' }}>{maskedFolio(a.folio)}</td>
                      <td className="px-3 py-2" style={{ color: 'var(--text-2)' }}>
                        {a.units.toLocaleString('en-IN', { maximumFractionDigits: 3 })}
                      </td>
                      <td className="px-3 py-2" style={{ color: 'var(--text-2)' }}>{inr(a.invested)}</td>
                      <td className="px-3 py-2 font-medium" style={{ color: 'var(--text)' }}>{inr(a.currentValue)}</td>
                      <td className="px-3 py-2" style={{ color: 'var(--muted)' }}>{fmtDate(a.snapshotDate)}</td>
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
    snapshotDate: localDateString(),
    source: 'cas' as const,
    nav: p.nav ?? null,
    navDate: p.navDate ?? null,
    transactions: p.transactions,
  }))
}
