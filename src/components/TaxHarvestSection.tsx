import { useMemo, useState } from 'react'
import { harvestOpportunity, simulateHarvest } from '../lib/harvest'
import { inr, pct } from '../lib/format'
import type { Holding } from '../lib/types'

interface TaxHarvestSectionProps {
  holdings: Holding[]
}

export default function TaxHarvestSection({ holdings }: TaxHarvestSectionProps) {
  const summary = useMemo(() => harvestOpportunity(holdings), [holdings])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const activeCandidate =
    summary.candidates.find((c) => c.holdingId === selectedId) ?? summary.bestCandidate
  // Default to the full suggested amount: all long-term units when their gain
  // fits inside the remaining exemption. (Was an arbitrary ₹40,000 cap, which
  // made the slider land at a different, unexplained position per fund.)
  const [redeemAmount, setRedeemAmount] = useState<number>(
    () => activeCandidate?.suggestedAmount ?? 0,
  )
  const [reminded, setReminded] = useState<boolean>(() => {
    try {
      return localStorage.getItem('mf-goal-tracker-harvest-reminder') === '2027-03-01'
    } catch {
      return false
    }
  })

  const maxSlider = Math.max(
    5000,
    Math.min(
      summary.exemptionRemaining,
      Math.ceil((activeCandidate?.currentValue ?? 50000) / 5000) * 5000,
    ),
  )
  const clampedAmount = Math.min(Math.max(0, redeemAmount), Math.round(activeCandidate?.currentValue ?? maxSlider))
  const sim = activeCandidate
    ? simulateHarvest(activeCandidate, clampedAmount, summary.exemptionRemaining)
    : null

  const usedPct = summary.exemptionLimit > 0 ? Math.min(100, (summary.exemptionUsed / summary.exemptionLimit) * 100) : 0

  const toggleReminder = () => {
    const next = !reminded
    setReminded(next)
    try {
      if (next) localStorage.setItem('mf-goal-tracker-harvest-reminder', '2027-03-01')
      else localStorage.removeItem('mf-goal-tracker-harvest-reminder')
    } catch {
      // ignore
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="gt-hero-label" style={{ marginBottom: 0 }}>LTCG exemption left this FY</div>
          <span className="gt-pill gt-pill-gold">Before 31 Mar</span>
        </div>
        <div className="mt-1 text-3xl font-extrabold tracking-tight" style={{ color: 'var(--text)' }}>
          {inr(summary.exemptionRemaining)}
        </div>
        <div className="gt-progress">
          <i style={{ width: `${usedPct}%` }} />
        </div>
        <p className="gt-sub mt-2">
          {inr(summary.exemptionUsed)} of {inr(summary.exemptionLimit)} used so far. Whatever is left on 31 March lapses.
        </p>
      </div>

      {summary.exemptionRemaining <= 0 ? (
        <div className="gt-banner green">
          <b>Exemption fully used this FY</b>
          <p>You have already used the full ₹1,25,000 LTCG exemption for this financial year.</p>
        </div>
      ) : !summary.hasWorthwhileHarvest || !activeCandidate || !sim ? (
        <div className="gt-banner gold">
          <b>No harvest worth doing right now</b>
          <p>
            {summary.candidates.length === 0
              ? 'Your equity lots are still short-term (under 12 months). Check again once they cross 12 months.'
              : 'Potential LTCG tax saving is under ₹500 this year.'}
          </p>
        </div>
      ) : (
        <>
          <div className="gt-rows">
            <div className="gt-row">
              <span className="ic gt-ic-gold" aria-hidden>%</span>
              <span className="main">
                <b>
                  Best candidate: {activeCandidate.name}
                </b>
                <span>
                  Long-term lots only · unrealised LTCG {inr(activeCandidate.unrealisedLtcg)} ({pct(activeCandidate.gainPct, 1)} of value)
                </span>
              </span>
            </div>
          </div>

          {summary.candidates.length > 1 && (
            <div className="gt-chips" style={{ marginTop: 8 }}>
              {summary.candidates.slice(0, 4).map((c) => (
                <button
                  key={c.holdingId}
                  type="button"
                  className={c.holdingId === activeCandidate.holdingId ? 'on' : ''}
                  onClick={() => {
                    setSelectedId(c.holdingId)
                    setRedeemAmount(c.suggestedAmount)
                  }}
                >
                  {c.name.split(' - ')[0].split(' Fund')[0]} · {inr(c.unrealisedLtcg)}
                </button>
              ))}
            </div>
          )}

          <div>
            <div className="flex items-baseline justify-between gap-2">
              <span className="gt-hero-label" style={{ marginBottom: 0 }}>Long-term units to redeem &amp; rebuy</span>
              <strong className="text-xl font-extrabold" style={{ color: 'var(--text)' }}>{inr(clampedAmount)}</strong>
            </div>
            <p className="gt-sub" style={{ margin: '2px 0 0' }}>
              ≈ {activeCandidate.price > 0 ? (clampedAmount / activeCandidate.price).toFixed(3) : '0'} of{' '}
              {activeCandidate.ltcgUnits.toFixed(3)} long-term units · slider max {inr(activeCandidate.currentValue)} = all
              long-term units in this fund
            </p>
            <input
              type="range"
              min={0}
              max={Math.max(0, Math.round(activeCandidate.currentValue))}
              step={1000}
              value={clampedAmount}
              onChange={(e) => setRedeemAmount(Number(e.target.value))}
              aria-label="Long-term units to redeem and rebuy, in rupees"
            />
            <div className="flex justify-between" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
              <span>₹0</span>
              <span>{inr(activeCandidate.currentValue)} (all long-term units)</span>
            </div>
          </div>

          <div className={`gt-banner ${sim.exceedsExemption ? 'amber' : 'green'}`}>
            <b>
              Books {inr(sim.gainBooked)} of gain · {sim.exceedsExemption ? `tax ≈ ${inr(sim.taxDue)} above exemption` : 'tax ₹0'}
            </b>
            <p>
              Uses {inr(sim.exemptGain)} of your {inr(summary.exemptionRemaining)} exemption left. Saves about{' '}
              {inr(sim.futureTaxSaved)} of future LTCG tax. Rebuy the same fund the next day — your goal allocation does
              not change.
            </p>
          </div>

          <button
            type="button"
            className={`gt-btn ${reminded ? 'done' : 'ghost'}`}
            onClick={toggleReminder}
          >
            {reminded ? 'Reminder set for 1 Mar ✓ (in-app)' : 'Remind me in March'}
          </button>
        </>
      )}

      {summary.excludedNoHistoryCount > 0 && (
        <p className="gt-sub">
          {summary.excludedNoHistoryCount} holding{summary.excludedNoHistoryCount === 1 ? '' : 's'} excluded — no lot history.
        </p>
      )}
    </div>
  )
}
