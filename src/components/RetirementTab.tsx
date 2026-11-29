import { useMemo, useState } from 'react'
import type { Allocations, Goal, Holding } from '../lib/types'
import { computeGoalStats } from '../lib/goals'
import { projectRange, projectValue } from '../lib/analysis'
import { fmtDate, inr, inrShort, pct } from '../lib/format'

/**
 * Retirement Planner — InvestApps' fourth app, as a dedicated tab.
 * Works off the user's own Retirement goal (target amount + date, both
 * user-entered). Current pot = value allocated to that goal. Year-by-year
 * projection at 8% / 11% / 14% on the current pot + planned SIP. All illustrative.
 */
export default function RetirementTab({
  goals,
  holdings,
  allocations,
  onUpdateGoals,
}: {
  goals: Goal[]
  holdings: Holding[]
  allocations: Allocations
  onUpdateGoals: (goals: Goal[]) => void
}) {
  const goal = goals.find((g) => g.id === 'goal-retirement') ?? goals.find((g) => /retire/i.test(g.name))
  const stats = useMemo(() => computeGoalStats(goals, holdings, allocations), [goals, holdings, allocations])
  const s = goal ? stats.find((x) => x.goal.id === goal.id) : undefined

  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<Goal | null>(null)

  if (!goal || !s) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-base font-semibold text-slate-900">Retirement Planner</h2>
        <p className="mt-2 text-sm text-slate-600">
          No Retirement goal exists yet — create one on the Goals tab (name it Retirement, set your
          own target amount and date) and this planner will appear here.
        </p>
      </div>
    )
  }

  const sip = goal.monthlySip ?? 0
  const yearsLeft = Math.max(0, Math.ceil(s.monthsLeft / 12))
  const range = projectRange(s.current, sip, s.monthsLeft)
  const shortfall = Math.max(0, goal.targetAmount - range.expected)
  const startYear = new Date().getFullYear()

  // Year-by-year: value at the end of each year, at the planned SIP.
  const rows = useMemo(() => {
    const out: { year: number; age: number; at8: number; at11: number; at14: number }[] = []
    for (let y = 1; y <= yearsLeft; y++) {
      const months = y * 12
      out.push({
        year: startYear + y,
        age: 26 + y, // born Jul 2000 — age at year-end is approx. (26 in 2026)
        at8: projectValue(s.current, sip, months, 0.08),
        at11: projectValue(s.current, sip, months, 0.11),
        at14: projectValue(s.current, sip, months, 0.14),
      })
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [yearsLeft, s.current, sip])

  const saveEdit = () => {
    if (!draft || draft.targetAmount <= 0 || !draft.targetDate) return
    onUpdateGoals(goals.map((g) => (g.id === draft.id ? draft : g)))
    setEditing(false)
    setDraft(null)
  }

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Retirement Planner — age 50</h2>
            <p className="mt-1 text-xs text-slate-500">
              Target {inr(goal.targetAmount)} by {fmtDate(goal.targetDate)} · {s.monthsLeft} months left ·
              current pot is everything allocated to Retirement ({s.holdingCount} holdings).
            </p>
          </div>
          <button
            onClick={() => { setEditing((v) => !v); setDraft({ ...goal }) }}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Edit target
          </button>
        </div>

        {editing && draft && (
          <div className="mt-4 grid gap-3 rounded-xl bg-slate-50 p-3 sm:grid-cols-3">
            <label className="text-xs font-medium text-slate-500">
              Target amount (₹)
              <input type="number" value={draft.targetAmount} onChange={(e) => setDraft({ ...draft, targetAmount: Number(e.target.value) })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </label>
            <label className="text-xs font-medium text-slate-500">
              Target date (age 50 = 22 Jul 2050)
              <input type="date" value={draft.targetDate} onChange={(e) => setDraft({ ...draft, targetDate: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </label>
            <label className="text-xs font-medium text-slate-500">
              Planned monthly SIP (₹/mo)
              <input type="number" value={draft.monthlySip ?? 0} onChange={(e) => setDraft({ ...draft, monthlySip: Number(e.target.value) || 0 })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </label>
            <div className="flex gap-2 sm:col-span-3">
              <button onClick={saveEdit} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white">Save</button>
              <button onClick={() => { setEditing(false); setDraft(null) }} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700">Cancel</button>
            </div>
          </div>
        )}

        <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Current pot</p>
            <p className="mt-1 text-lg font-bold text-slate-900">{inr(s.current)}</p>
            <p className="text-xs text-slate-500">Invested {inr(s.invested)}</p>
          </div>
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Progress</p>
            <p className="mt-1 text-lg font-bold text-slate-900">{pct(s.progressPct)}</p>
            <p className="text-xs text-slate-500">of {inrShort(goal.targetAmount)} target</p>
          </div>
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Gap</p>
            <p className="mt-1 text-lg font-bold text-rose-600">{inr(s.gap)}</p>
            <p className="text-xs text-slate-500">still to fund</p>
          </div>
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs text-slate-500">SIP needed / mo*</p>
            <p className="mt-1 text-lg font-bold text-slate-900">{s.gap > 0 ? inr(s.sipAt10) : '—'}</p>
            <p className="text-xs text-slate-500">at 10% p.a. · planned {sip > 0 ? inr(sip) : '₹0'}</p>
          </div>
        </div>

        <div className="mt-4">
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200">
            <div className="h-full rounded-full bg-indigo-600" style={{ width: `${Math.min(100, Math.max(0, s.progressPct))}%` }} />
          </div>
        </div>

        <div className="mt-4 grid gap-2 text-center sm:grid-cols-3">
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Lands at 8% (conservative)</p>
            <p className="mt-1 font-bold text-slate-900">{inr(range.conservative)}</p>
          </div>
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Lands at 11% (expected)</p>
            <p className="mt-1 font-bold text-indigo-700">{inr(range.expected)}</p>
            {shortfall > 0 && <p className="text-xs text-rose-600">Shortfall {inr(shortfall)} vs target</p>}
          </div>
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs text-slate-500">Lands at 14% (optimistic)</p>
            <p className="mt-1 font-bold text-slate-900">{inr(range.optimistic)}</p>
          </div>
        </div>

        {goal.note && <p className="mt-3 text-xs leading-relaxed text-slate-500">{goal.note}</p>}
        <p className="mt-2 text-xs leading-relaxed text-slate-500">
          * SIP needed assumes 10% p.a. and equal monthly SIPs, on top of the current pot. Projections are
          illustrative, not predictions — and they use the planned SIP only, so a ₹0 planned SIP means the
          pot grows by returns alone. Age shown is approximate (born Jul 2000).
        </p>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h3 className="text-base font-semibold text-slate-900">Year-by-year projection</h3>
        <p className="mt-1 text-xs text-slate-500">
          Value at each year-end at the planned SIP of {sip > 0 ? `${inr(sip)}/mo` : '₹0/mo'} — 8% / 11% /
          14% p.a. The target is {inrShort(goal.targetAmount)}.
        </p>

        {/* Mobile: stacked cards */}
        <div className="mt-4 space-y-2 md:hidden">
          {rows.map((r) => (
            <div key={r.year} className="rounded-xl border border-slate-200 p-3">
              <div className="flex items-baseline justify-between">
                <p className="font-semibold text-slate-900">{r.year} · age ~{r.age}</p>
                <p className="text-xs text-slate-500">target {inrShort(goal.targetAmount)}</p>
              </div>
              <div className="mt-2 grid grid-cols-3 gap-2 text-center text-sm">
                <div><p className="text-[11px] text-slate-500">8%</p><p className="font-semibold">{inrShort(r.at8)}</p></div>
                <div><p className="text-[11px] text-slate-500">11%</p><p className="font-semibold text-indigo-700">{inrShort(r.at11)}</p></div>
                <div><p className="text-[11px] text-slate-500">14%</p><p className="font-semibold">{inrShort(r.at14)}</p></div>
              </div>
            </div>
          ))}
        </div>

        {/* Desktop: table */}
        <div className="mt-4 hidden overflow-x-auto md:block">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                <th className="py-2 pr-3 font-semibold">Year</th>
                <th className="py-2 pr-3 font-semibold">Age</th>
                <th className="py-2 pr-3 font-semibold">At 8%</th>
                <th className="py-2 pr-3 font-semibold">At 11%</th>
                <th className="py-2 font-semibold">At 14%</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.year} className="border-b border-slate-100 last:border-0">
                  <td className="py-2 pr-3 font-medium">{r.year}</td>
                  <td className="py-2 pr-3">~{r.age}</td>
                  <td className="py-2 pr-3">{inr(r.at8)}</td>
                  <td className="py-2 pr-3 font-semibold text-indigo-700">{inr(r.at11)}</td>
                  <td className="py-2">{inr(r.at14)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
