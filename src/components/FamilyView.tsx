import { useMemo, useState } from 'react'
import { fmtDate, inr } from '../lib/format'
import { computeGoalStats } from '../lib/goals'
import { groupFoliosForFamily } from '../lib/nominees'
import { MASKED_AMOUNT, MASKED_PCT } from '../lib/masking'
import type { Allocations, Bucket, Goal, Holding } from '../lib/types'
import GoalIcon from './GoalIcon'

interface FamilyViewProps {
  holdings: Holding[]
  goals: Goal[]
  allocations: Allocations
  buckets: Bucket[]
  lastNavRefresh?: string | null
  nominees?: Record<string, string>
}

export default function FamilyView({
  holdings,
  goals,
  allocations,
  buckets: _buckets,
  lastNavRefresh,
  nominees: propNominees,
}: FamilyViewProps) {
  // Always starts visible in-app and resets when leaving the screen
  const [hideAmounts, setHideAmounts] = useState(false)
  const nominees = useMemo(
    () => ({ ...(propNominees ?? {}) }),
    [propNominees],
  )
  const [copied, setCopied] = useState(false)

  const stats = useMemo(
    () => computeGoalStats(goals, holdings, allocations),
    [goals, holdings, allocations],
  )
  const folios = useMemo(
    () => groupFoliosForFamily(holdings, nominees),
    [holdings, nominees],
  )
  const missingNominees = folios.filter((f) => !f.nominee)
  const totalCurrent = holdings
    .filter((h) => !h.valuePending && Math.round(h.currentValue) > 0)
    .reduce((s, h) => s + h.currentValue, 0)

  // Hide amounts (fault 51): placeholder text replaces the amount before
  // it reaches the DOM — never blur, so amounts leave the accessibility
  // tree, print and copied text too. % funded is masked with the amounts,
  // same rule as Home.
  const amt = (val: string) => (hideAmounts ? MASKED_AMOUNT : val)
  const pctFunded = (v: number) => (hideAmounts ? MASKED_PCT : `${Math.round(v)}%`)

  const handlePrint = () => {
    document.body.classList.add('printing-family')
    const cleanup = () => {
      document.body.classList.remove('printing-family')
      window.removeEventListener('afterprint', cleanup)
    }
    window.addEventListener('afterprint', cleanup)
    window.print()
  }

  const handleCopy = async () => {
    const lines = [
      `Family summary (${folios.length} folios · Total ${amt(inr(totalCurrent))})`,
      ...stats.map(
        (s) => `• ${s.goal.name} (due ${fmtDate(s.goal.targetDate)}): ${amt(inr(s.current))} (${pctFunded(s.progressPct)} of ${amt(inr(s.goal.targetAmount))})`,
      ),
      // No folio numbers in lists (fault 53) — funds + nominee identify it.
      ...folios.map(
        (f) => `• ${f.funds.join(', ')}: Nominee ${f.nominee ?? 'Not set'} · ${amt(inr(f.totalValue))}`,
      ),
    ]
    try {
      await navigator.clipboard.writeText(lines.join('\n'))
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2500)
    } catch {
      // ignore
    }
  }

  return (
    <div className="space-y-4">
      <div className="gt-rows no-print">
        <div className="gt-row">
          <span className="main">
            <b>Hide amounts</b>
            <span>Show structure without amounts or percentages</span>
          </span>
          <button
            type="button"
            className={`gt-toggle${hideAmounts ? ' on' : ''}`}
            onClick={() => setHideAmounts((v) => !v)}
            aria-label="Hide amounts"
            aria-pressed={hideAmounts}
          />
        </div>
      </div>

      <p className="gt-sub">
        Read-only summary for family ·{' '}
        {lastNavRefresh ? `Values as of ${fmtDate(lastNavRefresh.slice(0, 10))}` : 'Current saved values'}
      </p>

      <div className="gt-sec-head" style={{ marginTop: 12 }}>
        <h3>Goals</h3>
      </div>
      <div className="gt-rows">
        {stats.map((s) => (
          <div key={s.goal.id} className="gt-row">
            <GoalIcon goal={s.goal} size="sm" />
            <span className="main">
              <b>{s.goal.name}</b>
              <span>Due {fmtDate(s.goal.targetDate)} · target {amt(inr(s.goal.targetAmount))}</span>
            </span>
            <span className="amt">
              <b>{amt(inr(s.current))}</b>
              <span>{pctFunded(s.progressPct)} funded</span>
            </span>
          </div>
        ))}
        <div className="gt-row">
          <span className="main">
            <b>Total current value</b>
            <span>{folios.length} folios</span>
          </span>
          <span className="amt">
            <b>{amt(inr(totalCurrent))}</b>
          </span>
        </div>
      </div>

      {missingNominees.length > 0 ? (
        <div className="gt-banner amber">
          <b>
            {missingNominees.length} folio{missingNominees.length === 1 ? ' has' : 's have'} no nominee listed in CAS
          </b>
          <p>
            Standard CAS PDFs do not include nominee names. Please verify and add nominees on MFCentral or your AMC portal.
          </p>
        </div>
      ) : folios.length > 0 ? (
        <div className="gt-banner green">
          <b>All folios have a nominee recorded</b>
          <p>Nothing outstanding for family to chase.</p>
        </div>
      ) : null}

      <div className="gt-sec-head">
        <h3>Folios &amp; nominees</h3>
      </div>
      <div className="gt-rows">
        {folios.map((f) => (
          <div key={f.folioKey} className="gt-row">
            <span className="main">
              <b>{f.funds.join(' + ')}</b>
              <span style={!f.nominee ? { color: 'var(--amber)' } : undefined}>
                Nominee: {f.nominee ?? 'Not listed in CAS'}
              </span>
            </span>
            <span className="amt">
              <b>{amt(inr(f.totalValue))}</b>
            </span>
          </div>
        ))}
      </div>

      <div className="gt-banner blue">
        <b>If something happens to me</b>
        <p>
          Start with the Emergency fund above. Goal money is labelled by purpose — nothing here needs a password to understand.
        </p>
      </div>

      <div className="no-print flex flex-col gap-2 sm:flex-row">
        <button type="button" className="gt-btn" onClick={() => void handleCopy()}>
          {copied ? 'Copied summary ✓' : 'Copy family summary'}
        </button>
        <button type="button" className="gt-btn ghost" onClick={handlePrint}>
          Print / save as PDF
        </button>
      </div>
    </div>
  )
}
