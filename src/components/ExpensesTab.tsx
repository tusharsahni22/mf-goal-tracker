import { useEffect, useMemo, useRef, useState } from 'react'
import { inr, localDateString } from '../lib/format'
import { computeSafeToSpend } from '../lib/safeToSpend'
import { parseMoneyInput } from '../lib/plannerInputs'
import type { EffectivePlanner } from '../lib/plannerSettings'
import type { PlannerSettings } from '../lib/types'
import { extractSipsFromHoldings } from '../lib/sips'
import { march2027PlanActive, plannedMonthlyInvesting } from '../lib/buyList'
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
  planner,
  onUpdatePlanner,
  excludedSipIds,
  onUpdateExcludedSipIds,
  monthlyExpenseToday,
  expenseIsAssumed = false,
  onUpdateMonthlyExpense,
  retireAge,
  inflationPct,
  dateOfBirth,
  holdings = [],
  onGoRetirement,
  onGoSips,
}: {
  /** Planner inputs from AppState — synced + backed up (fault 42). */
  planner: EffectivePlanner
  onUpdatePlanner: (patch: Partial<PlannerSettings>) => void
  excludedSipIds: string[]
  onUpdateExcludedSipIds: (ids: string[]) => void
  monthlyExpenseToday: number
  expenseIsAssumed?: boolean
  onUpdateMonthlyExpense: (n: number) => void
  retireAge: number
  inflationPct: number
  dateOfBirth: string
  holdings?: Holding[]
  onGoRetirement: () => void
  onGoSips?: () => void
}) {
  // Shared planner inputs from AppState (fault 42): rent + card bills and
  // monthly expenses are enterable right here, and every screen reads the
  // same synced values.
  const takeHome = planner.takeHome
  const fixedOutflows = planner.fixedOutflows
  const [editing, setEditing] = useState<'takeHome' | 'fixed' | null>(null)
  const [editDraft, setEditDraft] = useState('')
  const [editError, setEditError] = useState<string | null>(null)
  const [showSipNote, setShowSipNote] = useState(false)
  const [purchaseAmt, setPurchaseAmt] = useState(4000)
  const [expenseDraft, setExpenseDraft] = useState<string | null>(null)
  const [expenseError, setExpenseError] = useState<string | null>(null)
  const excludedIds = excludedSipIds

  const todayIso = localDateString()
  // ₹50,000 plan only inside its Mar 2027 – Feb 2029 window (fault 24).
  const isMarchPlan = march2027PlanActive(todayIso)
  const detectedSips = useMemo(() => extractSipsFromHoldings(holdings), [holdings])
  const activeSips = useMemo(
    () => detectedSips.filter((s) => !s.holdingId || !excludedIds.includes(s.holdingId)),
    [detectedSips, excludedIds],
  )
  const monthlyInvesting = plannedMonthlyInvesting(activeSips, todayIso)
  const safeRes = computeSafeToSpend({ takeHome, monthlyInvesting, fixedOutflows })
  const leftAfterPurchase = safeRes.safe - purchaseAmt

  const updateTakeHome = (v: number) => onUpdatePlanner({ takeHome: v })
  const updateFixed = (v: number | null) => onUpdatePlanner({ fixedOutflows: v })

  const openEdit = (which: 'takeHome' | 'fixed') => {
    setEditing(which)
    setEditDraft(which === 'takeHome' ? String(takeHome) : fixedOutflows != null ? String(fixedOutflows) : '')
    setEditError(null)
  }
  const saveEdit = () => {
    if (!editing) return
    const label = editing === 'takeHome' ? 'take-home pay' : 'rent + card bills'
    const parsed = parseMoneyInput(editDraft, label)
    if (!parsed.ok) {
      setEditError(parsed.error)
      return
    }
    if (editing === 'takeHome') updateTakeHome(parsed.value)
    else updateFixed(parsed.value)
    setEditing(null)
    setEditError(null)
  }
  const adjusted = useMemo(() => {
    const ageNow = ageOn(dateOfBirth, localDateString())
    const months = Math.max(0, (retireAge - ageNow) * 12)
    return monthlyExpenseToday * Math.pow(1 + inflationPct / 100, months / 12)
  }, [monthlyExpenseToday, retireAge, inflationPct, dateOfBirth])

  return (
    <div className="space-y-6" style={{ paddingBottom: 120 }}>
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
          <button
            type="button"
            className="gt-row"
            onClick={() => openEdit('takeHome')}
            aria-label={`Take-home pay ${inr(takeHome)}. Click to edit.`}
          >
            <span className="main">
              <b>Take-home pay</b>
              <span>{planner.takeHomeIsAssumed ? 'Assumed — click to enter yours' : 'Click to edit'}</span>
            </span>
            <span className="amt"><b>{inr(takeHome)}</b></span>
            <span aria-hidden style={{ color: 'var(--muted)', fontSize: 18, lineHeight: 1 }}>›</span>
          </button>
          <button
            type="button"
            className="gt-row"
            onClick={() => setShowSipNote((v) => !v)}
            aria-expanded={showSipNote}
            aria-label={`SIPs and goal investing ${inr(monthlyInvesting)}, detected automatically. Click for details.`}
          >
            <span className="main">
              <b>SIPs &amp; goal investing</b>
              <span>{isMarchPlan ? 'March 2027 plan (to Feb 2029)' : `Detected SIPs (${activeSips.length})`}</span>
            </span>
            <span className="amt"><b>− {inr(monthlyInvesting)}</b></span>
            <span aria-hidden style={{ color: 'var(--muted)', fontSize: 18, lineHeight: 1 }}>›</span>
          </button>
          {showSipNote && (
            <div className="gt-banner" style={{ marginTop: 8 }}>
              <p>
                This is detected from your SIPs — it is not typed in, so there is
                nothing to edit here. It changes on its own when your SIPs change.
              </p>
              {onGoSips && (
                <button type="button" className="gt-btn" onClick={onGoSips}>
                  See my SIPs
                </button>
              )}
            </div>
          )}
          <button
            type="button"
            className="gt-row"
            onClick={() => openEdit('fixed')}
            aria-label={`Rent plus card bills ${fixedOutflows != null ? inr(fixedOutflows) : 'not set'}. Click to edit.`}
          >
            <span className="main">
              <b>Rent + card bills</b>
              <span>Fixed outflows · click to edit</span>
            </span>
            <span className="amt"><b>{fixedOutflows != null ? `− ${inr(fixedOutflows)}` : 'Not set'}</b></span>
            <span aria-hidden style={{ color: 'var(--muted)', fontSize: 18, lineHeight: 1 }}>›</span>
          </button>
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
        <MoneyField
          id="take-home-input"
          label="Take-home pay (₹/month)"
          value={takeHome}
          placeholder="e.g. 88000"
          errorLabel="take-home pay"
          onSave={updateTakeHome}
        />
        <MoneyField
          id="fixed-outflows-input"
          label="Rent + card bills (₹/month)"
          value={fixedOutflows}
          placeholder="e.g. 22000"
          errorLabel="rent + card bills"
          onSave={updateFixed}
        />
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
                      <span>
                        {isExcluded ? 'Excluded (not a SIP)' : 'Included in committed investing'}
                        {s.instalmentAmount != null && s.instalmentAmount !== s.amount
                          ? ` · ${inr(s.instalmentAmount)} per instalment`
                          : ''}
                      </span>
                    </span>
                    <span className="amt"><b>{inr(s.amount)}</b></span>
                    <button
                      type="button"
                      className="gt-btn small ghost"
                      onClick={() =>
                        s.holdingId &&
                        onUpdateExcludedSipIds(
                          isExcluded
                            ? excludedIds.filter((id) => id !== s.holdingId)
                            : [...excludedIds, s.holdingId],
                        )
                      }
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
            type="text"
            inputMode="numeric"
            value={expenseDraft ?? (expenseIsAssumed ? '' : String(monthlyExpenseToday))}
            placeholder="50000 (assumed)"
            onChange={(e) => {
              setExpenseDraft(e.target.value)
              setExpenseError(null)
            }}
            className="min-w-0 flex-1 max-w-xs rounded-xl border px-3 py-2.5 text-base font-semibold"
            style={{ borderColor: 'var(--border-strong)', background: 'var(--input-bg)', color: 'var(--text)' }}
            aria-describedby="monthly-expense-help"
          />
          <span className="shrink-0 whitespace-nowrap text-sm" style={{ color: 'var(--muted)' }}>/ month</span>
        </div>
        {expenseIsAssumed && expenseDraft == null && (
          <p className="mt-2 text-xs font-medium" style={{ color: 'var(--amber)' }}>
            Not set yet — using an assumed {inr(monthlyExpenseToday)}/mo in Retirement. Enter your real monthly spend above.
          </p>
        )}
        {expenseError && (
          <p role="alert" className="mt-2 text-sm font-medium" style={{ color: 'var(--red)' }}>
            {expenseError}
          </p>
        )}
        {expenseDraft != null && (
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-primary text-sm"
              style={{ minHeight: 44 }}
              onClick={() => {
                const parsed = parseMoneyInput(expenseDraft, 'monthly expenses')
                if (!parsed.ok) {
                  setExpenseError(parsed.error)
                  return
                }
                onUpdateMonthlyExpense(parsed.value)
                setExpenseDraft(null)
                setExpenseError(null)
              }}
            >
              Save monthly expenses
            </button>
            <button
              type="button"
              className="gt-btn ghost text-sm"
              style={{ minHeight: 44 }}
              onClick={() => {
                setExpenseDraft(null)
                setExpenseError(null)
              }}
            >
              Cancel
            </button>
          </div>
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

      {editing && (
        <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-label={editing === 'takeHome' ? 'Edit take-home pay' : 'Edit rent plus card bills'}>
          <button
            type="button"
            className="sheet-backdrop absolute inset-0 h-full w-full bg-black/60"
            aria-label="Cancel editing"
            onClick={() => setEditing(null)}
          />
          <div
            className="gt-sheet-panel relative z-10 w-full max-w-md rounded-t-[32px] border-t px-5 pb-6 pt-3 sm:rounded-[32px] sm:border"
            style={{ background: 'var(--surface)', borderColor: 'var(--border)', maxHeight: '88dvh', overflowY: 'auto' }}
          >
            <div className="mx-auto mb-4 h-[5px] w-11 rounded-full sm:hidden" style={{ background: 'var(--border)' }} aria-hidden />
            <h3 className="text-[19px] font-bold tracking-tight" style={{ color: 'var(--text)' }}>
              {editing === 'takeHome' ? 'Take-home pay' : 'Rent + card bills'}
            </h3>
            <p className="gt-sub mt-1">
              {editing === 'takeHome'
                ? 'What lands in your account each month, after tax. Safe to spend updates as soon as you save.'
                : 'Your fixed monthly outflows — rent, card bills and anything else that must be paid. Safe to spend updates as soon as you save.'}
            </p>
            <label
              htmlFor="expenses-edit-input"
              className="mt-4 block text-xs font-bold uppercase tracking-wide"
              style={{ color: 'var(--muted)' }}
            >
              {editing === 'takeHome' ? 'Take-home pay (₹/month)' : 'Rent + card bills (₹/month)'}
            </label>
            <input
              id="expenses-edit-input"
              type="text"
              inputMode="numeric"
              autoFocus
              value={editDraft}
              placeholder={editing === 'takeHome' ? 'e.g. 88000' : 'e.g. 8500'}
              onChange={(e) => {
                setEditDraft(e.target.value)
                setEditError(null)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') saveEdit()
                if (e.key === 'Escape') setEditing(null)
              }}
              aria-invalid={editError != null}
              aria-describedby={editError ? 'expenses-edit-error' : undefined}
              className="mt-1.5 w-full rounded-full border px-4 text-base font-semibold"
              style={{
                borderColor: editError ? 'var(--red)' : 'var(--border)',
                background: 'var(--row)',
                color: 'var(--text)',
                minHeight: 48,
              }}
            />
            {editError && (
              <p id="expenses-edit-error" className="mt-2 text-sm font-medium" style={{ color: 'var(--red)' }}>
                {editError}
              </p>
            )}
            <div className="gt-sheet-actions">
            <div className="gt-btn-row flex gap-2">
              <button type="button" className="gt-btn ghost" onClick={() => setEditing(null)}>
                Cancel
              </button>
              <button type="button" className="gt-btn" onClick={saveEdit}>
                Save
              </button>
            </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * Bottom-section money field. Keeps a text draft while typing (so the
 * field can be cleared and retyped), saves valid values immediately
 * through the same shared state as the row edit sheets, and shows a
 * plain error instead of saving when the input is empty/invalid.
 */
function MoneyField({
  id,
  label,
  value,
  placeholder,
  errorLabel,
  onSave,
}: {
  id: string
  label: string
  value: number | null
  placeholder: string
  errorLabel: string
  onSave: (v: number) => void
}) {
  const [draft, setDraft] = useState(value != null ? String(value) : '')
  const [error, setError] = useState<string | null>(null)
  const focused = useRef(false)

  // Stay in sync when the value changes elsewhere (row edit sheet).
  useEffect(() => {
    if (!focused.current) setDraft(value != null ? String(value) : '')
  }, [value])

  return (
    <div>
      <label htmlFor={id} className="block text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--muted)' }}>
        {label}
      </label>
      <input
        id={id}
        type="text"
        inputMode="numeric"
        value={draft}
        placeholder={placeholder}
        onFocus={() => {
          focused.current = true
        }}
        onChange={(e) => {
          setDraft(e.target.value)
          const parsed = parseMoneyInput(e.target.value, errorLabel)
          if (parsed.ok) {
            setError(null)
            onSave(parsed.value)
          }
        }}
        onBlur={() => {
          focused.current = false
          const parsed = parseMoneyInput(draft, errorLabel)
          if (!parsed.ok) {
            setError(parsed.error)
            setDraft(value != null ? String(value) : '')
          } else {
            setError(null)
            setDraft(String(parsed.value))
          }
        }}
        aria-invalid={error != null}
        aria-describedby={error ? `${id}-error` : undefined}
        className="mt-1.5 w-full rounded-full border px-4 text-base font-semibold"
        style={{
          borderColor: error ? 'var(--red)' : 'var(--border)',
          background: 'var(--row)',
          color: 'var(--text)',
          minHeight: 48,
        }}
      />
      {error && (
        <p id={`${id}-error`} className="mt-2 text-sm font-medium" style={{ color: 'var(--red)' }}>
          {error}
        </p>
      )}
    </div>
  )
}
