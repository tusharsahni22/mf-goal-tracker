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
import { computeGoalStats, withSafeGoalDefaults } from './lib/goals'
import {
  addHoldingToGoalBucket,
  allocationsFromBuckets,
  bucketsFromAllocations,
  migrateBucketShapes,
  remapBucketHoldingIds,
} from './lib/buckets'
import { DEFAULT_MC_ASSUMPTIONS, type MonteCarloAssumptions } from './lib/montecarlo'
import { allocationMoveEvents } from './lib/activity'
import { computeHeaderDayChange } from './lib/dayChange'
import { mergeCasHoldings } from './lib/cas'
import { haptics } from './lib/haptics'
import { getNominees, saveNominee } from './lib/nominees'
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
import ProfileSheet from './components/ProfileSheet'
import DayChangeSheet from './components/DayChangeSheet'
import NotificationsSheet, { buildNotifications } from './components/NotificationsSheet'
import GoalSelector from './components/GoalSelector'
void GoalSelector
import Dashboard from './components/Dashboard'
import GoalsTab from './components/GoalsTab'
import HoldingsTab from './components/HoldingsTab'
import CasTab, { parsedToHoldings } from './components/CasTab'
import AnalysisTab from './components/AnalysisTab'
import BackupTab from './components/BackupTab'
import RetirementTab from './components/RetirementTab'
import ExpensesTab from './components/ExpensesTab'
import MoreTab from './components/MoreTab'
import EmergencyPlan from './components/EmergencyPlan'
import BuyListTab from './components/BuyListTab'
import SipsTab from './components/SipsTab'
import FamilyView from './components/FamilyView'
import YearReview from './components/YearReview'
import InterestRatesTab from './components/InterestRatesTab'
import MoneySaverTab from './components/MoneySaverTab'
import { extractSipsFromHoldings } from './lib/sips'
import { useDismissedBanner } from './lib/useDismissedBanner'

type Tab =
  | 'dashboard'
  | 'goals'
  | 'cas'
  | 'analysis'
  | 'more'
  | 'holdings'
  | 'expenses'
  | 'retirement'
  | 'backup'
  | 'emergency'
  | 'family'
  | 'buylist'
  | 'sips'
  | 'year'
  | 'rates'
  | 'saver'

const TABS: { id: Tab; label: string; short: string; kicker: string }[] = [
  { id: 'dashboard', label: 'Home', short: 'Home', kicker: 'MF Goal Tracker' },
  { id: 'goals', label: 'Goals', short: 'Goals', kicker: 'MF Goal Tracker' },
  { id: 'cas', label: 'Import CAS', short: 'Upload', kicker: 'MF Goal Tracker' },
  { id: 'analysis', label: 'Analysis', short: 'Analysis', kicker: 'MF Goal Tracker' },
  { id: 'more', label: 'More', short: 'More', kicker: 'MF Goal Tracker' },
  { id: 'holdings', label: 'Holdings', short: 'Funds', kicker: 'More · Money tools' },
  { id: 'expenses', label: 'Expenses', short: 'Expenses', kicker: 'More · Planning' },
  { id: 'retirement', label: 'Retirement', short: 'Retire', kicker: 'More · Planning' },
  { id: 'backup', label: 'Backup & Settings', short: 'Backup', kicker: 'More · Data' },
  { id: 'rates', label: 'Interest rates', short: 'Rates', kicker: 'More · Settings' },
  { id: 'emergency', label: 'I need money fast', short: 'Emergency', kicker: 'More · Money tools' },
  { id: 'family', label: 'Family view', short: 'Family', kicker: 'More · Read-only' },
  { id: 'buylist', label: 'Payday buy list', short: 'Buy list', kicker: 'Home' },
  { id: 'sips', label: 'SIPs · next 30 days', short: 'SIPs', kicker: 'Home' },
  { id: 'year', label: 'Year in review', short: 'Review', kicker: 'Home' },
  { id: 'saver', label: 'Money saver', short: 'Saver', kicker: 'More · Money tools' },
]

const MORE_TABS: Tab[] = ['saver', 'retirement', 'expenses', 'emergency', 'family', 'holdings', 'year', 'cas', 'backup', 'rates']
const BOTTOM_TABS: Tab[] = ['dashboard', 'goals', 'cas', 'analysis', 'more']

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
  const [tabStack, setTabStack] = useState<Tab[]>(() => [tab])
  const [installPrompt, setInstallPrompt] = useState<(Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }) | null>(null)
  const [theme, setTheme] = useState<Theme>(loadTheme)
  const [moreOpen, setMoreOpen] = useState(false)
  const [moreClosing, setMoreClosing] = useState(false)
  const [desktopMoreOpen, setDesktopMoreOpen] = useState(false)
  const [navNoteDismissed] = useDismissedBanner('nav-note')
  void navNoteDismissed
  const [holdingsForceAdd, setHoldingsForceAdd] = useState(false)
  const [focusHoldingId, setFocusHoldingId] = useState<string | null>(null)
  const [redeemHoldingId, setRedeemHoldingId] = useState<string | null>(null)
  const [focusBucketsNonce, setFocusBucketsNonce] = useState(0)
  const [focusBucketId, setFocusBucketId] = useState<string | null>(null)
  const [focusTaxNonce, setFocusTaxNonce] = useState(0)
  const [focusRedeemNonce, setFocusRedeemNonce] = useState(0)
  const pendingFocusScrollRef = useRef(false)
  const [chipSheetOpen, setChipSheetOpen] = useState(false)
  const [kpiSheet, setKpiSheet] = useState<'xirr' | 'invested' | null>(null)
  const [notifOpen, setNotifOpen] = useState(false)
  const [notifSeenSig, setNotifSeenSig] = useState<string>(() => {
    try {
      return localStorage.getItem('mf_notif_seen_sig') || ''
    } catch {
      return ''
    }
  })
  const [refreshing, setRefreshing] = useState(false)
  const [notice, setNotice] = useState('')
  const [undoable, setUndoable] = useState(false)
  useEffect(() => {
    if (!notice) return
    const t = window.setTimeout(() => {
      setNotice('')
      setUndoable(false)
    }, 5000)
    return () => window.clearTimeout(t)
  }, [notice])
  const [user, setUser] = useState<User | null>(null)
  const [authModalOpen, setAuthModalOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [profileOpen, setProfileOpen] = useState(false)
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

  // Swipe-down-to-close for all bottom sheets (.gt-sheet-panel).
  useEffect(() => {
    let activePanel: HTMLElement | null = null
    let startY = 0
    let startTime = 0
    let currentDy = 0
    let dragging = false
    let startedInGrabBar = false

    const closePanel = (panel: HTMLElement) => {
      haptics.tap()
      panel.style.transition = ''
      panel.style.transform = ''
      const scrim = panel.previousElementSibling as HTMLElement | null
      if (scrim && scrim.classList.contains('fixed')) {
        scrim.click()
        return
      }
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    }

    const resetDrag = (panel: HTMLElement) => {
      panel.style.transition = 'transform 0.2s ease'
      panel.style.transform = ''
      setTimeout(() => {
        panel.style.transition = ''
      }, 210)
    }

    const onTouchStart = (ev: TouchEvent) => {
      if (ev.touches.length !== 1) return
      const panel = (ev.target as HTMLElement | null)?.closest?.('.gt-sheet-panel') as HTMLElement | null
      if (!panel) return
      const rect = panel.getBoundingClientRect()
      const t = ev.touches[0]
      startedInGrabBar = t.clientY - rect.top <= 48
      if (!startedInGrabBar && panel.scrollTop > 0) return
      activePanel = panel
      startY = t.clientY
      startTime = Date.now()
      currentDy = 0
      dragging = false
    }

    const onTouchMove = (ev: TouchEvent) => {
      if (!activePanel || ev.touches.length !== 1) return
      const dy = ev.touches[0].clientY - startY
      if (!dragging) {
        if (dy > 6 && (startedInGrabBar || activePanel.scrollTop <= 0)) {
          dragging = true
          activePanel.style.transition = 'none'
        } else if (dy < -6) {
          activePanel = null
          return
        } else {
          return
        }
      }
      if (dragging) {
        currentDy = Math.max(0, dy)
        activePanel.style.transform = `translateY(${currentDy}px)`
        if (ev.cancelable) ev.preventDefault()
      }
    }

    const onTouchEnd = () => {
      if (!activePanel) return
      const panel = activePanel
      const elapsed = Math.max(1, Date.now() - startTime)
      const velocity = currentDy / elapsed
      const shouldClose = dragging && (currentDy > 72 || (currentDy > 28 && velocity > 0.45))
      activePanel = null
      dragging = false
      if (shouldClose) closePanel(panel)
      else if (currentDy > 0) resetDrag(panel)
      currentDy = 0
    }

    const onPointerDown = (ev: PointerEvent) => {
      if (ev.pointerType !== 'mouse' || ev.button !== 0) return
      const panel = (ev.target as HTMLElement | null)?.closest?.('.gt-sheet-panel') as HTMLElement | null
      if (!panel) return
      const rect = panel.getBoundingClientRect()
      if (ev.clientY - rect.top > 48) return
      activePanel = panel
      startedInGrabBar = true
      startY = ev.clientY
      startTime = Date.now()
      currentDy = 0
      dragging = false
    }

    const onPointerMove = (ev: PointerEvent) => {
      if (!activePanel || ev.pointerType !== 'mouse') return
      const dy = ev.clientY - startY
      if (!dragging && dy > 4) {
        dragging = true
        activePanel.style.transition = 'none'
      }
      if (dragging) {
        currentDy = Math.max(0, dy)
        activePanel.style.transform = `translateY(${currentDy}px)`
      }
    }

    const onPointerUp = (ev: PointerEvent) => {
      if (ev.pointerType !== 'mouse') return
      onTouchEnd()
    }

    document.addEventListener('touchstart', onTouchStart, { passive: true })
    document.addEventListener('touchmove', onTouchMove, { passive: false })
    document.addEventListener('touchend', onTouchEnd)
    document.addEventListener('touchcancel', onTouchEnd)
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('pointermove', onPointerMove)
    document.addEventListener('pointerup', onPointerUp)
    return () => {
      document.removeEventListener('touchstart', onTouchStart)
      document.removeEventListener('touchmove', onTouchMove)
      document.removeEventListener('touchend', onTouchEnd)
      document.removeEventListener('touchcancel', onTouchEnd)
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('pointermove', onPointerMove)
      document.removeEventListener('pointerup', onPointerUp)
    }
  }, [])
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
      syncTimerRef.current = null
      saveCloudState(state)
        .then(() => setSyncStatus('synced'))
        .catch(() => setSyncStatus('error'))
    }, 350)
    return () => {
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current)
    }
  }, [state, user])

  // Flush pending cloud save on background/close, and pull latest cloud state when PWA returns to foreground.
  useEffect(() => {
    if (!user) return
    const flushNow = () => {
      if (!cloudHydratedRef.current || !syncTimerRef.current) return
      clearTimeout(syncTimerRef.current)
      syncTimerRef.current = null
      void saveCloudState(state)
        .then(() => setSyncStatus('synced'))
        .catch(() => setSyncStatus('error'))
    }
    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        flushNow()
      } else if (document.visibilityState === 'visible' && cloudHydratedRef.current && !syncTimerRef.current) {
        fetchCloudState()
          .then(({ exists, state: cloud }) => {
            if (!exists || !cloud || syncTimerRef.current) return
            const migratedBuckets = Array.isArray(cloud.buckets) ? migrateBucketShapes(cloud.buckets) : []
            const hydratedBuckets =
              migratedBuckets.length === 0 && (cloud.holdings?.length ?? 0) > 0 && (cloud.goals?.length ?? 0) > 0
                ? bucketsFromAllocations(cloud.allocations ?? {}, cloud.holdings, cloud.goals)
                : migratedBuckets
            const syncedAllocations =
              hydratedBuckets.length > 0
                ? allocationsFromBuckets(hydratedBuckets, cloud.holdings ?? [], cloud.goals ?? [])
                : (cloud.allocations ?? {})
            const cloudNominees = cloud.nominees && typeof cloud.nominees === 'object' ? cloud.nominees : {}
            const mergedNominees = { ...getNominees(), ...cloudNominees }
            for (const [folio, name] of Object.entries(mergedNominees)) {
              saveNominee(folio, name)
            }
            setState({
              ...cloud,
              goals: withSafeGoalDefaults(cloud.goals ?? []),
              buckets: hydratedBuckets,
              allocations: syncedAllocations,
              nominees: mergedNominees,
              navError: null,
              navFailedFunds: [],
            })
            setSyncStatus('synced')
          })
          .catch(() => {
            // Keep local state if background refresh fails
          })
      }
    }
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('pagehide', flushNow)
    return () => {
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('pagehide', flushNow)
    }
  }, [user, state])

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
            const cloudNominees =
              cloud.nominees && typeof cloud.nominees === 'object' ? cloud.nominees : {}
            const localNominees = getNominees()
            const mergedNominees = { ...localNominees, ...cloudNominees }
            for (const [folio, name] of Object.entries(mergedNominees)) {
              saveNominee(folio, name)
            }
            setState({
              ...cloud,
              goals: withSafeGoalDefaults(cloud.goals ?? []),
              buckets: hydratedBuckets,
              allocations: syncedAllocations,
              nominees: mergedNominees,
              navError: null,
              navFailedFunds: [],
            })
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
    if (metaTheme) metaTheme.setAttribute('content', theme === 'light' ? '#ffffff' : '#101F38')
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
    () => state.holdings.filter((h) => !h.hidden && (showZeroValue || h.valuePending || Math.round(h.currentValue) > 0)),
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

  const handleSignOut = async () => {
    if (syncTimerRef.current) clearTimeout(syncTimerRef.current)
    if (user && cloudHydratedRef.current) {
      try {
        await saveCloudState(state)
      } catch {
        // best-effort flush before sign out
      }
    }
    cloudHydratedRef.current = false
    setUserMenuOpen(false)
    clearState()
    try {
      localStorage.removeItem('mf-goal-tracker-selected-goal')
      localStorage.removeItem('mf-goal-tracker-pre-combine')
      localStorage.removeItem('mf-goal-tracker-nominees')
    } catch {
      // ignore
    }
    setSelectedGoalId(null)
    setRedeemHoldingId(null)
    setFocusBucketId(null)
    setProfileOpen(false)
    setState(emptyState())
    await logout()
    setNotice('Signed out — local data cleared.')
    goTab('dashboard', 'none', true)
  }

  const applyParsed = (parsed: ParsedCas, mode: 'replace' | 'merge') => {
    let mergedNominees = state.nominees ? { ...state.nominees } : undefined
    if (parsed.nominees && Object.keys(parsed.nominees).length > 0) {
      mergedNominees = { ...(state.nominees ?? {}), ...parsed.nominees }
      for (const [folio, name] of Object.entries(parsed.nominees)) {
        saveNominee(folio, name)
      }
    }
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
      update({ holdings, allocations, buckets, preCombine: null, ...(mergedNominees ? { nominees: mergedNominees } : {}) })
    } else {
      update({ holdings, allocations, buckets, ...(mergedNominees ? { nominees: mergedNominees } : {}) })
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

  const goTab = (
    t: Tab,
    buzz: 'tap' | 'primary' | 'selection' | 'none' = 'tap',
    replace = false,
  ) => {
    if (buzz === 'tap') haptics.tap()
    else if (buzz === 'primary') haptics.primary()
    else if (buzz === 'selection') haptics.selection()
    setTab(t)
    setTabStack((prev) => (replace ? [t] : prev[prev.length - 1] === t ? prev : [...prev, t]))
    setMoreOpen(false)
    const bodyEl = document.getElementById('gt-app-body')
    if (bodyEl) bodyEl.scrollTop = 0
  }

  const goBack = () => {
    haptics.tap()
    setTabStack((prev) => {
      if (prev.length <= 1) return prev
      const next = prev.slice(0, -1)
      setTab(next[next.length - 1])
      return next
    })
  }

  // Scroll to top on every tab / back navigation unless a targeted deep-link jump is handling scroll.
  useEffect(() => {
    if (pendingFocusScrollRef.current) {
      pendingFocusScrollRef.current = false
      return
    }
    const resetTop = () => {
      const bodyEl = document.getElementById('gt-app-body')
      if (bodyEl) bodyEl.scrollTop = 0
      document.documentElement.scrollTop = 0
      document.body.scrollTop = 0
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior })
    }
    resetTop()
    const raf = window.requestAnimationFrame(resetTop)
    const t = window.setTimeout(resetTop, 60)
    return () => {
      window.cancelAnimationFrame(raf)
      window.clearTimeout(t)
    }
  }, [tab])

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
    <div className="gt-stage">
      <div className="gt-phone">
        <header className="gt-app-head sticky top-0 z-40">
          {tabStack.length > 1 && (
            <button
              type="button"
              className="gt-icon-btn"
              onClick={goBack}
              aria-label="Back"
              title="Back"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M15 5l-7 7 7 7" />
              </svg>
            </button>
          )}
          <div className="titles">
            <div className="kicker">{TABS.find((t) => t.id === tab)?.kicker ?? 'MF Goal Tracker'}</div>
            <div className="screen-name">{TABS.find((t) => t.id === tab)?.label ?? 'Home'}</div>
          </div>
          <button
            type="button"
            className="gt-icon-btn gt-help-btn"
            onClick={() => {
              haptics.tap()
              setHelpOpen(true)
            }}
            aria-label="Help"
            title="Help"
          >
            ?
          </button>
          <button
            type="button"
            className="gt-icon-btn"
            disabled={refreshing}
            onClick={() => {
              haptics.primary()
              handleRefreshNav()
            }}
            aria-label="Refresh NAV"
            title="Refresh NAV"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
              className={refreshing ? 'spin' : ''}
              aria-hidden
            >
              <path d="M20 12a8 8 0 1 1-2.3-5.6M20 3v4h-4" />
            </svg>
          </button>
          <button
            type="button"
            className="gt-icon-btn"
            onClick={() => {
              haptics.tap()
              const items = buildNotifications(visibleHoldings, state.lastNavRefresh, liveXirr != null ? liveXirr * 100 : null)
              const sig = items.map((n) => `${n.id}:${n.title}:${n.when}`).join('|')
              setNotifSeenSig(sig)
              try {
                localStorage.setItem('mf_notif_seen_sig', sig)
              } catch {
                // ignore storage errors
              }
              setNotifOpen(true)
            }}
            aria-label="Notifications"
            title="Notifications"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M18 9a6 6 0 1 0-12 0c0 6-2 7-2 7h16s-2-1-2-7ZM10 20a2 2 0 0 0 4 0" />
            </svg>
            {(() => {
              const items = buildNotifications(visibleHoldings, state.lastNavRefresh, liveXirr != null ? liveXirr * 100 : null)
              const sig = items.map((n) => `${n.id}:${n.title}:${n.when}`).join('|')
              return items.length > 0 && notifSeenSig !== sig ? (
                <span className="badge">{items.length}</span>
              ) : null
            })()}
          </button>
          {user ? (
            <div ref={userMenuRef} className="relative shrink-0">
              <button
                type="button"
                className="gt-avatar"
                onClick={() => {
                  haptics.tap()
                  setProfileOpen(true)
                }}
                title={user.email ?? 'Profile and settings'}
                aria-label="Profile and settings"
              >
                {user.photoURL && !photoError ? (
                  <img
                    src={user.photoURL}
                    alt={user.displayName || 'Profile'}
                    referrerPolicy="no-referrer"
                    onError={() => setPhotoError(true)}
                    className="h-full w-full rounded-full object-cover"
                  />
                ) : (
                  (user.displayName || user.email || 'U').slice(0, 1).toUpperCase()
                )}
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
                className="gt-avatar"
                onClick={() => {
                  haptics.tap()
                  setProfileOpen(true)
                }}
                aria-label="Profile and settings"
                title="Profile and settings"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" width="18" height="18" aria-hidden>
                  <path d="M20 21a8 8 0 0 0-16 0M12 13a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z" />
                </svg>
              </button>
            )}
      </header>

      <main id="gt-app-body" className="gt-app-body">
        {notice && !(tab === 'analysis' && notice === 'NAV refreshed from mfapi.in (AMFI data).') && (
          <div
            className="mb-3 flex items-center justify-between gap-3 rounded-2xl border px-4 py-2.5 text-sm"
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
          <p className="mb-3 rounded-2xl border px-4 py-2.5 text-xs" style={{ borderColor: 'rgba(245,158,11,.35)', background: 'var(--amber-soft)', color: 'var(--amber)' }}>
            NAV errors: {state.navError}
          </p>
        )}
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
            onOpenBuyList={() => goTab('buylist')}
            onOpenSips={() => goTab('sips')}
            onOpenExpenses={() => goTab('expenses')}
            onOpenTaxHarvest={() => {
              pendingFocusScrollRef.current = true
              setFocusTaxNonce((n) => n + 1)
              goTab('analysis')
            }}
            onOpenYearReview={() => goTab('year')}
            onOpenKpiSheet={(kind) => setKpiSheet(kind)}
          />
        )}
        {tab === 'goals' && (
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
                pendingFocusScrollRef.current = true
                setFocusBucketId(bucketId ?? null)
                setFocusBucketsNonce((n) => n + 1)
                goTab('analysis')
              }}
              onOpenBreakGlass={() => goTab('emergency')}
          />
        )}
        {tab === 'holdings' && (
          <HoldingsTab
            holdings={state.holdings}
            nominees={state.nominees}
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
              pendingFocusScrollRef.current = true
              setFocusBucketId(null)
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
              pendingFocusScrollRef.current = true
              setRedeemHoldingId(id)
              setFocusRedeemNonce((n) => n + 1)
              goTab('analysis')
            }}
            interestRates={state.interestRates}
            onUpdateInterestRates={(rates) => update({ interestRates: rates })}
            onOpenRates={() => goTab('rates', 'primary')}
            fdTdsPref={state.fdTdsPref}
            onUpdateFdTdsPref={(pref) => update({ fdTdsPref: pref })}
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
            focusTaxNonce={focusTaxNonce}
            focusRedeemNonce={focusRedeemNonce}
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
            holdings={visibleHoldings}
            onGoRetirement={() => goTab('retirement', 'primary')}
            onGoSips={() => goTab('sips')}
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
            onOpenAuth={() => setAuthModalOpen(true)}
            onSignOut={() => void handleSignOut()}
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
              update({ ...s, goals: withSafeGoalDefaults(s.goals ?? []), buckets: hydratedBuckets, allocations: syncedAllocations })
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
        {tab === 'buylist' && (
          <BuyListTab
            holdings={visibleHoldings}
            sips={extractSipsFromHoldings(visibleHoldings)}
          />
        )}
        {tab === 'sips' && (
          <SipsTab
            holdings={visibleHoldings}
            sips={extractSipsFromHoldings(visibleHoldings)}
            onOpenBuyList={() => goTab('buylist')}
          />
        )}
        {tab === 'emergency' && (
          <EmergencyPlan
            holdings={state.holdings}
            goals={state.goals}
            allocations={state.allocations}
            buckets={state.buckets ?? []}
            onOpenRedeemPreview={(holdingId) => {
              pendingFocusScrollRef.current = true
              setRedeemHoldingId(holdingId)
              setFocusRedeemNonce((n) => n + 1)
              goTab('analysis')
            }}
            onOpenEmergencyGoal={(goalId) => {
              if (goalId) setSelectedGoalId(goalId)
              goTab('goals')
            }}
          />
        )}
        {tab === 'family' && (
          <FamilyView
            holdings={visibleHoldings}
            goals={state.goals}
            allocations={state.allocations}
            buckets={state.buckets ?? []}
            lastNavRefresh={state.lastNavRefresh}
            nominees={state.nominees}
          />
        )}
        {tab === 'year' && (
          <YearReview
            holdings={visibleHoldings}
            goals={state.goals}
            allocations={state.allocations}
            buckets={state.buckets ?? []}
            onDone={() => goTab('dashboard', 'tap', true)}
          />
        )}
        {tab === 'rates' && (
          <InterestRatesTab
            holdings={state.holdings}
            interestRates={state.interestRates}
            onSaveRates={(rates) => update({ interestRates: rates })}
            onShowNotice={(msg) => showNotice(msg)}
          />
        )}
        {tab === 'saver' && (
          <MoneySaverTab
            holdings={state.holdings}
            goals={state.goals}
            allocations={state.allocations}
            buckets={state.buckets ?? []}
            nominees={state.nominees}
            fdTdsRate={state.fdTdsPref?.rate}
            monthlyExpense={expenseIsAssumed ? null : monthlyExpenseToday}
            onSaveMonthlyExpense={updateMonthlyExpense}
            onOpenHolding={(id) => {
              pendingFocusScrollRef.current = true
              setFocusHoldingId(id)
              goTab('holdings')
            }}
            onOpenGoals={() => goTab('goals')}
            onOpenAnalysis={() => goTab('analysis')}
          />
        )}
        {tab === 'more' && (
          <MoreTab
            user={user}
            totalValue={visibleHoldings.reduce((s, h) => s + (h.valuePending ? 0 : h.currentValue), 0)}
            holdingsCount={visibleHoldings.length}
            folioCount={new Set(visibleHoldings.filter((h) => (h.assetType ?? 'mf') === 'mf').map((h) => h.folio).filter(Boolean)).size}
            xirrPct={liveXirr != null ? liveXirr * 100 : state.snapshotXirr > 0 ? state.snapshotXirr : null}
            interestRates={state.interestRates}
            onNavigate={(t) => goTab(t)}
            onOpenRedeem={() => {
              goTab('analysis')
              setFocusRedeemNonce((n) => n + 1)
            }}
            onOpenProfile={() => setProfileOpen(true)}
            onOpenAuth={() => setAuthModalOpen(true)}
            onSignOut={() => void handleSignOut()}
          />
        )}
        </div>
      </main>

      {/* Bottom nav — 5 slots: Home | Goals | Upload (centre FAB) | Analysis | More */}
      <nav className="gt-app-nav fixed inset-x-0 bottom-0 z-40" aria-label="Main navigation">
        {BOTTOM_TABS.map((t) => {
          const meta = TABS.find((x) => x.id === t)!
          const isMoreActive = t === 'more' && (tab === 'more' || MORE_TABS.includes(tab))
          const isActive = tab === t || isMoreActive
          if (t === 'cas') {
            return (
              <div key={t} className={`gt-fab-wrap${isActive ? ' on' : ''}`}>
                <button
                  type="button"
                  className="gt-fab"
                  onClick={() => goTab('cas', 'primary', true)}
                  aria-current={isActive ? 'page' : undefined}
                  aria-label="Upload CAS"
                  title="Upload CAS"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M12 16V4m0 0 4 4m-4-4L8 8M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" />
                  </svg>
                </button>
                <span>{meta.short}</span>
              </div>
            )
          }
          return (
            <button
              key={t}
              type="button"
              onClick={() => goTab(t, 'tap', true)}
              className={`nav-tab${isActive ? ' on' : ''}`}
              aria-current={isActive ? 'page' : undefined}
              aria-label={meta.label}
              title={meta.label}
            >
              <span aria-hidden>{navIconSvg(t)}</span>
              <span>{meta.short}</span>
            </button>
          )
        })}
      </nav>
      </div>

      {/* KPI detail sheet (XIRR / Invested) */}
      {kpiSheet && (
        <div className="fixed inset-0 z-[60] flex items-end justify-center sm:items-center">
          <div
            className="fixed inset-0"
            style={{ background: 'rgba(4, 8, 18, 0.55)' }}
            onClick={() => setKpiSheet(null)}
            aria-hidden
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label={kpiSheet === 'xirr' ? 'Portfolio XIRR' : 'Invested breakdown'}
            className="relative z-10 w-full max-w-md rounded-t-[32px] border-t px-5 pb-6 pt-3 sm:rounded-[32px] sm:border"
            style={{ background: 'var(--surface)', borderColor: 'var(--border)', maxHeight: '85dvh', overflowY: 'auto' }}
          >
            <div className="mx-auto mb-4 h-[5px] w-11 rounded-full sm:hidden" style={{ background: 'var(--border)' }} aria-hidden />
            {kpiSheet === 'xirr' ? (
              <>
                <h3 className="text-[19px] font-bold tracking-tight" style={{ color: 'var(--text)' }}>
                  XIRR {liveXirr != null ? `${(liveXirr * 100).toFixed(2)}%` : state.snapshotXirr > 0 ? `${state.snapshotXirr.toFixed(2)}%` : '—'}
                </h3>
                <p className="gt-sub mt-1">
                  Money-weighted return, real after inflation, across all holdings — the honest number, not a fund brochure number.
                </p>
                <div className="gt-rows mt-2">
                  <div className="gt-row">
                    <span className="main"><b>Your portfolio</b></span>
                    <span className="amt"><b>{liveXirr != null ? `${(liveXirr * 100).toFixed(2)}%` : state.snapshotXirr > 0 ? `${state.snapshotXirr.toFixed(2)}%` : '—'}</b></span>
                  </div>
                  <div className="gt-row">
                    <span className="main"><b>Holdings tracked</b></span>
                    <span className="amt"><b>{visibleHoldings.length}</b></span>
                  </div>
                </div>
                <button
                  type="button"
                  className="gt-btn"
                  onClick={() => {
                    setKpiSheet(null)
                    goTab('analysis')
                  }}
                >
                  Open Analysis
                </button>
              </>
            ) : (
              (() => {
                const mfInv = visibleHoldings
                  .filter((h) => !h.assetType || h.assetType === 'mf')
                  .reduce((s, h) => s + h.invested, 0)
                const otherInv = visibleHoldings
                  .filter((h) => h.assetType && h.assetType !== 'mf')
                  .reduce((s, h) => s + h.invested, 0)
                const totalInv = mfInv + otherInv
                const sipTotal = extractSipsFromHoldings(visibleHoldings).reduce((s, x) => s + x.amount * 12, 0)
                const sipsApprox = Math.min(mfInv, sipTotal)
                const lumpApprox = Math.max(0, mfInv - sipsApprox)
                return (
                  <>
                    <h3 className="text-[19px] font-bold tracking-tight" style={{ color: 'var(--text)' }}>
                      Invested · {inr(totalInv)}
                    </h3>
                    <p className="gt-sub mt-1">SIPs, lump sums, and other assets across all holdings.</p>
                    <div className="gt-rows mt-2">
                      <div className="gt-row">
                        <span className="main"><b>SIPs (annualised)</b></span>
                        <span className="amt"><b>{inr(sipsApprox)}</b></span>
                      </div>
                      <div className="gt-row">
                        <span className="main"><b>Lump sums &amp; prior</b></span>
                        <span className="amt"><b>{inr(lumpApprox)}</b></span>
                      </div>
                      <div className="gt-row">
                        <span className="main"><b>Other assets</b><span>Gold, PPF, EPF, Bank FD, RD &amp; Stocks</span></span>
                        <span className="amt"><b>{inr(otherInv)}</b></span>
                      </div>
                    </div>
                  </>
                )
              })()
            )}
            <button type="button" className="gt-btn" onClick={() => setKpiSheet(null)}>
              Close
            </button>
          </div>
        </div>
      )}

      {/* Notifications sheet (prototype Bell button) */}
      <NotificationsSheet
        open={notifOpen}
        onClose={() => setNotifOpen(false)}
        items={buildNotifications(visibleHoldings, state.lastNavRefresh, liveXirr != null ? liveXirr * 100 : null)}
      />

      {/* Header chip sheet: today's change, fund by fund. */}
      <DayChangeSheet
        open={chipSheetOpen}
        onClose={() => setChipSheetOpen(false)}
        dayChange={headerDayChange}
        lastNavRefresh={state.lastNavRefresh ?? null}
        onImportCas={() => goTab('cas')}
        onSelectHolding={(id) => {
          pendingFocusScrollRef.current = true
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
      <ProfileSheet
        open={profileOpen}
        onClose={() => setProfileOpen(false)}
        user={user}
        goalsCount={state.goals.length}
        holdingsCount={visibleHoldings.length}
        folioCount={new Set(visibleHoldings.map((h) => h.folio).filter(Boolean)).size}
        totalValue={visibleHoldings.reduce((s, h) => s + (h.valuePending ? 0 : h.currentValue), 0)}
        monthlyCommitment={extractSipsFromHoldings(visibleHoldings).reduce((s, x) => s + x.amount, 0)}
        onOpenBackup={() => goTab('backup')}
        onOpenAuth={() => setAuthModalOpen(true)}
        onSignOut={() => void handleSignOut()}
      />
    </div>
  )
}
