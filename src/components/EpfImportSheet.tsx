import { useRef, useState } from 'react'
import type { EpfPassbookMeta, Holding } from '../lib/types'
import { fmtDate, inr, localDateString, uid } from '../lib/format'
import { mergeEpfPassbookMeta, parseEpfPassbookPdf, type EpfParseResult } from '../lib/epfPassbook'
import { haptics } from '../lib/haptics'

/**
 * EPF passbook PDF import (INDmoney way). Separate flow: confirm updates
 * only the EPF holding's value/invested/snapshot + epfPassbook metadata.
 * No existing calculation logic is changed; pension is shown separately.
 */
export default function EpfImportSheet({
  open,
  holdings,
  onUpdateHoldings,
  onAddHolding,
  onClose,
}: {
  open: boolean
  holdings: Holding[]
  onUpdateHoldings: (h: Holding[]) => void
  onAddHolding: (h: Holding) => void
  onClose: () => void
}) {
  const [step, setStep] = useState<'guide' | 'parsing' | 'preview' | 'done'>('guide')
  const [result, setResult] = useState<EpfParseResult | null>(null)
  const [mergedMeta, setMergedMeta] = useState<EpfPassbookMeta | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  if (!open) return null

  const existing = holdings.find((h) => (h.assetType ?? 'mf') === 'epf' && !h.hidden)
    ?? holdings.find((h) => (h.assetType ?? 'mf') === 'epf')

  const pick = async (file: File | undefined) => {
    if (!file) return
    setStep('parsing')
    const r = await parseEpfPassbookPdf(file)
    setResult(r)
    setStep('preview')
  }

  // Preview/confirm work on the MERGED passbook: uploading a second FY PDF
  // (older or newer) unions transactions and keeps the later FY balance.
  const incomingMeta: EpfPassbookMeta | null = result?.meta
    ? { ...result.meta, warnings: result.warnings, lastUpdated: localDateString() }
    : null
  const previewMeta = incomingMeta
    ? mergeEpfPassbookMeta(existing?.epfPassbook, incomingMeta)
    : null
  const oldTxCount = existing?.epfPassbook?.transactions.length ?? 0
  const newTxCount = previewMeta ? previewMeta.transactions.length - oldTxCount : 0

  const confirm = () => {
    if (!previewMeta) return
    const merged = previewMeta
    const contributions = merged.transactions
      .filter((t) => !/interest/i.test(t.particulars ?? t.wageMonth))
      .reduce((s, t) => s + t.employeeShare + t.employerShare, 0)
    const patch: Partial<Holding> = {
      currentValue: merged.closingBalance,
      snapshotDate: localDateString(),
      epfPassbook: merged,
      ...(contributions > 0
        ? { invested: Math.max(0, merged.closingBalance - merged.interestCredited) }
        : {}),
    }
    if (existing) {
      onUpdateHoldings(holdings.map((h) => (h.id === existing.id ? { ...h, ...patch } : h)))
    } else {
      onAddHolding({
        id: uid('asset'), name: 'EPF Account', assetType: 'epf',
        invested: patch.invested ?? merged.closingBalance,
        currentValue: merged.closingBalance, source: 'manual',
        snapshotDate: localDateString(), transactions: [],
        epfPassbook: merged,
      })
    }
    haptics.success()
    setMergedMeta(merged)
    setStep('done')
  }

  const close = () => { setStep('guide'); setResult(null); setMergedMeta(null); onClose() }
  const meta = previewMeta

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Import EPF passbook">
      <button className="sheet-backdrop absolute inset-0 h-full w-full bg-black/60" aria-label="Close" onClick={close} />
      <div
        className="gt-sheet-panel absolute inset-x-4 bottom-6 mx-auto max-h-[86dvh] max-w-md overflow-y-auto rounded-3xl border p-5 shadow-xl"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
      >
        <h3 className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>EPF passbook import</h3>

        {step === 'guide' && (
          <>
            <p className="mt-1.5 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              Download your passbook PDF, then upload it here. No UAN, password or OTP is asked. Have PDFs for two financial years or two employers (different Member IDs)? Upload them one by one — transactions merge and every account&apos;s balance is added.
            </p>
            <div className="gt-acct-panel">
              <div className="gt-row"><span className="main"><b>EPFO website</b><span>passbook.epfindia.gov.in → login → Member ID → Download PDF</span></span></div>
              <div className="gt-row"><span className="main"><b>UMANG app</b><span>EPFO → View Passbook → UAN + OTP → Download</span></span></div>
              <div className="gt-row"><span className="main"><b>DigiLocker</b><span>Issued documents → EPFO passbook → Download</span></span></div>
            </div>
            <input ref={fileRef} type="file" accept="application/pdf,.pdf" className="hidden"
              onChange={(e) => void pick(e.target.files?.[0])} />
            <div className="gt-sheet-actions">
              <button type="button" className="gt-btn ghost" onClick={close}>Cancel</button>
              <button type="button" className="gt-btn" onClick={() => fileRef.current?.click()}>
                {existing?.epfPassbook ? 'Re-upload passbook PDF' : 'Upload passbook PDF'}
              </button>
            </div>
          </>
        )}

        {step === 'parsing' && <p className="mt-3 text-sm">Parsing passbook… reading shares, pension and transactions.</p>}

        {step === 'preview' && !meta && (
          <>
            <p className="mt-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
              {result?.warnings.join(' ') || 'Could not parse this PDF.'}
            </p>
            <div className="gt-sheet-actions">
              <button type="button" className="gt-btn ghost" onClick={close}>Close</button>
              <button type="button" className="gt-btn" onClick={() => setStep('guide')}>Try another PDF</button>
            </div>
          </>
        )}

        {step === 'preview' && meta && (
          <>
            {[...new Set([...result!.warnings, ...(meta.warnings ?? [])])].map((w) => <p key={w} className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>{w}</p>)}
            {existing?.epfPassbook && (
              <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
                Merging with existing FY {(existing.epfPassbook.importedFys ?? [existing.epfPassbook.fy]).filter(Boolean).join(', ') || 'passbook'} — {oldTxCount} old + {newTxCount} new transactions{(meta.accounts?.length ?? 0) > 1 ? ` · ${meta.accounts!.length} Member ID accounts, balances added together` : `, balance from FY ${meta.fy ?? 'latest'}`}.
              </p>
            )}
            <div className="gt-acct-panel">
              {(meta.accounts ?? []).map((a, i) => (
                <div key={i} className="gt-row">
                  <span className="main"><b>{a.employer ?? 'EPF account'}</b><span>{a.memberIdMasked ? `Member ID ${a.memberIdMasked}` : ''}{a.fy ? ` · FY ${a.fy}` : ''}{meta.uanMasked && i === 0 ? ` · UAN ${meta.uanMasked}` : ''}</span></span>
                  <span className="amt"><b>{inr(a.closingBalance)}</b></span>
                </div>
              ))}
              <div className="gt-row"><span className="main"><b>Total closing balance</b><span>{(meta.accounts?.length ?? 0) > 1 ? `sum of ${meta.accounts!.length} accounts · ` : meta.fy ? `FY ${meta.fy} · ` : ''}{meta.importedFys && meta.importedFys.length > 1 ? `merged FY ${meta.importedFys.join(' + ')} · ` : ''}employee + employer share</span></span><span className="amt"><b>{inr(meta.closingBalance)}</b></span></div>
              <div className="gt-row"><span className="main"><b>Employee share</b></span><span className="amt"><b>{inr(meta.employeeShare)}</b></span></div>
              <div className="gt-row"><span className="main"><b>Employer share</b></span><span className="amt"><b>{inr(meta.employerShare)}</b></span></div>
              <div className="gt-row"><span className="main"><b>Pension (EPS)</b><span>Separate — not added to balance</span></span><span className="amt"><b>{inr(meta.pension)}</b></span></div>
              {meta.interestCredited > 0 && <div className="gt-row"><span className="main"><b>Interest credited</b><span>{meta.interestByFy ? Object.entries(meta.interestByFy).map(([fy, v]) => `FY ${fy} ${inr(v)}`).join(' · ') : ''}</span></span><span className="amt"><b>{inr(meta.interestCredited)}</b></span></div>}
            </div>
            {meta.transactions.length > 0 && (
              <div className="gt-acct-panel">
                <div className="gt-sec-head"><h3>Transactions</h3><span className="gt-sub">{meta.transactions.length} rows</span></div>
                {meta.transactions.slice(-12).map((t, i) => (
                  <div key={i} className="gt-row">
                    <span className="main"><b>{t.wageMonth}</b><span>{t.particulars ?? ''}{t.date ? ` · ${fmtDate(t.date)}` : ''}</span></span>
                    <span className="amt"><b>{inr(t.employeeShare + t.employerShare)}</b><span>EPS {inr(t.pension)}</span></span>
                  </div>
                ))}
              </div>
            )}
            <p className="gt-proj-note">Confirm updates your EPF holding to {inr(meta.closingBalance)} with {meta.transactions.length} merged transactions. Nothing else changes.</p>
            <div className="gt-sheet-actions">
              <button type="button" className="gt-btn ghost" onClick={close}>Cancel</button>
              <button type="button" className="gt-btn" onClick={confirm}>Update EPF holding</button>
            </div>
          </>
        )}

        {step === 'done' && mergedMeta && (
          <>
            <p className="mt-2 text-sm">EPF updated to <b>{inr(mergedMeta.closingBalance)}</b>{(mergedMeta.accounts?.length ?? 0) > 1 ? ` (${mergedMeta.accounts!.length} accounts added)` : ''} · {mergedMeta.transactions.length} transactions{mergedMeta.importedFys?.length ? ` · FY ${mergedMeta.importedFys.join(' + ')}` : ''} · last updated {fmtDate(localDateString())}. Upload another FY or employer passbook anytime — it merges.</p>
            <div className="gt-sheet-actions">
              <button type="button" className="gt-btn" onClick={close}>Done</button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
