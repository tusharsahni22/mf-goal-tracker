import { useMemo, useState } from 'react'
import { allocateHarvestPlan, harvestOpportunity } from '../lib/harvest'
import { inr } from '../lib/format'
import type { Holding } from '../lib/types'
import { TaxBasisNote } from './SlabSelector'
import { localDateString } from '../lib/format'
import { nextMarchFirst, readHarvestReminder, writeHarvestReminder } from '../lib/harvestReminder'

interface TaxHarvestSectionProps {
  holdings: Holding[]
}

/**
 * Tax-harvest plan, redesigned 13 Dec 2026 (prototype approved by Tushar):
 * exemption first with used/planned bar, every equity fund with long-term
 * gain listed and toggleable, remaining exemption after the plan as a
 * headline number. No slider — a fund is either in (all its long-term
 * units, gain from CAS lot history FIFO) or out.
 */
export default function TaxHarvestSection({ holdings }: TaxHarvestSectionProps) {
  const summary = useMemo(() => harvestOpportunity(holdings), [holdings])
  // null = every candidate included (the default plan).
  const [excluded, setExcluded] = useState<Set<string> | null>(null)
  const [reminderDate, setReminderDate] = useState<string | null>(() => readHarvestReminder())
  const reminded = reminderDate != null

  const selected = summary.candidates.filter((c) => !excluded?.has(c.holdingId))
  // Shared FIFO-true plan: exemption allocated across selected funds in
  // order, each slice walking that fund's oldest long-term lots first.
  // Same plan Money Saver and notifications quote.
  const plan = allocateHarvestPlan(selected, summary.exemptionRemaining)
  const gainBooked = selected.reduce((s, c) => s + (plan.get(c.holdingId)?.gain ?? 0), 0)
  const exemptGain = gainBooked
  const taxDue = 0
  const futureTaxSaved = selected.reduce((s, c) => s + (plan.get(c.holdingId)?.taxSaved ?? 0), 0)
  const remainAfter = Math.max(0, summary.exemptionRemaining - exemptGain)
  const usedPct = summary.exemptionLimit > 0 ? (summary.exemptionUsed / summary.exemptionLimit) * 100 : 0
  const planPct = summary.exemptionLimit > 0 ? (exemptGain / summary.exemptionLimit) * 100 : 0

  const toggle = (id: string) => {
    setExcluded((prev) => {
      const next = new Set(prev ?? [])
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleReminder = () => {
    const next = reminded ? null : nextMarchFirst(localDateString())
    setReminderDate(next)
    writeHarvestReminder(next)
  }

  return (
    <div className="space-y-4">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="gt-hero-label" style={{ marginBottom: 0 }}>LTCG harvesting — tax-free long-term gains left this FY</div>
          <span className="gt-pill gt-pill-gold">Before 31 Mar</span>
        </div>
        <div className="mt-1 text-3xl font-extrabold tracking-tight" style={{ color: 'var(--text)' }}>
          {inr(summary.exemptionRemaining)}
        </div>
        <p className="gt-sub mt-1">
          Harvesting means selling equity units held over 1 year to book up to ₹1.25L of gain
          tax-free this year, then rebuying — the booked gain leaves the tax net for good, and
          only growth after the rebuy is taxed later. Rebuy units restart the 1-year clock.
        </p>
        <TaxBasisNote />
        <p className="gt-sub mt-1">
          {summary.exemptionUsed > 0
            ? `${inr(summary.exemptionUsed)} already booked this year. `
            : 'Nothing booked yet this year. '}
          After this plan: <b style={{ color: 'var(--text)' }}>{inr(remainAfter)} left</b>. Whatever is left on
          31 March lapses.
        </p>
        <div className="gt-progress" style={{ display: 'flex', overflow: 'hidden' }}>
          <i style={{ width: `${usedPct}%`, background: 'var(--gold, #f5c542)' }} />
          <i style={{ width: `${planPct}%`, background: 'var(--chart-safe)' }} />
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
          <span>Already used {inr(summary.exemptionUsed)}</span>
          <span>This plan {inr(exemptGain)}</span>
          <span>Limit {inr(summary.exemptionLimit)}</span>
        </div>
      </div>

      {summary.exemptionRemaining <= 0 ? (
        <div className="gt-banner green">
          <b>Exemption fully used this FY</b>
          <p>You have already used the full ₹1,25,000 LTCG exemption for this financial year.</p>
        </div>
      ) : !summary.hasWorthwhileHarvest ? (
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
          <div>
            <h3 style={{ fontSize: 17, fontWeight: 800, color: 'var(--text)' }}>Which funds are included?</h3>
            <p className="gt-sub" style={{ marginTop: 2 }}>
              All {summary.candidates.length} of your equity funds with long-term gains, from your CAS lot
              history. Click to include or exclude. Debt, gold, FD and short-term lots are never included — the
              exemption is equity LTCG only.
            </p>
            <div className="gt-rows" style={{ marginTop: 8 }}>
              {summary.candidates.map((c) => {
                const on = !excluded?.has(c.holdingId)
                return (
                  <button
                    key={c.holdingId}
                    type="button"
                    className="gt-row"
                    onClick={() => toggle(c.holdingId)}
                    aria-pressed={on}
                    style={{ width: '100%', textAlign: 'left', opacity: on ? 1 : 0.45, cursor: 'pointer' }}
                  >
                    <span
                      aria-hidden
                      style={{
                        width: 26, height: 26, borderRadius: '50%', flex: 'none',
                        display: 'grid', placeItems: 'center', fontWeight: 900, fontSize: 14,
                        border: `2px solid ${on ? 'var(--gold, #f5c542)' : 'var(--border)'}`,
                        background: on ? 'var(--gold, #f5c542)' : 'transparent',
                        color: on ? 'var(--on-primary)' : 'transparent',
                      }}
                    >
                      ✓
                    </span>
                    <span className="main">
                      <b>{c.name.split(' - ')[0]}</b>
                      <span>
                        Plan: {(plan.get(c.holdingId)?.units ?? 0).toFixed(3)} units ·{' '}
                        {inr(plan.get(c.holdingId)?.amount ?? 0)} to redeem &amp; rebuy
                      </span>
                    </span>
                    <span className="amt">
                      <b>{inr(plan.get(c.holdingId)?.gain ?? 0)}</b>
                      <span>tax-free gain</span>
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="gt-banner green">
            <b>Harvest plan — {selected.length} of {summary.candidates.length} funds</b>
            <div style={{ marginTop: 8 }}>
              <div className="flex justify-between" style={{ padding: '4px 0' }}>
                <span>Gain booked (tax-free)</span><b>{inr(gainBooked)}</b>
              </div>
              <div className="flex justify-between" style={{ padding: '4px 0' }}>
                <span>Tax to pay</span><b>{inr(taxDue)}</b>
              </div>
              <div className="flex justify-between" style={{ padding: '4px 0' }}>
                <span>Future tax saved (13% incl. cess)</span><b>{inr(futureTaxSaved)}</b>
              </div>
              <div
                className="flex justify-between"
                style={{ padding: '10px 0 2px', marginTop: 6, borderTop: '1px solid var(--border)', fontSize: 16 }}
              >
                <span>Exemption left after this</span>
                <b>{inr(remainAfter)} of {inr(summary.exemptionLimit)}</b>
              </div>
            </div>
            <p style={{ marginTop: 8 }}>
              Redeem the long-term units of the selected funds, rebuy the same funds next day. Allocation
              unchanged; cost price resets higher. Only for money you won't need for at least a year — rebuy
              units restart the 1-year clock and may carry exit load.
            </p>
          </div>

          <button type="button" className={`gt-btn ${reminded ? 'done' : 'ghost'}`} onClick={toggleReminder}>
            {reminded ? `Reminder set for 1 Mar ${reminderDate?.slice(0, 4)} ✓ — click to cancel` : 'Remind me in March'}
          </button>
        </>
      )}

      {summary.excludedNoHistoryCount > 0 && (
        <p className="gt-sub">
          {summary.excludedNoHistoryCount} holding{summary.excludedNoHistoryCount === 1 ? '' : 's'} excluded — no
          CAS lot history, so long-term gain can't be verified.
        </p>
      )}
    </div>
  )
}
