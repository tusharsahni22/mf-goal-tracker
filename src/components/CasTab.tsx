import { useEffect, useMemo, useRef, useState } from 'react'
import type { User } from 'firebase/auth'
import type { Holding, ParsedCas } from '../lib/types'
import { parseCasPdf } from '../lib/cas'
import { fmtDate, inr, pct, uid, localDateString} from '../lib/format'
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
  const [isDragOver, setIsDragOver] = useState(false)

  // Request-a-CAS (Option 2): ask CAMS to email a fresh Detailed CAS.
  // The PDF password lives in component state only and is cleared the
  // moment the request finishes — it is never stored, never logged, and
  // never sent anywhere except the CAMS submit call.
  type ReqState = 'form' | 'sending' | 'sent' | 'failed'
  const [reqEmail, setReqEmail] = useState('')
  const [reqPassword, setReqPassword] = useState('')
  const [showReqPassword, setShowReqPassword] = useState(false)
  const [reqState, setReqState] = useState<ReqState>('form')
  const [reqReference, setReqReference] = useState<string | null>(null)
  const [reqEmailError, setReqEmailError] = useState('')
  const [reqPasswordError, setReqPasswordError] = useState('')
  const [reqStatementType, setReqStatementType] = useState<'detailed' | 'summary'>('detailed')
  const [reqAsOn, setReqAsOn] = useState(localDateString())
  const [reqFolioListing, setReqFolioListing] = useState<'without-zero' | 'with-zero' | 'transacted'>('without-zero')
  const uploadCardRef = useRef<HTMLDivElement | null>(null)

  // First day (1 Apr) of the financial year containing an ISO date.
  // Mirrors fyStartDate in netlify/functions/request-cas.ts.
  const fyStart = (iso: string) => {
    const d = new Date(iso + 'T00:00:00')
    const y = Number.isNaN(d.getTime()) ? new Date().getFullYear() : d.getFullYear()
    return `${d.getMonth() >= 3 ? y : y - 1}-04-01`
  }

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

  // Shared by the file picker and the drop zone: take a file, clear the old
  // preview, and parse straight away — no extra tap. Only a protected file
  // needs the password field below.
  const takeFile = (f: File | null) => {
    setFile(f)
    setParsed(null)
    setError('')
    if (f) void runParse(f)
  }

  // Request a fresh Detailed CAS from CAMS (Option 2). The Netlify function
  // submits the CAMS form on the user's behalf; until its endpoint is wired
  // in it answers { ok: false } and the card falls back to the manual steps.
  const submitCasRequest = async (e: React.FormEvent) => {
    e.preventDefault()
    const email = reqEmail.trim()
    const emailOk = /.+@.+\..+/.test(email)
    const passHasSpecial = /[@#$*_]/.test(reqPassword)
    const passOk = reqPassword.length > 0 && passHasSpecial
    setReqEmailError(emailOk ? '' : 'Enter the email registered on your folios — CAMS only sends the file there.')
    setReqPasswordError(
      reqPassword.length === 0
        ? 'Pick a password for the PDF — you’ll need it to open the file.'
        : passHasSpecial
          ? ''
          : 'Add at least one special character (@ # $ * _) — CAMS needs one in the PDF password.',
    )
    if (!emailOk || !passOk) return
    setReqState('sending')
    setReqReference(null)
    try {
      const res = await fetch('/api/request-cas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          pdfPassword: reqPassword,
          statementType: reqStatementType,
          asOn: reqAsOn,
          folioListing: reqFolioListing,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; referenceNumber?: string }
      if (data.ok === true) {
        haptics.success()
        setReqReference(data.referenceNumber ?? null)
        setReqState('sent')
      } else {
        haptics.error()
        setReqState('failed')
      }
    } catch {
      haptics.error()
      setReqState('failed')
    } finally {
      setReqPassword('') // never keep the PDF password around
      setShowReqPassword(false)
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
        x: txns.length > 0 ? xirr(txns, value, localDateString()) : null,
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
      <div>
        <h2 className="text-lg font-semibold" style={{ color: 'var(--text)' }}>Upload CAS</h2>
        <p className="mt-1 text-sm" style={{ color: 'var(--text-2)' }}>
          Pick whichever fits. The PDF is parsed entirely in your browser — nothing is uploaded until you tap Replace or Merge.
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
        <div ref={uploadCardRef} className="card p-5">
          <p className="text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--primary)' }}>
            Option 1 · Fastest if you have it
          </p>
          <h3 className="mt-1 text-base font-semibold" style={{ color: 'var(--text)' }}>Already have the CAS file? Upload it</h3>
          <p className="mt-1 text-sm" style={{ color: 'var(--text-2)' }}>
            Detailed CAS from MFCentral or CAMS. Parsed entirely in your browser — nothing is uploaded.
          </p>

        <div className="mt-5 space-y-3">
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
            className="block cursor-pointer rounded-2xl border-2 border-dashed px-4 py-6 text-center transition"
            style={{
              borderColor: isDragOver ? 'var(--primary)' : 'var(--border-strong)',
              background: isDragOver ? 'var(--accent-soft)' : 'var(--card)',
            }}
          >
            <input
              type="file"
              accept="application/pdf"
              className="sr-only"
              onChange={(e) => takeFile(e.target.files?.[0] ?? null)}
            />
            <span className="mt-1 block text-sm font-semibold" style={{ color: 'var(--text)' }}>
              {isDragOver ? 'Drop the PDF to parse it' : 'Drop your Detailed CAS PDF here'}
            </span>
            <span className="mt-0.5 block text-xs" style={{ color: 'var(--muted)' }}>
              or tap to choose a file · PDF only, parsed in your browser
            </span>
            {file && (
              <span className="mt-2 block text-xs font-semibold" style={{ color: 'var(--primary)' }}>
                Chosen: {file.name} ({Math.max(1, Math.round(file.size / 1024)).toLocaleString('en-IN')} KB)
              </span>
            )}
          </label>
          <label className="block">
            <span className="text-xs font-medium" style={{ color: 'var(--muted)' }}>
              CAS password — only if the file is protected (usually PAN) · never stored
            </span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="e.g. ABCDE1234F — leave blank for most MFCentral files"
              autoComplete="off"
              className="mt-1 block w-full rounded-lg border px-3 py-2 text-sm"
              style={{
                borderColor: needsPassword ? 'var(--rose)' : 'var(--border-strong)',
                background: 'var(--input-bg)',
                color: 'var(--text)',
              }}
            />
          </label>
          <div>
            <button
              onClick={() => {
                haptics.primary()
                void runParse()
              }}
              disabled={!file || parsing}
              title={!file ? 'Choose a file first' : undefined}
              className="btn-primary w-full text-sm sm:w-auto"
            >
              {parsing ? 'Parsing in your browser…' : 'Parse CAS'}
            </button>
            {!file && !parsing && (
              <p className="mt-2 text-xs" style={{ color: 'var(--muted)' }}>
                Choose a file first — drop your Detailed CAS PDF above, or tap the box to pick one.
              </p>
            )}
          </div>
          {error && (
            <p className="rounded-xl border px-4 py-3 text-sm" style={{ borderColor: 'var(--rose)', background: 'var(--rose-soft)', color: 'var(--rose)' }}>{error}</p>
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

      {/* Option 2 — ask CAMS to email a fresh CAS */}
      <div className="card p-5">
        <p className="text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--primary)' }}>
          Option 2 · No file yet
        </p>
        <h3 className="mt-1 text-base font-semibold" style={{ color: 'var(--text)' }}>Don’t have the file? Ask CAMS to email it</h3>
        <p className="mt-1 text-sm" style={{ color: 'var(--text-2)' }}>
          The tracker fills in the same CAS request form CAMS shows on its site and submits it for you. CAMS emails the PDF to your registered email, usually within a few minutes.
        </p>

        {reqState === 'form' && (
          <form onSubmit={(e) => void submitCasRequest(e)} noValidate className="mt-5 space-y-3">
            <label className="block">
              <span className="text-xs font-medium" style={{ color: 'var(--muted)' }}>
                Email registered on your folios *
              </span>
              <input
                type="email"
                value={reqEmail}
                onChange={(e) => setReqEmail(e.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
                className="mt-1 block w-full rounded-lg border px-3 py-2 text-sm"
                style={{
                  borderColor: reqEmailError ? 'var(--rose)' : 'var(--border-strong)',
                  background: 'var(--input-bg)',
                  color: 'var(--text)',
                }}
              />
              {reqEmailError && (
                <span className="mt-1 block text-xs" style={{ color: 'var(--rose)' }}>{reqEmailError}</span>
              )}
            </label>
            <label className="block">
              <span className="text-xs font-medium" style={{ color: 'var(--muted)' }}>
                PDF password *
              </span>
              <span className="relative mt-1 block">
                <input
                  type={showReqPassword ? 'text' : 'password'}
                  value={reqPassword}
                  onChange={(e) => setReqPassword(e.target.value)}
                  placeholder="Pick a password for the PDF"
                  autoComplete="off"
                  className="block w-full rounded-lg border px-3 py-2 pr-16 text-sm"
                  style={{
                    borderColor: reqPasswordError ? 'var(--rose)' : 'var(--border-strong)',
                    background: 'var(--input-bg)',
                    color: 'var(--text)',
                  }}
                />
                <button
                  type="button"
                  onClick={() => setShowReqPassword((s) => !s)}
                  aria-label={showReqPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-lg px-2.5 py-1.5 text-xs font-bold"
                  style={{ color: 'var(--primary)' }}
                >
                  {showReqPassword ? 'Hide' : 'Show'}
                </button>
              </span>
              {reqPasswordError && (
                <span className="mt-1 block text-xs" style={{ color: 'var(--rose)' }}>{reqPasswordError}</span>
              )}
              <span className="mt-1 block text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
                This is the password that locks the PDF CAMS emails you. It must include at least one special character (@ # $ * _). You’ll need it again to open the file — and{' '}
                <strong style={{ color: 'var(--text)' }}>we don’t store it</strong>.
              </span>
            </label>
            <details className="rounded-xl border p-3" style={{ borderColor: 'var(--border)' }}>
              <summary className="cursor-pointer text-xs font-semibold" style={{ color: 'var(--text-2)' }}>
                Statement options · Detailed, Current Financial Year, without zero-balance folios
              </summary>
              <fieldset className="mt-3 border-0 p-0">
                <legend className="text-xs font-medium" style={{ color: 'var(--muted)' }}>Statement type</legend>
                <label
                  className="mt-2 flex cursor-pointer items-start gap-2.5 rounded-xl border px-3 py-2.5 text-sm"
                  style={{
                    borderColor: reqStatementType === 'detailed' ? 'var(--primary)' : 'var(--border-strong)',
                    background: reqStatementType === 'detailed' ? 'var(--amber-soft)' : 'transparent',
                    color: 'var(--text-2)',
                  }}
                >
                  <input
                    type="radio"
                    name="req-statement-type"
                    checked={reqStatementType === 'detailed'}
                    onChange={() => setReqStatementType('detailed')}
                    className="mt-0.5 h-[18px] w-[18px] shrink-0"
                    style={{ accentColor: 'var(--primary)' }}
                  />
                  <span><strong style={{ color: 'var(--text)' }}>Detailed</strong> · every transaction — what the tracker needs for XIRR</span>
                </label>
                <label
                  className="mt-2 flex cursor-pointer items-start gap-2.5 rounded-xl border px-3 py-2.5 text-sm"
                  style={{
                    borderColor: reqStatementType === 'summary' ? 'var(--primary)' : 'var(--border-strong)',
                    background: reqStatementType === 'summary' ? 'var(--amber-soft)' : 'transparent',
                    color: 'var(--text-2)',
                  }}
                >
                  <input
                    type="radio"
                    name="req-statement-type"
                    checked={reqStatementType === 'summary'}
                    onChange={() => setReqStatementType('summary')}
                    className="mt-0.5 h-[18px] w-[18px] shrink-0"
                    style={{ accentColor: 'var(--primary)' }}
                  />
                  <span><strong style={{ color: 'var(--text)' }}>Summary</strong> · balances only</span>
                </label>
              </fieldset>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <label className="block">
                  <span className="text-xs font-medium" style={{ color: 'var(--muted)' }}>As on</span>
                  <input
                    type="date"
                    value={reqAsOn}
                    onChange={(e) => setReqAsOn(e.target.value)}
                    className="mt-1 block w-full rounded-lg border px-3 py-2 text-sm"
                    style={{ borderColor: 'var(--border-strong)', background: 'var(--input-bg)', color: 'var(--text)' }}
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-medium" style={{ color: 'var(--muted)' }}>Folio listing</span>
                  <select
                    value={reqFolioListing}
                    onChange={(e) => setReqFolioListing(e.target.value as 'without-zero' | 'with-zero' | 'transacted')}
                    className="mt-1 block w-full rounded-lg border px-3 py-2 text-sm"
                    style={{ borderColor: 'var(--border-strong)', background: 'var(--input-bg)', color: 'var(--text)' }}
                  >
                    <option value="without-zero">Without zero balance folios</option>
                    <option value="with-zero">With zero balance folios</option>
                    <option value="transacted">Transacted folios and folios with balance</option>
                  </select>
                </label>
              </div>
              <p className="mt-3 text-xs" style={{ color: 'var(--muted)' }}>
                Period: Current Financial Year · {fmtDate(fyStart(reqAsOn))} → {fmtDate(reqAsOn)} — the To Date is the As on date above.
              </p>
            </details>
            <button type="submit" className="btn-primary w-full text-sm">
              Request CAS from CAMS
            </button>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>
              One request covers funds from both CAMS and KFintech. CAMS sends the file only to the email registered on your folios.
            </p>
          </form>
        )}

        {reqState === 'sending' && (
          <div className="mt-5">
            <div className="space-y-2" aria-label="Asking CAMS for your statement…">
              <div className="shimmer h-4 w-2/3 rounded" />
              <div className="shimmer h-4 w-1/2 rounded" />
            </div>
            <p className="mt-3 text-sm font-semibold" style={{ color: 'var(--text)' }}>Asking CAMS for your statement…</p>
            <p className="mt-1 text-sm" style={{ color: 'var(--text-2)' }}>Submitting the request form. This usually takes a few seconds.</p>
          </div>
        )}

        {reqState === 'sent' && (
          <div className="mt-5">
            <p className="rounded-xl border px-4 py-3 text-sm font-semibold" style={{ borderColor: 'var(--green)', background: 'var(--green-soft)', color: 'var(--green)' }}>
              ✓ Request accepted — check your registered email
            </p>
            {reqReference && (
              <p className="mt-3 text-sm" style={{ color: 'var(--text-2)' }}>
                Reference number: <strong style={{ color: 'var(--text)' }}>{reqReference}</strong> — keep it if you need to ask CAMS about this request.
              </p>
            )}
            <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm" style={{ color: 'var(--text-2)' }}>
              <li><strong style={{ color: 'var(--text)' }}>CAMS accepted the request</strong> — the PDF should arrive on your registered email, usually within a few minutes.</li>
              <li><strong style={{ color: 'var(--text)' }}>Upload it here</strong> when it arrives, and open it with the PDF password you chose — we didn’t save it, so keep it in mind.</li>
              <li><strong style={{ color: 'var(--text)' }}>Review and Replace or Merge</strong> — same as any other CAS import.</li>
            </ol>
            <p className="mt-3 text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
              Heads up: CAMS accepts the request without checking the email is registered — if nothing arrives, check spam, or re-request with the right email.
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => uploadCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
                className="btn-primary text-sm"
              >
                Upload the file
              </button>
              <button type="button" onClick={() => { setReqReference(null); setReqState('form') }} className="btn-ghost text-sm font-semibold">
                Request another
              </button>
            </div>
          </div>
        )}

        {reqState === 'failed' && (
          <div className="mt-5">
            <p className="rounded-xl border px-4 py-3 text-sm font-semibold" style={{ borderColor: 'var(--rose)', background: 'var(--rose-soft)', color: 'var(--rose)' }}>
              CAMS didn’t accept the request
            </p>
            <p className="mt-3 text-sm" style={{ color: 'var(--text-2)' }}>
              What to do: open the CAMS page and request it manually — it takes about a minute, and the steps are just below.
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <a
                href="https://www.camsonline.com/Investors/Statements/Consolidated-Account-Statement"
                target="_blank"
                rel="noreferrer"
                className="btn-primary text-sm"
              >
                Open CAMS page
              </a>
              <button type="button" onClick={() => setReqState('form')} className="btn-ghost text-sm font-semibold">
                Try again
              </button>
            </div>
          </div>
        )}
      </div>
      </div>

      {/* Option 3 — do it yourself on CAMS */}
      <details className="card p-5">
        <summary className="flex cursor-pointer items-center justify-between gap-3 text-sm" style={{ color: 'var(--text)' }}>
          <span><strong>Prefer to do it yourself?</strong> Get the CAS from CAMS manually</span>
          <span aria-hidden="true" style={{ color: 'var(--muted)' }}>›</span>
        </summary>
        <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm" style={{ color: 'var(--text-2)' }}>
          <li>
            Open{' '}
            <a href="https://www.camsonline.com/Investors/Statements/Consolidated-Account-Statement" target="_blank" rel="noreferrer" className="font-medium underline" style={{ color: 'var(--primary)' }}>
              camsonline.com → Statements → CAS - CAMS+KFintech
            </a>
            . One request covers funds from both CAMS and KFintech.
          </li>
          <li>Choose <strong style={{ color: 'var(--text)' }}>Detailed</strong> — Summary only has balances, and the tracker needs transactions for XIRR.</li>
          <li>Period: <strong style={{ color: 'var(--text)' }}>Current Financial Year</strong> (from 1 Apr to today). Folio listing: <strong style={{ color: 'var(--text)' }}>Without zero balance folios</strong>.</li>
          <li>Enter the <strong style={{ color: 'var(--text)' }}>email registered on your folios</strong> and pick a <strong style={{ color: 'var(--text)' }}>password for the PDF</strong> — you’ll need it to open the file.</li>
          <li>Submit. The PDF lands on your registered email within minutes.</li>
          <li>Come back here and upload it in the box above.</li>
        </ol>
        <p className="mt-3 text-xs" style={{ color: 'var(--muted)' }}>
          Rather use MFCentral? Log in with PAN + OTP at mfcentral.com → Statements → Detailed CAS. Same file, same upload.
        </p>
      </details>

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
                  Folio {f.folio} <span className="text-xs font-normal" style={{ color: 'var(--muted)' }}>· {f.amc ?? ''} · {f.schemes} scheme{f.schemes === 1 ? '' : 's'}</span>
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
                <p className="text-xs" style={{ color: 'var(--muted)' }}>Folio {p.folio ?? '—'} · {p.transactions.length} transactions</p>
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
                    <td className="py-2 pr-3" style={{ color: 'var(--text-2)' }}>{p.folio ?? '—'}</td>
                    <td className="py-2 pr-3" style={{ color: 'var(--text-2)' }}>{p.units.toLocaleString('en-IN', { maximumFractionDigits: 3 })}</td>
                    <td className="py-2 pr-3" style={{ color: 'var(--text-2)' }}>{p.currentValue != null ? inr(p.currentValue) : '—'}</td>
                    <td className="py-2" style={{ color: 'var(--text-2)' }}>{p.transactions.length}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {isCombined && (
            <div className="mt-4 rounded-xl border p-3 text-xs" style={{ borderColor: 'var(--amber)', background: 'var(--amber-soft)', color: 'var(--text)' }}>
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
                  className="btn-ghost mt-2 text-xs font-semibold"
                >
                  Separate combined funds (Undo)
                </button>
              )}
            </div>
          )}
          <div className="mt-5 flex flex-wrap gap-2">
            <button
              onClick={() => apply('replace')}
              className="btn-primary text-sm"
            >
              Replace holdings with CAS
            </button>
            <button
              onClick={() => apply('merge')}
              disabled={isCombined}
              className="btn-ghost text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-45"
              title={isCombined ? 'Separate combined funds first before merging' : undefined}
            >
              Merge — keep existing, add new ones
            </button>
            <button
              onClick={() => setParsed(null)}
              className="rounded-lg px-4 py-2 text-sm font-medium"
              style={{ color: 'var(--muted)' }}
            >
              Discard
            </button>
          </div>
          <p className="mt-3 text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
            Replace: your current holdings are swapped for the CAS ones (allocations reset to 100%
            Retirement for equity funds, Emergency for liquid, Gold Reserve for gold — re-link them on the
            Holdings tab). Merge: CAS schemes not already present are added; existing ones are updated with
            CAS units and transactions. Either way, your old data is only replaced after you click one of
            these buttons — a failed parse changes nothing.
          </p>
        </div>
      )}

      {/* MongoDB CAS History & Older Assets */}
      <div className="card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold" style={{ color: 'var(--text)' }}>Saved CAS History &amp; Older Assets</h2>
            <p className="mt-0.5 text-xs" style={{ color: 'var(--muted)' }}>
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
                          CAS on {fmtDate(snap.statementDate)}
                        </div>
                        <div className="text-xs" style={{ color: 'var(--muted)' }}>
                          Uploaded {new Date(snap.uploadedAt).toLocaleString('en-IN')} · {snap.holdingsCount} funds ·{' '}
                          <span className="uppercase">{snap.mode}</span>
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
                        <span style={{ color: 'var(--muted)' }}>CAS Value</span>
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
                    <th className="px-3 py-2 font-medium">Last CAS Value</th>
                    <th className="px-3 py-2 font-medium">As of</th>
                  </tr>
                </thead>
                <tbody>
                  {archivedAssets.map((a) => (
                    <tr key={a.assetKey} className="border-b last:border-0" style={{ borderColor: 'var(--border)' }}>
                      <td className="px-3 py-2 font-medium" style={{ color: 'var(--text)' }}>{a.name}</td>
                      <td className="px-3 py-2" style={{ color: 'var(--text-2)' }}>{a.folio ?? '—'}</td>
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
