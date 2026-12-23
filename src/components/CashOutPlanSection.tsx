import { useMemo, useState } from 'react'
import { planCashOut } from '../lib/cashout'
import SlabSelector from './SlabSelector'
import { fmtDate, inr, monthsUntil } from '../lib/format'
import type { Allocations, Bucket, Goal, Holding } from '../lib/types'
import { holdingPickerSub } from '../lib/pickerLabels'

interface CashOutPlanSectionProps {
  goal: Goal
  goals: Goal[]
  holdings: Holding[]
  allocations: Allocations
  buckets: Bucket[]
  slabRate: number
  onUpdateSlabRate: (r: number) => void
  cashOutDone: Record<string, Record<string, boolean>>
  onUpdateCashOutDone: (next: Record<string, Record<string, boolean>>) => void
  onLinkFunds?: () => void
}

export default function CashOutPlanSection({
  goal,
  goals,
  holdings,
  allocations,
  buckets,
  slabRate,
  onUpdateSlabRate,
  cashOutDone,
  onUpdateCashOutDone,
  onLinkFunds,
}: CashOutPlanSectionProps) {
  const [splitAcrossFy, setSplitAcrossFy] = useState(false)
  const [copied, setCopied] = useState(false)
  // Step ticks live in AppState (fault 46): synced, backed up, cleared
  // on sign-out/restore with everything else.
  const doneSteps = cashOutDone[goal.id] ?? {}
  const toggleStep = (holdingId: string) => {
    onUpdateCashOutDone({
      ...cashOutDone,
      [goal.id]: { ...doneSteps, [holdingId]: !doneSteps[holdingId] },
    })
  }
  const resetSteps = () => {
    const next = { ...cashOutDone }
    delete next[goal.id]
    onUpdateCashOutDone(next)
  }

  const plan = useMemo(
    () =>
      planCashOut({
        goal,
        holdings,
        allocations,
        buckets,
        splitAcrossFy,
        slabRate,
      }),
    [goal, holdings, allocations, buckets, splitAcrossFy, slabRate],
  )

  const monthsLeft = monthsUntil(goal.targetDate)
  const dueMonth = new Date(`${goal.targetDate}T00:00:00`).toLocaleDateString('en-IN', { month: 'long' })
  const nextUndone = plan.steps.find((s) => !doneSteps[s.holdingId])

  const handleShare = async () => {
    const lines = [
      `Cash-out plan — ${goal.name} (due ${fmtDate(goal.targetDate)})`,
      `Ready: ${inr(plan.readyToWithdraw)} · Shortfall: ${inr(plan.shortfall)}`,
      ...plan.steps.map(
        (s, i) =>
          `${i + 1}. ${s.name}: ${inr(s.amount)} · tax ≈ ${inr(s.tax)}`,
      ),
      `Total tax ≈ ${inr(plan.totalTax)} · Exit load ≈ ${inr(plan.totalExitLoad)} · Net kept after tax and exit load: ${inr(plan.netKept)}`,
    ]
    try {
      await navigator.clipboard.writeText(lines.join('\n'))
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2500)
    } catch {
      // ignore clipboard restrictions
    }
  }

  if (plan.readyToWithdraw <= 0) {
    return (
      <div className="pt-2">
        <p className="gt-sub">No holdings linked to {goal.name} yet.</p>
        {onLinkFunds && (
          <button type="button" className="gt-btn ghost small mt-3" onClick={onLinkFunds}>
            Link holdings to this goal →
          </button>
        )}
      </div>
    )
  }

  return (
    <div className="pt-1">
      <p className="gt-sub">
        Due {fmtDate(goal.targetDate)} · {monthsLeft} month{monthsLeft === 1 ? '' : 's'} left — exact steps to redeem.
      </p>

      <div className="gt-kpi-pair">
        <div className="gt-kpi">
          <span>Ready to withdraw</span>
          <b>{inr(plan.readyToWithdraw)}</b>
        </div>
        <div className="gt-kpi">
          <span>Still short</span>
          <b>{inr(plan.shortfall)}</b>
        </div>
      </div>

      {plan.shortfall > 0 && (
        <div className="gt-banner amber">
          <b>Shortfall of {inr(plan.shortfall)}</b>
          <p>
            Your linked holdings cover {inr(plan.readyToWithdraw)} of {inr(goal.targetAmount)}. The remaining{' '}
            {inr(plan.shortfall)} needs to come from bank/FD or family — this plan only redeems what exists.
          </p>
        </div>
      )}

      <div className="gt-seg" role="tablist" aria-label="Financial year split">
        <button
          type="button"
          className={!splitAcrossFy ? 'on' : ''}
          onClick={() => setSplitAcrossFy(false)}
        >
          All in {dueMonth}
        </button>
        <button
          type="button"
          className={splitAcrossFy ? 'on' : ''}
          onClick={() => setSplitAcrossFy(true)}
        >
          Split across FYs
        </button>
      </div>

      <SlabSelector slabRate={slabRate} onChange={onUpdateSlabRate} />

      <div className={`gt-banner ${plan.totalTax <= 0 ? 'green' : 'gold'}`}>
        <b>
          {plan.allDebt
            ? `FY split saves ₹0 — tax ≈ ${inr(plan.totalTax)} either way`
            : `Estimated tax ≈ ${inr(plan.totalTax)}${plan.fySaving > 0 ? ` · split saves ${inr(plan.fySaving)}` : ''}`}
        </b>
        <p>
          {plan.fyNote} Grossed up so net kept after tax and exit load is {inr(plan.netKept)}.
        </p>
      </div>

      <div className="gt-rows gt-steps" style={{ marginTop: 10 }}>
        {plan.steps.map((st, i) => {
          const isDone = Boolean(doneSteps[st.holdingId])
          return (
            <div key={st.holdingId} className="gt-row" style={{ opacity: isDone ? 0.6 : 1 }}>
              <button
                type="button"
                className={`gt-step-dot${isDone ? ' done' : ''}`}
                onClick={() => toggleStep(st.holdingId)}
                aria-label={`Mark step ${i + 1} ${isDone ? 'undone' : 'done'}`}
              >
                {isDone ? '✓' : i + 1}
              </button>
              <span className="main">
                <b>
                  {st.name}
                </b>
                <span>
                  {(() => {
                    const h = holdings.find((x) => x.id === st.holdingId)
                    return h ? `${holdingPickerSub(h, buckets, goals)} · ` : ''
                  })()}
                  Gain {inr(st.gain)} · {st.settlesIn}
                </span>
                <span>
                  Tax ≈ {inr(st.tax)}
                  {st.estimated ? ' (estimated)' : ''}
                  {st.exitLoad > 0 ? ` · Exit load ${inr(st.exitLoad)}` : ''}
                </span>
              </span>
              <span className="amt">
                <b>{inr(st.amount)}</b>
                <span>{isDone ? 'Settled' : 'Pending'}</span>
              </span>
            </div>
          )
        })}
        <div className="gt-row">
          <span className="ic gt-step-check" aria-hidden>✓</span>
          <span className="main">
            <b>Net kept after tax</b>
            <span>Total tax ≈ {inr(plan.totalTax)}</span>
          </span>
          <span className="amt">
            <b>{inr(plan.netKept)}</b>
          </span>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        {nextUndone ? (
          <button
            type="button"
            className="gt-btn small"
            onClick={() => toggleStep(nextUndone.holdingId)}
          >
            Mark step {plan.steps.indexOf(nextUndone) + 1} done
          </button>
        ) : (
          <button type="button" className="gt-btn small ghost" onClick={resetSteps}>
            Reset plan
          </button>
        )}
        <button type="button" className="gt-btn small ghost" onClick={() => void handleShare()}>
          {copied ? 'Copied plan ✓' : 'Share plan'}
        </button>
      </div>
    </div>
  )
}
