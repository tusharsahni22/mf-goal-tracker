import { useMemo, useState } from 'react'
import { planBreakGlass } from '../lib/cashout'
import SlabSelector from './SlabSelector'
import { inr } from '../lib/format'
import type { Allocations, Bucket, Goal, Holding } from '../lib/types'
import { findEmergencyGoal } from '../lib/goals'
import { holdingPickerSub } from '../lib/pickerLabels'

interface EmergencyPlanProps {
  holdings: Holding[]
  goals: Goal[]
  allocations: Allocations
  buckets: Bucket[]
  slabRate: number
  onUpdateSlabRate: (r: number) => void
  onOpenRedeemPreview: (holdingId: string) => void
  onOpenEmergencyGoal: (goalId?: string) => void
}

const PRESET_AMOUNTS = [50000, 100000, 200000, 400000]

export default function EmergencyPlan({
  holdings,
  goals,
  allocations,
  buckets,
  slabRate,
  onUpdateSlabRate,
  onOpenRedeemPreview,
  onOpenEmergencyGoal,
}: EmergencyPlanProps) {
  const emergencyGoal = findEmergencyGoal(goals) ?? undefined
  const [amount, setAmount] = useState(200000)
  const [includeRetirement, setIncludeRetirement] = useState(false)
  const [doneSteps, setDoneSteps] = useState<Record<string, boolean>>({})

  const plan = useMemo(
    () =>
      planBreakGlass({
        holdings,
        goals,
        allocations,
        buckets,
        amountNeeded: amount,
        includeRetirement,
        slabRate,
      }),
    [holdings, goals, allocations, buckets, amount, includeRetirement, slabRate],
  )

  const selectAmount = (next: number) => {
    setAmount(Math.max(0, next))
    setIncludeRetirement(false)
  }

  return (
    <div className="space-y-4">
      <div>
        <div className="gt-hero-label">How much do you need?</div>
        <div className="gt-chips">
          {PRESET_AMOUNTS.map((a) => (
            <button
              key={a}
              type="button"
              className={amount === a ? 'on' : ''}
              onClick={() => selectAmount(a)}
            >
              {inr(a)}
            </button>
          ))}
        </div>
        <div className="gt-amount-input">
          <span>₹</span>
          <input
            type="number"
            inputMode="numeric"
            value={amount || ''}
            onChange={(e) => selectAmount(Number(e.target.value) || 0)}
            placeholder="Custom amount"
            aria-label="Emergency amount needed"
          />
        </div>
      </div>

      {plan.steps.length === 0 ? (
        <div className="gt-banner amber">
          <b>No active holdings available</b>
          <p>Add holdings or import your CAS to compute an emergency withdrawal order.</p>
        </div>
      ) : (
        <>
          <div className="gt-banner green">
            <b>
              Cheapest route: tax ≈ {inr(plan.totalTax)} · exit load ≈ {inr(plan.totalExitLoad)} ·
              net kept after tax and exit load ≈ {inr(plan.netKept)}
            </b>
            <p>
              {plan.equityUntouched
                ? 'Emergency liquid first, then largest liquid — money in your bank in 1 working day (usually).'
                : 'Liquid funds first, then lowest-tax equity holdings.'}
            </p>
          </div>

          {plan.shortfall > 0 && !plan.needsRetirementConfirm && (
            <div className="gt-banner amber">
              {plan.shortfall > 0 ? <b>Short by {inr(plan.shortfall)} — portfolio does not cover the full amount</b> : <b>Covered — portfolio covers the full amount</b>}
              <p>
                This plan nets {inr(plan.netKept)} after tax and exit load, of the{' '}
                {inr(plan.netKept + plan.shortfall)} you asked for. The remaining{' '}
                {inr(plan.shortfall)} must come from outside investments.
              </p>
            </div>
          )}

          <div className="gt-rows gt-steps">
            {plan.steps.map((st, i) => {
              const isDone = Boolean(doneSteps[st.holdingId])
              return (
                <div key={st.holdingId} className="gt-row" style={{ opacity: isDone ? 0.6 : 1 }}>
                  <button
                    type="button"
                    className={`gt-step-dot${isDone ? ' done' : ''}`}
                    onClick={() => setDoneSteps((p) => ({ ...p, [st.holdingId]: !p[st.holdingId] }))}
                    aria-label={`Mark step ${i + 1} done`}
                  >
                    {isDone ? '✓' : i + 1}
                  </button>
                  <span className="main">
                    <b>
                      {st.bucketLabel ? `${st.bucketLabel} · ` : ''}
                      {st.name}
                    </b>
                    <span>
                      {(() => {
                        const h = holdings.find((x) => x.id === st.holdingId)
                        return h ? `${holdingPickerSub(h, buckets, goals)} · ` : ''
                      })()}
                      Gain ≈ {inr(st.gain)} · tax ≈ {inr(st.tax)}
                      {st.exitLoad > 0 ? ` · exit load ${inr(st.exitLoad)}` : ''}
                      {(st.retirementAmount ?? 0) > 0
                        ? ` · includes ${inr(st.retirementAmount ?? 0)} Retirement money`
                        : ''}{' '}
                      · {st.settlesIn}
                    </span>
                  </span>
                  <span className="amt">
                    <b>{inr(st.amount)}</b>
                    <span>{isDone ? 'Settled' : 'Step ' + (i + 1)}</span>
                  </span>
                </div>
              )
            })}
            {plan.equityUntouched && (
              <div className="gt-row">
                <span className="ic gt-step-check" aria-hidden>✓</span>
                <span className="main">
                  <b>Equity funds untouched</b>
                  <span>Marriage and Retirement stay invested</span>
                </span>
              </div>
            )}
          </div>

          {plan.retirementAmountUsed > 0 && (
            <div className="gt-banner red">
              <b>Includes {inr(plan.retirementAmountUsed)} of Retirement money</b>
              <p>
                This plan uses money allocated to your Retirement goal, as confirmed. Only do this
                if no other holdings are available.
              </p>
            </div>
          )}

          <SlabSelector slabRate={slabRate} onChange={onUpdateSlabRate} />

          {plan.needsRetirementConfirm && (
            <div className="gt-banner red">
              <b>Needs {inr(plan.retirementAmountNeeded)} from Retirement</b>
              <p>
                Your Retirement goal is long-term and excluded by default. Only include it if no other holdings are available.
              </p>
              <button
                type="button"
                className="gt-btn small mt-3"
                onClick={() => setIncludeRetirement(true)}
              >
                Include Retirement holdings
              </button>
            </div>
          )}

          <p className="gt-sub">
            This is a plan, not an order. Nothing is redeemed until you submit it on your AMC or broker.
          </p>

          <div className="flex flex-col gap-2 sm:flex-row">
            {plan.steps[0] && (
              <button
                type="button"
                className="gt-btn"
                onClick={() => onOpenRedeemPreview(plan.steps[0].holdingId)}
              >
                Open redeem preview
              </button>
            )}
            {emergencyGoal && (
              <button
                type="button"
                className="gt-btn ghost"
                onClick={() => onOpenEmergencyGoal(emergencyGoal.id)}
              >
                Emergency goal
              </button>
            )}
          </div>
        </>
      )}
    </div>
  )
}
