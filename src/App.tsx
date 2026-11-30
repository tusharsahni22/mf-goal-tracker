import { useEffect, useMemo, useRef, useState } from 'react'
import type { Allocations, AppState, Bucket, Expense, Goal, Holding, ParsedCas } from './lib/types'
import { clearState, loadState, saveState } from './lib/store'
import { emptyState, seedAllocations, seedState } from './lib/seed'
import { fetchLatestNav } from './lib/nav'
import { xirr } from './lib/xirr'
import { classifyHolding, dayChangeForHolding } from './lib/analysis'
import { fmtDate, inr } from './lib/format'
import { computeGoalStats } from './lib/goals'
import { allocationMoveEvents } from './lib/activity'
import { computeHeaderDayChange, signedInr, signedPct } from './lib/dayChange'
import { haptics } from './lib/haptics'
import DayChangeSheet from './components/DayChangeSheet'
import GoalSelector from './components/GoalSelector'
import Dashboard from './components/Dashboard'
import GoalsTab from './components/GoalsTab'
import HoldingsTab from './components/HoldingsTab'
import CasTab, { parsedToHoldings } from './components/CasTab'
import AnalysisTab from './components/AnalysisTab'
import BackupTab from './components/BackupTab'
import RetirementTab from './components/RetirementTab'
import ExpensesTab from './components/ExpensesTab'

type Tab = 'dashboard' | 'goals' | 'holdings' | 'cas' | 'analysis' | 'retirement' | 'expenses' | 'backup'

const TABS: { id: Tab; label: string; short: string }[] = [
  { id: 'dashboard', label: 'Dashboard', short: 'Home' },
  { id: 'goals', label: 'Goals', short: 'Goals' },
  { id: 'holdings', label: 'Holdings', short: 'Holdings' },
  { id: 'cas', label: 'Import CAS', short: 'Upload' },
  { id: 'analysis', label: 'Analysis', short: 'Analysis' },
  { id: 'retirement', label: 'Retirement', short: 'Retire' },
  { id: 'expenses', label: 'Expenses', short: 'Expenses' },
  { id: 'backup', label: 'Backup', short: 'Backup' },
]

const MORE_TABS: Tab[] = ['holdings', 'retirement', 'expenses', 'backup']
// 5-slot bottom nav (PDFTool): Home | Goals | Upload FAB (true centre) | Analysis | More.
// Holdings lives in the More menu (and stays reachable from the Dashboard holdings card).
const BOTTOM_TABS: Tab[] = ['dashboard', 'goals', 'cas', 'analysis']

type Theme = 'dark' | 'light'

function loadTheme(): Theme {
  try {
    return localStorage.getItem('mf-goal-tracker-theme') === 'light' ? 'light' : 'dark'
  } catch {
    return 'dark'
  }
}

export default function App() {
  const [state, setState] = useState<AppState>(() => loadState())
  const [tab, setTab] = useState<Tab>('dashboard')
  const [theme, setTheme] = useState<Theme>(loadTheme)
  const [moreOpen, setMoreOpen] = useState(false)
  const [moreClosing, setMoreClosing] = useState(false)
  const [holdingsForceAdd, setHoldingsForceAdd] = useState(false)
  const [redeemHoldingId, setRedeemHoldingId] = useState<string | null>(null)
  const [chipSheetOpen, setChipSheetOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [notice, setNotice] = useState('')
  const [undoable, setUndoable] = useState(false)
  const prevStateRef = useRef<AppState | null>(null)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const refreshedOnce = useRef(false)
  // Selected goal — drives the header pill. Persisted; defaults to Retirement,
  // else the first goal; null when no goals exist yet.
  const [selectedGoalId, setSelectedGoalId] = useState<string | null>(() => {
    try {
      return localStorage.getItem('mf-goal-tracker-selected-goal')
    } catch {
      return null
    }
  })

  useEffect(() => {
    saveState(state)
  }, [state])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try {
      localStorage.setItem('mf-goal-tracker-theme', theme)
    } catch {
      // ignore
    }
  }, [theme])

  useEffect(() => {
    try {
      if (selectedGoalId) localStorage.setItem('mf-goal-tracker-selected-goal', selectedGoalId)
      else localStorage.removeItem('mf-goal-tracker-selected-goal')
    } catch {
      // ignore
    }
  }, [selectedGoalId])

  // Goal stats + effective selection (falls back gracefully when the saved
  // goal was deleted or no goals exist yet).
  const goalStats = useMemo(
    () => computeGoalStats(state.goals, state.holdings, state.allocations),
    [state.goals, state.holdings, state.allocations],
  )
  const progressById = useMemo(
    () => Object.fromEntries(goalStats.map((s) => [s.goal.id, s.progressPct])),
    [goalStats],
  )
  const effectiveGoalId =
    state.goals.some((g) => g.id === selectedGoalId)
      ? selectedGoalId
      : (state.goals.find((g) => g.id === 'goal-retirement')?.id ?? state.goals[0]?.id ?? null)

  const update = (patch: Partial<AppState>) => setState((s) => ({ ...s, ...patch }))

  /** Plain-words success message, with an Undo where the change matters. */
  const showNotice = (text: string, withUndo = false) => {
    setNotice(text)
    setUndoable(withUndo)
    if (noticeTimer.current) clearTimeout(noticeTimer.current)
    noticeTimer.current = setTimeout(() => {
      setNotice('')
      setUndoable(false)
      prevStateRef.current = null
    }, 12000)
  }
  const doUndo = () => {
    if (!prevStateRef.current) return
    setState(prevStateRef.current)
    prevStateRef.current = null
    setNotice('Undone — back to how it was.')
    setUndoable(false)
  }
  const snapshot = () => {
    prevStateRef.current = state
  }

  /** Allocation changes also log a plain-language goal event for the Activity feed. */
  const handleUpdateAllocations = (next: Allocations) => {
    const events = allocationMoveEvents(state.allocations, next, state.holdings, state.goals)
    if (events.length > 0) {
      snapshot()
      showNotice(`Done — ${events[0].text}.`, true)
    }
    update({
      allocations: next,
      goalEvents: events.length > 0 ? [...events, ...(state.goalEvents ?? [])].slice(0, 20) : state.goalEvents,
    })
  }

  // Local (device-timezone) YYYY-MM-DD — the UTC slice of an ISO timestamp is
  // yesterday in IST evenings, so never use toISOString().slice(0, 10) for dates
  // the user reads (30 Nov 2026 bug: empty app showed "Last NAV refresh: 29 Nov").
  const localToday = () => {
    const d = new Date()
    const p = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
  }
  // Format an ISO timestamp as a date in the DEVICE's timezone, not UTC.
  const fmtLocalDate = (iso: string) => {
    const d = new Date(iso)
    const p = (n: number) => String(n).padStart(2, '0')
    return fmtDate(`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`)
  }

  const refreshNav = async (holdings: Holding[], quiet = false) => {
    // Nothing to refresh: no holdings with a scheme code. Do NOT stamp a
    // "last refresh" or show a "NAV refreshed" notice — nothing was refreshed,
    // and the header must stay honestly on "NAV · pending".
    if (holdings.filter((h) => h.schemeCode != null).length === 0) {
      setRefreshing(false)
      return
    }
    setRefreshing(true)
    if (!quiet) setNotice('')
    const errors: string[] = []
    const failedFunds: string[] = []
    const updated = await Promise.all(
      holdings.map(async (h) => {
        if (h.schemeCode == null) return h
        try {
          const r = await fetchLatestNav(h.schemeCode)
          const currentValue = h.units != null ? h.units * r.nav : h.currentValue
          return { ...h, nav: r.nav, navDate: r.date, prevNav: r.prevNav ?? null, prevNavDate: r.prevDate ?? null, currentValue }
        } catch (e) {
          failedFunds.push(h.name.split(' — ')[0])
          // Safari reports a dropped download as a bare "Load failed" — say
          // what it means and what to do, instead of showing the raw text.
          const raw = e instanceof Error ? e.message : 'NAV fetch failed'
          const networkish = /load failed|failed to fetch|network|timed out/i.test(raw)
          errors.push(
            `${h.name.split(' — ')[0]}: ${
              networkish
                ? "couldn't load (network dropped the download) — tap Refresh NAV to try again"
                : raw
            }`,
          )
          return h
        }
      }),
    )
    // Check-in streak: a day counts when the app was opened and at least one
    // fund's NAV refreshed successfully. Local only, never leaves the device.
    const succeeded = holdings.filter((h) => h.schemeCode != null).length - failedFunds.length
    const today = localToday()
    const checkIns =
      succeeded > 0 && !(state.checkIns ?? []).includes(today)
        ? [...(state.checkIns ?? []), today].slice(-365)
        : state.checkIns
    update({
      holdings: updated,
      // Stamp the refresh only when at least one fund actually refreshed.
      lastNavRefresh: succeeded > 0 ? new Date().toISOString() : state.lastNavRefresh,
      navError: errors.length > 0 ? errors.join(' · ') : null,
      navFailedFunds: failedFunds,
      checkIns,
    })
    if (!quiet) {
      setNotice(
        succeeded === 0
          ? 'NAV refresh failed for every fund — check your connection and try again.'
          : errors.length > 0
            ? `NAV refreshed with ${errors.length} error(s) — see below.`
            : 'NAV refreshed from mfapi.in (AMFI data).',
      )
    }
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

  // Header chip: today's portfolio change — only when EVERY priceable fund
  // has a NAV + previous NAV (complete). Falls back to the date chip otherwise.
  const headerDayChange = useMemo(() => computeHeaderDayChange(state.holdings), [state.holdings])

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
    snapshot()
    if (mode === 'replace') {
      const rebuilt = seedAllocations(holdings, state.goals)
      update({ holdings, allocations: rebuilt })
    } else {
      update({ holdings, allocations })
    }
    showNotice(
      mode === 'replace'
        ? `Done — ${incoming.length} funds from your CAS are now in your tracker. Check the goal links on the Holdings tab.`
        : `Done — ${incoming.length} CAS funds merged in: new ones added, existing ones updated with units and transactions.`,
      true,
    )
    setTab('holdings')
    // Fresh NAVs right after import (quiet — keeps the import notice + Undo).
    // This is what gives every holding its previous-day NAV, so the header
    // chip can show today's change without an extra tap.
    void refreshNav(holdings, true)
  }

  const setGoals = (goals: Goal[]) => {
    const prev = state.goals
    if (goals.length > prev.length) {
      const added = goals.find((g) => !prev.some((p) => p.id === g.id))
      snapshot()
      showNotice(
        added
          ? `Done — your ${added.name || 'new'} goal is set${added.targetAmount > 0 ? `: ${inr(added.targetAmount)}` : ''}${added.targetDate ? ` by ${fmtDate(added.targetDate)}` : ''}.`
          : 'Done — goal added.',
        true,
      )
    } else if (goals.length < prev.length) {
      snapshot()
      showNotice('Goal deleted.', true)
    }
    update({ goals })
  }

  const handleAddHolding = (h: Holding) => {
    snapshot()
    update({ holdings: [...state.holdings, h] })
    showNotice(`Done — ${h.name.split(' — ')[0]} is now in your holdings.`, true)
  }
  const setBuckets = (buckets: Bucket[]) => update({ buckets })
  const setExpenses = (expenses: Expense[]) => update({ expenses })
  const setExpenseBudgets = (expenseBudgets: Record<string, number>) => update({ expenseBudgets })

  const goTab = (t: Tab, buzz: 'tap' | 'primary' | 'selection' | 'none' = 'tap') => {
    if (buzz === 'tap') haptics.tap()
    else if (buzz === 'primary') haptics.primary()
    else if (buzz === 'selection') haptics.selection()
    setTab(t)
    setMoreOpen(false)
  }

  const handleRefreshNav = () => {
    haptics.primary()
    void refreshNav(state.holdings)
  }

  // More panel dismiss: play the quick fade/slide-down first, then unmount.
  const closeMore = () => {
    haptics.tap()
    setMoreClosing(true)
    window.setTimeout(() => {
      setMoreOpen(false)
      setMoreClosing(false)
    }, 180)
  }
  const pickMore = (t: Tab) => {
    closeMore()
    window.setTimeout(() => goTab(t), 180)
  }

  const moreIcon = (t: Tab): string =>
    t === 'holdings' ? '▤' : t === 'retirement' ? '◐' : t === 'expenses' ? '₹' : '⤓'

  const navIcon = (t: Tab): string =>
    t === 'dashboard' ? '⌂' : t === 'goals' ? '◎' : t === 'holdings' ? '▤' : t === 'cas' ? '+' : t === 'analysis' ? '▦' : '⋯'

  return (
    <div className="mx-auto max-w-6xl px-4 pb-[calc(108px+env(safe-area-inset-bottom,0px))] md:pb-16">
      {/* Top bar — PDFTool-style: logo + name left; NAV status chip, theme toggle, avatar right.
          No value/amount anywhere in the header — the selected goal's amount lives on the
          Goal card on the Dashboard/Goals tab. */}
      <header className="glass-bar sticky top-0 z-30 -mx-4 px-4 py-3">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2">
          <button onClick={() => goTab('dashboard')} className="flex shrink-0 items-center gap-2 text-left" aria-label="Goal Tracker — home">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-base font-black text-white sm:h-10 sm:w-10 sm:text-lg" style={{ background: 'var(--gradient-brand)', boxShadow: 'var(--shadow-glow)' }}>
              GT
            </span>
            <span className="shrink-0 leading-tight">
              <span className="block whitespace-nowrap text-[15px] font-bold tracking-tight sm:text-base" style={{ color: 'var(--text-primary)' }}>
                Goal<span style={{ color: 'var(--primary)' }}> Tracker</span>
              </span>
              <span className="block whitespace-nowrap text-[11px]" style={{ color: 'var(--text-muted)' }}>Mutual Funds</span>
            </span>
          </button>
          <div className="flex min-w-0 shrink items-center justify-end gap-1.5 sm:gap-2">
            {/* Header NAV chip: only shown when there is real data — today's change
                or a past refresh. With no holdings and no refresh it is hidden
                entirely (no "NAV · pending" in the header). */}
            {(headerDayChange?.complete || state.lastNavRefresh) && (
            <button
              className="nav-chip"
              onClick={() => {
                haptics.tap()
                setChipSheetOpen(true)
              }}
              title={
                headerDayChange?.complete
                  ? "Today's change — tap for the fund-wise breakdown"
                  : state.lastNavRefresh
                    ? `NAV last refreshed ${fmtLocalDate(state.lastNavRefresh)} — tap for details`
                    : 'NAV not refreshed yet — tap for details'
              }
              aria-label={
                headerDayChange?.complete
                  ? `Today's change ${signedInr(headerDayChange.totalChange)}, ${signedPct(headerDayChange.pct)}. Tap for the fund-wise breakdown.`
                  : 'NAV status — tap for details'
              }
              style={
                headerDayChange?.complete
                  ? {
                      color:
                        headerDayChange.totalChange > 0
                          ? 'var(--green)'
                          : headerDayChange.totalChange < 0
                            ? 'var(--rose)'
                            : 'var(--text-secondary)',
                    }
                  : undefined
              }
            >
              {headerDayChange?.complete ? (
                <>
                  {headerDayChange.totalChange > 0 ? '▲' : headerDayChange.totalChange < 0 ? '▼' : '—'}{' '}
                  {signedInr(headerDayChange.totalChange)} · {signedPct(headerDayChange.pct)} today
                </>
              ) : (
                <>
                  NAV ·{' '}
                  {state.lastNavRefresh
                    ? new Date(state.lastNavRefresh).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
                    : 'pending'}
                </>
              )}
            </button>
            )}
            <button
              onClick={() => {
                haptics.tap()
                setTheme(theme === 'dark' ? 'light' : 'dark')
              }}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border text-base sm:h-10 sm:w-10"
              style={{ borderColor: 'var(--border-strong)', color: 'var(--text-2)' }}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
            >
              <span key={theme} className="theme-icon">
                {theme === 'dark' ? '☀' : '☾'}
              </span>
            </button>
            <span className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-bold text-white min-[400px]:flex sm:h-10 sm:w-10" style={{ background: 'var(--gradient-brand)' }} title="Tushar Sahni">
              TS
            </span>
          </div>
        </div>
      </header>

      <div className="py-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-bold tracking-tight sm:text-2xl" style={{ color: 'var(--text)' }}>
              Your money, mapped to your <span className="gradient-text">goals</span>
            </h1>
            <p className="mt-1 max-w-xl text-sm" style={{ color: 'var(--muted)' }}>
              Data lives only in this browser — no account, no server, nothing uploaded. CAS files are
              parsed on your device.
            </p>
          </div>
          <div className="flex w-full flex-col items-stretch gap-2 sm:w-auto sm:items-end">
            <button
              onClick={handleRefreshNav}
              disabled={refreshing}
              className="btn-primary w-full sm:w-auto"
            >
              <span className={refreshing ? 'inline-block animate-spin' : 'inline-block'} aria-hidden>↻</span>
              {refreshing ? ' Refreshing NAV…' : ' Refresh NAV'}
            </button>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>
              {state.lastNavRefresh
                ? `Last NAV refresh: ${fmtLocalDate(state.lastNavRefresh)}`
                : 'NAV refresh pending…'}
              {dayChange != null && (
                <span className="ml-2 font-semibold" style={{ color: dayChange >= 0 ? 'var(--green)' : 'var(--rose)' }}>
                  1-day: {dayChange >= 0 ? '+' : ''}{inr(dayChange)}
                </span>
              )}
            </p>
          </div>
        </div>
        <p className="mt-3 rounded-2xl border px-4 py-2.5 text-xs leading-relaxed" style={{ borderColor: 'var(--border)', background: 'var(--card)', color: 'var(--muted)' }}>
          MF NAV is published once a day by ~11pm IST — values refresh overnight, not intraday live. NAV data
          is AMFI's own, via mfapi.in. This is a tracking tool, not investment advice.
        </p>
        {notice && (
          <div
            className="mt-3 flex items-center justify-between gap-3 rounded-2xl border px-4 py-2.5 text-sm"
            style={{ borderColor: 'var(--accent-border)', background: 'var(--accent-soft)', color: 'var(--text)' }}
            role="status"
          >
            <span>{notice}</span>
            <span className="flex shrink-0 gap-2">
              {undoable && (
                <button onClick={doUndo} className="rounded-full border px-3 py-1 text-xs font-bold" style={{ borderColor: 'var(--accent-border)', color: 'var(--primary)' }}>
                  Undo
                </button>
              )}
              <button onClick={() => { setNotice(''); setUndoable(false) }} aria-label="Dismiss message" className="rounded-full px-2 py-1 text-xs font-bold" style={{ color: 'var(--text-muted)' }}>
                ✕
              </button>
            </span>
          </div>
        )}
        {state.navError && (
          <p className="mt-3 rounded-2xl border px-4 py-2.5 text-xs" style={{ borderColor: 'rgba(245,158,11,.35)', background: 'var(--amber-soft)', color: 'var(--amber)' }}>
            NAV errors: {state.navError}
          </p>
        )}
      </div>

      {/* Desktop top nav */}
      <nav className="mb-6 hidden gap-1 overflow-x-auto rounded-2xl border p-1 md:flex" style={{ borderColor: 'var(--border)', background: 'var(--card)' }}>
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => goTab(t.id)}
            className="flex-1 whitespace-nowrap rounded-xl px-3 py-2 text-sm font-medium"
            style={
              tab === t.id
                ? { background: 'linear-gradient(135deg,#ef2d2d,#e53935)', color: '#fff', boxShadow: '0 6px 18px rgba(239,45,45,.35)' }
                : { color: 'var(--muted)' }
            }
          >
            {t.label}
          </button>
        ))}
      </nav>

      <main>
        <div key={tab} className="tab-panel">
        {tab === 'dashboard' && (
          <>
            <GoalSelector goals={state.goals} selectedId={effectiveGoalId} progressById={progressById} onSelect={setSelectedGoalId} />
            <Dashboard
              holdings={state.holdings}
              goals={state.goals}
              allocations={state.allocations}
              selectedGoalId={effectiveGoalId}
              goalEvents={state.goalEvents ?? []}
              checkIns={state.checkIns ?? []}
              snapshotXirr={state.snapshotXirr}
              liveXirr={liveXirr}
              lastNavRefresh={state.lastNavRefresh}
              navFailedFunds={state.navFailedFunds}
              onImportCas={() => goTab('cas', 'primary')}
              onAddFund={() => {
                setHoldingsForceAdd(true)
                goTab('holdings', 'primary')
              }}
              onCreateGoal={() => goTab('goals', 'primary')}
              onRefreshNav={handleRefreshNav}
              refreshing={refreshing}
            />
          </>
        )}
        {tab === 'goals' && (
          <>
            <GoalSelector goals={state.goals} selectedId={effectiveGoalId} progressById={progressById} onSelect={setSelectedGoalId} />
            <GoalsTab goals={state.goals} holdings={state.holdings} allocations={state.allocations} selectedGoalId={effectiveGoalId} onUpdateGoals={setGoals} />
          </>
        )}
        {tab === 'holdings' && (
          <HoldingsTab
            holdings={state.holdings}
            goals={state.goals}
            allocations={state.allocations}
            onUpdateAllocations={handleUpdateAllocations}
            onUpdateHoldings={(h) => update({ holdings: h })}
            onAddHolding={handleAddHolding}
            forceAdd={holdingsForceAdd}
            onForceAddConsumed={() => setHoldingsForceAdd(false)}
            onPreviewTax={(id) => {
              setRedeemHoldingId(id)
              goTab('analysis')
            }}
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
            redeemHoldingId={redeemHoldingId}
          />
        )}
        {tab === 'retirement' && (
          <RetirementTab
            goals={state.goals}
            holdings={state.holdings}
            allocations={state.allocations}
            onUpdateGoals={setGoals}
          />
        )}
        {tab === 'expenses' && (
          <ExpensesTab
            expenses={state.expenses ?? []}
            budgets={state.expenseBudgets ?? {}}
            onUpdateExpenses={setExpenses}
            onUpdateBudgets={setExpenseBudgets}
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
              setState(emptyState())
              setNotice('Reset to empty — no holdings, no goals. Import a CAS or add a fund to start again.')
            }}
            onLoadDemo={() => {
              setState(seedState())
              setNotice('Demo data loaded (29 Nov 2026 snapshot — sample data, not your data). Reset to empty any time from this tab.')
            }}
          />
        )}
        </div>
      </main>

      <footer className="mt-10 border-t pt-4 text-xs leading-relaxed" style={{ borderColor: 'var(--border)', color: 'var(--muted-2)' }}>
        Goal Tracker v2 — personal use. The app starts empty: import a Detailed CAS or add a fund to
        begin. SIP and projection figures are illustrative, assuming 8–14% p.a. — not a promise of
        returns. For personalised advice, consult a SEBI-registered investment adviser.
      </footer>

      {/* Mobile bottom nav — PDFTool 5-slot layout: Home | Goals | Upload FAB (centre) | Analysis | More */}
      <nav className="bottom-nav" aria-label="Main navigation">
        {BOTTOM_TABS.map((t) => {
          const meta = TABS.find((x) => x.id === t)!
          if (t === 'cas') {
            return (
              <button key={t} onClick={() => goTab('cas', 'primary')} aria-label="Upload CAS" className={`fab-item ${tab === 'cas' ? 'active' : ''}`}>
                <span className="nav-fab" aria-hidden>+</span>
                <span className="fab-label">Upload</span>
              </button>
            )
          }
          return (
            <button key={t} onClick={() => goTab(t)} className={tab === t ? 'active' : ''} aria-current={tab === t ? 'page' : undefined} aria-label={meta.label} title={meta.label}>
              <span className="nav-icon" aria-hidden>{navIcon(t)}</span>
              <span className="nav-label">{meta.short}</span>
            </button>
          )
        })}
        <button onClick={() => setMoreOpen((v) => !v)} className={MORE_TABS.includes(tab) ? 'active' : ''} aria-expanded={moreOpen} aria-label="More sections" title="More sections">
          <span className="nav-icon" aria-hidden>⋯</span>
          <span className="nav-label">More</span>
        </button>
      </nav>

      {/* More panel (mobile) — vertical glass icon panel, volume-HUD style.
          Tall narrow pill, bottom-right above the floating nav, icons stacked
          vertically with a label under each. No plain text rows. */}
      {moreOpen && (
        <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-label="More sections">
          <button className={`sheet-backdrop absolute inset-0 h-full w-full bg-black/60${moreClosing ? ' sheet-backdrop-out' : ''}`} aria-label="Close menu" onClick={closeMore} />
          <div className={`more-panel${moreClosing ? ' more-closing' : ''}`}>
            {MORE_TABS.map((t) => {
              const meta = TABS.find((x) => x.id === t)!
              return (
                <button
                  key={t}
                  onClick={() => pickMore(t)}
                  className={`more-item${tab === t ? ' active' : ''}`}
                  aria-current={tab === t ? 'page' : undefined}
                >
                  <span className="more-icon" aria-hidden>{moreIcon(t)}</span>
                  <span className="more-label">{meta.label}</span>
                </button>
              )
            })}
            <div className="more-divider" aria-hidden />
            <button onClick={closeMore} className="more-item more-close" aria-label="Close menu">
              <span className="more-icon" aria-hidden>✕</span>
              <span className="more-label">Close</span>
            </button>
          </div>
        </div>
      )}

      {/* Header chip sheet: today's change, fund by fund. */}
      <DayChangeSheet
        open={chipSheetOpen}
        onClose={() => setChipSheetOpen(false)}
        dayChange={headerDayChange}
        lastNavRefresh={state.lastNavRefresh ?? null}
        onImportCas={() => goTab('cas')}
      />
    </div>
  )
}
