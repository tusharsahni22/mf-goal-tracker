import { useMemo, useState } from 'react'
import { fmtDate, inr } from '../lib/format'
import { computeGoalStats } from '../lib/goals'
import { getNominees, groupFoliosForFamily, saveNominee } from '../lib/nominees'
import type { Allocations, Bucket, Goal, Holding } from '../lib/types'

interface FamilyViewProps {
  holdings: Holding[]
  goals: Goal[]
  allocations: Allocations
  buckets: Bucket[]
  lastNavRefresh?: string | null
}

export default function FamilyView({
  holdings,
  goals,
  allocations,
  buckets: _buckets,
  lastNavRefresh,
}: FamilyViewProps) {
  // Always starts visible in-app and resets when leaving the screen
  const [hideAmounts, setHideAmounts] = useState(false)
  const [nominees, setNominees] = useState(() => getNominees())
  const [editingFolio, setEditingFolio] = useState<string | null>(null)
  const [nomineeDraft, setNomineeDraft] = useState('')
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

  const amt = (val: string) =>
    hideAmounts ? <span className="gt-blur-amt">{val}</span> : val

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
      `Family summary (${folios.length} folios · Total ${inr(totalCurrent)})`,
      ...stats.map(
        (s) => `• ${s.goal.name} (due ${fmtDate(s.goal.targetDate)}): ${inr(s.current)} (${Math.round(s.progressPct)}% of ${inr(s.goal.targetAmount)})`,
      ),
      ...folios.map(
        (f) => `• Folio ${f.maskedFolio} (${f.funds.join(', ')}): Nominee ${f.nominee ?? 'Not set'}`,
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
            <span>Show structure without numbers</span>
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
            <span className="main">
              <b>{s.goal.name}</b>
              <span>Due {fmtDate(s.goal.targetDate)} · target {amt(inr(s.goal.targetAmount))}</span>
            </span>
            <span className="amt">
              <b>{amt(inr(s.current))}</b>
              <span>{Math.round(s.progressPct)}% funded</span>
            </span>
          </div>
        ))}
        <div className="gt-row">
          <span className="main">
            <b>Total across all holdings</b>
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
            {missingNominees.length} folio{missingNominees.length === 1 ? ' has' : 's have'} no nominee recorded
          </b>
          <p>
            Add a nominee on the AMC site first, then tap a folio below to record the nominee name here.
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
              <b>
                {f.funds.join(' + ')} · Folio {f.maskedFolio}
              </b>
              <span>
                Nominee: {f.nominee ?? 'Nominee not set'}
                {editingFolio === f.folioKey ? '' : (
                  <>
                    {' · '}
                    <button
                      type="button"
                      className="no-print underline"
                      style={{ color: 'var(--primary)' }}
                      onClick={() => {
                        setEditingFolio(f.folioKey)
                        setNomineeDraft(f.nominee ?? '')
                      }}
                    >
                      {f.nominee ? 'Edit' : 'Add'}
                    </button>
                  </>
                )}
              </span>
              {editingFolio === f.folioKey && (
                <div className="no-print mt-2 flex items-center gap-2">
                  <input
                    type="text"
                    value={nomineeDraft}
                    onChange={(e) => setNomineeDraft(e.target.value)}
                    placeholder="e.g. Mother"
                    className="min-w-0 flex-1 rounded-full border px-3 py-1.5 text-xs font-semibold"
                    style={{ borderColor: 'var(--border)', background: 'var(--row)' }}
                    aria-label="Nominee name"
                  />
                  <button
                    type="button"
                    className="gt-btn small"
                    onClick={() => {
                      setNominees(saveNominee(f.folioKey, nomineeDraft))
                      setEditingFolio(null)
                    }}
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    className="gt-btn small ghost"
                    onClick={() => setEditingFolio(null)}
                  >
                    Cancel
                  </button>
                </div>
              )}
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
