import { useEffect, useMemo, useRef, useState } from 'react'
import type { User } from 'firebase/auth'
import type { Allocations, AppState, Bucket, Goal, Holding, ParsedCas, Tx } from './lib/types'
import { clearState, loadState, saveState } from './lib/store'
import { emptyState, seedAllocations, seedState } from './lib/seed'
import { fetchLatestNav, resolveSchemeCodeByName } from './lib/nav'
import { fetchLiveMetalPrices, type LiveMetalPrices } from './lib/metals'
import { metalCurrentValue } from './lib/assets'
import { completeCashflowsForXirr, xirr } from './lib/xirr'
import { classifyHolding, dayChangeForHolding } from './lib/analysis'
import { fmtDate, inr, localDateString } from './lib/format'
import { computeGoalStats } from './lib/goals'
import {
  addHoldingToGoalBucket,
  allocationsFromBuckets,
  bucketsFromAllocations,
  migrateBucketShapes,
  remapBucketHoldingIds,
} from './lib/buckets'
import { DEFAULT_MC_ASSUMPTIONS, type MonteCarloAssumptions } from './lib/montecarlo'
import { allocationMoveEvents } from './lib/activity'
import { computeHeaderDayChange, signedInr, signedPct } from './lib/dayChange'
import { mergeCasHoldings } from './lib/cas'
import { haptics } from './lib/haptics'
import { logout, subscribeAuth } from './lib/firebase'
import {
  deleteAllCasHistory,
  deleteIndividualGoal,
  fetchCloudState,
  saveCasSnapshot,
  saveCloudState,
  saveIndividualGoal,
} from './lib/api'
import AuthModal from './components/AuthModal'
import HelpModal from './components/HelpModal'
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
import { useDismissedBanner } from './lib/useDismissedBanner'

type Tab = 'dashboard' | 'goals' | 'holdings' | 'cas' | 'analysis' | 'expenses' | 'retirement' | 'backup'

const TABS: { id: Tab; label: string; short: string }[] = [
  { id: 'dashboard', label: 'Home', short: 'Home' },
  { id: 'goals', label: 'Goals', short: 'Goals' },
  { id: 'holdings', label: 'Funds', short: 'Funds' },
  { id: 'cas', label: 'Import CAS', short: 'Upload' },
  { id: 'analysis', label: 'Analysis', short: 'Analysis' },
  { id: 'expenses', label: 'Expenses', short: 'Expenses' },
  { id: 'retirement', label: 'Retirement', short: 'Retire' },
  { id: 'backup', label: 'Backup & Settings', short: 'Backup' },
]

// Mobile More panel: the tabs that are NOT in the bottom dock (Upload CAS
// lives here on mobile — the dock matches the design draft: Home | Goals |
// Funds | Analysis | More, identical on phone and desktop).
const MORE_TABS: Tab[] = ['cas', 'expenses', 'retirement', 'backup']
// Desktop top nav primaries + the tabs its More dropdown holds.
const DESKTOP_TABS: Tab[] = ['dashboard', 'goals', 'holdings', 'analysis']
const DESKTOP_MORE_TABS: Tab[] = ['cas', 'expenses', 'retirement', 'backup']
// 5-slot bottom nav: Home | Goals | Funds | Analysis | More (design draft).
const BOTTOM_TABS: Tab[] = ['dashboard', 'goals', 'holdings', 'analysis']

type Theme = 'light' | 'dark'

function loadTheme(): Theme {
  // Default dark (approved Navy + Gold look); a stored preference always wins.
  try {
    const stored = localStorage.getItem('mf-goal-tracker-theme')
    return stored === 'light' ? 'light' : 'dark'
  } catch {
    return 'dark'
  }
}

export default function App() {
  const [state, setState] = useState<AppState>(() => loadState())
  const [tab, setTab] = useState<Tab>(() => {
    try {
      const q = new URLSearchParams(window.location.search).get('tab') as Tab | null
      if (q && TABS.some((t) => t.id === q)) return q
    } catch {
      // ignore
    }
    return 'dashboard'
  })
  const [installPrompt, setInstallPrompt] = useState<(Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }) | null>(null)
  const [theme, setTheme] = useState<Theme>(loadTheme)
  const [moreOpen, setMoreOpen] = useState(false)
  const [moreClosing, setMoreClosing] = useState(false)
  const [desktopMoreOpen, setDesktopMoreOpen] = useState(false)
  const [navNoteDismissed, dismissNavNote] = useDismissedBanner('nav-note')
  const [holdingsForceAdd, setHoldingsForceAdd] = useState(false)
  const [focusHoldingId, setFocusHoldingId] = useState<string | null>(null)
  const [redeemHoldingId, setRedeemHoldingId] = useState<string | null>(null)
  const [focusBucketsNonce, setFocusBucketsNonce] = useState(0)
  const [focusBucketId, setFocusBucketId] = useState<string | null>(null)
  const [chipSheetOpen, setChipSheetOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [notice, setNotice] = useState('')
  const [undoable, setUndoable] = useState(false)
  const [user, setUser] = useState<User | null>(null)
  const [authModalOpen, setAuthModalOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [userMenuOpen, setUserMenuOpen] = useState(false)
  const [photoError, setPhotoError] = useState(false)
  const userMenuRef = useRef<HTMLDivElement>(null)
  const [syncStatus, setSyncStatus] = useState<'idle' | 'syncing' | 'synced' | 'error'>('idle')

  useEffect(() => {
    setPhotoError(false)
  }, [user?.uid, user?.photoURL])

  useEffect(() => {
    if (!userMenuOpen) return
    const handleMouseDown = (e: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false)
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setUserMenuOpen(false)
    }
    document.addEventListener('mousedown', handleMouseDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handleMouseDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [userMenuOpen])
  const [casRefreshKey, setCasRefreshKey] = useState(0)
  const cloudHydratedRef = useRef(false)
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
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
  // Issue 9: Monte Carlo assumptions are lifted to App and shared by the Goals
  // tab and the Retirement tab — one state, one seed, identical medians.
  // Persisted so a tweak in either view survives a reload.
  const [mcAssumptions, setMcAssumptions] = useState<MonteCarloAssumptions>(() => {
    try {
      const raw = localStorage.getItem('mf-goal-tracker-mc-assumptions')
      if (raw) {
        const parsed = JSON.parse(raw) as MonteCarloAssumptions
        if (parsed?.equity && parsed?.debt && parsed?.gold) return parsed
      }
    } catch {
      // fall through to defaults
    }
    return DEFAULT_MC_ASSUMPTIONS
  })
  useEffect(() => {
    try {
      localStorage.setItem('mf-goal-tracker-mc-assumptions', JSON.stringify(mcAssumptions))
    } catch {
      // ignore
    }
  }, [mcAssumptions])
  // Planner inputs lifted to App so the Expenses tab and the Retirement tab
  // share one value (single source of truth). Persisted like DOB.
  const [expenseIsAssumed, setExpenseIsAssumed] = useState<boolean>(() => {
    try {
      const v = Number(localStorage.getItem('mf-goal-tracker-monthly-expense'))
      return !(Number.isFinite(v) && v > 0)
    } catch {
      return true
    }
  })
  const [monthlyExpenseToday, setMonthlyExpenseToday] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem('mf-goal-tracker-monthly-expense'))
      return Number.isFinite(v) && v > 0 ? v : 50_000
    } catch {
      return 50_000
    }
  })
  const updateMonthlyExpense = (n: number) => {
    setExpenseIsAssumed(false)
    setMonthlyExpenseToday(n)
    try {
      localStorage.setItem('mf-goal-tracker-monthly-expense', String(n))
    } catch {
      // ignore
    }
  }
  const [retireAge, setRetireAge] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem('mf-goal-tracker-retire-age'))
      return Number.isFinite(v) && v >= 30 && v <= 80 ? v : 50
    } catch {
      return 50
    }
  })
  const [inflationPct, setInflationPct] = useState<number>(() => {
    try {
      const raw = localStorage.getItem('mf-goal-tracker-inflation-pct')
      if (raw == null || raw.trim() === '') return 6
      const v = Number(raw)
      return Number.isFinite(v) && v >= 0 && v <= 15 ? v : 6
    } catch {
      return 6
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem('mf-goal-tracker-retire-age', String(retireAge))
      localStorage.setItem('mf-goal-tracker-inflation-pct', String(inflationPct))
    } catch {
      // ignore
    }
  }, [retireAge, inflationPct])

  // Issue 10c: date of birth (default 22/07/2000) — ages in the Retirement tab
  // are derived from it. Persisted; also stored on state for future use.
  const [dateOfBirth, setDateOfBirth] = useState<string>(() => {
    try {
      return localStorage.getItem('mf-goal-tracker-dob') || state.dateOfBirth || '2000-07-22'
    } catch {
      return state.dateOfBirth || '2000-07-22'
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem('mf-goal-tracker-dob', dateOfBirth)
    } catch {
      // ignore
    }
  }, [dateOfBirth])

  useEffect(() => {
    saveState(state)
    if (!user || !cloudHydratedRef.current) return
    if (syncTimerRef.current) clearTimeout(syncTimerRef.current)
    setSyncStatus('syncing')
    syncTimerRef.current = setTimeout(() => {
      saveCloudState(state)
        .then(() => setSyncStatus('synced'))
        .catch(() => setSyncStatus('error'))
    }, 900)
    return () => {
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current)
    }
  }, [state, user])

  // Firebase Auth listener + initial MongoDB hydration
  useEffect(() => {
    const unsub = subscribeAuth((nextUser) => {
      setUser(nextUser)
      if (!nextUser) {
        cloudHydratedRef.current = false
        setSyncStatus('idle')
        return
      }
      setNotice('')
      setUndoable(false)
      setSyncStatus('syncing')
      fetchCloudState()
        .then(({ exists, state: cloud }) => {
          if (exists && cloud) {
            const migratedBuckets = Array.isArray(cloud.buckets)
              ? migrateBucketShapes(cloud.buckets)
              : []
            const hydratedBuckets =
              migratedBuckets.length === 0 &&
              (cloud.holdings?.length ?? 0) > 0 &&
              (cloud.goals?.length ?? 0) > 0
                ? bucketsFromAllocations(cloud.allocations ?? {}, cloud.holdings, cloud.goals)
                : migratedBuckets
            const syncedAllocations =
              hydratedBuckets.length > 0
                ? allocationsFromBuckets(hydratedBuckets, cloud.holdings ?? [], cloud.goals ?? [])
                : (cloud.allocations ?? {})
            setState({ ...cloud, buckets: hydratedBuckets, allocations: syncedAllocations, navError: null, navFailedFunds: [] })
            cloudHydratedRef.current = true
            setSyncStatus('synced')
            if (needsDailyNavRefresh(cloud.lastNavRefresh, cloud.holdings)) {
              void refreshNav(cloud.holdings, true)
            }
          } else {
            // First-time cloud login: push existing local state if non-empty
            cloudHydratedRef.current = true
            const current = loadState()
            if (current.holdings.length > 0 || current.goals.length > 0) {
              saveCloudState(current)
                .then(() => setSyncStatus('synced'))
                .catch(() => setSyncStatus('error'))
            } else {
              setSyncStatus('synced')
            }
          }
        })
        .catch(() => {
          cloudHydratedRef.current = true
          setSyncStatus('error')
        })
    })
    return unsub
  }, [])

  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault()
      setInstallPrompt(e as Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> })
    }
    const onAppInstalled = () => setInstallPrompt(null)
    window.addEventListener('beforeinstallprompt', onBeforeInstall)
    window.addEventListener('appinstalled', onAppInstalled)
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall)
      window.removeEventListener('appinstalled', onAppInstalled)
    }
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    const metaTheme = document.querySelector('meta[name="theme-color"]')
    if (metaTheme) metaTheme.setAttribute('content', theme === 'light' ? '#fbf5f4' : '#0B1526')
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

  // Local (device-timezone) YYYY-MM-DD — the UTC slice of an ISO timestamp is
  // yesterday in IST evenings, so never use toISOString().slice(0, 10) for dates
  // the user reads (30 Nov 2026 bug: empty app showed "Last NAV refresh: 29 Nov").
  const localToday = () => localDateString()
  // Format an ISO timestamp as a date in the DEVICE's timezone, not UTC.
  const fmtLocalDate = (iso: string) => {
    const d = new Date(iso)
    const p = (n: number) => String(n).padStart(2, '0')
    return fmtDate(`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`)
  }

  const refreshNav = async (holdings: Holding[], quiet = false) => {
    const mfHoldings = holdings.filter((h) => (h.assetType ?? 'mf') === 'mf')
    const hasMetals = holdings.some((h) => h.assetType === 'gold' || h.assetType === 'silver')
    if (mfHoldings.length === 0 && !hasMetals) {
      setRefreshing(false)
      return
    }
    setRefreshing(true)
    if (!quiet) setNotice('')
    const errors: string[] = []
    const failedFunds: string[] = []
    const codeCache = new Map<string, number | null>()
    let metalPrices: LiveMetalPrices | null = null
    if (hasMetals) {
      try {
        metalPrices = await fetchLiveMetalPrices(!quiet)
      } catch (e) {
        errors.push(`Precious metals: ${e instanceof Error ? e.message : 'Live price fetch failed'}`)
      }
    }
    const updated = await Promise.all(
      holdings.map(async (h) => {
        const at = h.assetType ?? 'mf'
        if ((at === 'gold' || at === 'silver') && metalPrices && (h.metalGrams ?? 0) > 0) {
          const spot = at === 'gold' ? metalPrices.goldPerGramInr : metalPrices.silverPerGramInr
          return {
            ...h,
            metalPricePerGram: spot,
            metalPriceUpdatedAt: metalPrices.updatedAt,
            currentValue: metalCurrentValue(h.metalGrams!, spot, at, h.metalPurity),
          }
        }
        if (at !== 'mf') return h
        let code = h.schemeCode ?? null
        if (code == null) {
          const key = h.name.trim().toLowerCase()
          if (codeCache.has(key)) {
            code = codeCache.get(key) ?? null
          } else {
            code = await resolveSchemeCodeByName(h.name, h.isin)
            codeCache.set(key, code)
          }
        }
        if (code == null) return h
        try {
          const r = await fetchLatestNav(code)
          const currentValue = h.units != null ? h.units * r.nav : h.currentValue
          // A successful refresh clears the pending flag too — otherwise a
          // holding revalued by the bulk refresh would stay "pending" (and
          // excluded from totals) even though it now has a fresh NAV. Only
          // when units exist: without units the value still cannot be
          // computed from the NAV, so it stays pending.
          return { ...h, schemeCode: code, nav: r.nav, navDate: r.date, prevNav: r.prevNav ?? null, prevNavDate: r.prevDate ?? null, currentValue, valuePending: h.units != null ? false : h.valuePending }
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
          return { ...h, schemeCode: code }
        }
      }),
    )
    // Check-in streak: a day counts when the app was opened and at least one
    // fund's NAV refreshed successfully. Local only, never leaves the device.
    const succeeded = updated.filter((h) => h.schemeCode != null).length - failedFunds.length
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

  /** True when NAV has not been refreshed since the latest 11:00 PM IST publish, or any MF holding lacks a NAV. */
  const needsDailyNavRefresh = (lastIso: string | null | undefined, list: Holding[]): boolean => {
    const hasMissing = list.some(
      (h) => (h.assetType ?? 'mf') === 'mf' && (h.schemeCode == null || h.nav == null),
    )
    if (hasMissing) return true
    if (!lastIso) return true
    const refreshedAt = new Date(lastIso).getTime()
    if (!Number.isFinite(refreshedAt)) return true

    // Latest 23:00 IST (UTC+05:30) publish timestamp
    const nowUtc = Date.now()
    const istOffsetMs = 5.5 * 3600 * 1000
    const istNow = new Date(nowUtc + istOffsetMs)
    const cutoffIst = Date.UTC(
      istNow.getUTCFullYear(),
      istNow.getUTCMonth(),
      istNow.getUTCDate(),
      23,
      0,
      0,
    ) - istOffsetMs
    const latestPublishMs = nowUtc >= cutoffIst ? cutoffIst : cutoffIst - 24 * 3600 * 1000
    return refreshedAt < latestPublishMs
  }

  // Auto-refresh NAV on load only when needed (once, even under StrictMode's double effect).
  useEffect(() => {
    if (refreshedOnce.current) return
    refreshedOnce.current = true
    if (needsDailyNavRefresh(state.lastNavRefresh, state.holdings)) {
      void refreshNav(state.holdings)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const [showZeroValue, setShowZeroValue] = useState(false)
  const visibleHoldings = useMemo(
    () => (showZeroValue ? state.holdings : state.holdings.filter((h) => h.valuePending || Math.round(h.currentValue) > 0)),
    [state.holdings, showZeroValue],
  )

  // Live XIRR from CAS transactions (or purchaseDate), excluding holdings without
  // complete cashflow history so an opening-balance or undated holding never inflates XIRR.
  const liveXirr = useMemo(() => {
    const { txns, total } = completeCashflowsForXirr(visibleHoldings)
    if (txns.length === 0 || total <= 0) return null
    return xirr(txns, total, localDateString())
  }, [visibleHoldings])

  const dayChange = useMemo(() => {
    let amount = 0
    let known = false
    for (const h of visibleHoldings) {
      const dc = dayChangeForHolding(h)
      if (dc) {
        amount += dc.amount
        known = true
      }
    }
    return known ? amount : null
  }, [visibleHoldings])

  // Header chip: today's portfolio change — only when EVERY priceable fund
  // has a NAV + previous NAV (complete). Falls back to the date chip otherwise.
  const headerDayChange = useMemo(() => computeHeaderDayChange(visibleHoldings), [visibleHoldings])

  const applyParsed = (parsed: ParsedCas, mode: 'replace' | 'merge') => {
    const incoming = parsedToHoldings(parsed)
    let holdings: Holding[]
    if (mode === 'replace') {
      holdings = incoming
    } else {
      holdings = mergeCasHoldings(state.holdings, incoming)
    }
    // Buckets are the single routing layer: CAS-imported funds reach goals
    // through buckets, and allocations are derived from them.
    let buckets = state.buckets ?? []
    if (mode === 'replace') {
      // Fresh start: rebuild buckets from the seed allocations.
      const rebuilt = seedAllocations(holdings, state.goals)
      buckets = bucketsFromAllocations(rebuilt, holdings, state.goals)
    } else {
      // Merge: existing holdings keep their buckets; fresh holdings get the
      // default routing (equity → Retirement, debt → Emergency, gold → Gold Reserve).
      for (const h of holdings) {
        if (state.holdings.some((x) => x.id === h.id)) continue
        const cls = classifyHolding(h)
        const goalId =
          cls === 'equity' ? 'goal-retirement' : cls === 'debt' ? 'goal-emergency' : cls === 'gold' ? 'goal-gold' : null
        const goal = state.goals.find((g) => g.id === goalId)
        if (goal) buckets = addHoldingToGoalBucket(buckets, h.id, goal.id, 100, state.goals)
      }
    }
    const allocations = allocationsFromBuckets(buckets, holdings, state.goals)
    snapshot()
    if (mode === 'replace') {
      try {
        localStorage.removeItem('mf-goal-tracker-pre-combine')
      } catch {
        // ignore
      }
      update({ holdings, allocations, buckets, preCombine: null })
    } else {
      update({ holdings, allocations, buckets })
    }
    showNotice(
      mode === 'replace'
        ? `Done — ${incoming.length} funds from your CAS are now in your tracker. Check the goal links on the Holdings tab.`
        : `Done — ${incoming.length} CAS funds merged in: new ones added, existing ones updated with units and transactions.`,
      true,
    )
    setTab('holdings')
    if (user) {
      void saveCasSnapshot({
        parsedHoldings: parsed.holdings,
        previousHoldings: state.holdings,
        folios: parsed.folios,
        mode,
        statementDate: localDateString(),
      })
        .then(() => setCasRefreshKey((k) => k + 1))
        .catch(() => {
          // Non-blocking: local state is already updated
        })
    }
    // Fresh NAVs right after import (quiet — keeps the import notice + Undo).
    // This is what gives every holding its previous-day NAV, so the header
    // chip can show today's change without an extra tap.
    void refreshNav(holdings, true)
  }

  const setGoals = (goals: Goal[]) => {
    // At most one goal may be the retirement goal: the first flagged one wins.
    const firstRetirement = goals.find((g) => g.isRetirement)
    if (firstRetirement) {
      goals = goals.map((g) => (g === firstRetirement ? g : { ...g, isRetirement: undefined }))
    }
    const prev = state.goals
    if (goals.length > prev.length) {
      const added = goals.find((g) => !prev.some((p) => p.id === g.id))
      snapshot()
      showNotice(
        added
          ? `Done — ${added.name || 'New goal'} is set${added.targetAmount > 0 ? `: ${inr(added.targetAmount)}` : ''}${added.targetDate ? ` by ${fmtDate(added.targetDate)}` : ''}.`
          : 'Done — goal added.',
        true,
      )
    } else if (goals.length < prev.length) {
      snapshot()
      showNotice('Goal deleted.', true)
    }
    if (user) {
      const prevMap = new Map(prev.map((g) => [g.id, g]))
      const nextMap = new Map(goals.map((g) => [g.id, g]))
      for (const g of goals) {
        const old = prevMap.get(g.id)
        if (!old || JSON.stringify(old) !== JSON.stringify(g)) {
          void saveIndividualGoal(g).catch(() => {})
        }
      }
      for (const old of prev) {
        if (!nextMap.has(old.id)) {
          void deleteIndividualGoal(old.id).catch(() => {})
        }
      }
    }
    update({ goals })
  }

  // Issue 2: a newly added MF holding starts pending — its stored currentValue
  // is only an invested placeholder, never shown as a value — and the app
  // fetches its latest NAV immediately so it gets a real value without the
  // user tapping Refresh. Non-MF assets keep the user's entered value.
  const handleAddHolding = (h: Holding, goalId?: string | null) => {
    snapshot()
    const holdings = [...state.holdings, h]
    let buckets = state.buckets ?? []
    if (goalId) {
      const goal = state.goals.find((g) => g.id === goalId)
      if (goal) buckets = addHoldingToGoalBucket(buckets, h.id, goal.id, 100, state.goals)
    }
    const allocations = allocationsFromBuckets(buckets, holdings, state.goals)
    update({ holdings, buckets, allocations })
    showNotice(`Done — ${h.name.split(' — ')[0]} is now in your holdings.`, true)
    // Fetch the NAV right away (unless the holding already carries one).
    if ((h.assetType ?? 'mf') === 'mf' && h.schemeCode != null && h.units != null && h.valuePending) {
      void refreshHoldingNav(h.id)
    }
  }

  /** Fetch the latest NAV for one holding and clear its pending flag on success. */
  const refreshHoldingNav = async (holdingId: string) => {
    const h = state.holdings.find((x) => x.id === holdingId)
    if (!h || h.schemeCode == null) return
    try {
      const r = await fetchLatestNav(h.schemeCode)
      const currentValue = h.units != null ? h.units * r.nav : h.currentValue
      update({
        holdings: state.holdings.map((x) =>
          x.id === holdingId
            ? { ...x, nav: r.nav, navDate: r.date, prevNav: r.prevNav ?? null, prevNavDate: r.prevDate ?? null, currentValue, valuePending: h.units != null ? false : h.valuePending }
            : x,
        ),
        lastNavRefresh: new Date().toISOString(),
      })
    } catch {
      // Stays pending — the Holdings tab shows a Retry button.
    }
  }

  // Issue 3: buckets are the single write path for goal routing. A bucket edit
  // writes through to the stored allocations (derived) and logs a goal event,
  // so the two can never disagree.
  const setBuckets = (buckets: Bucket[]) => {
    const allocations = allocationsFromBuckets(buckets, state.holdings, state.goals)
    const events = allocationMoveEvents(state.allocations, allocations, state.holdings, state.goals)
    snapshot()
    update({
      buckets,
      allocations,
      goalEvents: events.length > 0 ? [...events, ...(state.goalEvents ?? [])].slice(0, 20) : state.goalEvents,
    })
  }

  const goTab = (t: Tab, buzz: 'tap' | 'primary' | 'selection' | 'none' = 'tap') => {
    if (buzz === 'tap') haptics.tap()
    else if (buzz === 'primary') haptics.primary()
    else if (buzz === 'selection') haptics.selection()
    if (t !== tab) window.scrollTo(0, 0)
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

  const moreIconSvg = (t: Tab) => {
    const props = { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
    if (t === 'cas') {
      return (
        <svg {...props}>
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <polyline points="17 8 12 3 7 8" />
          <line x1="12" y1="3" x2="12" y2="15" />
        </svg>
      )
    }
    if (t === 'expenses') {
      return (
        <svg {...props}>
          <path d="M6 4h11" />
          <path d="M6 9h11" />
          <path d="M6 14l7 6" />
          <path d="M6 14h4a4 4 0 0 0 0-8" />
        </svg>
      )
    }
    if (t === 'retirement') {
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
        </svg>
      )
    }
    return (
      <svg {...props}>
        <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
        <polyline points="17 21 17 13 7 13 7 21" />
        <polyline points="7 3 7 8 15 8" />
      </svg>
    )
  }

  /** Inline SVG dock icons (21px via CSS) — the draft's dock uses drawn
   *  icons, not text glyphs. Kept separate from navIcon() so the desktop
   *  More dropdown keeps its glyphs. */
  const navIconSvg = (t: Tab | 'more'): React.ReactNode => {
    const stroke = {
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 2,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    } as const
    switch (t) {
      case 'dashboard':
        return (
          <svg {...stroke} aria-hidden>
            <path d="M3 10.5 12 3l9 7.5" />
            <path d="M5 9.5V21h14V9.5" />
          </svg>
        )
      case 'goals':
        return (
          <svg {...stroke} aria-hidden>
            <circle cx="12" cy="12" r="9" />
            <circle cx="12" cy="12" r="4.5" />
          </svg>
        )
      case 'holdings':
        return (
          <svg {...stroke} aria-hidden>
            <path d="M4 19V9M10 19V5M16 19v-8M22 19H2" />
          </svg>
        )
      case 'analysis':
        return (
          <svg {...stroke} aria-hidden>
            <path d="M4 20V10M12 20V4M20 20v-7" />
          </svg>
        )
      default:
        return (
          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden>
            <circle cx="5" cy="12" r="1.8" />
            <circle cx="12" cy="12" r="1.8" />
            <circle cx="19" cy="12" r="1.8" />
          </svg>
        )
    }
  }

  return (
    <div className="w-full px-4 pb-[calc(120px+env(safe-area-inset-bottom,0px))] sm:px-6 lg:px-10 xl:px-12 md:pb-16">
      {/* Top bar — PDFTool-style: logo + name left; NAV status chip, theme toggle, auth/avatar right.
          No value/amount anywhere in the header — the selected goal's amount lives on the
          Goal card on the Dashboard/Goals tab. */}
      <header className="header-solid sticky top-0 z-40 -mx-4 px-3 py-2 sm:-mx-6 sm:px-6 sm:py-3 lg:-mx-10 lg:px-10 xl:-mx-12 xl:px-12">
        <div className="flex w-full items-center justify-between gap-2">
          <button onClick={() => goTab('dashboard')} className="flex min-w-0 items-center gap-2.5 text-left" aria-label="Goal Tracker — home">
            <img
              src="/logo.png"
              alt="Goal Tracker"
              className="gt-logo-mark h-9 w-9 shrink-0 object-contain sm:h-10 sm:w-10"
            />
            <span className="min-w-0 truncate leading-tight sm:hidden">
              <span className="block truncate text-sm font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
                {TABS.find((t) => t.id === tab)?.label ?? 'Home'}
              </span>
              <span className="flex items-center gap-1 whitespace-nowrap text-[10px]" style={{ color: 'var(--text-muted)' }}>
                {user ? (
                  <>
                    <span
                      className="header-popover-span inline-block h-1.5 w-1.5 rounded-full"
                      style={{
                        background:
                          syncStatus === 'syncing'
                            ? '#f59e0b'
                            : syncStatus === 'error'
                              ? '#ef4444'
                              : '#10b981',
                      }}
                    />
                    {syncStatus === 'syncing' ? 'Syncing…' : syncStatus === 'error' ? 'Sync error' : 'Synced'}
                  </>
                ) : (
                  'Goal Tracker'
                )}
              </span>
            </span>
            <span className="hidden shrink-0 leading-tight sm:block">
              <span className="block whitespace-nowrap text-base font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
                Goal<span style={{ color: 'var(--primary)' }}> Tracker</span>
              </span>
              <span className="block whitespace-nowrap text-[11px]" style={{ color: 'var(--text-muted)' }}>Mutual Funds</span>
            </span>
          </button>
          <div className="flex min-w-0 shrink items-center justify-end gap-1 sm:gap-2">
            {/* Header NAV chip: only shown when there is real data — today's change
                or a past refresh. With no holdings and no refresh it is hidden
                entirely (no "NAV · pending" in the header). */}
            {(headerDayChange?.complete || state.lastNavRefresh) && (
            <button
              className="nav-chip min-w-0 truncate"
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
              {refreshing ? (
                <span style={{ color: 'var(--text-secondary)' }}>Updating…</span>
              ) : headerDayChange?.complete ? (
                <>
                  <span className="sm:hidden">
                    {headerDayChange.totalChange > 0 ? '▲' : headerDayChange.totalChange < 0 ? '▼' : '—'}{' '}
                    {signedPct(headerDayChange.pct)}
                  </span>
                  <span className="hidden sm:inline">
                    {headerDayChange.totalChange > 0 ? '▲' : headerDayChange.totalChange < 0 ? '▼' : '—'}{' '}
                    {signedInr(headerDayChange.totalChange)} · {signedPct(headerDayChange.pct)} today
                  </span>
                </>
              ) : (
                <>
                  <span className="sm:hidden">
                    {state.lastNavRefresh
                      ? new Date(state.lastNavRefresh).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
                      : 'NAV'}
                  </span>
                  <span className="hidden sm:inline">
                    NAV ·{' '}
                    {state.lastNavRefresh
                      ? new Date(state.lastNavRefresh).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
                      : 'pending'}
                  </span>
                </>
              )}
            </button>
            )}
            <button
              type="button"
              onClick={() => {
                haptics.tap()
                handleRefreshNav()
              }}
              disabled={refreshing}
              className="flex h-9 w-9 min-h-0 shrink-0 items-center justify-center rounded-lg border text-xs font-semibold sm:h-10 sm:w-auto sm:gap-1.5 sm:px-3"
              style={{ borderColor: 'var(--border-strong)', color: 'var(--primary)' }}
              aria-label={refreshing ? 'Updating NAV' : 'Refresh NAV'}
              title={refreshing ? 'Updating NAV…' : 'Refresh NAV'}
            >
              <span className={refreshing ? 'inline-block animate-spin' : 'inline-block'} aria-hidden>↻</span>
              <span className="hidden sm:inline">{refreshing ? 'Updating…' : 'Refresh'}</span>
            </button>
            {installPrompt && (
              <button
                type="button"
                onClick={async () => {
                  haptics.tap()
                  try {
                    await installPrompt.prompt()
                    const choice = await installPrompt.userChoice
                    if (choice.outcome === 'accepted') setInstallPrompt(null)
                  } catch {
                    setInstallPrompt(null)
                  }
                }}
                className="flex h-9 min-h-0 shrink-0 items-center gap-1 rounded-lg border px-2.5 text-xs font-semibold sm:h-10 sm:px-3"
                style={{ borderColor: 'var(--primary)', color: 'var(--primary)', background: 'var(--accent-soft)' }}
                aria-label="Install app"
                title="Install Goal Tracker app"
              >
                <span aria-hidden>⬇</span>
                <span className="hidden sm:inline">Install</span>
              </button>
            )}
            <button
              onClick={() => {
                haptics.tap()
                setHelpOpen(true)
              }}
              className={`${user ? 'hidden sm:flex' : 'flex'} h-9 w-9 min-h-0 shrink-0 items-center justify-center rounded-lg border text-xs font-bold sm:h-10 sm:w-10 sm:text-sm`}
              style={{ borderColor: 'var(--border-strong)', color: 'var(--text-2)' }}
              aria-label="Help & Glossary"
              title="Help & Glossary"
            >
              ?
            </button>
            <button
              onClick={() => {
                haptics.tap()
                setTheme(theme === 'dark' ? 'light' : 'dark')
              }}
              className="hidden h-9 w-9 min-h-0 shrink-0 items-center justify-center rounded-lg border text-sm sm:flex sm:h-10 sm:w-10 sm:text-base"
              style={{ borderColor: 'var(--border-strong)', color: 'var(--text-2)' }}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            >
              <span key={theme} className="theme-icon">
                {theme === 'dark' ? '☀' : '☾'}
              </span>
            </button>
            {user ? (
              <div ref={userMenuRef} className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    haptics.tap()
                    setUserMenuOpen((v) => !v)
                  }}
                  className="relative flex h-9 w-9 min-h-0 items-center justify-center rounded-lg border p-0 text-xs font-semibold sm:h-10 sm:w-auto sm:gap-2 sm:px-2.5"
                  style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                  title={user.email ?? 'Account'}
                  aria-label="Account menu"
                >
                  {user.photoURL && !photoError ? (
                    <img
                      src={user.photoURL}
                      alt={user.displayName || 'Profile'}
                      referrerPolicy="no-referrer"
                      onError={() => setPhotoError(true)}
                      className="h-full w-full shrink-0 rounded-lg object-cover sm:h-6 sm:w-6"
                    />
                  ) : (
                    <span
                      className="flex h-full w-full shrink-0 items-center justify-center rounded-lg text-[11px] font-bold text-white sm:h-6 sm:w-6"
                      style={{ background: 'var(--gradient-brand)' }}
                    >
                      {(user.displayName || user.email || 'U').slice(0, 2).toUpperCase()}
                    </span>
                  )}
                  <span
                    className="header-popover-span absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white sm:hidden"
                    style={{
                      background:
                        syncStatus === 'syncing'
                          ? '#f59e0b'
                          : syncStatus === 'error'
                            ? '#ef4444'
                            : '#10b981',
                    }}
                  />
                  <span className="hidden sm:inline">
                    {syncStatus === 'syncing'
                      ? 'Syncing…'
                      : syncStatus === 'error'
                        ? 'Sync error'
                        : 'Synced'}
                  </span>
                </button>
                {userMenuOpen && (
                  <div
                    className="absolute right-0 mt-2 w-64 rounded-2xl border p-3 shadow-xl z-40"
                    style={{
                      background: 'var(--bg-surface)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text)',
                    }}
                  >
                    <div className="flex items-center gap-2.5">
                      {user.photoURL && !photoError ? (
                        <img
                          src={user.photoURL}
                          alt={user.displayName || 'Profile'}
                          referrerPolicy="no-referrer"
                          onError={() => setPhotoError(true)}
                          className="h-9 w-9 shrink-0 rounded-lg object-cover"
                        />
                      ) : (
                        <span
                          className="header-popover-span flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-xs font-bold text-white"
                          style={{ background: 'var(--gradient-brand)' }}
                        >
                          {(user.displayName || user.email || 'U').slice(0, 2).toUpperCase()}
                        </span>
                      )}
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold">{user.displayName || 'Signed in'}</p>
                        <p className="truncate text-[11px]" style={{ color: 'var(--muted)' }}>
                          {user.email}
                        </p>
                      </div>
                    </div>
                    <div className="my-2.5 h-px" style={{ background: 'var(--border)' }} />
                    <div className="space-y-1">
                      <button
                        type="button"
                        onClick={() => {
                          haptics.tap()
                          setTheme(theme === 'dark' ? 'light' : 'dark')
                        }}
                        className="header-popover-btn flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-xs font-medium transition hover:opacity-80"
                        style={{ background: 'var(--input-bg)', color: 'var(--text)' }}
                      >
                        <span className="header-popover-span flex items-center gap-2">
                          <span className="header-popover-span">{theme === 'dark' ? '☀' : '☾'}</span>
                          <span>{theme === 'dark' ? 'Light theme' : 'Dark theme'}</span>
                        </span>
                        <span className="header-popover-span text-[10px] font-semibold" style={{ color: 'var(--muted)' }}>
                          Switch
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          haptics.tap()
                          setUserMenuOpen(false)
                          setHelpOpen(true)
                        }}
                        className="header-popover-btn flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-xs font-medium transition hover:opacity-80"
                        style={{ background: 'var(--input-bg)', color: 'var(--text)' }}
                      >
                        <span className="header-popover-span flex items-center gap-2">
                          <span className="header-popover-span font-bold">?</span>
                          <span>Help &amp; Glossary</span>
                        </span>
                        <span className="header-popover-span text-[10px]" style={{ color: 'var(--muted)' }}>
                          →
                        </span>
                      </button>
                    </div>
                    <div className="my-2.5 h-px" style={{ background: 'var(--border)' }} />
                    <button
                      type="button"
                      onClick={async () => {
                        setUserMenuOpen(false)
                        if (syncTimerRef.current) {
                          clearTimeout(syncTimerRef.current)
                          syncTimerRef.current = null
                          try {
                            await saveCloudState(state)
                          } catch {
                            // best-effort flush before sign out
                          }
                        }
                        cloudHydratedRef.current = false
                        clearState()
                        try {
                          localStorage.removeItem('mf-goal-tracker-selected-goal')
                          localStorage.removeItem('mf-goal-tracker-pre-combine')
                        } catch {
                          // ignore
                        }
                        setSelectedGoalId(null)
                        setState(emptyState())
                        await logout()
                        setNotice('Signed out — local data cleared.')
                      }}
                      className="header-popover-btn w-full rounded-xl px-3 py-2 text-left text-xs font-semibold transition hover:opacity-80"
                      style={{ background: 'var(--rose-soft)', color: 'var(--rose)' }}
                    >
                      Sign out
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  haptics.tap()
                  setAuthModalOpen(true)
                }}
                className="flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border px-3 text-xs font-semibold sm:h-10"
                style={{ borderColor: 'var(--accent-border)', background: 'var(--accent-soft)', color: 'var(--primary)' }}
              >
                Sign in
              </button>
            )}
          </div>
        </div>
      </header>

      <div className="pt-4 pb-2 md:py-5">
        {/* No Refresh NAV row here — the design has no such button above the
            nav. Refresh lives in the header as the rectangular ↻ button next to
            the day chip (all sizes); the day chip itself shows the change and
            the NAV date, and its sheet shows the last-refresh time. */}
        {!user && (
          <div className="mt-1">
            <button
              type="button"
              onClick={() => {
                haptics.tap()
                setAuthModalOpen(true)
              }}
              className="text-xs font-semibold underline underline-offset-2"
              style={{ color: 'var(--primary)' }}
              title="Sign in with Firebase to save CAS history, older assets, and individual goals to MongoDB — or keep using it locally in this browser."
            >
              Why sign in?
            </button>
          </div>
        )}
        {!navNoteDismissed && tab !== 'analysis' && (
          <div
            className="mt-3 flex items-start justify-between gap-3 rounded-2xl border px-4 py-2.5 text-xs leading-relaxed"
            style={{ borderColor: 'var(--border)', background: 'var(--card)', color: 'var(--muted)' }}
          >
            <span>
              MF NAV is published once a day by ~11pm IST — values refresh overnight, not intraday live. NAV data
              is AMFI's own, via mfapi.in. This is a tracking tool, not investment advice.
            </span>
            <button
              type="button"
              onClick={dismissNavNote}
              aria-label="Dismiss this note"
              className="shrink-0 rounded-full px-2 py-1 text-xs font-bold"
              style={{ color: 'var(--text-muted)' }}
            >
              ✕
            </button>
          </div>
        )}
        {notice && !(tab === 'analysis' && notice === 'NAV refreshed from mfapi.in (AMFI data).') && (
          <div
            className="mb-3 flex items-center justify-between gap-3 rounded-2xl border px-4 py-2.5 text-sm md:mb-0 md:mt-3"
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
          <p className="mb-3 rounded-2xl border px-4 py-2.5 text-xs md:mb-0 md:mt-3" style={{ borderColor: 'rgba(245,158,11,.35)', background: 'var(--amber-soft)', color: 'var(--amber)' }}>
            NAV errors: {state.navError}
          </p>
        )}
      </div>

      {/* Desktop top nav — 4 primaries + More (same 4 + More system as mobile). */}
      <nav className="relative z-20 mb-6 hidden gap-1 rounded-2xl border p-1 md:flex" style={{ borderColor: 'var(--border)', background: 'var(--card)' }}>
        {DESKTOP_TABS.map((t) => {
          const meta = TABS.find((x) => x.id === t)!
          return (
            <button
              key={t}
              onClick={() => goTab(t)}
              className="flex-1 whitespace-nowrap rounded-xl px-3 py-2 text-sm font-medium"
              style={
                tab === t
                  ? { background: 'var(--primary)', color: 'var(--on-primary)', boxShadow: 'var(--shadow-glow)' }
                  : { color: 'var(--muted)' }
              }
            >
              {meta.label}
            </button>
          )
        })}
        <div className="relative flex-1">
          <button
            onClick={() => setDesktopMoreOpen((v) => !v)}
            aria-expanded={desktopMoreOpen}
            className="w-full whitespace-nowrap rounded-xl px-3 py-2 text-sm font-medium"
            style={
              DESKTOP_MORE_TABS.includes(tab)
                ? { background: 'var(--primary)', color: 'var(--on-primary)', boxShadow: 'var(--shadow-glow)' }
                : { color: 'var(--muted)' }
            }
          >
            More ▾
          </button>
          {desktopMoreOpen && (
            <>
              <button
                className="fixed inset-0 z-40 cursor-default"
                aria-label="Close more menu"
                onClick={() => setDesktopMoreOpen(false)}
              />
              <div
                className="absolute right-0 z-50 mt-2 w-56 rounded-2xl border p-1.5 shadow-xl"
                style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
              >
                {DESKTOP_MORE_TABS.map((t) => {
                  const meta = TABS.find((x) => x.id === t)!
                  return (
                    <button
                      key={t}
                      onClick={() => {
                        setDesktopMoreOpen(false)
                        goTab(t)
                      }}
                      className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm font-medium"
                      style={
                        tab === t
                          ? { background: 'var(--accent-soft)', color: 'var(--primary)' }
                          : { color: 'var(--text)' }
                      }
                    >
                      <span aria-hidden>{moreIconSvg(t)}</span>
                      {meta.label}
                    </button>
                  )
                })}
              </div>
            </>
          )}
        </div>
      </nav>

      <main>
        <div key={tab} className="tab-panel">
        {tab === 'dashboard' && (
          <Dashboard
            user={user}
            holdings={visibleHoldings}
            allHoldings={state.holdings}
            goals={state.goals}
            allocations={state.allocations}
            selectedGoalId={selectedGoalId}
            goalEvents={state.goalEvents ?? []}
            checkIns={state.checkIns ?? []}
            snapshotXirr={state.snapshotXirr}
            liveXirr={liveXirr}
            lastNavRefresh={state.lastNavRefresh}
            navFailedFunds={state.navFailedFunds}
            dayChange={dayChange}
            onSelectGoal={setSelectedGoalId}
            onOpenDaySheet={() => setChipSheetOpen(true)}
            onImportCas={() => goTab('cas', 'primary')}
            onRestoreBackup={() => goTab('backup', 'primary')}
            onGoGoals={() => goTab('goals', 'primary')}
            onGoFunds={() => goTab('holdings', 'primary')}
            onAddFund={() => {
              setHoldingsForceAdd(true)
              goTab('holdings', 'primary')
            }}
            onCreateGoal={() => goTab('goals', 'primary')}
            onRefreshNav={handleRefreshNav}
            refreshing={refreshing}
          />
        )}
        {tab === 'goals' && (
          <>
            <GoalSelector goals={state.goals} selectedId={effectiveGoalId} progressById={progressById} onSelect={setSelectedGoalId} />
            <GoalsTab
              goals={state.goals}
              holdings={state.holdings}
              allocations={state.allocations}
              buckets={state.buckets ?? []}
              selectedGoalId={effectiveGoalId}
              mcAssumptions={mcAssumptions}
              onUpdateMcAssumptions={setMcAssumptions}
              onUpdateGoals={setGoals}
              onManageBuckets={(bucketId) => {
                setFocusBucketId(bucketId ?? null)
                setFocusBucketsNonce((n) => n + 1)
                goTab('analysis')
              }}
            />
          </>
        )}
        {tab === 'holdings' && (
          <HoldingsTab
            holdings={state.holdings}
            showZeroValue={showZeroValue}
            onToggleZeroValue={() => setShowZeroValue((v) => !v)}
            goals={state.goals}
            allocations={state.allocations}
            buckets={state.buckets ?? []}
            onUpdateHoldings={(h) => update({ holdings: h })}
            onCombineHoldings={(nextHoldings, nextAllocations, preCombine, idMap, restoreBuckets) => {
              snapshot()
              // Remap bucket members onto the merged holdings (via idMap) so
              // bucket slices survive the combine; undo restores the snapshot.
              const buckets = preCombine
                ? remapBucketHoldingIds(state.buckets ?? [], idMap ?? {})
                : (restoreBuckets ?? state.preCombine?.buckets ?? state.buckets ?? [])
              update({ holdings: nextHoldings, allocations: nextAllocations, buckets, preCombine: preCombine ?? null })
              showNotice(
                preCombine
                  ? `Combined duplicate folios — now ${nextHoldings.length} holdings.`
                  : `Separated combined folios — now ${nextHoldings.length} holdings.`,
                true,
              )
            }}
            onAddHolding={handleAddHolding}
            onRefreshHoldingNav={refreshHoldingNav}
            onManageBuckets={() => {
              setFocusBucketsNonce((n) => n + 1)
              goTab('analysis')
            }}
            onImportCas={() => goTab('cas', 'primary')}
            forceAdd={holdingsForceAdd}
            onForceAddConsumed={() => setHoldingsForceAdd(false)}
            focusHoldingId={focusHoldingId}
            onFocusConsumed={() => setFocusHoldingId(null)}
            cloudPreCombine={state.preCombine ?? null}
            onPreviewTax={(id) => {
              setRedeemHoldingId(id)
              goTab('analysis')
            }}
          />
        )}
        {tab === 'cas' && (
          <CasTab
            holdings={state.holdings}
            onApplyParsed={applyParsed}
            user={user}
            onOpenAuth={() => setAuthModalOpen(true)}
            casRefreshKey={casRefreshKey}
            isCombined={Boolean(state.preCombine) || state.holdings.some((h) => (h.folio ?? '').includes(','))}
            onUndoCombine={
              state.preCombine
                ? () => {
                    const prev = state.preCombine!
                    snapshot()
                    update({ holdings: prev.holdings, allocations: prev.allocations, buckets: prev.buckets ?? state.buckets ?? [], preCombine: null })
                    try {
                      localStorage.removeItem('mf-goal-tracker-pre-combine')
                    } catch {
                      // ignore
                    }
                    showNotice(`Separated combined folios — now ${prev.holdings.length} holdings.`, true)
                  }
                : undefined
            }
          />
        )}
        {tab === 'analysis' && (
          <AnalysisTab
            holdings={state.holdings}
            goals={state.goals}
            allocations={state.allocations}
            buckets={state.buckets ?? []}
            onUpdateBuckets={setBuckets}
            redeemHoldingId={redeemHoldingId}
            focusBucketsNonce={focusBucketsNonce}
            focusBucketId={focusBucketId}
            onImportCas={() => goTab('cas', 'primary')}
          />
        )}
        {tab === 'expenses' && (
          <ExpensesTab
            monthlyExpenseToday={monthlyExpenseToday}
            expenseIsAssumed={expenseIsAssumed}
            onUpdateMonthlyExpense={updateMonthlyExpense}
            retireAge={retireAge}
            inflationPct={inflationPct}
            dateOfBirth={dateOfBirth}
            onGoRetirement={() => goTab('retirement', 'primary')}
          />
        )}
        {tab === 'retirement' && (
          <RetirementTab
            goals={state.goals}
            holdings={state.holdings}
            allocations={state.allocations}
            mcAssumptions={mcAssumptions}
            onUpdateMcAssumptions={setMcAssumptions}
            dateOfBirth={dateOfBirth}
            onUpdateDateOfBirth={(dob) => {
              setDateOfBirth(dob)
              update({ dateOfBirth: dob })
            }}
            monthlyExpenseToday={monthlyExpenseToday}
            onUpdateMonthlyExpense={updateMonthlyExpense}
            retireAge={retireAge}
            onUpdateRetireAge={setRetireAge}
            inflationPct={inflationPct}
            onUpdateInflationPct={setInflationPct}
            onUpdateGoals={setGoals}
          />
        )}
        {tab === 'backup' && (
          <BackupTab
            state={state}
            user={user}
            syncStatus={syncStatus}
            theme={theme}
            onToggleTheme={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            onImport={(s) => {
              const migratedBuckets = Array.isArray(s.buckets) ? migrateBucketShapes(s.buckets) : []
              const hydratedBuckets =
                migratedBuckets.length === 0 && (s.holdings?.length ?? 0) > 0 && (s.goals?.length ?? 0) > 0
                  ? bucketsFromAllocations(s.allocations ?? {}, s.holdings, s.goals)
                  : migratedBuckets
              const syncedAllocations =
                hydratedBuckets.length > 0
                  ? allocationsFromBuckets(hydratedBuckets, s.holdings ?? [], s.goals ?? [])
                  : (s.allocations ?? {})
              update({ ...s, buckets: hydratedBuckets, allocations: syncedAllocations })
              showNotice(
                `Backup restored — ${s.holdings.length} holdings, ${s.goals.length} goals, ${hydratedBuckets.length} buckets.`,
              )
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
            onDeleteGoalsOnly={() => {
              setGoals([])
              update({ allocations: {} })
            }}
            onDeleteHoldingsOnly={() => {
              update({ holdings: [], allocations: {}, lastNavRefresh: null, navError: null, navFailedFunds: [] })
            }}
            onDeleteBucketsOnly={() => {
              update({ buckets: [], fundGroups: [], goalEvents: [] })
            }}
            onDeleteCasHistoryOnly={async () => {
              await deleteAllCasHistory()
              setCasRefreshKey((k) => k + 1)
              setNotice('Saved CAS history & archived assets deleted from MongoDB.')
            }}
          />
        )}
        </div>
      </main>

      {/* Mobile bottom nav — 5 equal slots, design draft: Home | Goals | Funds | Analysis | More */}
      <nav className="bottom-nav" aria-label="Main navigation">
        {BOTTOM_TABS.map((t) => {
          const meta = TABS.find((x) => x.id === t)!
          return (
            <button key={t} onClick={() => goTab(t)} className={tab === t ? 'active' : ''} aria-current={tab === t ? 'page' : undefined} aria-label={meta.label} title={meta.label}>
              <span className="nav-icon" aria-hidden>{navIconSvg(t)}</span>
              <span className="nav-label">{meta.short}</span>
            </button>
          )
        })}
        <button onClick={() => setMoreOpen((v) => !v)} className={MORE_TABS.includes(tab) ? 'active' : ''} aria-expanded={moreOpen} aria-label="More sections" title="More sections">
          <span className="nav-icon" aria-hidden>{navIconSvg('more')}</span>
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
                  <span className="more-icon" aria-hidden>{moreIconSvg(t)}</span>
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
        onSelectHolding={(id) => {
          setFocusHoldingId(id)
          goTab('holdings')
        }}
      />

      <AuthModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
      />
      <HelpModal
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
      />
    </div>
  )
}
