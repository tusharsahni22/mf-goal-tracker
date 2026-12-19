import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Bucket, EpfPassbookMeta, EpfPassbookTx, Goal, Holding } from '../lib/types'
import { fmtDate, inr, localDateString, uid } from '../lib/format'
import { mergeEpfPassbookMeta, parseEpfPassbookPdf, selectPrimaryEpfHolding, type EpfParseResult } from '../lib/epfPassbook'
import { linkHoldingToGoal } from '../lib/buckets'
import { haptics } from '../lib/haptics'

/**
 * EPF passbook PDF import (INDmoney way) — UI matches the approved mobile
 * prototype (6 steps: guide → upload → parsing → preview → confirm →
 * success). Separate flow: confirm updates only the EPF holding's
 * value/invested/snapshot + epfPassbook metadata. No existing calculation
 * logic is changed; pension is shown separately, never in the balance.
 * Goal link is selectable on the confirm step and applied through the
 * bucket routing layer (linkHoldingToGoal) — no calculation logic here.
 */

type Step = 'guide' | 'upload' | 'parsing' | 'preview' | 'confirm' | 'success'
const ORDER: Step[] = ['guide', 'upload', 'parsing', 'preview', 'confirm', 'success']
const LABELS: Record<Step, string> = {
  guide: 'Step 1 of 6 · Get your passbook',
  upload: 'Step 2 of 6 · Upload PDF',
  parsing: 'Step 3 of 6 · Reading passbook',
  preview: 'Step 4 of 6 · Check what we found',
  confirm: 'Step 5 of 6 · Confirm update',
  success: 'Step 6 of 6 · Done',
}

const SOURCES = {
  epfo: {
    label: 'EPFO website',
    steps: [
      ['Open passbook.epfindia.gov.in', 'Log in with your UAN + password + captcha on the EPFO site — never share that password here.'],
      ['Pick your Member ID', 'Each employer has its own Member ID. Pick the current one, then the financial year.'],
      ['Download the passbook PDF', 'Tap View / Download passbook and save the PDF on this device.'],
    ],
  },
  umang: {
    label: 'UMANG app',
    steps: [
      ['Open UMANG → EPFO', 'Search “EPFO” in the UMANG app and open View Passbook.'],
      ['Verify with UAN + OTP', 'The OTP goes to your Aadhaar-linked mobile, inside UMANG only.'],
      ['Download / share the PDF', 'Save the passbook PDF, then come back and upload it here.'],
    ],
  },
  digilocker: {
    label: 'DigiLocker',
    steps: [
      ['Open DigiLocker → EPFO', 'Search “EPFO” under Issued Documents / certificates.'],
      ['Fetch your EPF passbook', 'Enter UAN in DigiLocker to pull the passbook document.'],
      ['Download the PDF', 'Save it to this device, then upload it here.'],
    ],
  },
} as const
type SourceKey = keyof typeof SOURCES

const CHECKS = [
  'Reading PDF pages',
  'Finding Member ID & employer',
  'Reading monthly transactions',
  'Checking totals against closing balance',
]

const I = {
  brief: (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden><rect x="3" y="7" width="18" height="13" rx="3" /><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 13h18" /></svg>),
  upload: (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 16V4m0 0 4 4m-4-4L8 8" /><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" /></svg>),
  file: (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" /><path d="M14 3v5h5" /></svg>),
  refresh: (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M20 12a8 8 0 1 1-2.3-5.6M20 3v4h-4" /></svg>),
  close: (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden><path d="M6 6l12 12M18 6L6 18" /></svg>),
  check: (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m5 13 4 4L19 7" /></svg>),
}

/** FY (e.g. '2025-26') a wage month like 'Apr-2025' belongs to. */
function fyOfTx(t: EpfPassbookTx): string | null {
  const m = /^([A-Za-z]{3})[a-z]*[-/ ](\d{4})$/.exec(t.wageMonth.trim())
  if (m) {
    const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
    const mi = months.indexOf(m[1].toLowerCase())
    const y = Number(m[2])
    if (mi >= 0) {
      const start = mi >= 3 ? y : y - 1
      return `${start}-${String(start + 1).slice(2)}`
    }
  }
  if (t.date && /^\d{4}-\d{2}/.test(t.date)) {
    const y = Number(t.date.slice(0, 4)); const mo = Number(t.date.slice(5, 7))
    const start = mo >= 4 ? y : y - 1
    return `${start}-${String(start + 1).slice(2)}`
  }
  return null
}

export default function EpfImportSheet({
  open,
  holdings,
  goals = [],
  buckets = [],
  onUpdateHoldings,
  onAddHolding,
  onUpdateBuckets,
  onClose,
}: {
  open: boolean
  holdings: Holding[]
  goals?: Goal[]
  buckets?: Bucket[]
  onUpdateHoldings: (h: Holding[]) => void
  onAddHolding: (h: Holding, goalId?: string | null) => void
  onUpdateBuckets?: (b: Bucket[]) => void
  onClose: () => void
}) {
  const [step, setStep] = useState<Step>('guide')
  const [source, setSource] = useState<SourceKey>('epfo')
  const [file, setFile] = useState<File | null>(null)
  const [parseIdx, setParseIdx] = useState(0)
  const [fyFilter, setFyFilter] = useState<string | null>(null)
  const [result, setResult] = useState<EpfParseResult | null>(null)
  const [mergedMeta, setMergedMeta] = useState<EpfPassbookMeta | null>(null)
  // Goal-link choice: undefined = untouched (existing link preselected,
  // else No goal — money is never linked silently); null = No goal link.
  const [goalChoice, setGoalChoice] = useState<string | null | undefined>(undefined)
  const [confirmedGoalId, setConfirmedGoalId] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)

  // Every step opens at the top of the sheet's own scroll area.
  useEffect(() => { if (open) bodyRef.current?.scrollTo({ top: 0 }) }, [open, step])

  useEffect(() => {
    if (step !== 'parsing') return
    setParseIdx(0)
    const id = window.setInterval(() => setParseIdx((i) => Math.min(i + 1, CHECKS.length)), 450)
    return () => window.clearInterval(id)
  }, [step])

  if (!open) return null

  // Passbook-carrying holding first — an empty manual EPF entry must not
  // shadow the imported one (that split caused the ₹0 detail screen).
  const existing = selectPrimaryEpfHolding(holdings)

  // Current goal link: which goal the EPF holding's bucket feeds today.
  const linkedBucket = existing
    ? buckets.find((b) => b.members?.some((m) => m.holdingId === existing.id && m.percent > 0) && b.goalId)
    : undefined
  const linkedGoal = linkedBucket?.goalId ? goals.find((g) => g.id === linkedBucket.goalId) : undefined
  const selectedGoalId = goalChoice === undefined ? (linkedGoal?.id ?? null) : goalChoice
  const selectedGoal = selectedGoalId ? goals.find((g) => g.id === selectedGoalId) : undefined
  const isRetirementGoal = (g: Goal) => Boolean(g.isRetirement) || /retire/i.test(g.name)
  const orderedGoals = [...goals].sort((a, b) => Number(isRetirementGoal(b)) - Number(isRetirementGoal(a)))

  const readPassbook = async () => {
    if (!file) return
    setStep('parsing')
    const r = await parseEpfPassbookPdf(file)
    setResult(r)
    setFyFilter(null)
    setStep('preview')
  }

  // Preview/confirm work on the MERGED passbook: uploading a second FY PDF
  // (older or newer) unions transactions; different Member IDs sum.
  const incomingMeta: EpfPassbookMeta | null = result?.meta
    ? { ...result.meta, warnings: result.warnings, lastUpdated: localDateString() }
    : null
  const previewMeta = incomingMeta
    ? mergeEpfPassbookMeta(existing?.epfPassbook, incomingMeta)
    : null
  const meta = previewMeta
  const oldTxCount = existing?.epfPassbook?.transactions.length ?? 0
  const newTxCount = previewMeta ? previewMeta.transactions.length - oldTxCount : 0
  const accounts = meta?.accounts ?? []
  const fys = [...new Set([
    ...(meta?.importedFys ?? []),
    ...(meta?.fy ? [meta.fy] : []),
    ...(meta?.transactions.map(fyOfTx).filter(Boolean) as string[] ?? []),
  ])].sort().reverse()
  const activeFy = fyFilter && fys.includes(fyFilter) ? fyFilter : fys[0] ?? null
  const shownTxns = meta
    ? [...meta.transactions].reverse().filter((t) => !activeFy || fyOfTx(t) === activeFy || fyOfTx(t) === null)
    : []

  const confirm = () => {
    if (!previewMeta) return
    const merged = previewMeta
    const patch: Partial<Holding> = {
      // Closing balance is the current value; invested is closing minus
      // credited interest. Never store invested as the balance.
      currentValue: merged.closingBalance,
      invested: Math.max(0, merged.closingBalance - merged.interestCredited),
      // Imported balance is known: clear flags that exclude it from totals.
      valuePending: false,
      hidden: false,
      snapshotDate: localDateString(),
      epfPassbook: merged,
    }
    if (existing) {
      onUpdateHoldings(holdings.map((h) => (h.id === existing.id ? { ...h, ...patch } : h)))
      // Apply the Goal-link choice through the bucket routing layer.
      onUpdateBuckets?.(linkHoldingToGoal(buckets, existing.id, selectedGoalId, 'EPF'))
    } else {
      // App routes a new holding into the chosen goal's bucket atomically
      // (holdings + buckets + allocations in one update).
      onAddHolding({
        id: uid('asset'), name: 'EPF Account', assetType: 'epf',
        invested: patch.invested ?? merged.closingBalance,
        currentValue: merged.closingBalance, source: 'manual',
        snapshotDate: localDateString(), transactions: [],
        epfPassbook: merged,
      }, selectedGoalId)
    }
    setConfirmedGoalId(selectedGoalId)
    haptics.success()
    setMergedMeta(merged)
    setStep('success')
  }

  const close = () => {
    setStep('guide'); setFile(null); setResult(null); setMergedMeta(null); setFyFilter(null); setGoalChoice(undefined)
    onClose()
  }
  const reupload = () => { setFile(null); setResult(null); setMergedMeta(null); setGoalChoice(undefined); setStep('upload') }
  const idx = ORDER.indexOf(step)
  const src = SOURCES[source]
  const warnings = meta ? [...new Set([...(result?.warnings ?? []), ...(meta.warnings ?? [])])] : []

  // Portal to body: inside the scrolling app body, fixed positioning is
  // trapped by ancestor transforms and the sheet floated mid-page.
  return createPortal(
    <div className="gt-epf-overlay" role="dialog" aria-modal="true" aria-label="Import EPF passbook">
      <button className="gt-epf-backdrop" aria-label="Close" onClick={close} />
      <div className="gt-epf-panel">
        <div className="gt-epf-panel-head">
        <div className="gt-epf-head">
          <span className="ic">{I.brief}</span>
          <span className="main">
            <b>Import EPF passbook</b>
            <span>Upload the PDF you download from EPFO — no UAN, password or OTP needed here.</span>
          </span>
          <button type="button" className="gt-epf-close" aria-label="Close import" onClick={close}>{I.close}</button>
        </div>
        <div className="gt-epf-steps" aria-hidden>
          {ORDER.map((s, i) => <i key={s} className={i <= idx ? 'on' : ''} />)}
        </div>
        <div className="gt-epf-step-label">{LABELS[step]}</div>
        </div>
        <div className="gt-epf-panel-body" ref={bodyRef}>

        <input ref={fileRef} type="file" accept="application/pdf,.pdf" className="hidden"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) { setFile(f); setStep('upload') } e.target.value = '' }} />

        {step === 'guide' && (
          <>
            <div className="gt-chips" role="group" aria-label="Where to get the passbook">
              {(Object.keys(SOURCES) as SourceKey[]).map((k) => (
                <button key={k} type="button" className={source === k ? 'on' : ''} aria-pressed={source === k}
                  onClick={() => { haptics.tap(); setSource(k) }}>{SOURCES[k].label}</button>
              ))}
            </div>
            <div className="gt-epf-card">
              <h3>How to get your passbook · {src.label}</h3>
              {src.steps.map(([t, s], i) => (
                <div key={t} className="gt-epf-guide-row">
                  <span className="gt-epf-num">{i + 1}</span>
                  <span className="main"><b>{t}</b><span>{s}</span></span>
                </div>
              ))}
              <p className="gt-sub" style={{ marginTop: 6 }}>
                Same way INDmoney does it: you download the passbook, the app reads the PDF. To refresh later, just update with a newer passbook. Two financial years or two employers (different Member IDs)? Upload them one by one — transactions merge and every account&apos;s balance is added.
              </p>
            </div>
          </>
        )}

        {step === 'upload' && (
          <>
            <button type="button" className="gt-dropzone" onClick={() => fileRef.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) setFile(f) }}>
              <span className="gt-epf-drop-ic">{I.upload}</span>
              <b style={{ display: 'block', overflowWrap: 'anywhere' }}>{file ? file.name : 'Drop EPF passbook PDF here'}</b>
              <span className="gt-pill gt-pill-gold" style={{ marginTop: 10 }}>Choose file</span>
              <p className="gt-sub" style={{ marginTop: 10 }}>EPFO / UMANG / DigiLocker passbook PDF. Read on this device — nothing is uploaded anywhere.</p>
            </button>
            {file && (
              <div className="gt-epf-file">
                <span className="ic">{I.file}</span>
                <span className="main"><b>{file.name}</b><span>Ready to read</span></span>
                <span className="gt-pill gt-pill-green">PDF</span>
              </div>
            )}
          </>
        )}

        {step === 'parsing' && (
          <div className="gt-epf-parse">
            <div className="orb">{I.refresh}</div>
            <h3>Reading your passbook…</h3>
            <p className="gt-sub" style={{ marginTop: 8 }}>{file?.name ?? 'EPF passbook PDF'}</p>
            <div className="gt-epf-checks">
              {CHECKS.map((c, i) => (
                <div key={c} className={`gt-epf-check${i < parseIdx ? ' done' : i === parseIdx ? ' now' : ''}`}>
                  <span className="dot">{i < parseIdx ? I.check : I.file}</span>{c}
                </div>
              ))}
            </div>
          </div>
        )}

        {step === 'preview' && !meta && (
          <>
            <div className="gt-epf-card">
              <h3>Could not read this PDF</h3>
              <p className="gt-sub" style={{ marginTop: 6 }}>{result?.warnings.join(' ') || 'Could not parse this PDF. Make sure it is the EPFO passbook PDF for one Member ID and financial year.'}</p>
            </div>
          </>
        )}

        {step === 'preview' && meta && (
          <>
            {fys.length > 1 && (
              <div className="gt-chips" role="group" aria-label="Financial year">
                {fys.map((f) => (
                  <button key={f} type="button" className={activeFy === f ? 'on' : ''} aria-pressed={activeFy === f}
                    onClick={() => { haptics.tap(); setFyFilter(f) }}>FY {f}</button>
                ))}
              </div>
            )}
            <div className="gt-epf-balance">
              <span className="gt-hero-label">
                {accounts.length > 1 ? `Total closing balance · sum of ${accounts.length} accounts` : `Closing balance${meta.fy ? ` · FY ${meta.fy}` : ''}`}
              </span>
              <div className="gt-hero-num">{inr(meta.closingBalance)}</div>
              <p className="gt-sub" style={{ marginTop: 6 }}>Employee share + employer share. Pension (EPS) is separate and not counted here.</p>
            </div>
            {warnings.map((w) => <p key={w} className="gt-proj-note">{w}</p>)}
            {existing?.epfPassbook && (
              <p className="gt-proj-note">
                Merging with existing FY {(existing.epfPassbook.importedFys ?? [existing.epfPassbook.fy]).filter(Boolean).join(', ') || 'passbook'} — {oldTxCount} old + {newTxCount} new transactions{accounts.length > 1 ? ` · ${accounts.length} Member ID accounts, balances added together` : `, balance from FY ${meta.fy ?? 'latest'}`}.
              </p>
            )}
            <div className="gt-kpi-pair">
              <div className="gt-kpi"><span>Employee share</span><b>{inr(meta.employeeShare)}</b><small>Your 12% contributions + interest</small></div>
              <div className="gt-kpi"><span>Employer share</span><b>{inr(meta.employerShare)}</b><small>Employer EPF part + interest</small></div>
              <div className="gt-kpi"><span>Pension (EPS)</span><b>{inr(meta.pension)}</b><small>Separate — pays pension later, not in balance above</small></div>
              <div className="gt-kpi"><span>Interest credited</span><b>{inr(meta.interestCredited)}</b><small>{meta.interestByFy && Object.keys(meta.interestByFy).length ? Object.entries(meta.interestByFy).map(([fy, v]) => `FY ${fy} ${inr(v)}`).join(' · ') : 'As credited in the passbook'}</small></div>
            </div>
            <div className="gt-epf-card">
              <h3>{accounts.length > 1 ? 'Accounts found' : 'Account found'}</h3>
              <div className="gt-rows">
                {accounts.length > 0 ? accounts.map((a, i) => (
                  <div key={i} className="gt-row">
                    <span className="main">
                      <b>{a.employer ?? 'EPF account'}</b>
                      <span>{a.memberIdMasked ? `Member ID ${a.memberIdMasked} · shown masked` : 'Member ID not read'}{a.fy ? ` · FY ${a.fy}` : ''}</span>
                    </span>
                    <span className="amt"><b>{inr(a.closingBalance)}</b><span>Closing balance</span></span>
                  </div>
                )) : (
                  <>
                    <div className="gt-row"><span className="main"><b>Member ID</b><span>Shown masked</span></span><span className="amt"><b>{meta.memberIdMasked ?? '—'}</b></span></div>
                    <div className="gt-row"><span className="main"><b>Employer</b><span>Establishment on the passbook</span></span><span className="amt"><b style={{ whiteSpace: 'normal' }}>{meta.employer ?? '—'}</b></span></div>
                  </>
                )}
                {meta.uanMasked && (
                  <div className="gt-row"><span className="main"><b>UAN</b><span>Shown masked</span></span><span className="amt"><b>{meta.uanMasked}</b></span></div>
                )}
              </div>
            </div>
            {shownTxns.length > 0 && (
              <>
                <div className="gt-sec-head"><h3>Transactions{activeFy ? ` · FY ${activeFy}` : ''}</h3><span className="gt-sub">Wage month · credit</span></div>
                <div className="gt-epf-card" style={{ marginTop: 8, paddingTop: 6, paddingBottom: 6 }}>
                  {shownTxns.slice(0, 24).map((t, i) => (
                    <div key={i} className="gt-epf-txn">
                      <div className="gt-epf-txn-top"><b>{t.wageMonth}</b><span className="bal">{inr(t.employeeShare + t.employerShare)}</span></div>
                      <div className="gt-epf-txn-sub">
                        {t.date ? fmtDate(t.date) : t.particulars ?? ''}
                        {' · '}Employee <b>{inr(t.employeeShare)}</b> · Employer <b>{inr(t.employerShare)}</b> · Pension <b>{inr(t.pension)}</b>
                        {accounts.length > 1 && t.memberIdMasked ? ` · ${t.memberIdMasked}` : ''}
                      </div>
                    </div>
                  ))}
                </div>
                {shownTxns.length > 24 && <p className="gt-proj-note">Showing latest 24 of {shownTxns.length} rows{activeFy ? ` in FY ${activeFy}` : ''}. All {meta.transactions.length} merged transactions are saved.</p>}
              </>
            )}
          </>
        )}

        {step === 'confirm' && meta && (
          <>
            <div className="gt-epf-balance">
              <span className="gt-hero-label">EPF holding will update to</span>
              <div className="gt-hero-num">{inr(meta.closingBalance)}</div>
              <p className="gt-sub" style={{ marginTop: 6 }}>
                {accounts.length > 1 ? `${accounts.length} Member ID accounts added together` : `Latest closing balance${meta.fy ? ` · FY ${meta.fy}` : ''}${meta.memberIdMasked ? ` · Member ID ${meta.memberIdMasked}` : ''}`}
                {existing && existing.currentValue !== meta.closingBalance ? ` · replaces current ${inr(existing.currentValue)}` : ''}
              </p>
            </div>
            <div className="gt-sec-head"><h3>Goal link</h3><span className="gt-sub">Where this EPF balance counts</span></div>
            <div role="radiogroup" aria-label="Goal link">
              {orderedGoals.map((g) => {
                const on = selectedGoalId === g.id
                return (
                  <button key={g.id} type="button" role="radio" aria-checked={on}
                    className={`gt-epf-goal${on ? ' on' : ''}`}
                    onClick={() => { haptics.tap(); setGoalChoice(g.id) }}>
                    <span className="radio">{on ? I.check : null}</span>
                    <span className="main">
                      <b>{g.name}{isRetirementGoal(g) && <span className="gt-pill gt-pill-gold" style={{ marginLeft: 8 }}>Recommended</span>}</b>
                      <span>EPF balance counts towards this goal · target {inr(g.targetAmount)} by {fmtDate(g.targetDate)}{linkedGoal?.id === g.id ? ' · currently linked' : ''}</span>
                    </span>
                  </button>
                )
              })}
              <button type="button" role="radio" aria-checked={selectedGoalId === null}
                className={`gt-epf-goal${selectedGoalId === null ? ' on' : ''}`}
                onClick={() => { haptics.tap(); setGoalChoice(null) }}>
                <span className="radio">{selectedGoalId === null ? I.check : null}</span>
                <span className="main">
                  <b>No goal link</b>
                  <span>Just track the EPF balance in Holdings. Link it to a goal anytime in Analysis → Buckets.</span>
                </span>
              </button>
            </div>
            <p className="gt-proj-note">Confirm updates your EPF holding to {inr(meta.closingBalance)} with {meta.transactions.length} merged transactions{selectedGoal ? ` and counts it towards ${selectedGoal.name}` : ' with no goal link'}. Nothing else changes.</p>
          </>
        )}

        {step === 'success' && mergedMeta && (
          <>
            <div className="gt-epf-success">
              <div className="orb">{I.check}</div>
              <h3>EPF holding updated</h3>
              <p className="gt-sub" style={{ marginTop: 8 }}>Passbook imported. Upload another financial year or employer passbook anytime — it merges.</p>
            </div>
            <div className="gt-epf-balance">
              <span className="gt-hero-label">EPF closing balance</span>
              <div className="gt-hero-num">{inr(mergedMeta.closingBalance)}</div>
              <p className="gt-sub" style={{ marginTop: 6 }}>Employee {inr(mergedMeta.employeeShare)} · Employer {inr(mergedMeta.employerShare)} · Pension (EPS) {inr(mergedMeta.pension)} separate</p>
            </div>
            <div className="gt-epf-card">
              <div className="gt-rows">
                <div className="gt-row"><span className="main"><b>Goal link</b><span>EPF counts towards this goal</span></span><span className="amt"><b>{goals.find((g) => g.id === confirmedGoalId)?.name ?? 'No goal link'}</b></span></div>
                <div className="gt-row"><span className="main"><b>Last updated</b><span>Update with a newer passbook to refresh — same as INDmoney</span></span><span className="amt"><b>{fmtDate(localDateString())}</b></span></div>
                {(mergedMeta.accounts ?? []).map((a, i) => (
                  <div key={i} className="gt-row">
                    <span className="main"><b>Member ID {a.memberIdMasked ?? ''}</b><span>{a.employer ?? 'EPF account'}{a.fy ? ` · FY ${a.fy}` : ''}</span></span>
                    <span className="amt"><b>{inr(a.closingBalance)}</b></span>
                  </div>
                ))}
                <div className="gt-row"><span className="main"><b>Transactions</b><span>{mergedMeta.importedFys?.length ? `Merged FY ${mergedMeta.importedFys.join(' + ')}` : 'Merged passbook rows'}</span></span><span className="amt"><b>{mergedMeta.transactions.length} rows</b></span></div>
              </div>
            </div>
          </>
        )}

        </div>
        <div className="gt-epf-panel-foot">
          {step === 'guide' && (<>
            <button type="button" className="gt-btn" onClick={() => { haptics.tap(); setStep('upload') }}>I have the PDF — continue</button>
            <button type="button" className="gt-btn ghost" onClick={close}>Cancel</button>
          </>)}
          {step === 'upload' && (<>
            <button type="button" className="gt-btn" disabled={!file} onClick={() => void readPassbook()}>{I.file} Read passbook</button>
            <button type="button" className="gt-btn ghost" onClick={() => setStep('guide')}>How to get the PDF</button>
          </>)}
          {step === 'preview' && !meta && (<>
            <button type="button" className="gt-btn" onClick={() => setStep('upload')}>Upload a different PDF</button>
            <button type="button" className="gt-btn ghost" onClick={close}>Close</button>
          </>)}
          {step === 'preview' && meta && (<>
            <button type="button" className="gt-btn" onClick={() => { haptics.tap(); setStep('confirm') }}>Looks right — continue</button>
            <button type="button" className="gt-btn ghost" onClick={() => setStep('upload')}>Upload a different PDF</button>
          </>)}
          {step === 'confirm' && meta && (<>
            <button type="button" className="gt-btn" onClick={confirm}>{I.check} Confirm — update EPF holding</button>
            <button type="button" className="gt-btn ghost" onClick={() => setStep('preview')}>Back to preview</button>
          </>)}
          {step === 'success' && mergedMeta && (<>
            <button type="button" className="gt-btn" onClick={close}>View EPF holding</button>
            <button type="button" className="gt-btn ghost" onClick={reupload}>{I.refresh} Update passbook PDF</button>
          </>)}
        </div>
      </div>
    </div>,
    document.body,
  )
}
