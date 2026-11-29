import type { Expense } from './types'

/** YYYY-MM for a YYYY-MM-DD date. */
export function monthOf(date: string): string {
  return date.slice(0, 7)
}

/** Current month as YYYY-MM (local time). */
export function currentMonth(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

export function expensesInMonth(expenses: Expense[], month: string): Expense[] {
  return expenses
    .filter((e) => monthOf(e.date) === month)
    .sort((a, b) => b.date.localeCompare(a.date))
}

export function totalFor(expenses: Expense[]): number {
  return expenses.reduce((s, e) => s + e.amount, 0)
}

export interface CategoryTotal {
  category: string
  total: number
  count: number
  budget: number | null
}

export function categoryTotals(
  expenses: Expense[],
  budgets: Record<string, number> = {},
): CategoryTotal[] {
  const map = new Map<string, { total: number; count: number }>()
  for (const e of expenses) {
    const row = map.get(e.category) ?? { total: 0, count: 0 }
    row.total += e.amount
    row.count += 1
    map.set(e.category, row)
  }
  return [...map.entries()]
    .map(([category, v]) => ({
      category,
      total: v.total,
      count: v.count,
      budget: budgets[category] != null ? budgets[category] : null,
    }))
    .sort((a, b) => b.total - a.total)
}

/** Last N months (YYYY-MM), newest first, including the given month. */
export function recentMonths(month: string, n: number): string[] {
  const [y, m] = month.split('-').map(Number)
  const out: string[] = []
  for (let i = 0; i < n; i++) {
    const d = new Date(y, m - 1 - i, 1)
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`)
  }
  return out
}

export function monthLabel(month: string): string {
  const d = new Date(month + '-01T00:00:00')
  if (Number.isNaN(d.getTime())) return month
  return d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
}
