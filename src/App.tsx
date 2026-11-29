import { useEffect, useMemo, useRef, useState } from 'react'
import type { AppState, Bucket, Goal, Holding, ParsedCas } from './lib/types'
import { clearState, loadState, saveState } from './lib/store'
import { seedAllocations, seedState } from './lib/seed'
import { fetchLatestNav } from './lib/nav'
import { xirr } from './lib/xirr'
import { classifyHolding, dayChangeForHolding } from './lib/analysis'
import { fmtDate, inr } from './lib/format'
import Dashboard from './components/Dashboard'
import GoalsTab from './components/GoalsTab'
import HoldingsTab from './components/HoldingsTab'
import CasTab, { parsedToHoldings } from './components/CasTab'
import AnalysisTab from './components/AnalysisTab'
import BackupTab from './components/BackupTab'

type Tab = 'dashboard' | 'goals' | 'holdings' | 'cas' | 'analysis' | 'backup'

const TABS: { id: Tab; label: string }[] = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'goals', label: 'Goals' },
  { id: 'holdings', label: 'Holdings' },
  { id: 'cas', label: 'Import CAS' },
  { id: 'analysis', label: 'Analysis' },
  { id: 'backup', label: 'Backup' },
]

export default function App() {
  const [state, setState] = useState<AppState>(() => loadState())
  const [tab, setTab] = useState<Tab>('dashboard')
  const [refreshing, setRefreshing] = useState(false)
  const [notice, setNotice] = useState('')
  const refreshedOnce = useRef(false)

  useEffect(() => {
    saveState(state)
  }, [state])

  const update = (patch: Partial<AppState>) => setState((s) => ({ ...s, ...patch }))

  const refreshNav = async (holdings: Holding[]) => {
    setRefreshing(true)
    setNotice('')
    const errors: string[] = []
    const updated = await Promise.all(
      holdings.map(async (h) => {
        if (h.schemeCode == null) return h
        try {
          const r = await fetchLatestNav(h.schemeCode)
          const currentValue = h.units != null ? h.units * r.nav : h.currentValue
          return { ...h, nav: r.nav, navDate: r.date, prevNav: r.prevNav ?? null, prevNavDate: r.prevDate ?? null, currentValue }
        } catch (e) {
          errors.push(`${h.name.split(' — ')[0]}: ${e instanceof Error ? e.message : 'NAV fetch failed'}`)
          return h
        }
      }),
    )
    update({
      holdings: updated,
      lastNavRefresh: new Date().toISOString(),
      navError: errors.length > 0 ? errors.join(' · ') : null,
    })
    setNotice(
      errors.length > 0
        ? `NAV refreshed with ${errors.length} error(s) — see below.`
        : 'NAV refreshed from mfapi.in (AMFI data).',
    )
    setRefreshing(false)
  }

  // Auto-refresh NAV on load (once, even under StrictMode's double effect).
  useEffect(() => {
    if (refreshedOnce.current) return
    refreshedOnce.current = true
    void refreshNav(state.holdings)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Live XIRR from CAS transactions, when present.
  const liveXirr = useMemo(() => {
    const txns = state.holdings.flatMap((h) => h.transactions ?? [])
    if (txns.length === 0) return null
    const total = state.holdings.reduce((s, h) => s + h.currentValue, 0)
    return xirr(txns, total, new Date().toISOString().slice(0, 10))
  }, [state.holdings])

  const dayChange = useMemo(() => {
    let amount = 0
    let known = false
    for (const h of state.holdings) {
      const dc = dayChangeForHolding(h)
      if (dc) {
        amount += dc.amount
        known = true
      }
    }
    return known ? amount : null
  }, [state.holdings])

  const applyParsed = (parsed: ParsedCas, mode: 'replace' | 'merge') => {
    const incoming = parsedToHoldings(parsed)
    let holdings: Holding[]
    if (mode === 'replace') {
      holdings = incoming
    } else {
      const existingNames = new Set(state.holdings.map((h) => h.name.toLowerCase()))
      const fresh = incoming.filter((h) => !existingNames.has(h.name.toLowerCase()))
      const updated = state.holdings.map((h) => {
        const match = incoming.find((x) => x.name.toLowerCase() === h.name.toLowerCase())
        return match ? { ...h, units: match.units, transactions: match.transactions, nav: match.nav ?? h.nav, navDate: match.navDate ?? h.navDate, currentValue: match.currentValue ?? h.currentValue } : h
      })
      holdings = [...updated, ...fresh]
    }
    // Default allocations for any holding without one: equity → Retirement, debt → Emergency, gold → Gold Reserve.
    const allocations = { ...state.allocations }
    for (const h of holdings) {
      if (!allocations[h.id]) {
        const row: Record<string, number> = {}
        for (const g of state.goals) row[g.id] = 0
        const cls = classifyHolding(h)
        if (cls === 'equity') row['goal-retirement'] = 100
        if (cls === 'debt') row['goal-emergency'] = 100
        if (cls === 'gold') row['goal-gold'] = 100
        allocations[h.id] = row
      }
    }
    if (mode === 'replace') {
      // Rebuild allocations from scratch for the new holdings.
      const rebuilt = seedAllocations(holdings, state.goals)
      update({ holdings, allocations: rebuilt })
    } else {
      update({ holdings, allocations })
    }
    setNotice(
      mode === 'replace'
        ? `Replaced holdings with ${incoming.length} schemes from the CAS. Re-check goal links on the Holdings tab.`
        : `Merged ${incoming.length} CAS schemes — new ones added, existing ones updated with units and transactions.`,
    )
    setTab('holdings')
  }

  const setGoals = (goals: Goal[]) => update({ goals })
  const setBuckets = (buckets: Bucket[]) => update({ buckets })

  return (
    <div className="mx-auto max-w-6xl px-4 pb-16">
      <header className="py-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">Goal Tracker</h1>
            <p className="mt-1 max-w-xl text-sm text-slate-500">
              Your mutual funds, mapped to your goals. Data lives only in this browser — no account, no
              server, nothing uploaded. CAS files are parsed on your device.
            </p>
          </div>
          <div className="flex flex-col items-end gap-2">
            <button
              onClick={() => void refreshNav(state.holdings)}
              disabled={refreshing}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
            >
              {refreshing ? 'Refreshing NAV…' : 'Refresh NAV'}
            </button>
            <p className="text-xs text-slate-500">
              {state.lastNavRefresh
                ? `Last NAV refresh: ${fmtDate(state.lastNavRefresh.slice(0, 10))}`
                : 'NAV refresh pending…'}
              {dayChange != null && (
                <span className={`ml-2 font-semibold ${dayChange >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                  1-day: {dayChange >= 0 ? '+' : ''}{inr(dayChange)}
                </span>
              )}
            </p>
          </div>
        </div>
        <p className="mt-3 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs leading-relaxed text-slate-500">
          MF NAV is published once a day by ~11pm IST — values refresh overnight, not intraday live. NAV data
          is AMFI's own, via mfapi.in. This is a tracking tool, not investment advice.
        </p>
        {notice && (
          <p className="mt-3 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2.5 text-sm text-indigo-800">
            {notice}
          </p>
        )}
        {state.navError && (
          <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-800">
            NAV errors: {state.navError}
          </p>
        )}
      </header>

      <nav className="mb-6 flex gap-1 overflow-x-auto rounded-xl border border-slate-200 bg-white p-1 shadow-sm">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`flex-1 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium ${
              tab === t.id ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            {t.label}
          </button>
        ))}
      </nav>

      <main>
        {tab === 'dashboard' && (
          <Dashboard holdings={state.holdings} snapshotXirr={state.snapshotXirr} liveXirr={liveXirr} />
        )}
        {tab === 'goals' && (
          <GoalsTab goals={state.goals} holdings={state.holdings} allocations={state.allocations} onUpdateGoals={setGoals} />
        )}
        {tab === 'holdings' && (
          <HoldingsTab
            holdings={state.holdings}
            goals={state.goals}
            allocations={state.allocations}
            onUpdateAllocations={(a) => update({ allocations: a })}
            onUpdateHoldings={(h) => update({ holdings: h })}
            onAddHolding={(h) => update({ holdings: [...state.holdings, h] })}
          />
        )}
        {tab === 'cas' && <CasTab holdings={state.holdings} onApplyParsed={applyParsed} />}
        {tab === 'analysis' && (
          <AnalysisTab
            holdings={state.holdings}
            goals={state.goals}
            allocations={state.allocations}
            buckets={state.buckets ?? []}
            onUpdateBuckets={setBuckets}
          />
        )}
        {tab === 'backup' && (
          <BackupTab
            state={state}
            onImport={(s) => {
              update({ ...s })
              setNotice('Backup imported.')
            }}
            onReset={() => {
              clearState()
              setState(seedState())
              setNotice('Reset to the 29 Nov 2026 seed snapshot.')
            }}
          />
        )}
      </main>

      <footer className="mt-10 border-t border-slate-200 pt-4 text-xs leading-relaxed text-slate-400">
        Goal Tracker v0.1 — personal use. Holdings seeded from the 29 Nov 2026 snapshot; units unknown until
        a CAS upload. SIP and projection figures are illustrative, assuming 8–14% p.a. — not a promise of
        returns. For personalised advice, consult a SEBI-registered investment adviser.
      </footer>
    </div>
  )
}
