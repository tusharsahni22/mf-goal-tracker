import { useEffect, useMemo, useRef, useState } from 'react'
import type { User } from 'firebase/auth'
import type { Allocations, AppState, Bucket, Goal, Holding, ParsedCas, PlannerSettings, Tx } from './lib/types'
import { clearState, exportJson, loadStateResult, normalizeAppState, saveStateResult, type LoadStateResult } from './lib/store'
import { emptyState, seedState } from './lib/seed'
import { fetchLatestNav, resolveSchemeCodeByName } from './lib/nav'
import { fetchLiveMetalPrices, type LiveMetalPrices } from './lib/metals'
import { completeCashflowsForXirr } from './lib/xirr'
import { realXirr } from './lib/cpi'
import { countedHoldings } from './lib/holdingsSet'
import { countFolios } from './lib/folios'
import { classifyHolding } from './lib/analysis'
import { fmtDate, inr, localDateString } from './lib/format'
import { computeGoalStats, withSafeGoalDefaults } from './lib/goals'
import { addHoldingToGoalBucket, allocationsFromBuckets } from './lib/buckets'
import type { BucketFocus } from './lib/bucketFocus'
import {
  canPushCloud,
  decideForegroundSync,
  decideSignInSync,
  deleteAllBucketsCascade,
  deleteAllGoalsCascade,
  deleteGoalCascade,
  hasMeaningfulState,
  mergeNavUpdates,
  pruneExcludedSipIds,
  removeHoldingsCascade,
  replaceCasHoldings,
  routeCasMerge,
  stateFingerprint,
  type NavUpdate,
} from './lib/dataSafety'
import type { MonteCarloAssumptions } from './lib/montecarlo'
import {
  allLocalKeys,
  applyLegacyMigration,
  clearUserLocalKeys,
  effectivePlanner,
  LEGACY_PLANNER_KEYS,
  mergeMovedSettings,
  readLegacyPlanner,
} from './lib/plannerSettings'
import {
  historyActionFor,
  navEntryFromSearch,
  navEntryToSearch,
  type NavEntry,
} from './lib/navHistory'
import { findRetirementGoal } from './lib/goals'
import { allocationMoveEvents } from './lib/activity'
import { computeDayChange, computeHeaderDayChange } from './lib/dayChange'
import { mergeCasHoldings } from './lib/cas'
import { haptics } from './lib/haptics'
import { getNominees } from './lib/nominees'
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
import ConfirmSheet from './components/ConfirmSheet'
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
  const [initialLoad] = useState<LoadStateResult>(() => loadStateResult())
  // Fault 42 migration: fold legacy localStorage planner/side keys into
  // AppState once, filling only fields the state does not already carry,
  // so typed values survive the move to synced/backed-up storage. The
  // legacy keys are removed after folding — AppState is the one home now.
  const [state, setState] = useState<AppState>(() => {
    try {
      const keys = allLocalKeys()
      const migration = readLegacyPlanner(localStorage, keys)
      let next = applyLegacyMigration(initialLoad.state, migration)
      const localNominees = getNominees()
      if (Object.keys(localNominees).length > 0) {
        next = { ...next, nominees: { ...localNominees, ...(next.nominees ?? {}) } }
      }
      if (migration.found || Object.keys(localNominees).length > 0) {
        for (const key of LEGACY_PLANNER_KEYS) localStorage.removeItem(key)
        for (const key of keys) {
          if (key.startsWith('mf-goal-tracker-buylist-') || key.startsWith('mf-goal-tracker-cashout-')) {
            localStorage.removeItem(key)
          }
        }
        localStorage.removeItem('mf-goal-tracker-nominees')
      }
      return next
    } catch {
      return initialLoad.state
    }
  })
  const [recovery, setRecovery] = useState<LoadStateResult | null>(
    initialLoad.recoveryMessage ? initialLoad : null,
  )
  const [storageError, setStorageError] = useState('')
  const [demoMode, setDemoMode] = useState(false)
  const [syncConflict, setSyncConflict] = useState<{
    cloud: AppState
    updatedAt: string | null
    source: 'signin' | 'foreground'
  } | null>(null)
  const [cloudPullFailed, setCloudPullFailed] = useState(false)
  const [signOutConfirm, setSignOutConfirm] = useState(false)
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
  // Fault 47: visited tabs stay mounted (detail/search/draft state
  // survives a tab switch); browser history carries tab + detail.
  const [visitedTabs, setVisitedTabs] = useState<Set<Tab>>(() => new Set([tab]))
  const [openGoalId, setOpenGoalId] = useState<string | null>(() => {
    try {
      return new URLSearchParams(window.location.search).get('goal')
    } catch {
      return null
    }
  })
  const [openHoldingId, setOpenHoldingId] = useState<string | null>(null)
  const [closeHoldingNonce, setCloseHoldingNonce] = useState(0)
  const navStackRef = useRef<NavEntry[]>([])
  const navIndexRef = useRef(-1)
  const applyingPopStateRef = useRef(false)
  const [installPrompt, setInstallPrompt] = useState<(Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }) | null>(null)
  const [theme, setTheme] = useState<Theme>(loadTheme)
  const [moreOpen, setMoreOpen] = useState(false)
  const [moreClosing, setMoreClosing] = useState(false)
  const [desktopMoreOpen, setDesktopMoreOpen] = useState(false)
  const [navNoteDismissed] = useDismissedBanner('nav-note')
  void navNoteDismissed
  const [holdingsForceAdd, setHoldingsForceAdd] = useState(false)
  const [focusHoldingId, setFocusHoldingId] = useState<string | null>(() => {
    try {
      return new URLSearchParams(window.location.search).get('holding')
    } catch {
      return null
    }
  })
  const [redeemHoldingId, setRedeemHoldingId] = useState<string | null>(null)
  // Scoped bucket-editor deep link (fault 35). Analysis consumes it
  // after opening the editor so it never reopens on a later visit
  // (fault 39) — same pattern as focusHoldingId.
  const [bucketFocus, setBucketFocus] = useState<{ focus: BucketFocus; nonce: number } | null>(null)
  const bucketFocusNonceRef = useRef(0)
  // Where "Move money" / "Transfer to goal" came from, so Back returns
  // to that goal/holding detail instead of the list (fault 35).
  const [pendingReturn, setPendingReturn] = useState<{
    tab: 'goals' | 'holdings'
    goalId?: string
    holdingId?: string
    label: string
  } | null>(null)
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
  const stateRef = useRef(state)
  const userRef = useRef<User | null>(null)
  const demoModeRef = useRef(false)
  const syncConflictRef = useRef<typeof syncConflict>(null)
  const preDemoStateRef = useRef<AppState | null>(null)
  const dirtyRef = useRef(false)
  const localModifiedAtRef = useRef<string | null>(null)
  const lastSyncedFingerprintRef = useRef<string | null>(null)
  const lastCloudUpdatedAtRef = useRef<string | null>(null)
  const refreshNavRef = useRef<((holdings: Holding[], quiet?: boolean) => Promise<void>) | null>(null)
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
  // Planner inputs live in AppState (fault 42) — synced, backed up, one
  // source of truth. Screens read the effective values (labelled assumed
  // defaults when never set) and write through updatePlanner.
  const planner = effectivePlanner(state.planner)
  const mcAssumptions: MonteCarloAssumptions = planner.mcAssumptions
  const monthlyExpenseToday = planner.monthlyExpense
  const expenseIsAssumed = planner.monthlyExpenseIsAssumed
  const retireAge = planner.retireAge
  const inflationPct = planner.inflationPct
  const dateOfBirth = state.dateOfBirth || '2000-07-22'
  const updatePlanner = (patch: Partial<PlannerSettings>) =>
    setState((cur) => ({ ...cur, planner: { ...(cur.planner ?? {}), ...patch } }))
  const setMcAssumptions = (next: MonteCarloAssumptions) => updatePlanner({ mcAssumptions: next })
  const updateMonthlyExpense = (n: number) => updatePlanner({ monthlyExpense: n })
  const setRetireAge = (n: number) => updatePlanner({ retireAge: n })
  const setInflationPct = (n: number) => updatePlanner({ inflationPct: n })
  const setDateOfBirth = (dob: string) => update({ dateOfBirth: dob })

  // --- Data-safety sync layer -------------------------------------------------
  // Cloud pushes are allowed only after a successful pull (or an explicit
  // conflict choice), never in demo mode, and never while a conflict prompt
  // is open. Local edits are tracked dirty until a push succeeds.
  const cloudPushAllowed = () =>
    canPushCloud({
      signedIn: Boolean(userRef.current),
      cloudReady: cloudHydratedRef.current,
      demoMode: demoModeRef.current,
      conflict: Boolean(syncConflictRef.current),
    })

  const pushCloudState = async (snapshot: AppState = stateRef.current): Promise<boolean> => {
    if (!cloudPushAllowed()) return false
    setSyncStatus('syncing')
    try {
      const res = await saveCloudState(snapshot)
      lastCloudUpdatedAtRef.current = res.updatedAt
      const fp = stateFingerprint(snapshot)
      if (fp === stateFingerprint(stateRef.current)) {
        lastSyncedFingerprintRef.current = fp
        dirtyRef.current = false
        localModifiedAtRef.current = null
        setSyncStatus('synced')
      } else {
        dirtyRef.current = true
        setSyncStatus('syncing')
      }
      setCloudPullFailed(false)
      return true
    } catch {
      dirtyRef.current = true
      setSyncStatus('error')
      return false
    }
  }

  const applyCloudState = (cloud: AppState, updatedAt: string | null) => {
    const normalized = normalizeAppState(cloud) ?? cloud
    // Old cloud docs predate fault 42: fields they lack (planner, moved
    // side settings, DOB) keep this device's migrated values instead of
    // wiping them, and the merged state is dirty so it pushes back up.
    const merged = mergeMovedSettings(normalized, stateRef.current)
    const applied: AppState = {
      ...merged,
      navError: null,
      navFailedFunds: [],
      preCombine: null,
    }
    const cloudFingerprint = stateFingerprint({ ...normalized, navError: null, navFailedFunds: [], preCombine: null })
    const mergedDiffers = stateFingerprint(applied) !== cloudFingerprint
    lastSyncedFingerprintRef.current = mergedDiffers ? cloudFingerprint : stateFingerprint(applied)
    lastCloudUpdatedAtRef.current = updatedAt
    dirtyRef.current = mergedDiffers
    localModifiedAtRef.current = null
    cloudHydratedRef.current = true
    syncConflictRef.current = null
    setSyncConflict(null)
    setCloudPullFailed(false)
    setState(applied)
    setSyncStatus('synced')
    void refreshNavRef.current?.(applied.holdings, true)
  }

  const pullCloudState = async (source: 'signin' | 'foreground') => {
    if (demoModeRef.current || syncConflictRef.current) return
    setSyncStatus('syncing')
    try {
      const { exists, state: cloud, updatedAt } = await fetchCloudState()
      const local = stateRef.current
      if (!exists || !cloud) {
        cloudHydratedRef.current = true
        setCloudPullFailed(false)
        if (hasMeaningfulState(local)) {
          dirtyRef.current = true
          await pushCloudState(local)
        } else {
          lastSyncedFingerprintRef.current = stateFingerprint(local)
          dirtyRef.current = false
          setSyncStatus('synced')
        }
        return
      }
      const normalizedCloud = normalizeAppState(cloud) ?? cloud
      const decision =
        source === 'signin'
          ? decideSignInSync({ local, cloudExists: true, cloud: normalizedCloud })
          : decideForegroundSync({
              local,
              cloud: normalizedCloud,
              dirty: dirtyRef.current,
              lastSyncedFingerprint: lastSyncedFingerprintRef.current,
              lastCloudUpdatedAt: lastCloudUpdatedAtRef.current,
              cloudUpdatedAt: updatedAt ?? null,
            })
      if (decision === 'use-cloud' || decision === 'apply-cloud' || decision === 'in-sync') {
        applyCloudState(normalizedCloud, updatedAt ?? null)
      } else if (decision === 'push-local') {
        cloudHydratedRef.current = true
        setCloudPullFailed(false)
        dirtyRef.current = true
        await pushCloudState(local)
      } else {
        // Divergence: keep this device visible, block every cloud write, and
        // let the user choose. Neither copy is silently destroyed.
        cloudHydratedRef.current = false
        const conflict = { cloud: normalizedCloud, updatedAt: updatedAt ?? null, source }
        syncConflictRef.current = conflict
        setSyncConflict(conflict)
        setSyncStatus('error')
        setNotice('This device and your cloud account have different data. Choose which copy to keep — nothing has been overwritten.')
      }
    } catch {
      // A failed pull must never arm pushes: this device may be stale.
      cloudHydratedRef.current = false
      setCloudPullFailed(true)
      setSyncStatus('error')
      setNotice("Couldn't load your cloud data. Changes stay on this device and will not overwrite the cloud until sync succeeds.")
    }
  }

  const exitDemo = () => {
    const real = preDemoStateRef.current
    preDemoStateRef.current = null
    demoModeRef.current = false
    setDemoMode(false)
    if (real) {
      stateRef.current = real
      setState(real)
    }
    setNotice('Demo closed — your real data is back. Demo changes were not saved.')
  }

  useEffect(() => {
    stateRef.current = state
  }, [state])
  useEffect(() => {
    demoModeRef.current = demoMode
  }, [demoMode])
  useEffect(() => {
    syncConflictRef.current = syncConflict
  }, [syncConflict])

  useEffect(() => {
    if (demoMode) return // Demo is in-memory only: no local save, no cloud push.
    const recoveryBlocksSave = Boolean(recovery?.corruptRaw && !recovery.quarantinedKey)
    if (!recoveryBlocksSave) {
      const saved = saveStateResult(state)
      if (!saved.ok) setStorageError(saved.error ?? 'Changes could not be saved on this device.')
      else if (storageError) setStorageError('')
    }
    const fp = stateFingerprint(state)
    if (lastSyncedFingerprintRef.current && fp === lastSyncedFingerprintRef.current) {
      dirtyRef.current = false
      localModifiedAtRef.current = null
    } else if (user) {
      dirtyRef.current = true
      localModifiedAtRef.current = new Date().toISOString()
    }
    if (!user || !dirtyRef.current || !cloudPushAllowed()) return
    if (syncTimerRef.current) clearTimeout(syncTimerRef.current)
    setSyncStatus('syncing')
    syncTimerRef.current = setTimeout(() => {
      syncTimerRef.current = null
      void pushCloudState(state)
    }, 350)
    return () => {
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, user, demoMode, syncConflict])

  // Flush a pending dirty push on background/close; pull on foreground only
  // through the guarded decision path (dirty local data is never overwritten).
  useEffect(() => {
    if (!user) return
    const flushNow = () => {
      if (!dirtyRef.current || !cloudPushAllowed()) return
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current)
      syncTimerRef.current = null
      void pushCloudState(stateRef.current)
    }
    const onVis = () => {
      if (document.visibilityState === 'hidden') flushNow()
      else if (document.visibilityState === 'visible') void pullCloudState('foreground')
    }
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('pagehide', flushNow)
    return () => {
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('pagehide', flushNow)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user])

  // Firebase Auth listener + guarded cloud hydration.
  useEffect(() => {
    const unsub = subscribeAuth((nextUser) => {
      userRef.current = nextUser
      setUser(nextUser)
      if (!nextUser) {
        cloudHydratedRef.current = false
        syncConflictRef.current = null
        setSyncConflict(null)
        setCloudPullFailed(false)
        dirtyRef.current = false
        lastSyncedFingerprintRef.current = null
        lastCloudUpdatedAtRef.current = null
        setSyncStatus('idle')
        return
      }
      setNotice('')
      setUndoable(false)
      void pullCloudState('signin')
    })
    return unsub
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
  // THE one holdings set every figure uses (fault 18): hidden and settled
  // ₹0 holdings excluded everywhere; NAV-pending counted as holdings with
  // unknown value. The Holdings screen alone receives all holdings so
  // hidden/₹0 rows can be managed — its totals use this same set.
  const visibleHoldings = useMemo(() => countedHoldings(state.holdings), [state.holdings])
  const goalStats = useMemo(
    () => computeGoalStats(state.goals, visibleHoldings, state.allocations),
    [state.goals, visibleHoldings, state.allocations],
  )
  const progressById = useMemo(
    () => Object.fromEntries(goalStats.map((s) => [s.goal.id, s.progressPct])),
    [goalStats],
  )
  // One selected-goal rule for Home and Goals (fault 48): a deleted
  // selection falls back to the retirement goal (by flag/id), then the
  // first goal — the same on both screens.
  const effectiveGoalId =
    state.goals.some((g) => g.id === selectedGoalId)
      ? selectedGoalId
      : (findRetirementGoal(state.goals)?.id ?? state.goals[0]?.id ?? null)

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
    // Collect price updates only. They are merged by id into CURRENT state
    // below, so edits/hides/deletes made while fetching survive.
    const updates: NavUpdate[] = []
    let succeeded = 0
    await Promise.all(
      holdings.map(async (h) => {
        const at = h.assetType ?? 'mf'
        if ((at === 'gold' || at === 'silver') && metalPrices && (h.metalGrams ?? 0) > 0) {
          const spot = at === 'gold' ? metalPrices.goldPerGramInr : metalPrices.silverPerGramInr
          updates.push({ id: h.id, metalPricePerGram: spot, metalPriceUpdatedAt: metalPrices.updatedAt })
          succeeded += 1
          return
        }
        if (at !== 'mf') return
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
        if (code == null) return
        try {
          const r = await fetchLatestNav(code)
          updates.push({
            id: h.id,
            schemeCode: code,
            nav: r.nav,
            navDate: r.date,
            prevNav: r.prevNav ?? null,
            prevNavDate: r.prevDate ?? null,
          })
          succeeded += 1
        } catch (e) {
          failedFunds.push(h.name.split(' — ')[0])
          const raw = e instanceof Error ? e.message : 'NAV fetch failed'
          const networkish = /load failed|failed to fetch|network|timed out/i.test(raw)
          errors.push(
            `${h.name.split(' — ')[0]}: ${
              networkish
                ? "couldn't load (network dropped the download) — tap Refresh NAV to try again"
                : raw
            }`,
          )
          updates.push({ id: h.id, schemeCode: code })
        }
      }),
    )
    const today = localToday()
    setState((current) => ({
      ...current,
      holdings: mergeNavUpdates(current.holdings, updates),
      lastNavRefresh: succeeded > 0 ? new Date().toISOString() : current.lastNavRefresh,
      navError: errors.length > 0 ? errors.join(' · ') : null,
      navFailedFunds: failedFunds,
      checkIns:
        succeeded > 0 && !(current.checkIns ?? []).includes(today)
          ? [...(current.checkIns ?? []), today].slice(-365)
          : current.checkIns,
    }))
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
  refreshNavRef.current = refreshNav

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

  // Display-only toggle for the Holdings list. It must never change any
  // total (fault 18) — countedHoldings above ignores it.
  const [showZeroValue, setShowZeroValue] = useState(false)

  // Headline XIRR: TRUE real (inflation-adjusted) XIRR — the same CPI basis
  // as fund detail (fault 12; it was nominal while labelled "real").
  // Holdings without complete cashflow history are excluded so an
  // opening-balance or undated holding never inflates it; the scope counts
  // travel with the figure so labels never claim "all holdings" falsely.
  const liveXirrInfo = useMemo(() => {
    const { txns, total, included, excluded } = completeCashflowsForXirr(visibleHoldings)
    const value =
      txns.length === 0 || total <= 0 ? null : realXirr(txns, total, localDateString(), inflationPct)
    return { value, included, excluded }
  }, [visibleHoldings, inflationPct])
  const liveXirr = liveXirrInfo.value

  // One day-change definition everywhere (fault 26): counted set, fresh
  // NAV pairs only — same figure as the sheet, Analysis and goal views.
  const dayChange = useMemo(() => computeDayChange(visibleHoldings)?.displayChange ?? null, [visibleHoldings])

  // Header chip: today's portfolio change — only when EVERY priceable fund
  // has a NAV + previous NAV (complete). Falls back to the date chip otherwise.
  const headerDayChange = useMemo(() => computeHeaderDayChange(visibleHoldings), [visibleHoldings])

  const handleSignOut = async (force = false) => {
    if (demoModeRef.current) exitDemo()
    if (!force && user && (syncConflictRef.current || (dirtyRef.current && !cloudPushAllowed()))) {
      setSignOutConfirm(true)
      return
    }
    if (syncTimerRef.current) clearTimeout(syncTimerRef.current)
    if (user && dirtyRef.current && cloudPushAllowed()) {
      await pushCloudState(stateRef.current)
    }
    cloudHydratedRef.current = false
    syncConflictRef.current = null
    setSyncConflict(null)
    setCloudPullFailed(false)
    dirtyRef.current = false
    lastSyncedFingerprintRef.current = null
    lastCloudUpdatedAtRef.current = null
    setUserMenuOpen(false)
    setSignOutConfirm(false)
    clearState()
    // Fault 42: clear EVERY user-data key (planner legacy keys, nominees,
    // ticks, dismissals, selected goal…) so the next account never
    // inherits this one's pay/expenses/DOB. Theme/haptics are device
    // preferences and stay.
    try {
      clearUserLocalKeys(localStorage, allLocalKeys())
    } catch {
      // ignore
    }
    setSelectedGoalId(null)
    setRedeemHoldingId(null)
    setBucketFocus(null)
    setPendingReturn(null)
    setOpenGoalId(null)
    setOpenHoldingId(null)
    setFocusHoldingId(null)
    setFocusTaxNonce(0)
    setFocusRedeemNonce(0)
    setProfileOpen(false)
    setState(emptyState())
    await logout()
    setNotice('Signed out — local data cleared. Your cloud copy was not changed by signing out.')
    goTab('dashboard', 'none', true)
  }

  const applyParsed = (parsed: ParsedCas, mode: 'replace' | 'merge') => {
    if (demoModeRef.current) {
      setNotice('Exit demo first — CAS import is blocked in demo so sample data can never mix with your real data.')
      return
    }
    let mergedNominees = state.nominees ? { ...state.nominees } : undefined
    if (parsed.nominees && Object.keys(parsed.nominees).length > 0) {
      mergedNominees = { ...(state.nominees ?? {}), ...parsed.nominees }
    }
    const incoming = parsedToHoldings(parsed)
    let holdings: Holding[]
    let buckets = state.buckets ?? []
    let replaceReport = ''
    let mergeReport = ''
    if (mode === 'replace') {
      const result = replaceCasHoldings({
        holdings: state.holdings,
        buckets,
        goals: state.goals,
        incoming,
      })
      holdings = result.holdings
      buckets = result.buckets
      replaceReport =
        ` ${result.preservedCount} non-CAS holding${result.preservedCount === 1 ? '' : 's'} kept; ` +
        `${result.matchedCount} CAS fund${result.matchedCount === 1 ? '' : 's'} kept their goal links; ` +
        `${result.routedNewCount} new fund${result.routedNewCount === 1 ? '' : 's'} linked by type` +
        (result.unroutedNames.length > 0
          ? `; ${result.unroutedNames.length} left unassigned (${result.unroutedNames.join(', ')})`
          : '') +
        '.'
    } else {
      holdings = mergeCasHoldings(state.holdings, incoming)
      // Fault 44: route new funds by flag/id and REPORT any left
      // unassigned — never silently Unassigned.
      const routed = routeCasMerge({
        before: state.holdings,
        after: holdings,
        buckets,
        goals: state.goals,
      })
      buckets = routed.buckets
      mergeReport =
        (routed.routedNames.length > 0
          ? ` ${routed.routedNames.length} new fund${routed.routedNames.length === 1 ? '' : 's'} linked to a goal by type.`
          : '') +
        (routed.unroutedNames.length > 0
          ? ` ${routed.unroutedNames.length} left unassigned (${routed.unroutedNames.join(', ')}) — link ${routed.unroutedNames.length === 1 ? 'it' : 'them'} from Analysis → Buckets.`
          : '')
    }
    const allocations = allocationsFromBuckets(buckets, holdings, state.goals)
    snapshot()
    try {
      localStorage.removeItem('mf-goal-tracker-pre-combine')
    } catch {
      // ignore
    }
    update({
      holdings,
      allocations,
      buckets,
      bucketsInitialized: true,
      preCombine: null,
      // Fault 48: excluded-SIP ids for holdings this import removed are
      // cleaned up instead of orphaning.
      excludedSipIds: pruneExcludedSipIds(state.excludedSipIds, holdings),
      ...(mergedNominees ? { nominees: mergedNominees } : {}),
    })
    showNotice(
      mode === 'replace'
        ? `Done — CAS mutual funds replaced.${replaceReport}`
        : `Done — ${incoming.length} CAS funds merged in: new ones added, existing ones updated with units and transactions.${mergeReport}`,
      true,
    )
    goTab('holdings', 'none')
    if (user && !demoModeRef.current) {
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
    void refreshNav(holdings, true)
  }

  const setGoals = (goals: Goal[]) => {
    const firstRetirement = goals.find((g) => g.isRetirement)
    if (firstRetirement) {
      goals = goals.map((g) => (g === firstRetirement ? g : { ...g, isRetirement: undefined }))
    }
    const firstEmergency = goals.find((g) => g.isEmergency)
    if (firstEmergency) {
      goals = goals.map((g) => (g === firstEmergency ? g : { ...g, isEmergency: undefined }))
    }
    if (selectedGoalId && !goals.some((g) => g.id === selectedGoalId)) {
      setSelectedGoalId(null)
    }
    const prev = state.goals
    const removed = prev.filter((g) => !goals.some((x) => x.id === g.id))
    let buckets = state.buckets ?? []
    let allocations = state.allocations
    for (const g of removed) {
      const cascaded = deleteGoalCascade({ goals, buckets, holdings: state.holdings, goalId: g.id })
      buckets = cascaded.buckets
      allocations = cascaded.allocations
    }
    if (goals.length > prev.length) {
      const added = goals.find((g) => !prev.some((p) => p.id === g.id))
      snapshot()
      showNotice(
        added
          ? `Done — ${added.name || 'New goal'} is set${added.targetAmount > 0 ? `: ${inr(added.targetAmount)}` : ''}${added.targetDate ? ` by ${fmtDate(added.targetDate)}` : ''}.`
          : 'Done — goal added.',
        true,
      )
    } else if (removed.length > 0) {
      snapshot()
      showNotice('Goal deleted. Its linked money is now unassigned; holdings were not touched.', true)
    }
    if (user && cloudPushAllowed()) {
      const prevMap = new Map(prev.map((g) => [g.id, g]))
      const nextMap = new Map(goals.map((g) => [g.id, g]))
      for (const g of goals) {
        const old = prevMap.get(g.id)
        if (!old || JSON.stringify(old) !== JSON.stringify(g)) {
          void saveIndividualGoal(g).catch(() => {})
        }
      }
      for (const old of prev) {
        if (!nextMap.has(old.id)) void deleteIndividualGoal(old.id).catch(() => {})
      }
    }
    update({ goals, buckets, allocations, bucketsInitialized: true })
  }

  const handleAddHolding = (h: Holding, goalId?: string | null) => {
    snapshot()
    const holdings = [...state.holdings, h]
    let buckets = state.buckets ?? []
    if (goalId) {
      const goal = state.goals.find((g) => g.id === goalId)
      if (goal) buckets = addHoldingToGoalBucket(buckets, h.id, goal.id, 100, state.goals)
    }
    const allocations = allocationsFromBuckets(buckets, holdings, state.goals)
    update({ holdings, buckets, allocations, bucketsInitialized: true })
    showNotice(`Done — ${h.name.split(' — ')[0]} is now in your holdings.`, true)
    if ((h.assetType ?? 'mf') === 'mf' && h.schemeCode != null && h.units != null && h.valuePending) {
      void refreshHoldingNav(h)
    }
  }

  /** Fetch the latest NAV for one holding; merge by id into current state. */
  const refreshHoldingNav = async (holding: Holding) => {
    if (holding.schemeCode == null) return
    try {
      const r = await fetchLatestNav(holding.schemeCode)
      setState((current) => ({
        ...current,
        holdings: mergeNavUpdates(current.holdings, [
          {
            id: holding.id,
            schemeCode: holding.schemeCode,
            nav: r.nav,
            navDate: r.date,
            prevNav: r.prevNav ?? null,
            prevNavDate: r.prevDate ?? null,
          },
        ]),
        lastNavRefresh: new Date().toISOString(),
      }))
    } catch {
      // Stays pending — the Holdings tab shows a Retry button.
    }
  }

  const setBuckets = (buckets: Bucket[]) => {
    const allocations = allocationsFromBuckets(buckets, state.holdings, state.goals)
    const events = allocationMoveEvents(state.allocations, allocations, state.holdings, state.goals)
    snapshot()
    update({
      buckets,
      allocations,
      bucketsInitialized: true,
      goalEvents: events.length > 0 ? [...events, ...(state.goalEvents ?? [])].slice(0, 20) : state.goalEvents,
    })
  }

  const applyPendingReturn = (dest: Tab) => {
    if (!pendingReturn || pendingReturn.tab !== dest) return
    if (pendingReturn.goalId) setOpenGoalId(pendingReturn.goalId)
    if (pendingReturn.holdingId) setFocusHoldingId(pendingReturn.holdingId)
    setPendingReturn(null)
  }

  // --- History-integrated navigation (fault 47) ---------------------------
  // Every tab/detail move pushes a browser history entry; Back pops one
  // entry at a time (detail -> list -> previous tab) instead of exiting
  // the PWA. The in-app Back button and the bucket-editor return context
  // (fault 35) ride the same stack.
  const currentNavEntry = (): NavEntry =>
    navStackRef.current[navIndexRef.current] ?? { tab }

  const applyNavEntry = (entry: NavEntry) => {
    setTab(entry.tab as Tab)
    setVisitedTabs((prev) => (prev.has(entry.tab as Tab) ? prev : new Set(prev).add(entry.tab as Tab)))
    if (entry.tab === 'goals') setOpenGoalId(entry.goalId ?? null)
    if (entry.tab === 'holdings') {
      if (entry.holdingId) setFocusHoldingId(entry.holdingId)
      else setCloseHoldingNonce((n) => n + 1)
    }
    setMoreOpen(false)
  }

  const navigate = (entry: NavEntry, opts: { replace?: boolean } = {}) => {
    const action = historyActionFor(
      navIndexRef.current >= 0 ? currentNavEntry() : null,
      entry,
      { replace: opts.replace },
    )
    if (action === 'push') {
      navStackRef.current = navStackRef.current.slice(0, navIndexRef.current + 1)
      navStackRef.current.push(entry)
      navIndexRef.current += 1
      try {
        window.history.pushState({ gtNav: entry, gtIndex: navIndexRef.current }, '', navEntryToSearch(entry))
      } catch {
        // history unavailable — in-app stack still works
      }
    } else {
      if (navIndexRef.current < 0) {
        navStackRef.current = [entry]
        navIndexRef.current = 0
      } else {
        navStackRef.current[navIndexRef.current] = entry
      }
      try {
        window.history.replaceState({ gtNav: entry, gtIndex: navIndexRef.current }, '', navEntryToSearch(entry))
      } catch {
        // ignore
      }
    }
    setTabStack(navStackRef.current.slice(0, navIndexRef.current + 1).map((e) => e.tab as Tab))
    applyNavEntry(entry)
  }

  // Seed the first history entry (replace, so Back at the root still
  // leaves) and listen for Back/Forward.
  useEffect(() => {
    const fromUrl = navEntryFromSearch(window.location.search, TABS.map((t) => t.id))
    const initial: NavEntry = fromUrl ?? { tab }
    navStackRef.current = [initial]
    navIndexRef.current = 0
    try {
      window.history.replaceState({ gtNav: initial, gtIndex: 0 }, '', navEntryToSearch(initial))
    } catch {
      // ignore
    }
    const onPop = (ev: PopStateEvent) => {
      const st = ev.state as { gtNav?: NavEntry; gtIndex?: number } | null
      const entry = st?.gtNav ?? navEntryFromSearch(window.location.search, TABS.map((t) => t.id))
      if (!entry) return
      applyingPopStateRef.current = true
      if (typeof st?.gtIndex === 'number' && navStackRef.current[st.gtIndex]) {
        navIndexRef.current = st.gtIndex
      } else {
        // Entry from outside our stack (e.g. a shared link): adopt it.
        navStackRef.current = [entry]
        navIndexRef.current = 0
      }
      setTabStack(navStackRef.current.slice(0, navIndexRef.current + 1).map((e) => e.tab as Tab))
      // Returning to the bucket editor's source reopens its detail
      // (fault 35) — the entry already names it; pendingReturn is the
      // belt-and-braces path for entries pushed before this change.
      applyPendingReturn(entry.tab as Tab)
      applyNavEntry(entry)
      window.setTimeout(() => {
        applyingPopStateRef.current = false
      }, 0)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const goTab = (
    t: Tab,
    buzz: 'tap' | 'primary' | 'selection' | 'none' = 'tap',
    replace = false,
  ) => {
    if (buzz === 'tap') haptics.tap()
    else if (buzz === 'primary') haptics.primary()
    else if (buzz === 'selection') haptics.selection()
    // A fresh navigation anywhere but Analysis abandons the scoped
    // editor's return context (Back uses goBack, not goTab).
    if (t !== 'analysis') setPendingReturn(null)
    // Keep-alive: returning to a tab reopens where the user left it,
    // detail included — the history entry names that detail.
    const entry: NavEntry = {
      tab: t,
      goalId: t === 'goals' ? openGoalId : null,
      holdingId: t === 'holdings' ? openHoldingId : null,
    }
    if (replace) {
      navStackRef.current = []
      navIndexRef.current = -1
    }
    navigate(entry, { replace })
    const bodyEl = document.getElementById('gt-app-body')
    if (bodyEl) bodyEl.scrollTop = 0
  }

  const goBack = () => {
    haptics.tap()
    if (navIndexRef.current > 0) {
      // Real history Back: popstate applies the previous entry,
      // including reopening a goal/holding detail (fault 35 + 47).
      window.history.back()
      return
    }
    if (tab !== 'dashboard') goTab('dashboard', 'none', true)
  }

  // Detail open/close from inside Goals/Holdings pushes/pops history so
  // Back from a detail returns to its list (fault 47).
  const handleGoalDetailChange = (goalId: string | null) => {
    setOpenGoalId(goalId)
    if (applyingPopStateRef.current) return
    const cur = currentNavEntry()
    if (cur.tab !== 'goals') return
    if (goalId && cur.goalId !== goalId) navigate({ tab: 'goals', goalId })
    else if (!goalId && cur.goalId) window.history.back()
  }
  const handleHoldingDetailChange = (holdingId: string | null) => {
    setOpenHoldingId(holdingId)
    if (applyingPopStateRef.current) return
    const cur = currentNavEntry()
    if (cur.tab !== 'holdings') return
    if (holdingId && cur.holdingId !== holdingId) navigate({ tab: 'holdings', holdingId })
    else if (!holdingId && cur.holdingId) window.history.back()
  }

  // Open Analysis with the bucket editor scoped to the source
  // goal/holding (fault 35), remembering where Back should land.
  const openBucketEditor = (
    focus: BucketFocus,
    source: { tab: 'goals' | 'holdings'; goalId?: string; holdingId?: string; label: string } | null,
  ) => {
    pendingFocusScrollRef.current = true
    bucketFocusNonceRef.current += 1
    setBucketFocus({ focus, nonce: bucketFocusNonceRef.current })
    setPendingReturn(source)
    goTab('analysis')
  }

  const returnToSource = () => {
    if (!pendingReturn) return
    haptics.tap()
    // The previous history entry is the source detail/list — Back lands
    // exactly there. Fall back to a direct jump if the stack moved on.
    const prev = navStackRef.current[navIndexRef.current - 1]
    if (prev && prev.tab === pendingReturn.tab) {
      window.history.back()
      return
    }
    const dest = pendingReturn.tab
    applyPendingReturn(dest)
    navigate({
      tab: dest,
      goalId: dest === 'goals' ? (pendingReturn.goalId ?? openGoalId) : null,
      holdingId: dest === 'holdings' ? (pendingReturn.holdingId ?? openHoldingId) : null,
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
        <header className={`gt-app-head sticky top-0 z-40${tabStack.length > 1 ? ' has-back' : ''}`}>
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
            <div className="kicker">
              {(() => {
                const origin = [...tabStack].reverse().find((t) => t !== tab)
                const meta = TABS.find((t) => t.id === tab)
                // Truthful breadcrumb (fault 61): a sub-screen reached from
                // Home says Home, not its static More grouping.
                if (origin && meta && !BOTTOM_TABS.includes(tab)) {
                  return TABS.find((t) => t.id === origin)?.label ?? meta.kicker
                }
                return meta?.kicker ?? 'MF Goal Tracker'
              })()}
            </div>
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
              const items = buildNotifications(visibleHoldings, state.lastNavRefresh, liveXirr != null ? liveXirr * 100 : null, state.excludedSipIds ?? [])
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
              const items = buildNotifications(visibleHoldings, state.lastNavRefresh, liveXirr != null ? liveXirr * 100 : null, state.excludedSipIds ?? [])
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
                      onClick={() => {
                        setUserMenuOpen(false)
                        void handleSignOut()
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
        {demoMode && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-sm" style={{ borderColor: 'var(--accent-border)', background: 'var(--highlight)', color: 'var(--text)' }} role="status">
            <span><b>Demo data — not saved to your account.</b> Explore freely; your real data is untouched.</span>
            <button type="button" onClick={exitDemo} className="rounded-full px-4 py-2 text-xs font-bold" style={{ background: 'var(--gradient-brand)', color: 'var(--on-primary)', minHeight: 44 }}>
              Exit demo
            </button>
          </div>
        )}
        {recovery?.recoveryMessage && (
          <div className="mb-3 rounded-2xl border px-4 py-3 text-sm" style={{ borderColor: 'rgba(245,158,11,.45)', background: 'var(--amber-soft)', color: 'var(--text)' }} role="alert">
            <p>{recovery.recoveryMessage}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {recovery.corruptRaw && (
                <button type="button" className="rounded-full border px-4 py-2 text-xs font-bold" style={{ minHeight: 44, borderColor: 'var(--accent-border)' }} onClick={() => {
                  const blob = new Blob([recovery.corruptRaw ?? ''], { type: 'application/json' })
                  const url = URL.createObjectURL(blob)
                  const a = document.createElement('a')
                  a.href = url
                  a.download = 'mf-goal-tracker-recovery.json'
                  a.click()
                  URL.revokeObjectURL(url)
                }}>
                  Download recovery file
                </button>
              )}
              <button type="button" className="rounded-full border px-4 py-2 text-xs font-bold" style={{ minHeight: 44, borderColor: 'var(--accent-border)' }} onClick={() => {
                clearState()
                setRecovery(null)
                setState(emptyState())
                setNotice('Started fresh on this device. Your cloud copy, if any, was not overwritten.')
              }}>
                Start fresh on this device
              </button>
              {recovery.quarantinedKey && (
                <button type="button" className="rounded-full px-4 py-2 text-xs font-bold" style={{ minHeight: 44 }} onClick={() => setRecovery(null)}>
                  Dismiss
                </button>
              )}
            </div>
          </div>
        )}
        {syncConflict && (
          <div className="mb-3 rounded-2xl border px-4 py-3 text-sm" style={{ borderColor: 'rgba(245,158,11,.45)', background: 'var(--highlight)', color: 'var(--text)' }} role="alert">
            <p><b>This device and your cloud account have different data.</b> Nothing has been overwritten. This device: {state.holdings.length} holdings, {state.goals.length} goals. Cloud: {syncConflict.cloud.holdings.length} holdings, {syncConflict.cloud.goals.length} goals{syncConflict.updatedAt ? `, saved ${fmtLocalDate(syncConflict.updatedAt)}` : ''}.</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" className="rounded-full px-4 py-2 text-left text-xs font-bold" style={{ minHeight: 44, maxWidth: '100%', whiteSpace: 'normal', background: 'var(--gradient-brand)', color: 'var(--on-primary)' }} onClick={() => applyCloudState(syncConflict.cloud, syncConflict.updatedAt)}>
                <span className="block">Use cloud copy</span>
                <span className="block font-normal">Downloads the cloud data, discarding this device's changes.</span>
              </button>
              <button type="button" className="rounded-full border px-4 py-2 text-left text-xs font-bold" style={{ minHeight: 44, maxWidth: '100%', whiteSpace: 'normal', borderColor: 'var(--accent-border)' }} onClick={() => {
                const local = stateRef.current
                syncConflictRef.current = null
                setSyncConflict(null)
                cloudHydratedRef.current = true
                dirtyRef.current = true
                void pushCloudState(local)
              }}>
                <span className="block">Keep this device &amp; sync to cloud</span>
                <span className="block font-normal">Uploads this device's data, replacing the cloud copy. Sync then continues automatically.</span>
              </button>
              <button type="button" className="rounded-full px-4 py-2 text-xs font-bold" style={{ minHeight: 44 }} onClick={() => {
                const blob = new Blob([exportJson(stateRef.current)], { type: 'application/json' })
                const url = URL.createObjectURL(blob)
                const a = document.createElement('a')
                a.href = url
                a.download = `mf-goal-tracker-backup-${localDateString()}.json`
                a.click()
                URL.revokeObjectURL(url)
              }}>
                Download this device backup
              </button>
            </div>
          </div>
        )}
        {cloudPullFailed && user && !syncConflict && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-sm" style={{ borderColor: 'rgba(245,158,11,.45)', background: 'var(--amber-soft)', color: 'var(--text)' }} role="alert">
            <span>Cloud sync is paused because your cloud data could not be loaded. Changes stay on this device and will not overwrite the cloud.</span>
            <button type="button" className="rounded-full px-4 py-2 text-xs font-bold" style={{ minHeight: 44, background: 'var(--gradient-brand)', color: 'var(--on-primary)' }} onClick={() => void pullCloudState('signin')}>
              Retry sync
            </button>
          </div>
        )}
        {storageError && (
          <div className="mb-3 rounded-2xl border px-4 py-3 text-sm" style={{ borderColor: 'rgba(245,158,11,.45)', background: 'var(--amber-soft)', color: 'var(--text)' }} role="alert">
            {storageError}
          </div>
        )}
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
        <div className="tab-panel">
        {visitedTabs.has('dashboard') && (<div hidden={tab !== 'dashboard'}>
          <Dashboard
            isActive={tab === 'dashboard'}
            user={user}
            holdings={visibleHoldings}
            allHoldings={visibleHoldings}
            goals={state.goals}
            allocations={state.allocations}
            selectedGoalId={effectiveGoalId}
            goalEvents={state.goalEvents ?? []}
            checkIns={state.checkIns ?? []}
            snapshotXirr={state.snapshotXirr}
            liveXirr={liveXirr}
            liveXirrScope={liveXirrInfo}
            lastNavRefresh={state.lastNavRefresh}
            navFailedFunds={state.navFailedFunds}
            dayChange={dayChange}
            onSelectGoal={setSelectedGoalId}
            onOpenDaySheet={() => setChipSheetOpen(true)}
            onImportCas={() => goTab('cas', 'primary')}
            onRestoreBackup={() => goTab('backup', 'primary')}
            onGoGoals={() => goTab('goals', 'primary')}
            onGoFunds={() => goTab('holdings', 'primary')}
            planner={planner}
            excludedSipIds={state.excludedSipIds ?? []}
            buyListDone={state.buyListDone ?? {}}
            onUpdateBuyListDone={(next) => update({ buyListDone: next })}
            investLinks={state.investLinks ?? {}}
            preferredBroker={state.preferredBroker ?? 'groww'}
            onOpenHolding={(id) => {
              pendingFocusScrollRef.current = true
              setFocusHoldingId(id)
              navigate({ tab: 'holdings', holdingId: id })
            }}
            onOpenGoal={(id) => {
              setSelectedGoalId(id)
              navigate({ tab: 'goals', goalId: id })
            }}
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
        </div>)}
        {visitedTabs.has('goals') && (<div hidden={tab !== 'goals'}>
          <GoalsTab
            isActive={tab === 'goals'}
              goals={state.goals}
              holdings={visibleHoldings}
              allocations={state.allocations}
              buckets={state.buckets ?? []}
              selectedGoalId={effectiveGoalId}
              mcAssumptions={mcAssumptions}
              onUpdateMcAssumptions={setMcAssumptions}
              onUpdateGoals={setGoals}
              openGoalId={openGoalId}
              onOpenGoalChange={handleGoalDetailChange}
              slabRate={planner.slabRate}
              onUpdateSlabRate={(r) => updatePlanner({ slabRate: r })}
              cashOutDone={state.cashOutDone ?? {}}
              onUpdateCashOutDone={(next) => update({ cashOutDone: next })}
              onManageBuckets={(focus) => {
                const goal = focus.goalId
                  ? state.goals.find((g) => g.id === focus.goalId)
                  : undefined
                openBucketEditor(focus, {
                  tab: 'goals',
                  goalId: goal && focus.returnToDetail ? goal.id : undefined,
                  label: goal && focus.returnToDetail ? goal.name : 'Goals',
                })
              }}
              onOpenBreakGlass={() => goTab('emergency')}
          />
        </div>)}
        {visitedTabs.has('holdings') && (<div hidden={tab !== 'holdings'}>
          <HoldingsTab
            isActive={tab === 'holdings'}
            holdings={state.holdings}
            nominees={state.nominees}
            showZeroValue={showZeroValue}
            onToggleZeroValue={() => setShowZeroValue((v) => !v)}
            goals={state.goals}
            allocations={state.allocations}
            buckets={state.buckets ?? []}
            onUpdateHoldings={(nextHoldings) => {
              const nextIds = new Set(nextHoldings.map((h) => h.id))
              const removedIds = new Set(state.holdings.filter((h) => !nextIds.has(h.id)).map((h) => h.id))
              if (removedIds.size === 0) {
                update({ holdings: nextHoldings, preCombine: null })
                return
              }
              const cascaded = removeHoldingsCascade({
                holdings: state.holdings,
                buckets: state.buckets ?? [],
                goals: state.goals,
                removedIds,
              })
              // Keep any edits in nextHoldings; cascade only the routing.
              update({
                holdings: nextHoldings,
                buckets: cascaded.buckets,
                allocations: allocationsFromBuckets(cascaded.buckets, nextHoldings, state.goals),
                bucketsInitialized: true,
                preCombine: null,
              })
            }}
            onAddHolding={handleAddHolding}
            onRefreshHoldingNav={refreshHoldingNav}
            onManageBuckets={(focus) => {
              const holding = focus.holdingId
                ? state.holdings.find((h) => h.id === focus.holdingId)
                : undefined
              openBucketEditor(focus, {
                tab: 'holdings',
                holdingId: holding && focus.returnToDetail ? holding.id : undefined,
                label: holding && focus.returnToDetail ? holding.name : 'Holdings',
              })
            }}
            onImportCas={() => goTab('cas', 'primary')}
            forceAdd={holdingsForceAdd}
            onForceAddConsumed={() => setHoldingsForceAdd(false)}
            focusHoldingId={focusHoldingId}
            onFocusConsumed={() => setFocusHoldingId(null)}
            closeDetailNonce={closeHoldingNonce}
            onDetailChange={handleHoldingDetailChange}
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
        </div>)}
        {visitedTabs.has('cas') && (<div hidden={tab !== 'cas'}>
          <CasTab
            holdings={state.holdings}
            onApplyParsed={applyParsed}
            user={user}
            onOpenAuth={() => setAuthModalOpen(true)}
            casRefreshKey={casRefreshKey}
            isCombined={state.holdings.some((h) => (h.folio ?? '').includes(','))}
          />
        </div>)}
        {visitedTabs.has('analysis') && (<div hidden={tab !== 'analysis'}>
          <AnalysisTab
            isActive={tab === 'analysis'}
            holdings={visibleHoldings}
            goals={state.goals}
            allocations={state.allocations}
            buckets={state.buckets ?? []}
            onUpdateBuckets={setBuckets}
            redeemHoldingId={redeemHoldingId}
            bucketFocus={bucketFocus}
            onBucketFocusConsumed={() => setBucketFocus(null)}
            focusTaxNonce={focusTaxNonce}
            onTaxFocusConsumed={() => setFocusTaxNonce(0)}
            focusRedeemNonce={focusRedeemNonce}
            onRedeemFocusConsumed={() => {
              setFocusRedeemNonce(0)
              setRedeemHoldingId(null)
            }}
            slabRate={planner.slabRate}
            onUpdateSlabRate={(r) => updatePlanner({ slabRate: r })}
            returnLabel={pendingReturn ? `Back to ${pendingReturn.label}` : undefined}
            onReturnToSource={pendingReturn ? returnToSource : undefined}
            onImportCas={() => goTab('cas', 'primary')}
          />
        </div>)}
        {visitedTabs.has('expenses') && (<div hidden={tab !== 'expenses'}>
          <ExpensesTab
            planner={planner}
            onUpdatePlanner={updatePlanner}
            excludedSipIds={state.excludedSipIds ?? []}
            onUpdateExcludedSipIds={(ids) => update({ excludedSipIds: ids })}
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
        </div>)}
        {visitedTabs.has('retirement') && (<div hidden={tab !== 'retirement'}>
          <RetirementTab
            goals={state.goals}
            holdings={visibleHoldings}
            allocations={state.allocations}
            mcAssumptions={mcAssumptions}
            dateOfBirth={dateOfBirth}
            monthlyExpenseToday={monthlyExpenseToday}
            expenseIsAssumed={expenseIsAssumed}
            retireAge={retireAge}
            inflationPct={inflationPct}
            planToAge={planner.planToAge}
            sipOverride={planner.retirementSipOverride}
            onCommitInputs={(patch, dob) =>
              setState((cur) => ({
                ...cur,
                dateOfBirth: dob,
                planner: { ...(cur.planner ?? {}), ...patch },
              }))
            }
            onUpdateGoals={setGoals}
          />
        </div>)}
        {visitedTabs.has('backup') && (<div hidden={tab !== 'backup'}>
          <BackupTab
            state={state}
            excludedSipIds={state.excludedSipIds ?? []}
            onUpdateExcludedSipIds={(ids) => update({ excludedSipIds: ids })}
            preferredBroker={state.preferredBroker ?? 'groww'}
            onUpdatePreferredBroker={(b) => update({ preferredBroker: b })}
            user={user}
            syncStatus={syncStatus}
            theme={theme}
            onToggleTheme={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            onOpenAuth={() => setAuthModalOpen(true)}
            onSignOut={() => void handleSignOut()}
            onImport={(s) => {
              if (demoModeRef.current) {
                setNotice('Exit demo first — backup restore is blocked in demo so sample data can never mix with your real data.')
                return
              }
              const normalized = normalizeAppState(s) ?? s
              snapshot()
              // Fault 46: restore is not a hybrid — stale side keys
              // (nominees, ticks, dismissals, legacy planner keys) are
              // cleared so nothing from before resurrects; everything
              // the backup carries lives in AppState now.
              try {
                clearUserLocalKeys(localStorage, allLocalKeys())
              } catch {
                // ignore
              }
              setSelectedGoalId(null)
              setOpenGoalId(null)
              setOpenHoldingId(null)
              setState({ ...normalized, preCombine: null })
              showNotice(
                `Backup restored — ${normalized.holdings.length} holdings, ${normalized.goals.length} goals, ${(normalized.buckets ?? []).length} buckets.`,
                true,
              )
            }}
            onReset={() => {
              if (demoModeRef.current) {
                setNotice('Exit demo first — reset is blocked in demo.')
                return
              }
              snapshot()
              clearState()
              try {
                clearUserLocalKeys(localStorage, allLocalKeys())
              } catch {
                // ignore
              }
              setSelectedGoalId(null)
              setOpenGoalId(null)
              setOpenHoldingId(null)
              if (user) {
                // The confirmation copy says this replaces the cloud account
                // too, so this explicit destructive choice may push empty.
                syncConflictRef.current = null
                setSyncConflict(null)
                setCloudPullFailed(false)
                cloudHydratedRef.current = true
                dirtyRef.current = true
              }
              setState(emptyState())
              setNotice(user
                ? 'Reset done — this device and your cloud account are now empty. Import a CAS or add a fund to start again.'
                : 'Reset to empty — no holdings, no goals. Import a CAS or add a fund to start again.')
            }}
            onLoadDemo={() => {
              if (demoModeRef.current) return
              preDemoStateRef.current = stateRef.current
              demoModeRef.current = true
              setDemoMode(true)
              setState(seedState())
              setNotice('Demo data loaded — sample data only. It is not saved to this device or your account.')
            }}
            onDeleteGoalsOnly={() => {
              if (demoModeRef.current) { setNotice('Exit demo first — deletes are blocked in demo.'); return }
              snapshot()
              const cascaded = deleteAllGoalsCascade({ buckets: state.buckets ?? [], holdings: state.holdings })
              update({ goals: cascaded.goals, buckets: cascaded.buckets, allocations: cascaded.allocations, bucketsInitialized: true })
              showNotice('All goals deleted. Linked money is now unassigned; holdings were not touched.', true)
            }}
            onDeleteHoldingsOnly={() => {
              if (demoModeRef.current) { setNotice('Exit demo first — deletes are blocked in demo.'); return }
              snapshot()
              const cascaded = removeHoldingsCascade({
                holdings: state.holdings,
                buckets: state.buckets ?? [],
                goals: state.goals,
                removedIds: new Set(state.holdings.map((h) => h.id)),
              })
              update({ holdings: cascaded.holdings, buckets: cascaded.buckets, allocations: cascaded.allocations, bucketsInitialized: true, preCombine: null, lastNavRefresh: null, navError: null, navFailedFunds: [] })
              showNotice('All holdings deleted. Goals were not touched.', true)
            }}
            onDeleteBucketsOnly={() => {
              if (demoModeRef.current) { setNotice('Exit demo first — deletes are blocked in demo.'); return }
              snapshot()
              const cascaded = deleteAllBucketsCascade()
              update({ buckets: cascaded.buckets, allocations: cascaded.allocations, bucketsInitialized: true, fundGroups: [], goalEvents: [] })
              showNotice('All buckets deleted. Holdings and goals stay; linked money is now unassigned.', true)
            }}
            onDeleteCasHistoryOnly={async () => {
              await deleteAllCasHistory()
              setCasRefreshKey((k) => k + 1)
              setNotice('Saved CAS history & archived assets deleted from MongoDB.')
            }}
          />
        </div>)}
        {visitedTabs.has('buylist') && (<div hidden={tab !== 'buylist'}>
          <BuyListTab
            holdings={visibleHoldings}
            sips={extractSipsFromHoldings(visibleHoldings)}
            windfallSplits={state.windfallSplits}
            onUpdateWindfallSplits={(splits) => update({ windfallSplits: splits })}
            buyListDone={state.buyListDone ?? {}}
            onUpdateBuyListDone={(next) => update({ buyListDone: next })}
            investLinks={state.investLinks ?? {}}
            onUpdateInvestLinks={(links) => update({ investLinks: links })}
            preferredBroker={state.preferredBroker ?? 'groww'}
          />
        </div>)}
        {visitedTabs.has('sips') && (<div hidden={tab !== 'sips'}>
          <SipsTab
            holdings={visibleHoldings}
            sips={extractSipsFromHoldings(visibleHoldings)}
            excludedSipIds={state.excludedSipIds ?? []}
            onUpdateExcludedSipIds={(ids) => update({ excludedSipIds: ids })}
            onOpenBuyList={() => goTab('buylist')}
          />
        </div>)}
        {visitedTabs.has('emergency') && (<div hidden={tab !== 'emergency'}>
          <EmergencyPlan
            holdings={visibleHoldings}
            goals={state.goals}
            allocations={state.allocations}
            buckets={state.buckets ?? []}
            onOpenRedeemPreview={(holdingId) => {
              pendingFocusScrollRef.current = true
              setRedeemHoldingId(holdingId)
              setFocusRedeemNonce((n) => n + 1)
              goTab('analysis')
            }}
            slabRate={planner.slabRate}
            onUpdateSlabRate={(r) => updatePlanner({ slabRate: r })}
            onOpenEmergencyGoal={(goalId) => {
              if (goalId) {
                setSelectedGoalId(goalId)
                navigate({ tab: 'goals', goalId })
              } else {
                goTab('goals')
              }
            }}
          />
        </div>)}
        {visitedTabs.has('family') && (<div hidden={tab !== 'family'}>
          <FamilyView
            holdings={visibleHoldings}
            goals={state.goals}
            allocations={state.allocations}
            buckets={state.buckets ?? []}
            lastNavRefresh={state.lastNavRefresh}
            nominees={state.nominees}
          />
        </div>)}
        {visitedTabs.has('year') && (<div hidden={tab !== 'year'}>
          <YearReview
            holdings={visibleHoldings}
            goals={state.goals}
            allocations={state.allocations}
            buckets={state.buckets ?? []}
            onDone={() => goTab('dashboard', 'tap', true)}
          />
        </div>)}
        {visitedTabs.has('rates') && (<div hidden={tab !== 'rates'}>
          <InterestRatesTab
            holdings={visibleHoldings}
            interestRates={state.interestRates}
            onSaveRates={(rates) => update({ interestRates: rates })}
            onShowNotice={(msg) => showNotice(msg)}
          />
        </div>)}
        {visitedTabs.has('saver') && (<div hidden={tab !== 'saver'}>
          <MoneySaverTab
            holdings={visibleHoldings}
            goals={state.goals}
            allocations={state.allocations}
            buckets={state.buckets ?? []}
            nominees={state.nominees}
            fdTdsRate={state.fdTdsPref?.rate}
            monthlyExpense={expenseIsAssumed ? null : monthlyExpenseToday}
            onSaveMonthlyExpense={updateMonthlyExpense}
            planner={planner}
            onUpdatePlanner={updatePlanner}
            onOpenHolding={(id) => {
              pendingFocusScrollRef.current = true
              setFocusHoldingId(id)
              navigate({ tab: 'holdings', holdingId: id })
            }}
            onOpenGoals={() => goTab('goals')}
            onOpenAnalysis={() => goTab('analysis')}
          />
        </div>)}
        {visitedTabs.has('more') && (<div hidden={tab !== 'more'}>
          <MoreTab
            user={user}
            totalValue={visibleHoldings.reduce((s, h) => s + (h.valuePending ? 0 : h.currentValue), 0)}
            holdingsCount={visibleHoldings.length}
            folioCount={countFolios(visibleHoldings)}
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
        </div>)}
        </div>
      </main>

      {/* Bottom nav — 5 slots: Home | Goals | Upload (centre FAB) | Analysis | More */}
      <nav className="gt-app-nav fixed inset-x-0 bottom-0 z-40" aria-label="Main navigation">
        {BOTTOM_TABS.map((t) => {
          const meta = TABS.find((x) => x.id === t)!
          const origin = [...tabStack].reverse().find((x) => x !== tab)
          const isMoreActive =
            t === 'more' &&
            (tab === 'more' || (MORE_TABS.includes(tab) && !(origin && BOTTOM_TABS.includes(origin) && origin !== 'more')))
          const isOriginActive = t === origin && !BOTTOM_TABS.includes(tab) && BOTTOM_TABS.includes(t)
          const isActive = tab === t || isMoreActive || isOriginActive
          if (t === 'cas') {
            return (
              <div key={t} className={`gt-fab-wrap${isActive ? ' on' : ''}`}>
                <button
                  type="button"
                  className="gt-fab"
                  onClick={() => goTab('cas', 'primary')}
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
              onClick={() => goTab(t, 'tap')}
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
                  {liveXirr != null
                    ? `Money-weighted return, real after inflation (CPI-adjusted, ${inflationPct}% p.a. assumed ahead), across the ${liveXirrInfo.included} holding${liveXirrInfo.included === 1 ? '' : 's'} with complete purchase history${liveXirrInfo.excluded > 0 ? ` — ${liveXirrInfo.excluded} excluded for incomplete history or pending NAV` : ''}.`
                    : 'From your CAS snapshot, as reported there.'}
                </p>
                <div className="gt-rows mt-2">
                  <div className="gt-row">
                    <span className="main"><b>Your portfolio</b></span>
                    <span className="amt"><b>{liveXirr != null ? `${(liveXirr * 100).toFixed(2)}%` : state.snapshotXirr > 0 ? `${state.snapshotXirr.toFixed(2)}%` : '—'}</b></span>
                  </div>
                  <div className="gt-row">
                    <span className="main"><b>Holdings in XIRR</b></span>
                    <span className="amt"><b>{liveXirrInfo.included} of {visibleHoldings.length}</b></span>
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
        items={buildNotifications(visibleHoldings, state.lastNavRefresh, liveXirr != null ? liveXirr * 100 : null, state.excludedSipIds ?? [])}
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
          navigate({ tab: 'holdings', holdingId: id })
        }}
      />

      <ConfirmSheet
        open={signOutConfirm}
        title="Sign out with unsynced changes?"
        body="This device has changes that have not synced to your cloud account. Signing out clears this device and those unsynced changes will be lost. Your cloud copy will not be changed."
        confirmLabel="Sign out anyway"
        danger
        onConfirm={() => void handleSignOut(true)}
        onCancel={() => setSignOutConfirm(false)}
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
        folioCount={countFolios(visibleHoldings)}
        totalValue={visibleHoldings.reduce((s, h) => s + (h.valuePending ? 0 : h.currentValue), 0)}
        monthlyCommitment={extractSipsFromHoldings(visibleHoldings).reduce((s, x) => s + x.amount, 0)}
        onOpenBackup={() => goTab('backup')}
        onOpenAuth={() => setAuthModalOpen(true)}
        onSignOut={() => void handleSignOut()}
      />
    </div>
  )
}
