import { useMemo } from 'react'
import { inr, localDateString } from '../lib/format'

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
  onGoRetirement,
}: {
  monthlyExpenseToday: number
  expenseIsAssumed?: boolean
  onUpdateMonthlyExpense: (n: number) => void
  retireAge: number
  inflationPct: number
  dateOfBirth: string
  onGoRetirement: () => void
}) {
  const adjusted = useMemo(() => {
    const ageNow = ageOn(dateOfBirth, localDateString())
    const months = Math.max(0, (retireAge - ageNow) * 12)
    return monthlyExpenseToday * Math.pow(1 + inflationPct / 100, months / 12)
  }, [monthlyExpenseToday, retireAge, inflationPct, dateOfBirth])

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-base font-semibold" style={{ color: 'var(--text)' }}>Monthly expenses</h2>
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
