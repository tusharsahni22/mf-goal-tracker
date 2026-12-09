import { useMemo, useState } from 'react'
import { fmtDate, inr } from '../lib/format'
import { detectMissedSips, getExcludedSipIds, setSipExcluded } from '../lib/sipMissed'
import type { Holding, SipEntry } from '../lib/types'

interface SipsTabProps {
  holdings: Holding[]
  sips: SipEntry[]
  onOpenBuyList: () => void
  onSipsChanged?: () => void
}

export default function SipsTab({
  holdings,
  sips,
  onOpenBuyList,
  onSipsChanged,
}: SipsTabProps) {
  const [excludedIds, setExcludedIds] = useState<string[]>(() => getExcludedSipIds())
  const [catchupPlan, setCatchupPlan] = useState<string | null>(() => {
    try {
      return localStorage.getItem('mf-goal-tracker-sip-catchup-note')
    } catch {
      return null
    }
  })

  const summary = useMemo(
    () => detectMissedSips(holdings, sips, { excludedHoldingIds: excludedIds }),
    [holdings, sips, excludedIds],
  )

  const topMissed = summary.missed[0] ?? null

  const toggleExclude = (holdingId: string, exclude: boolean) => {
    const next = setSipExcluded(holdingId, exclude)
    setExcludedIds(next)
    onSipsChanged?.()
  }

  const saveCatchup = (note: string) => {
    setCatchupPlan(note)
    try {
      localStorage.setItem('mf-goal-tracker-sip-catchup-note', note)
    } catch {
      // ignore
    }
  }

  return (
    <div className="space-y-4">
      {summary.staleCas && (
        <div className="gt-banner gold">
          <b>SIP status unknown — CAS is {summary.casAgeDays ?? '35+'} days old</b>
          <p>Import your latest CAS so missed-SIP checks have up-to-date transactions.</p>
        </div>
      )}

      {topMissed && !summary.staleCas && (
        <div className="gt-banner amber">
          <b>
            {topMissed.sip.name} SIP missed on {fmtDate(topMissed.expectedDate)}
          </b>
          <p>
            No matching transaction in your latest CAS. Invest {inr(topMissed.catchUpLumpSum)} as a lump sum,
            or add {inr(topMissed.catchUpSpread4)} to your next 4 SIPs.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              className="gt-btn small"
              onClick={() =>
                saveCatchup(
                  `Lump sum catch-up of ${inr(topMissed.catchUpLumpSum)} planned for ${topMissed.sip.name}.`,
                )
              }
            >
              Plan catch-up of {inr(topMissed.catchUpLumpSum)}
            </button>
            <button
              type="button"
              className="gt-btn small ghost"
              onClick={() =>
                saveCatchup(
                  `Next 4 SIPs raised by ${inr(topMissed.catchUpSpread4)} each for ${topMissed.sip.name}.`,
                )
              }
            >
              Spread +{inr(topMissed.catchUpSpread4)} × 4
            </button>
          </div>
        </div>
      )}

      {catchupPlan && (
        <div className="gt-banner green">
          <b>Catch-up planned ✓</b>
          <p>{catchupPlan}</p>
        </div>
      )}

      {summary.items.length === 0 ? (
        <div className="gt-banner gold">
          <b>No active SIPs detected</b>
          <p>Import a Detailed CAS with systematic purchases to track SIPs here.</p>
        </div>
      ) : (
        <div className="gt-rows">
          {summary.items.map(({ sip, expectedDate, status, receivedDate }) => {
            const pillCls =
              status === 'missed'
                ? 'gt-pill-amber'
                : status === 'done'
                  ? 'gt-pill-green'
                  : status === 'due-today'
                    ? 'gt-pill-gold'
                    : 'gt-pill-grey'
            const pillText =
              status === 'missed'
                ? 'Missed'
                : status === 'done'
                  ? 'Done'
                  : status === 'due-today'
                    ? 'Due today'
                    : status === 'unknown'
                      ? 'Unchecked'
                      : `Due ${fmtDate(expectedDate)}`
            return (
              <div key={sip.id} className="gt-row">
                <span className={`ic ${status === 'missed' ? 'gt-ic-amber' : status === 'done' ? 'gt-ic-green' : 'gt-ic-blue'}`} aria-hidden>
                  ●
                </span>
                <span className="main">
                  <b>{sip.name}</b>
                  <span>
                    Due {fmtDate(expectedDate)}
                    {receivedDate ? ` · received ${fmtDate(receivedDate)}` : ''}
                  </span>
                  {sip.holdingId && (
                    <button
                      type="button"
                      className="mt-1 text-[11px] underline"
                      style={{ color: 'var(--muted)' }}
                      onClick={() => toggleExclude(sip.holdingId!, true)}
                    >
                      Exclude — not a SIP
                    </button>
                  )}
                </span>
                <span className="amt">
                  <b>{inr(sip.amount)}</b>
                  <span className={`gt-pill ${pillCls}`}>{pillText}</span>
                </span>
              </div>
            )
          })}
        </div>
      )}

      <p className="gt-sub">
        Total monthly commitment {inr(summary.totalMonthlyCommitment)} across {summary.items.length} SIP
        {summary.items.length === 1 ? '' : 's'}.
      </p>

      <button type="button" className="gt-btn ghost" onClick={onOpenBuyList}>
        Open payday buy list
      </button>
    </div>
  )
}
