import { useMemo, useState } from 'react'
import type { Expense } from '../lib/types'
import { EXPENSE_CATEGORIES } from '../lib/types'
import { categoryTotals, currentMonth, expensesInMonth, monthLabel, recentMonths, totalFor } from '../lib/expenses'
import { inr, uid } from '../lib/format'

/**
 * Expense Tracker — InvestApps' free Expense Tracker, local-only.
 * Add expenses by category + month, monthly totals, category breakdown,
 * budget vs actual per category. Everything is stored in localStorage with
 * the rest of the tracker state; nothing leaves the browser.
 */
export default function ExpensesTab({
  expenses,
  budgets,
  onUpdateExpenses,
  onUpdateBudgets,
}: {
  expenses: Expense[]
  budgets: Record<string, number>
  onUpdateExpenses: (e: Expense[]) => void
  onUpdateBudgets: (b: Record<string, number>) => void
}) {
  const [month, setMonth] = useState(currentMonth())
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10))
  const [category, setCategory] = useState<string>('Groceries')
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [budgetDraft, setBudgetDraft] = useState<Record<string, string>>({})

  const inMonth = useMemo(() => expensesInMonth(expenses, month), [expenses, month])
  const total = totalFor(inMonth)
  const cats = useMemo(() => categoryTotals(inMonth, budgets), [inMonth, budgets])
  const months = useMemo(() => recentMonths(currentMonth(), 6), [])
  const history = useMemo(
    () => months.map((m) => ({ month: m, total: totalFor(expensesInMonth(expenses, m)) })).reverse(),
    [expenses, months],
  )
  const maxMonthTotal = Math.max(1, ...history.map((h) => h.total))

  const addExpense = () => {
    const amt = parseFloat(amount)
    if (!date || !Number.isFinite(amt) || amt <= 0) return
    onUpdateExpenses([
      ...expenses,
      { id: uid('exp'), date, category, amount: Math.round(amt * 100) / 100, note: note.trim() || undefined },
    ])
    setAmount('')
    setNote('')
  }

  const setBudget = (cat: string, value: string) => {
    const n = parseFloat(value)
    const next = { ...budgets }
    if (Number.isFinite(n) && n > 0) next[cat] = n
    else delete next[cat]
    onUpdateBudgets(next)
  }

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Expense Tracker</h2>
            <p className="mt-1 text-xs text-slate-500">
              Local only — expenses never leave this browser. Add what you spent, set a monthly budget per
              category, and see where the month stands.
            </p>
          </div>
          <label className="text-xs font-medium text-slate-500">
            Month
            <input
              type="month"
              value={month}
              onChange={(e) => setMonth(e.target.value || currentMonth())}
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:w-auto"
            />
          </label>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3">
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Spent in {monthLabel(month)}</p>
            <p className="mt-1 text-xl font-bold text-slate-900">{inr(total)}</p>
            <p className="text-xs text-slate-500">{inMonth.length} expense{inMonth.length === 1 ? '' : 's'}</p>
          </div>
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Budgeted (categories with a budget)</p>
            <p className="mt-1 text-xl font-bold text-slate-900">
              {inr(cats.reduce((s, c) => s + (c.budget ?? 0), 0))}
            </p>
            <p className="text-xs text-slate-500">
              {cats.filter((c) => c.budget != null).length} categor{cats.filter((c) => c.budget != null).length === 1 ? 'y' : 'ies'} budgeted
            </p>
          </div>
        </div>

        {/* Add expense — full-width button on mobile */}
        <div className="mt-4 rounded-xl bg-slate-50 p-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Add an expense</p>
          <div className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="text-xs font-medium text-slate-500">
              Date
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </label>
            <label className="text-xs font-medium text-slate-500">
              Category
              <select value={category} onChange={(e) => setCategory(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
                {EXPENSE_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
            <label className="text-xs font-medium text-slate-500">
              Amount (₹)
              <input type="number" min={0} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="e.g. 850" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </label>
            <label className="text-xs font-medium text-slate-500">
              Note (optional)
              <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. BigBasket" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </label>
          </div>
          <button onClick={addExpense} disabled={!amount} className="mt-3 w-full rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 sm:w-auto">
            Add expense
          </button>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h3 className="text-base font-semibold text-slate-900">Category breakdown — {monthLabel(month)}</h3>
        {cats.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">
            Nothing recorded for this month yet. Add your first expense above — categories and budgets will
            appear here.
          </p>
        ) : (
          <div className="mt-3 space-y-3">
            {cats.map((c) => {
              const over = c.budget != null && c.total > c.budget
              const w = c.budget ? Math.min(100, (c.total / c.budget) * 100) : 100
              return (
                <div key={c.category} className="rounded-xl border border-slate-200 p-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="font-semibold text-slate-900">
                      {c.category} <span className="text-xs font-normal text-slate-500">· {c.count} expense{c.count === 1 ? '' : 's'}</span>
                    </p>
                    <p className={`font-bold ${over ? 'text-rose-600' : ''}`}>{inr(c.total)}</p>
                  </div>
                  <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-200">
                    <div className={`h-full rounded-full ${over ? 'bg-rose-500' : 'bg-indigo-600'}`} style={{ width: `${w}%` }} />
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span>Budget / mo:</span>
                    <span className="flex items-center gap-1">
                      ₹
                      <input
                        type="number"
                        min={0}
                        placeholder="not set"
                        value={budgetDraft[c.category] ?? (c.budget != null ? String(c.budget) : '')}
                        onChange={(e) => setBudgetDraft({ ...budgetDraft, [c.category]: e.target.value })}
                        onBlur={(e) => setBudget(c.category, e.target.value)}
                        className="w-24 rounded-md border border-slate-300 px-2 py-1 text-right text-sm"
                        aria-label={`Monthly budget for ${c.category}`}
                      />
                    </span>
                    {c.budget != null && (
                      <span className={over ? 'font-semibold text-rose-600' : ''}>
                        {over ? `Over budget by ${inr(c.total - c.budget)}` : `${inr(c.budget - c.total)} left of ${inr(c.budget)}`}
                      </span>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h3 className="text-base font-semibold text-slate-900">Last 6 months</h3>
        <div className="mt-3 space-y-2">
          {history.map((h) => (
            <div key={h.month} className="flex items-center gap-3 text-sm">
              <span className="w-28 shrink-0 text-xs text-slate-500">{monthLabel(h.month)}</span>
              <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-slate-200">
                <div className="h-full rounded-full bg-indigo-600" style={{ width: `${Math.max(2, (h.total / maxMonthTotal) * 100)}%` }} />
              </div>
              <span className="w-20 shrink-0 text-right font-semibold">{inr(h.total)}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h3 className="text-base font-semibold text-slate-900">Expenses — {monthLabel(month)}</h3>
        {inMonth.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">No expenses in this month.</p>
        ) : (
          <div className="mt-3 space-y-2">
            {inMonth.map((e) => (
              <div key={e.id} className="flex items-start justify-between gap-3 rounded-xl border border-slate-200 p-3">
                <div className="min-w-0">
                  <p className="font-semibold text-slate-900">
                    {e.category} <span className="text-xs font-normal text-slate-500">· {e.date}</span>
                  </p>
                  {e.note && <p className="truncate text-xs text-slate-500">{e.note}</p>}
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <span className="font-bold">{inr(e.amount)}</span>
                  <button
                    onClick={() => onUpdateExpenses(expenses.filter((x) => x.id !== e.id))}
                    className="text-xs font-medium text-rose-600"
                    aria-label={`Delete ${e.category} expense of ${inr(e.amount)}`}
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
