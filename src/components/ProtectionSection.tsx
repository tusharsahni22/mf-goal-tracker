import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { InsurancePolicy, PolicyFrequency, PolicyType } from '../lib/types'
import { fmtDate, inr, uid } from '../lib/format'
import { haptics } from '../lib/haptics'
import {
  POLICY_FREQUENCIES,
  POLICY_STATUS_LABEL,
  POLICY_TYPES,
  coverShort,
  daysToRenewal,
  draftToPolicy,
  emptyPolicyDraft,
  policyStatus,
  policyToDraft,
  policyTypeLabel,
  premiumSuffix,
  validatePolicyDraft,
  type PolicyDraft,
  type PolicyStatus,
} from '../lib/protection'
import ConfirmSheet from './ConfirmSheet'

/**
 * Protection (insurance) — two modes:
 *  - manage (Money Saver): policy list, detail, add/edit/remove, upload
 *    placeholder and the "Why protection?" information sheet. This is
 *    where policies are managed (paid surface later; no gating yet).
 *  - readonly (Holdings): cover/premium/renewal/pill only. Every tap
 *    redirects to Money Saver via onManageInMoneySaver — no add, edit,
 *    remove or upload happens in Holdings.
 *
 * Cover is protection, not wealth: nothing here feeds portfolio totals.
 * Policy numbers render on the detail sheet only, never in lists.
 */

const TYPE_ICON: Record<PolicyType, { tone: string; path: ReactNode }> = {
  term: {
    tone: 'green',
    path: <path d="M12 3 5 5.5V11c0 4.5 3 8.4 7 10 4-1.6 7-5.5 7-10V5.5L12 3Zm-3 8 2 2 4-4" />,
  },
  health: {
    tone: 'red',
    path: (
      <path d="M12 20.5S4 15.5 4 9.8A4.6 4.6 0 0 1 12 7a4.6 4.6 0 0 1 8 2.8c0 5.7-8 10.7-8 10.7Zm-4-8h2.5L12 10l1.5 2.5H16" />
    ),
  },
  vehicle: {
    tone: 'blue',
    path: (
      <path d="M4 16 5.5 9.5A2 2 0 0 1 7.5 8h9a2 2 0 0 1 2 1.5L20 16M4 16h16M4 16v3m16-3v3M7.5 19a1.8 1.8 0 1 0 0-.01M16.5 19a1.8 1.8 0 1 0 0-.01" />
    ),
  },
  home: {
    tone: 'amber',
    path: <path d="m4 11 8-7 8 7M6 9.5V20h12V9.5M10 20v-5h4v5" />,
  },
  other: {
    tone: 'violet',
    path: <path d="M12 3v3m0 12v3M3 12h3m12 0h3M5.6 5.6l2.1 2.1m8.6 8.6 2.1 2.1m0-12.8-2.1 2.1M7.7 16.3l-2.1 2.1" />,
  },
}

const STATUS_PILL: Record<PolicyStatus, string> = {
  active: 'gt-pill-green',
  'renewal-due': 'gt-pill-amber',
  expired: 'gt-pill-red',
  'no-renewal-date': 'gt-pill-grey',
}

function TypeIcon({ type }: { type: PolicyType }) {
  const meta = TYPE_ICON[type]
  return (
    <span className={`ic gt-ic-${meta.tone}`} aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
        {meta.path}
      </svg>
    </span>
  )
}

function Chev() {
  return (
    <span className="chev" aria-hidden="true">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
        <path d="m9 5 7 7-7 7" />
      </svg>
    </span>
  )
}

function Sheet({
  label,
  title,
  sub,
  onClose,
  children,
  footer,
}: {
  label: string
  title: string
  sub?: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      <button
        type="button"
        className="sheet-backdrop absolute inset-0 h-full w-full"
        style={{ background: 'rgba(4, 8, 18, 0.55)' }}
        aria-label="Close"
        onClick={() => {
          haptics.tap()
          onClose()
        }}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className="gt-sheet-panel gt-sheet-px22 relative z-10 w-full max-w-[430px] overflow-y-auto px-[22px] pt-3"
        style={{
          background: 'var(--surface)',
          borderTop: '1px solid var(--border)',
          borderRadius: '32px 32px 0 0',
          maxHeight: '88dvh',
          paddingBottom: 'calc(24px + env(safe-area-inset-bottom, 0px))',
          color: 'var(--text)',
        }}
      >
        <div className="mx-auto mb-4 h-[5px] w-11 rounded-full sm:hidden" style={{ background: 'var(--border)' }} aria-hidden />
        <h3 className="text-[19px] font-bold tracking-tight" style={{ color: 'var(--text)' }}>
          {title}
        </h3>
        {sub && <p className="gt-sub mt-1">{sub}</p>}
        {children}
        {footer && <div className="gt-sheet-actions">{footer}</div>}
      </div>
    </div>,
    document.body,
  )
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="gt-row" style={{ cursor: 'default' }}>
      <span className="main">
        <span style={{ marginTop: 0 }}>{label}</span>
      </span>
      <span className="amt">
        <b>{value}</b>
      </span>
    </div>
  )
}

export function ProtectionInfoSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null
  return (
    <Sheet
      label="Why protection"
      title="Why protection?"
      sub="Insurance protects the plan. Investments grow it. Both matter, and they are not the same money."
      onClose={onClose}
      footer={
        <button type="button" className="gt-btn" onClick={onClose}>
          Got it
        </button>
      }
    >
      <div className="gt-rows" style={{ marginTop: 10 }}>
        <div className="gt-row" style={{ cursor: 'default', alignItems: 'flex-start' }}>
          <TypeIcon type="term" />
          <span className="main">
            <b>Term insurance — income protection</b>
            <span>
              Pays your family a large amount if you die during the term. A common rule of thumb is
              cover of about 15× your yearly take-home pay (people use 10–20×). Pure term only —
              plans that mix insurance and investment usually do both jobs poorly.
            </span>
          </span>
        </div>
        <div className="gt-row" style={{ cursor: 'default', alignItems: 'flex-start' }}>
          <TypeIcon type="health" />
          <span className="main">
            <b>Health insurance — hospital bills</b>
            <span>
              Pays hospital costs so one illness does not empty your emergency fund or break a
              goal. Check the room-rent limit, waiting periods and whether parents are covered.
              Employer cover ends when the job ends — your own policy stays.
            </span>
          </span>
        </div>
        <div className="gt-row" style={{ cursor: 'default', alignItems: 'flex-start' }}>
          <span className="ic gt-ic-gold" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Zm0 5h15M8 3v4m8-4v4" />
            </svg>
          </span>
          <span className="main">
            <b>At renewal, check four things</b>
            <span>
              Cover still matches income and family size · nominee is current · premium date will
              not lapse · policy document is where family can find it. A lapsed policy can lose
              waiting-period benefits you already earned.
            </span>
          </span>
        </div>
        <div className="gt-row" style={{ cursor: 'default', alignItems: 'flex-start' }}>
          <span className="ic gt-ic-grey" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 11v5m0-8.5v.01" />
            </svg>
          </span>
          <span className="main">
            <b>Cover is not counted in your total</b>
            <span>
              ₹1 Cr of term cover is not ₹1 Cr of wealth. This app keeps cover out of portfolio
              value, XIRR and goal progress — it shows here and in Money Saver only.
            </span>
          </span>
        </div>
      </div>
      <p className="gt-sub" style={{ marginTop: 12 }}>
        Guidance only, not advice for your exact situation. Cover needs depend on dependents,
        loans and other income in the family.
      </p>
    </Sheet>
  )
}

type View =
  | { kind: 'none' }
  | { kind: 'detail'; policyId: string }
  | { kind: 'type' }
  | { kind: 'upload' }
  | { kind: 'form'; draft: PolicyDraft; editingId: string | null }
  | { kind: 'info' }

export default function ProtectionSection({
  policies,
  onUpdatePolicies,
  totalValue,
  forceAddNonce = 0,
  focusPolicyId = null,
  onFocusConsumed,
  mode = 'manage',
  hideHeader = false,
  previewLimit = null,
  onManageInMoneySaver,
}: {
  policies: InsurancePolicy[]
  onUpdatePolicies?: (next: InsurancePolicy[]) => void
  /** Portfolio total, shown in the not-counted note. */
  totalValue: number
  /** Bumped by deep-links to open Add policy (manage mode only). */
  forceAddNonce?: number
  focusPolicyId?: string | null
  onFocusConsumed?: () => void
  mode?: 'manage' | 'readonly'
  hideHeader?: boolean
  /** Read-only Holdings preview: show at most this many policy rows. */
  previewLimit?: number | null
  /** Read-only mode: every tap lands in Money Saver protection. */
  onManageInMoneySaver?: (policyId?: string, add?: boolean) => void
}) {
  const readonly = mode === 'readonly'
  const manage = (policyId?: string, add = false) => {
    haptics.tap()
    onManageInMoneySaver?.(policyId, add)
  }
  const [view, setView] = useState<View>({ kind: 'none' })
  const [errors, setErrors] = useState<Partial<Record<keyof PolicyDraft, string>>>({})
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null)

  useEffect(() => {
    if (!readonly && forceAddNonce > 0) setView({ kind: 'type' })
  }, [forceAddNonce])

  useEffect(() => {
    if (!readonly && focusPolicyId && policies.some((p) => p.id === focusPolicyId)) {
      setView({ kind: 'detail', policyId: focusPolicyId })
      onFocusConsumed?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusPolicyId])

  const sorted = useMemo(() => {
    const order: Record<PolicyType, number> = { term: 0, health: 1, vehicle: 2, home: 3, other: 4 }
    return [...policies].sort(
      (a, b) => order[a.type] - order[b.type] || (a.renewalDate ?? '9999').localeCompare(b.renewalDate ?? '9999'),
    )
  }, [policies])

  const visiblePolicies = previewLimit != null ? sorted.slice(0, previewLimit) : sorted
  const truncated = visiblePolicies.length < sorted.length
  const detailPolicy = view.kind === 'detail' ? policies.find((p) => p.id === view.policyId) : undefined

  const saveDraft = () => {
    if (view.kind !== 'form') return
    const errs = validatePolicyDraft(view.draft)
    setErrors(errs)
    if (Object.keys(errs).length > 0) return
    const policy = draftToPolicy(view.draft, view.editingId ?? uid())
    if (!policy) return
    haptics.tap()
    if (view.editingId) {
      onUpdatePolicies?.(policies.map((p) => (p.id === view.editingId ? policy : p)))
      setView({ kind: 'detail', policyId: policy.id })
    } else {
      onUpdatePolicies?.([...policies, policy])
      setView({ kind: 'detail', policyId: policy.id })
    }
    setErrors({})
  }

  const removePolicy = (id: string) => {
    onUpdatePolicies?.(policies.filter((p) => p.id !== id))
    setConfirmRemoveId(null)
    setView({ kind: 'none' })
  }

  const field = (
    draft: PolicyDraft,
    key: keyof PolicyDraft,
    label: string,
    props: { placeholder?: string; inputMode?: 'numeric' | 'text' | 'tel'; type?: string; hint?: string } = {},
  ) => (
    <div className="gt-field" key={key}>
      <label htmlFor={`policy-${key}`}>{label}</label>
      <input
        id={`policy-${key}`}
        type={props.type ?? 'text'}
        inputMode={props.inputMode}
        placeholder={props.placeholder}
        value={String(draft[key])}
        aria-invalid={errors[key] ? true : undefined}
        onChange={(e) => {
          setView({ kind: 'form', draft: { ...draft, [key]: e.target.value }, editingId: view.kind === 'form' ? view.editingId : null })
          if (errors[key]) setErrors((prev) => ({ ...prev, [key]: undefined }))
        }}
      />
      {errors[key] ? (
        <p className="gt-sub" role="alert" style={{ marginTop: 6, color: 'var(--red)' }}>
          {errors[key]}
        </p>
      ) : props.hint ? (
        <p className="gt-sub" style={{ marginTop: 6 }}>
          {props.hint}
        </p>
      ) : null}
    </div>
  )

  return (
    <div>
      {!hideHeader && (
        <div className="gt-sec-head">
          <h3>Protection</h3>
          <span style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <button type="button" className="link" onClick={() => setView({ kind: 'info' })}>
              Why protection?
            </button>
            {readonly ? (
              <button type="button" className="link" onClick={() => manage()}>
                Manage in Money Saver
              </button>
            ) : (
              <button
                type="button"
                className="link"
                onClick={() => {
                  haptics.tap()
                  setView({ kind: 'type' })
                }}
              >
                Add policy
              </button>
            )}
          </span>
        </div>
      )}

      {sorted.length === 0 ? (
        <div className="gt-rows">
          <button
            type="button"
            className="gt-row"
            onClick={() => (readonly ? manage(undefined, true) : (haptics.tap(), setView({ kind: 'type' })))}
          >
            <span className="ic gt-ic-green" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 3 5 5.5V11c0 4.5 3 8.4 7 10 4-1.6 7-5.5 7-10V5.5L12 3Zm-3 8 2 2 4-4" />
              </svg>
            </span>
            <span className="main">
              <b>No policies added yet</b>
              <span>
                {readonly
                  ? 'Add term and health cover in Money Saver so renewals are tracked and your cover is checked. Takes a minute.'
                  : 'Add term and health cover so renewals are tracked and Money Saver can check your cover. Takes a minute.'}
              </span>
            </span>
            <span className="amt">
              <span className="gt-pill gt-pill-grey">Not added</span>
            </span>
            <Chev />
          </button>
        </div>
      ) : (
        <div className="gt-rows">
          {visiblePolicies.map((p) => {
            const status = policyStatus(p)
            const days = daysToRenewal(p)
            return (
              <button
                key={p.id}
                type="button"
                className="gt-row"
                onClick={() => (readonly ? manage(p.id) : (haptics.tap(), setView({ kind: 'detail', policyId: p.id })))}
                aria-label={`${policyTypeLabel(p.type)}, ${p.insurer}, cover ${inr(p.cover)}, ${POLICY_STATUS_LABEL[status]}. ${readonly ? 'Manage in Money Saver.' : 'Open policy detail.'}`}
              >
                <TypeIcon type={p.type} />
                <span className="main">
                  <b>{policyTypeLabel(p.type)}</b>
                  <span>
                    {p.insurer}
                    {p.premium != null ? ` · ${inr(p.premium)}${premiumSuffix(p.frequency ?? 'yearly')}` : ''}
                    {p.renewalDate
                      ? status === 'expired'
                        ? ` · expired ${fmtDate(p.renewalDate)}`
                        : ` · renews ${fmtDate(p.renewalDate)}${days != null && days <= 30 ? ` (${days === 0 ? 'today' : `in ${days} day${days === 1 ? '' : 's'}`})` : ''}`
                      : ' · renewal date not added'}
                  </span>
                </span>
                <span className="amt">
                  <b>{coverShort(p.cover)}</b>
                  <span className={`gt-pill ${STATUS_PILL[status]}`} style={{ marginTop: 4 }}>
                    {POLICY_STATUS_LABEL[status]}
                  </span>
                </span>
                <Chev />
              </button>
            )
          })}
          {!truncated && !sorted.some((p) => p.type === 'term') && (
            <button type="button" className="gt-row" onClick={() => (readonly ? manage(undefined, true) : setView({ kind: 'form', draft: emptyPolicyDraft('term'), editingId: null }))}>
              <TypeIcon type="term" />
              <span className="main">
                <b>Term insurance</b>
                <span>{readonly ? 'Not added — add in Money Saver' : 'Not added — protects family income'}</span>
              </span>
              <span className="amt">
                <span className="gt-pill gt-pill-grey">Not added</span>
              </span>
              <Chev />
            </button>
          )}
          {!truncated && !sorted.some((p) => p.type === 'health') && (
            <button type="button" className="gt-row" onClick={() => (readonly ? manage(undefined, true) : setView({ kind: 'form', draft: emptyPolicyDraft('health'), editingId: null }))}>
              <TypeIcon type="health" />
              <span className="main">
                <b>Health insurance</b>
                <span>{readonly ? 'Not added — add in Money Saver' : 'Not added — covers hospital bills'}</span>
              </span>
              <span className="amt">
                <span className="gt-pill gt-pill-grey">Not added</span>
              </span>
              <Chev />
            </button>
          )}
          <button
            type="button"
            className="gt-row"
            onClick={() => (readonly ? manage() : (haptics.tap(), setView({ kind: 'type' })))}
          >
            <span className="ic gt-ic-gold" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 5v14M5 12h14" />
              </svg>
            </span>
            <span className="main">
              <b>{readonly ? 'Manage in Money Saver' : 'Add policy'}</b>
              <span>{readonly ? 'Add, edit or remove policies there' : 'Term, health, vehicle and more'}</span>
            </span>
            <Chev />
          </button>
        </div>
      )}
      <p className="gt-sub" style={{ marginTop: 8 }}>
        Cover is protection, not an asset — it is <b style={{ color: 'var(--text)' }}>not counted</b> in
        your total value above{totalValue > 0 ? <>. Total stays {inr(totalValue)}</> : ''}.
      </p>

      {/* Policy detail */}
      {!readonly && view.kind === 'detail' && detailPolicy && (
        <Sheet
          label={`${policyTypeLabel(detailPolicy.type)} policy detail`}
          title="Policy detail"
          onClose={() => setView({ kind: 'none' })}
          footer={
            <>
              <button type="button" className="gt-btn ghost" onClick={() => setView({ kind: 'none' })}>
                Close
              </button>
              <button
                type="button"
                className="gt-btn"
                onClick={() => {
                  setErrors({})
                  setView({ kind: 'form', draft: policyToDraft(detailPolicy), editingId: detailPolicy.id })
                }}
              >
                Edit policy
              </button>
            </>
          }
        >
          <div style={{ marginTop: 6 }}>
            <span className="gt-hero-label" style={{ display: 'block' }}>
              {policyTypeLabel(detailPolicy.type)} · Cover
            </span>
            <div className="gt-hero-num">{coverShort(detailPolicy.cover)}</div>
            <p className="gt-sub" style={{ marginTop: 4 }}>
              {detailPolicy.insurer}
              {detailPolicy.renewalDate
                ? ` · ${policyStatus(detailPolicy) === 'expired' ? 'expired' : 'renews'} ${fmtDate(detailPolicy.renewalDate)}`
                : ''}
            </p>
            <span className={`gt-pill ${STATUS_PILL[policyStatus(detailPolicy)]}`} style={{ marginTop: 10 }}>
              {POLICY_STATUS_LABEL[policyStatus(detailPolicy)]}
              {(() => {
                const d = daysToRenewal(detailPolicy)
                if (d == null) return ''
                if (d < 0) return ` · ${Math.abs(d)} day${Math.abs(d) === 1 ? '' : 's'} ago`
                if (d <= 30) return d === 0 ? ' · today' : ` · in ${d} day${d === 1 ? '' : 's'}`
                return ''
              })()}
            </span>
          </div>
          <div className="gt-rows" style={{ marginTop: 14 }}>
            <DetailRow label="Insurer" value={detailPolicy.insurer} />
            <DetailRow label="Cover amount" value={inr(detailPolicy.cover)} />
            {detailPolicy.premium != null && (
              <DetailRow
                label="Premium"
                value={`${inr(detailPolicy.premium)}${premiumSuffix(detailPolicy.frequency ?? 'yearly')}`}
              />
            )}
            {detailPolicy.startDate && <DetailRow label="Started" value={fmtDate(detailPolicy.startDate)} />}
            <DetailRow
              label="Next renewal"
              value={detailPolicy.renewalDate ? fmtDate(detailPolicy.renewalDate) : 'Not added'}
            />
            <DetailRow label="Nominee" value={detailPolicy.nominee ?? 'Not added'} />
            {detailPolicy.policyNumber && <DetailRow label="Policy number" value={detailPolicy.policyNumber} />}
            {detailPolicy.documentNote && <DetailRow label="Documents" value={detailPolicy.documentNote} />}
          </div>
          {detailPolicy.policyNumber && (
            <p className="gt-sub" style={{ marginTop: 8 }}>
              Policy number is shown only on this detail screen — never in lists.
            </p>
          )}
          <div className="gt-sec-head" style={{ marginTop: 20 }}>
            <h3>Claim help</h3>
          </div>
          <div className="gt-rows">
            {detailPolicy.claimContact ? (
              <a
                className="gt-row"
                href={`tel:${detailPolicy.claimContact.replace(/[^0-9+]/g, '')}`}
                style={{ textDecoration: 'none', color: 'inherit' }}
              >
                <span className="ic gt-ic-green" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M5 4h4l2 5-2.5 1.5a12 12 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2Z" />
                  </svg>
                </span>
                <span className="main">
                  <b>Claim helpline</b>
                  <span>{detailPolicy.claimContact} · tap to call</span>
                </span>
                <Chev />
              </a>
            ) : (
              <div className="gt-row" style={{ cursor: 'default' }}>
                <span className="ic gt-ic-grey" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M5 4h4l2 5-2.5 1.5a12 12 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2Z" />
                  </svg>
                </span>
                <span className="main">
                  <b>Claim helpline not added</b>
                  <span>Add it in Edit policy so family can find it fast.</span>
                </span>
              </div>
            )}
          </div>
          <button
            type="button"
            className="gt-btn ghost"
            style={{ color: 'var(--red)' }}
            onClick={() => setConfirmRemoveId(detailPolicy.id)}
          >
            Remove policy
          </button>
        </Sheet>
      )}

      {/* Add: type picker */}
      {!readonly && view.kind === 'type' && (
        <Sheet
          label="Add policy"
          title="Add policy"
          sub="Which cover is this? Details stay on this device and your synced copy."
          onClose={() => setView({ kind: 'none' })}
          footer={
            <button type="button" className="gt-btn ghost" onClick={() => setView({ kind: 'none' })}>
              Close
            </button>
          }
        >
          <div className="gt-rows" style={{ marginTop: 10 }}>
            <button
              type="button"
              className="gt-row"
              onClick={() => {
                haptics.tap()
                setView({ kind: 'upload' })
              }}
            >
              <span className="ic gt-ic-gold" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 16V4m0 0 4 4m-4-4L8 8M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" />
                </svg>
              </span>
              <span className="main">
                <b>Upload policy PDF</b>
                <span>Coming soon — add details manually for now</span>
              </span>
              <span className="amt">
                <span className="gt-pill gt-pill-gold">Soon</span>
              </span>
              <Chev />
            </button>
            {POLICY_TYPES.map((t) => (
              <button
                key={t.id}
                type="button"
                className="gt-row"
                onClick={() => {
                  haptics.tap()
                  setErrors({})
                  setView({ kind: 'form', draft: emptyPolicyDraft(t.id), editingId: null })
                }}
              >
                <TypeIcon type={t.id} />
                <span className="main">
                  <b>{t.label}</b>
                  <span>
                    {t.id === 'term'
                      ? 'Protects family income'
                      : t.id === 'health'
                        ? 'Covers hospital bills'
                        : t.id === 'vehicle'
                          ? 'Car or bike cover'
                          : t.id === 'home'
                            ? 'House and contents'
                            : 'Any other policy'}
                  </span>
                </span>
                <Chev />
              </button>
            ))}
          </div>
          <button type="button" className="gt-btn ghost" onClick={() => setView({ kind: 'info' })}>
            Why protection?
          </button>
        </Sheet>
      )}

      {/* Upload policy PDF — placeholder only, no parser yet */}
      {!readonly && view.kind === 'upload' && (
        <Sheet
          label="Upload policy PDF"
          title="Upload policy PDF"
          sub="Policy PDF upload coming soon — for now add details manually. It takes a minute, and renewal tracking works the same."
          onClose={() => setView({ kind: 'type' })}
          footer={
            <>
              <button type="button" className="gt-btn ghost" onClick={() => setView({ kind: 'type' })}>
                Back
              </button>
              <button
                type="button"
                className="gt-btn"
                onClick={() => {
                  haptics.tap()
                  setView({ kind: 'type' })
                }}
              >
                Add manually
              </button>
            </>
          }
        >
          <div className="gt-rows" style={{ marginTop: 10 }}>
            <div className="gt-row" style={{ cursor: 'default', alignItems: 'flex-start' }}>
              <span className="ic gt-ic-gold" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M7 3h7l5 5v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm7 0v5h5" />
                </svg>
              </span>
              <span className="main">
                <b>No file is uploaded yet</b>
                <span>
                  This button is a placeholder while the policy reader is planned. Nothing is read,
                  stored or sent anywhere.
                </span>
              </span>
            </div>
          </div>
        </Sheet>
      )}

      {/* Add / edit form */}
      {!readonly && view.kind === 'form' && (
        <Sheet
          label={view.editingId ? 'Edit policy' : `Add ${policyTypeLabel(view.draft.type).toLowerCase()}`}
          title={view.editingId ? 'Edit policy' : `Add ${policyTypeLabel(view.draft.type).toLowerCase()}`}
          sub="Cover is not counted in your portfolio total."
          onClose={() => setView(view.editingId ? { kind: 'detail', policyId: view.editingId } : { kind: 'none' })}
          footer={
            <>
              <button
                type="button"
                className="gt-btn ghost"
                onClick={() => setView(view.editingId ? { kind: 'detail', policyId: view.editingId } : { kind: 'type' })}
              >
                Back
              </button>
              <button type="button" className="gt-btn" onClick={saveDraft}>
                {view.editingId ? 'Save changes' : 'Save policy'}
              </button>
            </>
          }
        >
          {field(view.draft, 'insurer', 'Insurer', { placeholder: 'e.g. HDFC Life' })}
          {field(view.draft, 'cover', 'Cover amount (₹)', {
            placeholder: 'e.g. 10000000 for ₹1 Cr',
            inputMode: 'numeric',
            hint: 'Sum assured — the amount paid on a claim.',
          })}
          {field(view.draft, 'premium', 'Premium (₹)', { placeholder: 'e.g. 1250', inputMode: 'numeric' })}
          <div className="gt-field">
            <label htmlFor="policy-frequency">Premium frequency</label>
            <select
              id="policy-frequency"
              value={view.draft.frequency}
              onChange={(e) =>
                setView({
                  kind: 'form',
                  draft: { ...view.draft, frequency: e.target.value as PolicyFrequency },
                  editingId: view.editingId,
                })
              }
            >
              {POLICY_FREQUENCIES.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </div>
          {field(view.draft, 'startDate', 'Start date', { type: 'date' })}
          {field(view.draft, 'renewalDate', 'Next renewal date', {
            type: 'date',
            hint: 'Money Saver and Home remind you from 30 days before this date.',
          })}
          {field(view.draft, 'nominee', 'Nominee', { placeholder: 'e.g. Mother' })}
          {field(view.draft, 'policyNumber', 'Policy number', {
            placeholder: 'Shown on detail screen only',
            hint: 'Never shown in lists.',
          })}
          {field(view.draft, 'claimContact', 'Claim helpline', { placeholder: 'e.g. 1800-266-9777', inputMode: 'tel' })}
          {field(view.draft, 'documentNote', 'Documents kept at', {
            placeholder: 'e.g. Gmail label Insurance / home file',
          })}
        </Sheet>
      )}

      <ProtectionInfoSheet open={!readonly && view.kind === 'info'} onClose={() => setView({ kind: 'none' })} />

      <ConfirmSheet
        open={!readonly && confirmRemoveId != null}
        title="Remove this policy?"
        body="The policy will be removed from Money Saver checks and the Holdings protection view. Your actual insurance with the insurer is not affected."
        confirmLabel="Remove policy"
        danger
        onConfirm={() => confirmRemoveId && removePolicy(confirmRemoveId)}
        onCancel={() => setConfirmRemoveId(null)}
      />
    </div>
  )
}
