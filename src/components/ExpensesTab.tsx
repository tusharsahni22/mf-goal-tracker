import { useMemo, useState } from 'react'
import { inr, localDateString } from '../lib/format'
import { computeSafeToSpend } from '../lib/safeToSpend'
import { extractSipsFromHoldings, totalMonthlySip } from '../lib/sips'
import { getExcludedSipIds, setSipExcluded } from '../lib/sipMissed'
import type { Holding } from '../lib/types'

function ageOn(dob: string, on: string): number {
  const [by, bm, bd] = dob.split('-').map(Number)
  const [oy, om, od] = on.split('-').map(Number)
  let age = oy - by
  if (om < bm || (om === bm && od < bd)) age -= 1
  return Math.max(0, age)
}

/**
 * Expenses — a real home for the monthly-expense input (previously it only
 * lived inside the Retirement tab). The number here is the SAME one the
 * Retirement tab's withdrawal maths uses — change it here and the verdict
 * updates. v1 is slim on purpose: one input, the inflation-adjusted figure,
 * and a link to the full Retirement plan.
 */
export default function ExpensesTab({
  monthlyExpenseToday,
  expenseIsAssumed = false,
  onUpdateMonthlyExpense,
  retireAge,
  inflationPct,
  dateOfBirth,
  holdings = [],
  onGoRetirement,
}: {
  monthlyExpenseToday: number
  expenseIsAssumed?: boolean
  onUpdateMonthlyExpense: (n: number) => void
  retireAge: number
  inflationPct: number
  dateOfBirth: string
  holdings?: Holding[]
  onGoRetirement: () => void
}) {
  const [takeHome, setTakeHome] = useState<number>(() => {
    try {
      const raw = localStorage.getItem('mf-goal-tracker-take-home')
      if (raw == null || raw.trim() === '') return 85000
      const v = Number(raw)
      return Number.isFinite(v) && v >= 0 ? v : 85000
    } catch {
      return 85000
    }
  })
  const [fixedOutflows, setFixedOutflows] = useState<number | null>(() => {
    try {
      const raw = localStorage.getItem('mf-goal-tracker-fixed-outflows')
      if (raw == null || raw.trim() === '') return null
      const v = Number(raw)
      return Number.isFinite(v) && v >= 0 ? v : null
    } catch {
      return null
    }
  })
  const [purchaseAmt, setPurchaseAmt] = useState(4000)
  const [excludedIds, setExcludedIds] = useState<string[]>(() => getExcludedSipIds())

  const todayIso = localDateString()
  const isMarchPlan = todayIso >= '2027-03-01'
  const detectedSips = useMemo(() => extractSipsFromHoldings(holdings), [holdings])
  const activeSips = useMemo(
    () => detectedSips.filter((s) => !s.holdingId || !excludedIds.includes(s.holdingId)),
    [detectedSips, excludedIds],
  )
  const monthlyInvesting = isMarchPlan ? 50000 : totalMonthlySip(activeSips)
  const safeRes = computeSafeToSpend({ takeHome, monthlyInvesting, fixedOutflows })
  const leftAfterPurchase = safeRes.safe - purchaseAmt

  const updateTakeHome = (v: number) => {
    setTakeHome(v)
    try {
      localStorage.setItem('mf-goal-tracker-take-home', String(v))
    } catch {
      // ignore
    }
  }
  const updateFixed = (v: number | null) => {
    setFixedOutflows(v)
    try {
      if (v == null) localStorage.removeItem('mf-goal-tracker-fixed-outflows')
      else localStorage.setItem('mf-goal-tracker-fixed-outflows', String(v))
    } catch {
      // ignore
    }
  }
  const adjusted = useMemo(() => {
    const ageNow = ageOn(dateOfBirth, localDateString())
    const months = Math.max(0, (retireAge - ageNow) * 12)
    return monthlyExpenseToday * Math.pow(1 + inflationPct / 100, months / 12)
  }, [monthlyExpenseToday, retireAge, inflationPct, dateOfBirth])

  return (
    <div className="space-y-6">
      <div>
        <div className="gt-hero-label">Safe to spend this month</div>
        {!safeRes.isConfigured ? (
          <>
            <div className="gt-hero-num">Not set yet</div>
            <p className="gt-sub mt-1">Enter your fixed outflows (rent + card bills) below to see what is safe to spend.</p>
          </>
        ) : safeRes.isOverCommitted ? (
          <>
            <div className="gt-hero-num" style={{ color: 'var(--red)' }}>₹0</div>
            <p className="mt-1 text-sm font-semibold" style={{ color: 'var(--red)' }}>
              {inr(safeRes.over)} over committed this month
            </p>
          </>
        ) : (
          <>
            <div className="gt-hero-num">{inr(safeRes.safe)}</div>
            <p className="gt-sub mt-1">After SIPs and fixed outflows are taken out.</p>
          </>
        )}

        <div className="gt-rows mt-3">
          <div className="gt-row">
            <span className="main"><b>Take-home pay</b></span>
            <span className="amt"><b>{inr(takeHome)}</b></span>
          </div>
          <div className="gt-row">
            <span className="main">
              <b>SIPs &amp; goal investing</b>
              <span>{isMarchPlan ? 'March plan' : `Detected SIPs (${activeSips.length})`}</span>
            </span>
            <span className="amt"><b>− {inr(monthlyInvesting)}</b></span>
          </div>
          <div className="gt-row">
            <span className="main">
              <b>Rent + card bills</b>
              <span>Fixed outflows</span>
            </span>
            <span className="amt"><b>{fixedOutflows != null ? `− ${inr(fixedOutflows)}` : 'Not set'}</b></span>
          </div>
        </div>
      </div>

      {safeRes.isConfigured && (
        <div>
          <div className="gt-sec-head" style={{ marginTop: 8 }}>
            <h3>Thinking of buying something?</h3>
          </div>
          <div className="text-2xl font-extrabold" style={{ color: 'var(--text)' }}>{inr(purchaseAmt)}</div>
          <input
            type="range"
            min={500}
            max={30000}
            step={500}
            value={purchaseAmt}
            onChange={(e) => setPurchaseAmt(Number(e.target.value))}
            aria-label="What-if purchase amount"
          />
          <div className={`gt-banner ${leftAfterPurchase >= 0 ? 'green' : 'red'}`}>
            <b>
              {leftAfterPurchase >= 0
                ? `Fine — ${inr(leftAfterPurchase)} still left after it`
                : `That eats ${inr(-leftAfterPurchase)} into your goals`}
            </b>
            <p>
              {leftAfterPurchase >= 0
                ? 'No goal is touched.'
                : 'It would come out of this month’s investing. Wait for next month, or trim a SIP knowingly.'}
            </p>
          </div>
        </div>
      )}

      <div className="card p-4 sm:p-5 space-y-4">
        <h2 className="text-base font-semibold" style={{ color: 'var(--text)' }}>Monthly safe-to-spend inputs</h2>
        <div>
          <label htmlFor="take-home-input" className="block text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--muted)' }}>
            Take-home pay (₹/month)
          </label>
          <input
            id="take-home-input"
            type="number"
            min={0}
            step={1000}
            inputMode="numeric"
            value={takeHome}
            onChange={(e) => updateTakeHome(Math.max(0, Number(e.target.value) || 0))}
            className="mt-1.5 w-full rounded-full border px-4 py-2.5 text-base font-semibold"
            style={{ borderColor: 'var(--border)', background: 'var(--row)', color: 'var(--text)' }}
          />
        </div>
        <div>
          <label htmlFor="fixed-outflows-input" className="block text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--muted)' }}>
            Rent + card bills (₹/month)
          </label>
          <input
            id="fixed-outflows-input"
            type="number"
            min={0}
            step={500}
            inputMode="numeric"
            value={fixedOutflows ?? ''}
            placeholder="e.g. 22000"
            onChange={(e) => updateFixed(e.target.value.trim() === '' ? null : Math.max(0, Number(e.target.value) || 0))}
            className="mt-1.5 w-full rounded-full border px-4 py-2.5 text-base font-semibold"
            style={{ borderColor: 'var(--border)', background: 'var(--row)', color: 'var(--text)' }}
          />
        </div>
        {!isMarchPlan && detectedSips.length > 0 && (
          <div>
            <p className="text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--muted)' }}>
              Detected SIPs included ({activeSips.length} of {detectedSips.length})
            </p>
            <div className="gt-rows mt-1">
              {detectedSips.map((s) => {
                const isExcluded = Boolean(s.holdingId && excludedIds.includes(s.holdingId))
                return (
                  <div key={s.id} className="gt-row" style={{ opacity: isExcluded ? 0.55 : 1 }}>
                    <span className="main">
                      <b>{s.name}</b>
                      <span>{isExcluded ? 'Excluded (not a SIP)' : 'Included in committed investing'}</span>
                    </span>
                    <span className="amt"><b>{inr(s.amount)}</b></span>
                    <button
                      type="button"
                      className="gt-btn small ghost"
                      onClick={() => s.holdingId && setExcludedIds(setSipExcluded(s.holdingId, !isExcluded))}
                    >
                      {isExcluded ? 'Include' : 'Exclude'}
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>

      <div>
        <h2 className="text-base font-semibold" style={{ color: 'var(--text)' }}>Retirement monthly expenses</h2>
        <p className="mt-1 text-sm" style={{ color: 'var(--muted)' }}>
          What you spend in a typical month today. The Retirement plan uses this
          number to work out the monthly withdrawal you will need — change it here
          and the verdict updates.
        </p>
      </div>

      <div className="card p-4 sm:p-5">
        <label htmlFor="monthly-expense" className="block text-sm font-semibold" style={{ color: 'var(--text)' }}>
          Monthly expenses today
        </label>
        <div className="mt-2 flex items-center gap-2">
          <span className="text-lg font-bold" style={{ color: 'var(--muted)' }} aria-hidden>₹</span>
          <input
            id="monthly-expense"
            type="number"
            min={0}
            step={1000}
            inputMode="numeric"
            value={expenseIsAssumed ? '' : monthlyExpenseToday}
            placeholder="50000 (assumed)"
            onChange={(e) => onUpdateMonthlyExpense(Math.max(0, Number(e.target.value) || 0))}
            className="min-w-0 flex-1 max-w-xs rounded-xl border px-3 py-2.5 text-base font-semibold"
            style={{ borderColor: 'var(--border-strong)', background: 'var(--input-bg)', color: 'var(--text)' }}
            aria-describedby="monthly-expense-help"
          />
          <span className="shrink-0 whitespace-nowrap text-sm" style={{ color: 'var(--muted)' }}>/ month</span>
        </div>
        {expenseIsAssumed && (
          <p className="mt-2 text-xs font-medium" style={{ color: 'var(--amber)' }}>
            Not set yet — using an assumed {inr(monthlyExpenseToday)}/mo in Retirement. Enter your real monthly spend above.
          </p>
        )}
        <p id="monthly-expense-help" className="mt-2 text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
          Include everything — rent, food, transport, bills, fun. If you are not
          sure, start with your best guess; you can refine it any time.
        </p>
      </div>

      <div className="card p-4 sm:p-5">
        <p className="text-sm font-semibold" style={{ color: 'var(--text)' }}>What that becomes by retirement</p>
        <p className="mt-2 text-2xl font-bold" style={{ color: 'var(--text)' }}>
          {inr(adjusted)}
          <span className="text-sm font-medium" style={{ color: 'var(--muted)' }}> / month at age {retireAge}</span>
        </p>
        <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
          {inr(monthlyExpenseToday)}/mo today, grown at {inflationPct}% inflation a year
          until age {retireAge}. Prices rise — the same lifestyle costs more later.
          This is the withdrawal the Retirement plan tests your corpus against.
        </p>
        <button type="button" onClick={onGoRetirement} className="btn-primary mt-4">
          See it in the Retirement plan →
        </button>
      </div>
    </div>
  )
}
