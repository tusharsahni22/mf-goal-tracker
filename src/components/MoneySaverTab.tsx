import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { fmtDate, fmtTimeLeft, inr, pct, signedInr } from '../lib/format'
import {
  computeMoneySaver,
  insuranceMultiple,
  type FundVerdict,
} from '../lib/moneySaver'
import {
  moneySaverHeroMode,
  moneySaverStatuses,
  type MoneySaverSectionId,
  type MoneySaverStatus,
} from '../lib/moneySaverStatus'
import type { Allocations, Bucket, Goal, Holding, InsurancePolicy, PlannerSettings } from '../lib/types'
import type { EffectivePlanner } from '../lib/plannerSettings'
import {
  coverShort,
  policyTypeLabel,
  premiumSuffix,
  protectionAssessment,
} from '../lib/protection'
import ProtectionSection, { ProtectionInfoSheet } from './ProtectionSection'
import GoalIcon from './GoalIcon'
import { TaxBasisNote } from './SlabSelector'

interface MoneySaverTabProps {
  holdings: Holding[]
  goals: Goal[]
  allocations: Allocations
  buckets: Bucket[]
  nominees?: Record<string, string>
  fdTdsRate?: 10 | 20
  /** User-set monthly expenses; null when never set (never assumed). */
  monthlyExpense: number | null
  onSaveMonthlyExpense: (n: number) => void
  /** Planner inputs from AppState (fault 42): term cover + take-home. */
  planner: EffectivePlanner
  onUpdatePlanner: (patch: Partial<PlannerSettings>) => void
  onOpenHolding: (holdingId: string) => void
  onOpenGoals: () => void
  onOpenAnalysis: () => void
  /** Protection policies — managed here in Safety net, read-only in Holdings. */
  policies?: InsurancePolicy[]
  onUpdatePolicies?: (next: InsurancePolicy[]) => void
  /** Deep-link from Holdings/Home: expand Safety net, optionally open a policy or Add. */
  protectionFocus?: { nonce: number; policyId?: string; add?: boolean } | null
  onProtectionFocusConsumed?: () => void
}

type SaverIconName =
  | 'plan'
  | 'tax'
  | 'nominee'
  | 'health'
  | 'duplicates'
  | 'maturity'
  | 'safety'
  | 'behind'

function SaverIcon({ name }: { name: SaverIconName }) {
  const paths: Record<SaverIconName, ReactNode> = {
    plan: <path d="M19 5 5 19M7.5 9a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5Zm9 11a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5Z" />,
    tax: <path d="M7 3h10v18l-2-1.5L13 21l-2-1.5L9 21l-2-1.5V3Zm3 5h4m-4 4h4m-4 4h2" />,
    nominee: <path d="M16 19a4 4 0 0 0-8 0m4-6a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Zm7 6a4 4 0 0 0-3-3.9M17.5 6.1a3.5 3.5 0 0 1 0 6.8" />,
    health: <path d="M3 12h4l2.5-6 4 11 2.5-5H21" />,
    duplicates: <path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5" />,
    maturity: <path d="M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Zm0 5h15M8 3v4m8-4v4" />,
    safety: <path d="M12 3 5 5.5V11c0 4.5 3 8.4 7 10 4-1.6 7-5.5 7-10V5.5L12 3Zm-3 8 2 2 4-4" />,
    behind: <path d="M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18Zm0-4.5a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9Zm0-3a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Z" />,
  }
  return (
    <svg
      width="19"
      height="19"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  )
}

const STATUS_META: Record<
  MoneySaverStatus,
  { label: string; pill: string; iconTone: string; dot: string }
> = {
  'act-now': { label: 'Act now', pill: 'gt-pill-red', iconTone: 'red', dot: 'var(--red)' },
  'check-soon': { label: 'Check soon', pill: 'gt-pill-amber', iconTone: 'amber', dot: 'var(--amber)' },
  'all-good': { label: 'All good', pill: 'gt-pill-green', iconTone: 'green', dot: 'var(--green)' },
}

function SaverSection({
  id,
  icon,
  title,
  summary,
  status,
  open,
  onToggle,
  alwaysExpandable = false,
  children,
}: {
  id: MoneySaverSectionId
  icon: SaverIconName
  title: string
  summary: string
  status: MoneySaverStatus
  open: boolean
  onToggle: () => void
  /** Safety net hosts policy management — reachable even when All good. */
  alwaysExpandable?: boolean
  children: ReactNode
}) {
  const meta = STATUS_META[status]
  const expandable = alwaysExpandable || status !== 'all-good'
  const summaryContent = (
    <>
      <span className="gt-ms-card-top">
        <span className={`ic gt-ic-${meta.iconTone}`} aria-hidden="true">
          <SaverIcon name={icon} />
        </span>
        <span className={`gt-pill ${meta.pill}`}>
          <span
            aria-hidden="true"
            style={{ width: 7, height: 7, borderRadius: '50%', background: meta.dot, flex: '0 0 auto' }}
          />
          {meta.label}
        </span>
        {expandable && (
        <span className="chev" aria-hidden="true">
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ transform: open ? 'rotate(90deg)' : undefined, transition: 'transform 160ms ease' }}
          >
            <path d="m9 5 7 7-7 7" />
          </svg>
        </span>
        )}
      </span>
      <span className="main">
        <b>{title}</b>
        <span>{summary}</span>
      </span>
    </>
  )

  return (
    <section id={`ms-section-${id}`} className={`gt-ms-card gt-ms-${status}${open ? ' is-open' : ''}`}>
      {expandable ? (
        <button
          type="button"
          className="gt-ms-card-head"
          aria-expanded={open}
          aria-controls={`money-saver-${id}`}
          onClick={onToggle}
        >
          {summaryContent}
        </button>
      ) : (
        <div className="gt-ms-card-head">{summaryContent}</div>
      )}
      {expandable && open && (
        <div id={`money-saver-${id}`} className="gt-ms-card-body">
          {children}
        </div>
      )}
    </section>
  )
}

function PlainIntro({ children }: { children: ReactNode }) {
  return (
    <p className="gt-sub" style={{ margin: '2px 0 10px' }}>
      {children}
    </p>
  )
}

function WhatToDo({ children }: { children: ReactNode }) {
  return (
    <p className="gt-sub" style={{ marginTop: 12 }}>
      <b style={{ color: 'var(--text)' }}>What to do:</b> {children}
    </p>
  )
}

const VERDICT: Record<FundVerdict, { label: string; pill: string }> = {
  keep: { label: 'Keep ✓', pill: 'gt-pill-green' },
  watch: { label: 'Watch', pill: 'gt-pill-amber' },
  'too-early': { label: 'Too early', pill: 'gt-pill-grey' },
  'no-history': { label: 'No history', pill: 'gt-pill-grey' },
}

/**
 * Money saver — 8 read-only checks over existing state (Dec 2026).
 * Additive screen: it reads holdings/goals/tax lots through moneySaver.ts
 * and changes no existing calculation. The only values it stores are its
 * own term-cover input (localStorage) and, on explicit save, the shared
 * monthly-expense planner input.
 */

/**
 * Hero status chips — filled tint pills with count badge (owner picked
 * variant C, 24 Dec 2026). Tap opens + scrolls to first check of status.
 */
function HeroChips({
  counts,
  onPick,
}: {
  counts: Record<MoneySaverStatus, number>
  onPick: (status: MoneySaverStatus) => void
}) {
  const items: { status: MoneySaverStatus; label: string; tone: string }[] = [
    { status: 'act-now', label: 'Act now', tone: 'red' },
    { status: 'check-soon', label: 'Check soon', tone: 'amber' },
    { status: 'all-good', label: 'All good', tone: 'green' },
  ]
  const total = Math.max(1, items.reduce((sum, i) => sum + counts[i.status], 0))

  return (
    <div className="gt-ms-chips gt-ms-chips-filled" aria-label="Check summary">
      {items.map((i) => (
        <button
          key={i.status}
          type="button"
          className={`gt-ms-fchip gt-ms-fchip-${i.tone}`}
          aria-label={`${counts[i.status]} checks: ${i.label}. Show first.`}
          onClick={() => onPick(i.status)}
        >
          {i.label}
          <span className="gt-ms-fchip-count">{counts[i.status]}</span>
        </button>
      ))}
      <span className="gt-sr-only">{total} checks total</span>
    </div>
  )
}

export default function MoneySaverTab({
  holdings,
  goals,
  allocations,
  buckets,
  nominees,
  fdTdsRate,
  monthlyExpense,
  onSaveMonthlyExpense,
  planner,
  onUpdatePlanner,
  onOpenHolding,
  onOpenGoals,
  onOpenAnalysis,
  policies = [],
  onUpdatePolicies,
  protectionFocus,
  onProtectionFocusConsumed,
}: MoneySaverTabProps) {
  const cover = planner.termCover
  const [coverDraft, setCoverDraft] = useState('')
  const [protectionInfoOpen, setProtectionInfoOpen] = useState(false)
  const [expenseDraft, setExpenseDraft] = useState('')
  const [openSection, setOpenSection] = useState<MoneySaverSectionId | null>(null)
  const [policyAddNonce, setPolicyAddNonce] = useState(0)
  const [policyFocusId, setPolicyFocusId] = useState<string | null>(null)
  const safetyRef = useRef<HTMLDivElement | null>(null)
  // Deep-link landing (Holdings read-only tap / Home renewal line):
  // expand Safety net, scroll it into view, open detail/Add there.
  useEffect(() => {
    if (!protectionFocus) return
    setOpenSection('safety')
    if (protectionFocus.add) setPolicyAddNonce((n) => n + 1)
    if (protectionFocus.policyId) setPolicyFocusId(protectionFocus.policyId)
    const t = window.setTimeout(() => {
      safetyRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 80)
    onProtectionFocusConsumed?.()
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [protectionFocus?.nonce])
  // Same take-home semantics as every screen (fault 48): the labelled
  // assumed value until the user sets their own in Expenses.
  const takeHome = planner.takeHome

  const r = useMemo(
    () =>
      computeMoneySaver({
        holdings,
        goals,
        allocations,
        buckets,
        nominees,
        monthlyExpense,
        fdTdsRate,
        inflationPct: planner.inflationPct,
      }),
    [holdings, goals, allocations, buckets, nominees, monthlyExpense, fdTdsRate, planner.inflationPct],
  )

  const multiple = insuranceMultiple(cover, takeHome)
  const best = r.tax.harvest.bestCandidate
  const protection = protectionAssessment({
    policies,
    legacyTermCover: cover,
    monthlyTakeHome: takeHome,
    aimMultiple: planner.termCoverAimMultiple,
  })
  const statuses = moneySaverStatuses(r, cover, multiple, protection.status)
  const actNowCount = Object.values(statuses).filter((status) => status === 'act-now').length
  const checkSoonCount = Object.values(statuses).filter((status) => status === 'check-soon').length
  const allGoodCount = Object.values(statuses).filter((status) => status === 'all-good').length
  const toggleSection = (id: MoneySaverSectionId) =>
    setOpenSection((current) => (current === id ? null : id))
  const pickStatus = (status: MoneySaverStatus) => {
    const first = (Object.entries(statuses) as [MoneySaverSectionId, MoneySaverStatus][]).find(
      ([, st]) => st === status,
    )?.[0]
    if (!first) return
    setOpenSection(first)
    window.setTimeout(() => {
      document.getElementById(`ms-section-${first}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 80)
  }

  const taxOpportunity =
    (r.tax.harvest.hasWorthwhileHarvest ? r.tax.harvest.planTaxSaved : 0) +
    r.tax.estLossBookingSaving
  const watchCount = r.fundHealth.filter((row) => row.verdict === 'watch').length
  const healthCheckCount = r.fundHealth.filter((row) => row.verdict !== 'keep').length
  const duplicateFolioCount = r.overlap.reduce((sum, group) => sum + group.count, 0)
  const nearestMaturity = r.maturity.rows[0]
  const rescueMonthlyFix = r.rescue.reduce(
    (sum, row) => sum + (row.currentSip > 0 ? row.extraSip : row.sipNeededTotal),
    0,
  )

  const summaries: Record<MoneySaverSectionId, string> = {
    plan:
      r.regularLeak.rows.length === 0
        ? 'All mutual funds are already Direct · ₹0 extra yearly charges found'
        : `You may lose about ${inr(r.regularLeak.totalEstLeakPerYear)}/year in extra charges`,
    tax:
      taxOpportunity > 0
        ? `One-off saving about ${inr(taxOpportunity)} this year · ${inr(r.tax.exemptionRemaining)} tax-free long-term gains left`
        : r.tax.exemptionRemaining > 0 && r.tax.unrealisedLtcg > 0
          ? `${inr(r.tax.exemptionRemaining)} tax-free long-term gains left until ${fmtDate(r.tax.fyEndDate)}`
          : r.tax.totalEstFdTds > 0
            ? `Estimated FD tax deducted by banks: ${inr(r.tax.totalEstFdTds)}/year`
            : `No tax-saving action found · next advance-tax date ${fmtDate(r.tax.nextAdvanceTaxDate)}`,
    nominee:
      r.nominee.missing.length === 0
        ? 'Every holding has a nominee recorded'
        : `${r.nominee.missing.length} holding${r.nominee.missing.length === 1 ? '' : 's'} ha${r.nominee.missing.length === 1 ? 's' : 've'} no nominee`,
    'fund-health':
      r.fundHealth.length === 0
        ? 'No mutual funds to check yet'
        : watchCount > 0
          ? `${watchCount} fund${watchCount === 1 ? '' : 's'} need${watchCount === 1 ? 's' : ''} watching`
          : healthCheckCount > 0
            ? `${healthCheckCount} fund${healthCheckCount === 1 ? '' : 's'} need${healthCheckCount === 1 ? 's' : ''} more history or time`
            : 'Every checked fund is beating inflation',
    duplicates:
      r.overlap.length === 0
        ? 'No duplicate folios found'
        : `${r.overlap.length} scheme${r.overlap.length === 1 ? '' : 's'} held in ${duplicateFolioCount} folios`,
    maturity: nearestMaturity
      ? nearestMaturity.daysLeft < 0
        ? `${nearestMaturity.name} matured on ${fmtDate(nearestMaturity.maturityDate)}`
        : nearestMaturity.daysLeft === 0
          ? `${nearestMaturity.name} matures today`
          : `${nearestMaturity.name} matures in ${nearestMaturity.daysLeft} days`
      : r.maturity.missingDateCount > 0
        ? `${r.maturity.missingDateCount} entr${r.maturity.missingDateCount === 1 ? 'y needs' : 'ies need'} a maturity date`
        : 'No maturity dates recorded',
    safety:
      protection.state === 'renewal-due' && protection.urgent[0]
        ? protection.urgent[0].status === 'expired'
          ? `${policyTypeLabel(protection.urgent[0].policy.type)} expired ${Math.abs(protection.urgent[0].days)} days ago — renew now`
          : `${policyTypeLabel(protection.urgent[0].policy.type)} ${coverShort(protection.urgent[0].policy.cover)} renews in ${protection.urgent[0].days} days`
        : protection.state === 'no-policy'
          ? !protection.hasTerm && !protection.hasHealth
            ? 'No term or health cover found — add policies below'
            : !protection.hasTerm
              ? 'No term cover found — add it below'
              : 'No health cover found — add it below'
          : protection.state === 'cover-low'
            ? `Term cover ${coverShort(protection.termCover)} is below the ${protection.aimMultiple}× aim ${protection.termAim != null ? coverShort(protection.termAim) : ''} — gap ${coverShort(protection.termGap)}`
            : r.emergency.monthsCover != null
              ? `Emergency money covers ${r.emergency.monthsCover.toFixed(1)} months · term + health cover in place`
              : 'Term + health cover in place · add monthly expenses to see emergency cover',
    'behind-goals':
      r.rescue.length === 0
        ? 'Every goal is funded or on track'
        : `${r.rescue.length} goal${r.rescue.length === 1 ? '' : 's'} behind · add about ${inr(rescueMonthlyFix)}/month`,
  }

  const saveCover = () => {
    const v = Number(coverDraft.replace(/[^0-9.]/g, ''))
    if (!Number.isFinite(v) || v <= 0) return
    onUpdatePlanner({ termCover: Math.round(v) })
    setCoverDraft('')
  }

  const saveExpense = () => {
    const v = Number(expenseDraft.replace(/[^0-9.]/g, ''))
    if (!Number.isFinite(v) || v <= 0) return
    onSaveMonthlyExpense(v)
    setExpenseDraft('')
  }

  return (
    <div style={{ paddingBottom: 96 }}>
      <div className="gt-banner gold gt-ms-hero" style={{ marginTop: 0 }}>
        <div className="gt-ms-hero-main">
        <div className="gt-hero-label">Money you can save</div>
        {(() => {
          const mode = moneySaverHeroMode(r.heroRecurringPerYear, r.heroOneOffSaving)
          const actLine = actNowCount > 0
            ? `${actNowCount} check${actNowCount === 1 ? '' : 's'} need${actNowCount === 1 ? 's' : ''} action now.`
            : 'Nothing needs action right now.'
          if (mode === 'one-off') {
            return (
              <>
                <div className="gt-hero-num">{inr(r.heroOneOffSaving)} <span className="gt-hero-num-suffix">this year</span></div>
                <p>One-off saving from tax-free gains and losses · {inr(0)}/yr recurring. {actLine}</p>
              </>
            )
          }
          if (mode === 'none') {
            return (
              <>
                <div className="gt-hero-num">No savings found</div>
                <p>No cheaper-plan or tax saving right now — good shape. {actLine}</p>
              </>
            )
          }
          return (
            <>
              <div className="gt-hero-num">{inr(r.heroRecurringPerYear)}/yr</div>
              <p>
                Every year from switching to cheaper plans (estimated).
                {mode === 'recurring-and-one-off' ? ` Plus ${inr(r.heroOneOffSaving)} one-off this year.` : ''} {actLine}
              </p>
            </>
          )
        })()}
        </div>
        <HeroChips
          counts={{ 'act-now': actNowCount, 'check-soon': checkSoonCount, 'all-good': allGoodCount }}
          onPick={pickStatus}
        />
      </div>
      <div className="gt-ms-grid">

      {/* 1. Cheaper plan switch */}
      <SaverSection
        id="plan"
        icon="plan"
        title="Cheaper plan switch"
        summary={summaries.plan}
        status={statuses.plan}
        open={openSection === 'plan'}
        onToggle={() => toggleSection('plan')}
      >
        <PlainIntro>
          Direct plans charge less than Regular plans for the same fund. The difference is taken
          from your returns every year.
        </PlainIntro>
      {r.regularLeak.rows.length === 0 ? (
        <div className="gt-banner green">
          <b>₹0 leak — you are on Direct ✓</b>
          <p>
            No Regular plan found in your mutual funds ({r.regularLeak.directCount} Direct holding
            {r.regularLeak.directCount === 1 ? '' : 's'} checked).
          </p>
        </div>
      ) : (
        <>
          <div className="gt-rows">
            {r.regularLeak.rows.map((row) => (
              <button
                key={row.holdingId}
                type="button"
                className="gt-row"
                onClick={() => onOpenHolding(row.holdingId)}
              >
                <span className="main">
                  <b>{row.name}</b>
                  <span>
                    {row.explicitRegular
                      ? 'Regular plan'
                      : "No 'Direct' in scheme name — verify plan type"}
                    {row.context ? ` · ${row.context}` : ''} · Current value {inr(row.currentValue)}
                  </span>
                </span>
                <span className="amt">
                  <b>Save ≈ {inr(row.estLeakPerYear)}/yr</b>
                  <span>est. leak</span>
                </span>
              </button>
            ))}
            <div className="gt-row">
              <span className="main">
                <b>All funds total</b>
                <span>Estimated yearly leak</span>
              </span>
              <span className="amt">
                <b>≈ {inr(r.regularLeak.totalEstLeakPerYear)}/yr</b>
              </span>
            </div>
          </div>
          <p className="gt-sub" style={{ marginTop: 8 }}>
            Estimate assumes a {r.regularLeak.gapAssumptionPct}%/yr Regular–Direct expense gap —
            expense ratios are not stored in the app, so check the actual gap before switching.
            Switch checklist: exit load first, then tax (short vs long term), switch within the
            same AMC where possible, and move the SIP to the Direct plan.
          </p>
          <WhatToDo>
            check exit load and tax first, then switch each Regular plan to Direct and move its SIP.
          </WhatToDo>
        </>
      )}
      </SaverSection>

      {/* 2. Tax saving */}
      <SaverSection
        id="tax"
        icon="tax"
        title="Tax saving"
        summary={summaries.tax}
        status={statuses.tax}
        open={openSection === 'tax'}
        onToggle={() => toggleSection('tax')}
      >
        <PlainIntro>
          You can book up to {inr(r.tax.exemptionLimit)} of equity long-term gains tax-free each
          financial year — this is called LTCG harvesting: sell long-term units to book the gain
          inside the free limit, then rebuy, so that gain never gets taxed later. Unused limit
          does not carry forward after {fmtDate(r.tax.fyEndDate)}.
        </PlainIntro>
        <TaxBasisNote />
      <div className="gt-rows">
        <div className="gt-row">
          <span className="main">
            <b>Tax-free long-term gains left</b>
            <span>
              {r.tax.fyLabel} · harvest by {fmtDate(r.tax.fyEndDate)} ({r.tax.daysToFyEnd} days
              left)
            </span>
          </span>
          <span className="amt">
            <b>{inr(r.tax.exemptionRemaining)} left</b>
            <span>of {inr(r.tax.exemptionLimit)}</span>
          </span>
        </div>
        <div className="gt-row">
          <span className="main">
            <b>Gains not sold yet</b>
            <span>
              Long-term gains {signedInr(r.tax.unrealisedLtcg)} · Short-term gains{' '}
              {signedInr(r.tax.unrealisedStcg)}
              {r.tax.noHistoryCount > 0
                ? ` · ${r.tax.noHistoryCount} holding${r.tax.noHistoryCount === 1 ? '' : 's'} without transaction history excluded`
                : ''}
            </span>
          </span>
          <span className="amt">
            <b>{signedInr(r.tax.unrealisedLtcg + r.tax.unrealisedStcg)}</b>
            <span>total gain</span>
          </span>
        </div>
        {best && r.tax.harvest.hasWorthwhileHarvest ? (
          <button type="button" className="gt-row" onClick={onOpenAnalysis}>
            <span className="main">
              <b>Book tax-free gains: {inr(r.tax.harvest.planGain)}</b>
              <span>
                Redeem ≈ {inr(r.tax.harvest.planAmount)} of long-term units
                {r.tax.harvest.candidates.length > 1
                  ? ` across ${r.tax.harvest.candidates.length} funds (starts with ${best.name})`
                  : ` of ${best.name}`}{' '}
                before {fmtDate(r.tax.fyEndDate)} — see Tax lots in Analysis
              </span>
            </span>
            <span className="amt">
              <b>Save ≈ {inr(r.tax.harvest.planTaxSaved)}</b>
              <span>future tax</span>
            </span>
          </button>
        ) : (
          <div className="gt-row">
            <span className="main">
              <b>Book tax-free gain</b>
              <span>
                {r.tax.exemptionRemaining <= 0
                  ? 'Exemption already used this year'
                  : 'No worthwhile long-term gain to book tax-free right now'}
              </span>
            </span>
            <span className="amt">
              <b>—</b>
            </span>
          </div>
        )}
        <div className="gt-row">
          <span className="main">
            <b>Losses you can book</b>
            <span>
              {r.tax.losses.length === 0
                ? 'No losses sitting in your fund purchases'
                : `Sell loss-making purchases to reduce tax on gains before ${fmtDate(r.tax.fyEndDate)} · short-term loss ${signedInr(r.tax.totalStLoss)} · long-term loss ${signedInr(r.tax.totalLtLoss)}`}
            </span>
          </span>
          <span className="amt">
            <b>{r.tax.estLossBookingSaving > 0 ? `Save ≈ ${inr(r.tax.estLossBookingSaving)}` : '—'}</b>
            <span>{r.tax.estLossBookingSaving > 0 ? 'est., if offset' : 'nothing to offset'}</span>
          </span>
        </div>
        {r.tax.losses.slice(0, 5).map((loss) => (
          <button
            key={loss.holdingId}
            type="button"
            className="gt-row"
            onClick={() => onOpenHolding(loss.holdingId)}
          >
            <span className="main">
              <b>{loss.name}</b>
              <span>
                {loss.context ? `${loss.context} · ` : ''}
                {loss.stLoss < 0 ? `Short-term loss ${signedInr(loss.stLoss)}` : ''}
                {loss.stLoss < 0 && loss.ltLoss < 0 ? ' · ' : ''}
                {loss.ltLoss < 0 ? `Long-term loss ${signedInr(loss.ltLoss)}` : ''}
              </span>
            </span>
            <span className="amt">
              <b>{signedInr(loss.stLoss + loss.ltLoss)}</b>
              <span>loss not booked yet</span>
            </span>
          </button>
        ))}
        <div className="gt-row">
          <span className="main">
            <b>Tax banks may deduct from FD interest</b>
            <span>
              {r.tax.fdTds.length === 0
                ? 'No FD entries'
                : `Banks deduct ${r.tax.fdTdsRate}% only when yearly FD interest is above ₹40,000 · check Form 15G if your total income is below the taxable limit`}
            </span>
          </span>
          <span className="amt">
            <b>{r.tax.fdTds.length > 0 ? `≈ ${inr(r.tax.totalEstFdTds)}/yr` : '—'}</b>
            <span>estimated tax deducted</span>
          </span>
        </div>
        {r.tax.fdTds.map((fd) => (
          <button
            key={fd.holdingId}
            type="button"
            className="gt-row"
            onClick={() => onOpenHolding(fd.holdingId)}
          >
            <span className="main">
              <b>{fd.name}</b>
              <span>
                Principal {inr(fd.principal)}
                {fd.ratePct != null
                  ? ` · ${fd.ratePct}% · est. yearly interest ${inr(fd.estYearlyInterest ?? 0)}${fd.belowTdsThreshold ? ' · below ₹40,000 threshold — no tax deducted' : ''}`
                  : ' · rate not added — tax deduction cannot be estimated'}
              </span>
            </span>
            <span className="amt">
              <b>{fd.estTds != null ? `≈ ${inr(fd.estTds)}` : '—'}</b>
              <span>estimated tax deducted/yr</span>
            </span>
          </button>
        ))}
        <div className="gt-row">
          <span className="main">
            <b>Advance tax date</b>
            <span>Next date to pay tax in instalments (15 Jun / 15 Sep / 15 Dec / 15 Mar)</span>
          </span>
          <span className="amt">
            <b>{fmtDate(r.tax.nextAdvanceTaxDate)}</b>
          </span>
        </div>
      </div>
      <p className="gt-sub" style={{ marginTop: 8 }}>
        Estimates only, not tax advice. The FD estimate assumes yearly interest is about
        principal × rate, and applies the ₹40,000/year interest threshold per FD. Banks apply
        the threshold per bank, so the actual amount depends on total interest at each bank
        and PAN status.
      </p>
        <WhatToDo>
          {best && r.tax.harvest.hasWorthwhileHarvest
            ? `open Tax lots and book the suggested gain before ${fmtDate(r.tax.fyEndDate)} if it still suits you.`
            : r.tax.losses.length > 0
              ? `review the loss-making purchases before ${fmtDate(r.tax.fyEndDate)} and book losses only where you have gains to offset.`
              : 'check the dates above and act before the financial year ends.'}
        </WhatToDo>
        {best && r.tax.harvest.hasWorthwhileHarvest && (
          <button type="button" className="gt-btn" onClick={onOpenAnalysis}>
            Open Tax lots
          </button>
        )}
      </SaverSection>

      {/* 3. Nominee check */}
      <SaverSection
        id="nominee"
        icon="nominee"
        title="Nominee check"
        summary={summaries.nominee}
        status={statuses.nominee}
        open={openSection === 'nominee'}
        onToggle={() => toggleSection('nominee')}
      >
        <PlainIntro>
          A nominee is the family member who can claim a holding if something happens to you.
          Missing nominees can mean months of paperwork for them.
        </PlainIntro>
      {r.nominee.missing.length > 0 ? (
        <div className="gt-banner amber">
          <b>
            {r.nominee.missing.length} holding{r.nominee.missing.length === 1 ? '' : 's'} missing
            nominee
          </b>
          <p>Click a holding to open it and add the nominee name.</p>
        </div>
      ) : (
        <div className="gt-banner green">
          <b>All holdings have a nominee recorded ✓</b>
          <p>Nothing outstanding for family to chase.</p>
        </div>
      )}
      <div className="gt-rows">
        <div className="gt-row">
          <span className="main">
            <b>Mutual fund folios</b>
            <span>
              {r.nominee.mfFolioTotal} folio{r.nominee.mfFolioTotal === 1 ? '' : 's'}
            </span>
          </span>
          <span className="amt">
            <b>
              {r.nominee.mfFolioDone} done
              {r.nominee.mfFolioTotal - r.nominee.mfFolioDone > 0
                ? ` · ${r.nominee.mfFolioTotal - r.nominee.mfFolioDone} missing`
                : ''}
            </b>
          </span>
        </div>
        <div className="gt-row">
          <span className="main">
            <b>Other holdings</b>
            <span>
              {r.nominee.otherTotal} entr{r.nominee.otherTotal === 1 ? 'y' : 'ies'} (FD, RD, PPF,
              EPF, gold, stocks…)
            </span>
          </span>
          <span className="amt">
            <b>
              {r.nominee.otherDone} done
              {r.nominee.otherTotal - r.nominee.otherDone > 0
                ? ` · ${r.nominee.otherTotal - r.nominee.otherDone} missing`
                : ''}
            </b>
          </span>
        </div>
        {r.nominee.missing.map((row) => (
          <button
            key={row.holdingId}
            type="button"
            className="gt-row"
            onClick={() => onOpenHolding(row.holdingId)}
          >
            <span className="main">
              <b>{row.name}</b>
              <span>
                {row.typeLabel}
                {row.context ? ` · ${row.context}` : ''} · Nominee not added
              </span>
            </span>
            <span className="amt">
              <b>{inr(row.currentValue)}</b>
              <span>current value</span>
            </span>
          </button>
        ))}
      </div>
      <p className="gt-sub" style={{ marginTop: 8 }}>
        KYC status is not stored in the app — verify KYC on MFCentral or your AMC portal. Standard
        CAS PDFs do not include nominee names, so a folio can show missing here even if the AMC has
        one recorded.
      </p>
        <WhatToDo>click each missing holding and add the nominee name.</WhatToDo>
      </SaverSection>

      {/* 4. Fund health */}
      <SaverSection
        id="fund-health"
        icon="health"
        title="Fund health"
        summary={summaries['fund-health']}
        status={statuses['fund-health']}
        open={openSection === 'fund-health'}
        onToggle={() => toggleSection('fund-health')}
      >
        <PlainIntro>
          “Watch” means the fund has grown slower than inflation for a year or more. It is a prompt
          to review, not an automatic sell signal.
        </PlainIntro>
      {r.fundHealth.length === 0 ? (
        <p className="gt-sub">No mutual funds with a known current value yet.</p>
      ) : (
        <div className="gt-rows">
          {r.fundHealth.map((row) => (
            <button
              key={row.holdingId}
              type="button"
              className="gt-row"
              onClick={() => onOpenHolding(row.holdingId)}
            >
              <span className="main">
                <b>{row.name}</b>
                <span>
                  {row.context ? `${row.context} · ` : ''}
                  {row.nominalXirr != null
                    ? `XIRR ${pct(row.nominalXirr * 100, 1)} p.a.${row.realXirr != null ? ` (real ${pct(row.realXirr * 100, 1)} after inflation)` : ''} · this holding`
                    : 'XIRR not available'}
                  {row.yearsHeld != null ? ` · held ${row.yearsHeld.toFixed(1)} yrs` : ''}
                  {row.verdict === 'watch' && row.switchCost != null
                    ? ` · switch cost ≈ ${inr(row.switchCost)} (exit load ${inr(row.exitLoad ?? 0)} + tax ${inr(row.switchTax ?? 0)}, before LTCG exemption)`
                    : ''}
                </span>
              </span>
              <span className="amt">
                <span className={`gt-pill ${VERDICT[row.verdict].pill}`}>
                  {VERDICT[row.verdict].label}
                </span>
                <span>Current value {inr(row.currentValue)}</span>
              </span>
            </button>
          ))}
        </div>
      )}
      <p className="gt-sub" style={{ marginTop: 8 }}>
        Basis: nominal XIRR first, real after inflation (CPI, {planner.inflationPct}% p.a. assumed ahead) in parentheses — same figures as Holdings. Watch = behind
        inflation after a year or more. The app stores no benchmark or category returns, so this
        cannot judge a fund against its peers — switch only if a better fund's edge beats the
        switch cost shown.
      </p>
        <WhatToDo>
          review each Watch fund; switch only if a better fund is likely to beat the exit load and
          tax shown.
        </WhatToDo>
      </SaverSection>

      {/* 5. Duplicate funds */}
      <SaverSection
        id="duplicates"
        icon="duplicates"
        title="Duplicate funds"
        summary={summaries.duplicates}
        status={statuses.duplicates}
        open={openSection === 'duplicates'}
        onToggle={() => toggleSection('duplicates')}
      >
        <PlainIntro>
          Holding the same scheme in several folios does not add diversification. It only makes the
          portfolio harder to manage.
        </PlainIntro>
      {r.overlap.length === 0 ? (
        <div className="gt-banner green">
          <b>No duplicate folios found ✓</b>
          <p>Each scheme is held in a single folio.</p>
        </div>
      ) : (
        <div className="gt-rows">
          {r.overlap.map((group) => (
            <div key={group.schemeName}>
              <div className="gt-row">
                <span className="main">
                  <b>
                    {group.schemeName} × {group.count} folios
                  </b>
                  <span>Same scheme, {group.count} folios — consolidate into one folio, keep goal links</span>
                </span>
                <span className="amt">
                  <b>{inr(group.totalCurrent)}</b>
                  <span>current value</span>
                </span>
              </div>
              {group.rows.map((row) => (
                <button
                  key={row.holdingId}
                  type="button"
                  className="gt-row gt-ms-folio-row"
                  onClick={() => onOpenHolding(row.holdingId)}
                >
                  <span className="main">
                    <b>{row.context ?? 'No goal linked'}</b>
                    <span>Invested {inr(row.invested)}</span>
                  </span>
                  <span className="amt">
                    <b>{inr(row.currentValue)}</b>
                    <span>current value</span>
                  </span>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
      <p className="gt-sub" style={{ marginTop: 8 }}>
        This detects the same scheme in multiple folios. True portfolio overlap % between different
        funds needs fund portfolio data, which the app does not store.
      </p>
        <WhatToDo>
          consolidate each duplicate scheme into one folio and keep its goal links intact.
        </WhatToDo>
      </SaverSection>

      {/* 6. Maturity dates */}
      <SaverSection
        id="maturity"
        icon="maturity"
        title="Maturity dates"
        summary={summaries.maturity}
        status={statuses.maturity}
        open={openSection === 'maturity'}
        onToggle={() => toggleSection('maturity')}
      >
        <PlainIntro>
          When an FD, RD or PPF matures, decide where the money goes next so it does not sit idle
          or renew automatically at a poor rate.
        </PlainIntro>
      {r.maturity.rows.length === 0 ? (
        <p className="gt-sub">
          No maturities recorded.
          {r.maturity.missingDateCount > 0
            ? ` ${r.maturity.missingDateCount} FD/RD/PPF entr${r.maturity.missingDateCount === 1 ? 'y has' : 'ies have'} no maturity or opened date — add it in Holdings to see alerts here.`
            : ''}
        </p>
      ) : (
        <div className="gt-rows">
          {r.maturity.rows.map((row) => (
            <button
              key={row.holdingId}
              type="button"
              className="gt-row"
              onClick={() => onOpenHolding(row.holdingId)}
            >
              <span className="main">
                <b>{row.name}</b>
                <span>
                  {row.typeLabel} ·{' '}
                  {row.daysLeft < 0
                    ? `Matured ${fmtDate(row.maturityDate)} — decide renewal or goal`
                    : row.daysLeft === 0
                      ? `Matures today, ${fmtDate(row.maturityDate)}`
                      : `Matures ${fmtDate(row.maturityDate)} · in ${row.daysLeft} days`}
                  {row.interest != null ? ` · interest ≈ ${inr(row.interest)}` : ''}
                  {row.instalmentUnknown
                    ? ' · monthly instalment unknown — add it in Holdings to estimate maturity'
                    : row.monthlyInstalment != null
                      ? ` · ${inr(row.monthlyInstalment)}/month instalment`
                      : ''}
                </span>
              </span>
              <span className="amt">
                <b>
                  {row.amountIsEstimate ? '≈ ' : ''}
                  {inr(row.amount)}
                </b>
                <span>
                  {row.amountIsEstimate
                    ? 'maturity amount (est.)'
                    : row.instalmentUnknown
                      ? 'current value — maturity unknown'
                      : 'current value'}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
      {r.maturity.missingDateCount > 0 && r.maturity.rows.length > 0 && (
        <p className="gt-sub" style={{ marginTop: 8 }}>
          {r.maturity.missingDateCount} FD/RD/PPF entr
          {r.maturity.missingDateCount === 1 ? 'y has' : 'ies have'} no maturity or opened date —
          add it in Holdings to see {r.maturity.missingDateCount === 1 ? 'it' : 'them'} here.
        </p>
      )}
        <WhatToDo>
          {nearestMaturity && nearestMaturity.daysLeft <= 90
            ? `decide now whether ${nearestMaturity.name} should renew, move to a goal, or be withdrawn.`
            : 'add any missing maturity dates and review the nearest maturity before it arrives.'}
        </WhatToDo>
      </SaverSection>

      {/* 7. Safety net — also hosts Protection policy management */}
      <div ref={safetyRef} style={{ scrollMarginTop: 12 }}>
      <SaverSection
        id="safety"
        icon="safety"
        title="Safety net"
        summary={summaries.safety}
        status={statuses.safety}
        open={openSection === 'safety'}
        onToggle={() => toggleSection('safety')}
        alwaysExpandable
      >
        <PlainIntro>
          Emergency money should cover about six months of expenses. Term insurance protects your
          family if your income stops, health insurance pays hospital bills. Policies are managed
          here in Money Saver; Holdings shows them read-only.
        </PlainIntro>
      <div className="gt-rows">
        <div className="gt-row">
          <span className="main">
            <b>Emergency cover</b>
            <span>
              {r.emergency.goalName
                ? `${r.emergency.goalName} · Current value ${inr(r.emergency.current)}${r.emergency.target ? ` of ${inr(r.emergency.target)} target` : ''}`
                : 'No emergency goal yet — create one in Goals'}
            </span>
          </span>
          <span className="amt">
            <b>
              {r.emergency.monthsCover != null
                ? `${r.emergency.monthsCover.toFixed(1)} months`
                : r.emergency.progressPct != null
                  ? `${Math.round(r.emergency.progressPct)}% funded`
                  : '—'}
            </b>
            <span>Target {r.emergency.targetMonths} months</span>
          </span>
        </div>
        {r.emergency.monthsCover != null && r.emergency.gapToTargetMonths != null && (
          <div className="gt-row">
            <span className="main">
              <b>Gap to {r.emergency.targetMonths} months</b>
              <span>At monthly expenses of {inr(r.emergency.monthlyExpense ?? 0)}</span>
            </span>
            <span className="amt">
              <b>{r.emergency.gapToTargetMonths > 0 ? inr(r.emergency.gapToTargetMonths) : 'Covered ✓'}</b>
              <span>still needed</span>
            </span>
          </div>
        )}
        <div className="gt-row">
          <span className="main">
            <b>Term insurance</b>
            <span>
              {protection.hasTerm
                ? `Cover ${inr(protection.termCover)}${protection.multiple != null ? ` · ${protection.multiple.toFixed(1)}× annual take-home` : ''} · aim ${protection.aimMultiple}×${protection.termAim != null ? ` (${inr(protection.termAim)})` : ''}${protection.termFromLegacyField ? ' · from cover amount only — add the full policy below for renewal tracking' : ''}`
                : 'No term cover found — add the policy below'}
            </span>
          </span>
          <span className="amt">
            <b>{protection.hasTerm ? coverShort(protection.termCover) : 'Not added'}</b>
            <span>term cover</span>
          </span>
        </div>
        <div className="gt-row">
          <span className="main">
            <b>Health insurance</b>
            <span>
              {protection.hasHealth
                ? `Cover ${inr(protection.healthCover)} across ${policies.filter((x) => x.type === 'health').length} polic${policies.filter((x) => x.type === 'health').length === 1 ? 'y' : 'ies'}`
                : 'No health cover found — add the policy below'}
            </span>
          </span>
          <span className="amt">
            <b>{protection.hasHealth ? coverShort(protection.healthCover) : 'Not added'}</b>
            <span>health cover</span>
          </span>
        </div>
        {protection.urgent.map(({ policy, days, status }) => (
          <button
            key={policy.id}
            type="button"
            className="gt-row"
            onClick={() => setPolicyFocusId(policy.id)}
          >
            <span className="main">
              <b>
                {policyTypeLabel(policy.type)} {status === 'expired' ? 'expired' : 'renewal due'}
              </b>
              <span>
                {policy.insurer} · {coverShort(policy.cover)}
                {policy.premium != null ? ` · ${inr(policy.premium)}${premiumSuffix(policy.frequency ?? 'yearly')}` : ''}
                {policy.renewalDate ? ` · ${status === 'expired' ? 'expired' : 'renews'} ${fmtDate(policy.renewalDate)}` : ''}
                {status === 'expired'
                  ? ` (${Math.abs(days)} days ago)`
                  : days === 0
                    ? ' (today)'
                    : ` (in ${days} days)`}
                . Renew before it lapses to keep waiting-period benefits.
              </span>
            </span>
            <span className="amt">
              <span className={`gt-pill ${status === 'expired' ? 'gt-pill-red' : 'gt-pill-amber'}`}>
                {status === 'expired' ? 'Expired' : 'Renewal due'}
              </span>
            </span>
          </button>
        ))}
        {protection.state === 'cover-low' && protection.termAim != null && (
          <div className="gt-row">
            <span className="main">
              <b>Cover gap {inr(protection.termGap)}</b>
              <span>
                Aim basis: {protection.aimMultiple}× annual take-home ({inr(takeHome * 12)}/year
                {planner.takeHomeIsAssumed ? ', assumed — add yours in Expenses' : ''}). Rule of
                thumb only; dependents and loans change the right number.
              </span>
            </span>
            <span className="amt">
              <b>{coverShort(protection.termGap)}</b>
              <span>gap to aim</span>
            </span>
          </div>
        )}
      </div>
      {r.emergency.monthlyExpense == null && (
        <div className="gt-field">
          <label htmlFor="ms-expense">Monthly expenses (₹) — to see months of cover</label>
          <input
            id="ms-expense"
            inputMode="numeric"
            placeholder="e.g. 50000"
            value={expenseDraft}
            onChange={(e) => setExpenseDraft(e.target.value)}
          />
          <button type="button" className="gt-btn small" onClick={saveExpense}>
            Save monthly expenses
          </button>
        </div>
      )}
      <div className="gt-field">
        <label htmlFor="ms-aim">Term cover aim (× annual take-home)</label>
        <select
          id="ms-aim"
          value={String(planner.termCoverAimMultiple)}
          onChange={(e) => onUpdatePlanner({ termCoverAimMultiple: Number(e.target.value) })}
        >
          {[10, 15, 20].map((m) => (
            <option key={m} value={m}>
              {m}× annual take-home{m === 15 ? ' (usual aim)' : ''}
            </option>
          ))}
        </select>
      </div>
      {policies.length === 0 && (
        <div className="gt-field">
          <label htmlFor="ms-cover">{cover != null ? 'Update term cover amount only (₹)' : 'Or add term cover amount only (₹)'}</label>
          <input
            id="ms-cover"
            inputMode="numeric"
            placeholder="e.g. 10000000 for ₹1 Cr"
            value={coverDraft}
            onChange={(e) => setCoverDraft(e.target.value)}
          />
          <button type="button" className="gt-btn small" onClick={saveCover}>
            Save term cover amount
          </button>
          <p className="gt-sub" style={{ marginTop: 6 }}>
            Amount only — no renewal tracking. Adding the full policy below is better.
          </p>
        </div>
      )}
      <div className="gt-sec-head" style={{ marginTop: 20 }}>
        <h3>Your policies</h3>
        <span className="gt-sub">Manage here</span>
      </div>
      <ProtectionSection
        mode="manage"
        hideHeader
        policies={policies}
        onUpdatePolicies={onUpdatePolicies}
        totalValue={0}
        forceAddNonce={policyAddNonce}
        focusPolicyId={policyFocusId}
        onFocusConsumed={() => setPolicyFocusId(null)}
      />
        <WhatToDo>
          {protection.state === 'renewal-due'
            ? 'renew the policy above before it lapses, then update the renewal date below.'
            : protection.state === 'no-policy'
              ? 'add your term and health policies below so cover and renewals are tracked.'
              : protection.state === 'cover-low'
                ? `consider raising term cover by about ${inr(protection.termGap)} towards the ${protection.aimMultiple}× aim, or lower the aim above if it does not fit your family.`
                : r.emergency.monthsCover != null && r.emergency.monthsCover < r.emergency.targetMonths
                  ? `build emergency money towards ${r.emergency.targetMonths} months of expenses.`
                  : 'review cover once a year against income and family needs.'}
        </WhatToDo>
        <div className="gt-btn-row">
          <button type="button" className="gt-btn" onClick={() => setPolicyAddNonce((n) => n + 1)}>
            {policies.length === 0 ? 'Add policy' : 'Add another policy'}
          </button>
          <button type="button" className="gt-btn ghost" onClick={() => setProtectionInfoOpen(true)}>
            Why protection?
          </button>
        </div>
      </SaverSection>
      </div>

      {/* 8. Behind goals */}
      <SaverSection
        id="behind-goals"
        icon="behind"
        title="Behind goals"
        summary={summaries['behind-goals']}
        status={statuses['behind-goals']}
        open={openSection === 'behind-goals'}
        onToggle={() => toggleSection('behind-goals')}
      >
        <PlainIntro>
          A behind goal is not expected to reach its target at the current SIP. Each row shows the
          extra monthly SIP that would fix it, or how much longer it may take.
        </PlainIntro>
      {r.rescue.length === 0 ? (
        <div className="gt-banner green">
          <b>No goal is behind ✓</b>
          <p>Every goal is funded or on track at its current SIP.</p>
        </div>
      ) : (
        <div className="gt-rows">
          {r.rescue.map((row) => (
            <button key={row.goalId} type="button" className="gt-row gt-ms-goal-row" onClick={onOpenGoals}>
              <GoalIcon goal={goals.find((g) => g.id === row.goalId) ?? { name: row.name }} size="sm" />
              <span className="main">
                <b>{row.name}</b>
                <span>
                  {Math.round(row.progressPct)}% funded ·{' '}
                  {row.monthsLeft > 0 ? fmtTimeLeft(row.monthsLeft) : 'target date reached'} ·
                  Current value {inr(row.current)} of {inr(row.target)} · Gap {inr(row.gap)}
                  {row.extendMonths != null && row.extendMonths > 0
                    ? ` · or extend by about ${Math.round(row.extendMonths)} month${Math.round(row.extendMonths) === 1 ? '' : 's'} at current SIP`
                    : ''}
                </span>
              </span>
              <span className="amt">
                <b>
                  {row.currentSip > 0
                    ? `+${inr(row.extraSip)}/mo`
                    : `Start SIP ${inr(row.sipNeededTotal)}/mo`}
                </b>
                <span>
                  {row.currentSip > 0
                    ? `extra SIP (now ${inr(row.currentSip)}/mo)`
                    : 'SIP needed'}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
      <p className="gt-sub" style={{ marginTop: 8 }}>
        Extra SIP assumes 10% p.a. returns (same basis as the Goals screen); extend-months assumes
        11% p.a. at the current SIP (same basis as the On track check). Illustrative, not a
        guarantee.
      </p>
        <WhatToDo>
          increase the SIP by the amount shown, move the goal date, or reduce the target.
        </WhatToDo>
        <button type="button" className="gt-btn" onClick={onOpenGoals}>
          Open goals
        </button>
      </SaverSection>
      </div>
      <ProtectionInfoSheet open={protectionInfoOpen} onClose={() => setProtectionInfoOpen(false)} />
    </div>
  )
}
