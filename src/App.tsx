import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { User } from 'firebase/auth'
import type { AppState, Bucket, Goal, Holding, ParsedCas, PlannerSettings } from './lib/types'
import { clearState, exportJson, loadStateResult, normalizeAppState, saveStateResult, type LoadStateResult } from './lib/store'
import { emptyState, seedState } from './lib/seed'
import { fetchLatestNav, fetchLatestNavBatch, fetchNavBackfill, missingNavWeekdays, navRefreshNeeded, recordNavSnapshots, resolveSchemeCodeByName, snapshotNavPoints, storedNavPoints, type NavPoint } from './lib/nav'
import { fetchLiveMetalPrices } from './lib/metals'
import { completeCashflowsForXirr } from './lib/xirr'
import { realXirr } from './lib/cpi'
import { xirr as nominalXirrFn } from './lib/xirr'
import { countedHoldings } from './lib/holdingsSet'
import { countFolios } from './lib/folios'
import { fmtDate, inr, localDateString } from './lib/format'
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
  mergeNavData,
  mergeNavUpdates,
  pruneExcludedSipIds,
  removeHoldingsCascade,
  replaceCasHoldings,
  routeCasMerge,
  stateFingerprint,
  syncDiffLines,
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
  holdingDetailMirrorAction,
  navEntryFromSearch,
  navEntryToSearch,
  tapTabRoot,
  type NavEntry,
} from './lib/navHistory'
import { allocationMoveEvents } from './lib/activity'
import { computeDayChange, computeHeaderDayChange } from './lib/dayChange'
import { mergeCasHoldings } from './lib/cas'
import { haptics } from './lib/haptics'
import { getNominees } from './lib/nominees'
import { logout, subscribeAuth } from './lib/firebase'
import {
  deleteAllCasHistory,
  fetchCloudState,
  saveCasSnapshot,
  saveCloudState,
} from './lib/api'
import AuthModal from './components/AuthModal'
import HelpModal from './components/HelpModal'
import ProfileSheet from './components/ProfileSheet'
import DayChangeSheet from './components/DayChangeSheet'
import NotificationsSheet, { buildNotifications } from './components/NotificationsSheet'
import { readHarvestReminder } from './lib/harvestReminder'
import { resolveHomeFilter } from './lib/homeFilter'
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
import { coverByType } from './lib/protection'
import type { InsurancePolicy } from './lib/types'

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

const CRUMBS: Record<string, string> = { dashboard: 'Portfolio overview', goals: 'Targets, progress and SIP needed', cas: 'Upload CAS PDF', analysis: 'Buckets, risk, rebalance, tax', holdings: 'Funds and other assets', expenses: 'Spending and safe to spend', retirement: 'Corpus and survival', backup: 'Backup, sync and settings', rates: 'PPF and EPF rates', emergency: 'Redeem plan', family: 'Read-only family view', buylist: 'Payday investments', sips: 'Monthly debits and the buy list', year: 'Your year in numbers', saver: 'Money you can save', more: 'More tools' }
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
    localModifiedAt: string | null
  } | null>(null)
  const [syncResolving, setSyncResolving] = useState<'cloud' | 'device' | null>(null)
  const [syncResolvedMsg, setSyncResolvedMsg] = useState('')
  const [syncResolveError, setSyncResolveError] = useState('')
  useEffect(() => {
    if (!syncResolvedMsg) return
    const t = setTimeout(() => setSyncResolvedMsg(''), 8000)
    return () => clearTimeout(t)
  }, [syncResolvedMsg])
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
  // Stack items carry the browser-history identity (id + physical
  // sequence) so entries dropped by a bottom-nav click can be recognised
  // and skipped when Back/Forward lands on them.
  const navStackRef = useRef<{ id: number; seq: number; entry: NavEntry }[]>([])
  const navIndexRef = useRef(-1)
  const navIdRef = useRef(0)
  const navSeqRef = useRef(0)
  const physicalSeqRef = useRef(0)
  const applyingPopStateRef = useRef(false)
  const [installPrompt, setInstallPrompt] = useState<(Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }) | null>(null)
  const [theme, setTheme] = useState<Theme>(loadTheme)
  const [holdingsForceAdd, setHoldingsForceAdd] = useState(false)
  // Protection is managed in Money Saver; Holdings/Home deep-link here.
  const [protectionFocus, setProtectionFocus] = useState<{
    nonce: number
    policyId?: string
    add?: boolean
  } | null>(null)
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
  const [kpiExpand, setKpiExpand] = useState<string | null>(null)
  const [sideFolded, setSideFolded] = useState(false)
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
  const [photoError, setPhotoError] = useState(false)
  const [syncStatus, setSyncStatus] = useState<'idle' | 'syncing' | 'synced' | 'error'>('idle')

  useEffect(() => {
    setPhotoError(false)
  }, [user?.uid, user?.photoURL])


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
  // NAV-only changes are fingerprint-invisible, so dirtyRef never sees
  // them; this flag makes sure fresh NAVs still reach the cloud copy
  // (30 Dec 2026: cloud stayed stale, then downgraded local on open).
  const navDirtyRef = useRef(false)
  const localModifiedAtRef = useRef<string | null>(typeof localStorage !== 'undefined' ? localStorage.getItem('mf-local-modified-at') : null)
  const lastSyncedFingerprintRef = useRef<string | null>(
    typeof localStorage !== 'undefined' ? localStorage.getItem('mf-last-synced-fingerprint') : null,
  )
  const setLastSyncedFingerprint = (fp: string | null) => {
    lastSyncedFingerprintRef.current = fp
    try {
      if (fp) localStorage.setItem('mf-last-synced-fingerprint', fp)
      else localStorage.removeItem('mf-last-synced-fingerprint')
    } catch {}
  }
  const lastCloudUpdatedAtRef = useRef<string | null>(null)
  const refreshNavRef = useRef<((holdings: Holding[], quiet?: boolean) => Promise<void>) | null>(null)
  const needsDailyNavRefreshRef = useRef<((s: AppState) => boolean) | null>(null)
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const prevStateRef = useRef<AppState | null>(null)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const refreshedOnce = useRef(false)
  // Home goal filter selection. Persisted; null = All goals (fault 62:
  // no retirement fallback — clearing must stick).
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
        setLastSyncedFingerprint(fp)
        dirtyRef.current = false
        navDirtyRef.current = false
        localModifiedAtRef.current = null; try { localStorage.removeItem('mf-local-modified-at') } catch {}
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
    // Field-aware NAV merge: whichever copy wins for user entries, the
    // newer-dated NAV/snapshots win. Applying the cloud copy wholesale
    // downgraded fresh local NAVs to the stale cloud dates on every
    // open (30 Dec 2026) because NAV is fingerprint-excluded.
    const { state: navMerged, navAdvanced } = mergeNavData(merged, stateRef.current)
    const applied: AppState = {
      ...navMerged,
      navError: null,
      navFailedFunds: [],
      preCombine: null,
    }
    const cloudFingerprint = stateFingerprint({ ...normalized, navError: null, navFailedFunds: [], preCombine: null })
    const mergedDiffers = stateFingerprint(applied) !== cloudFingerprint
    setLastSyncedFingerprint(mergedDiffers ? cloudFingerprint : stateFingerprint(applied))
    lastCloudUpdatedAtRef.current = updatedAt
    dirtyRef.current = mergedDiffers
    navDirtyRef.current = navAdvanced
    localModifiedAtRef.current = null; try { localStorage.removeItem('mf-local-modified-at') } catch {}
    cloudHydratedRef.current = true
    syncConflictRef.current = null
    setSyncConflict(null)
    setCloudPullFailed(false)
    setState(applied)
    setSyncStatus('synced')
    // Local NAV was newer than cloud: push the merged state back promptly
    // so the cloud copy catches up instead of downgrading us next open.
    if (navAdvanced && !mergedDiffers) void pushCloudState(applied)
    // Background refresh only when actually stale/gapped — stored fresh
    // values show immediately, no stale flash, no "Refreshing NAV..."
    // pill on every open.
    if (needsDailyNavRefreshRef.current?.(applied)) {
      void refreshNavRef.current?.(applied.holdings, true)
    }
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
          setLastSyncedFingerprint(stateFingerprint(local))
          dirtyRef.current = false
          setSyncStatus('synced')
        }
        return
      }
      const normalizedCloud = normalizeAppState(cloud) ?? cloud
      const decision =
        source === 'signin'
          ? decideSignInSync({ local, cloudExists: true, cloud: normalizedCloud, lastSyncedFingerprint: lastSyncedFingerprintRef.current })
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
        const conflict = { cloud: normalizedCloud, updatedAt: updatedAt ?? null, source, localModifiedAt: localModifiedAtRef.current }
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
      localModifiedAtRef.current = null; try { localStorage.removeItem('mf-local-modified-at') } catch {}
    } else if (user) {
      dirtyRef.current = true
      localModifiedAtRef.current = new Date().toISOString(); try { localStorage.setItem('mf-local-modified-at', localModifiedAtRef.current) } catch {}
    }
    if (!user || (!dirtyRef.current && !navDirtyRef.current) || !cloudPushAllowed()) return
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
      if ((!dirtyRef.current && !navDirtyRef.current) || !cloudPushAllowed()) return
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
  // Home goal filter (fault 62): null means All goals and STAYS null —
  // the old fallback to the retirement goal made the filter impossible
  // to clear. A deleted selection clears to All goals. The filter is
  // set only by an explicit chip click on Home.
  const effectiveGoalId = resolveHomeFilter(selectedGoalId, state.goals)

  const update = (patch: Partial<AppState>) => setState((s) => ({ ...s, ...patch }))

  // Protection policies are the source of truth; the legacy planner
  // term-cover field mirrors total term cover so older screens agree.
  const updatePolicies = (policies: InsurancePolicy[]) =>
    setState((cur) => ({
      ...cur,
      policies,
      planner: {
        ...(cur.planner ?? {}),
        termCover: coverByType(policies, 'term') > 0 ? coverByType(policies, 'term') : null,
      },
    }))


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

  const refreshNav = async (holdings: Holding[], quiet = false) => {
    const mfHoldings = holdings.filter((h) => (h.assetType ?? 'mf') === 'mf')
    const hasMetals = holdings.some((h) => h.assetType === 'gold' || h.assetType === 'silver')
    if (mfHoldings.length === 0 && !hasMetals) {
      setRefreshing(false)
      return
    }
    setRefreshing(true)
    if (!quiet) setNotice('')
    // Stamp the attempt so a failed/abandoned refresh does not re-trigger
    // on every app open (30 Dec 2026: stuck "Refreshing NAV..." each open).
    try {
      localStorage.setItem('mf-nav-refresh-attempt', new Date().toISOString())
    } catch {
      // storage unavailable — cooldown just won't persist
    }
    const errors: string[] = []
    const failedFunds: string[] = []
    let succeeded = 0
    const applyUpdates = (updates: NavUpdate[], markRefreshed: boolean, gapCheckedThrough?: string) => {
      if (updates.length === 0 && !markRefreshed) return
      const today = localToday()
      setState((current) => ({
        ...current,
        holdings: mergeNavUpdates(current.holdings, updates),
        // Persist every NAV point seen (latest, prev, backfilled) so a
        // stale history source can never erase a day again.
        navSnapshots: recordNavSnapshots(current.navSnapshots, [
          ...current.holdings
            .filter((h) => h.schemeCode != null)
            .map((h) => [h.schemeCode as number, storedNavPoints(h)] as const),
          ...updates
            .map((u) => {
              const code = u.schemeCode ?? current.holdings.find((h) => h.id === u.id)?.schemeCode
              if (code == null) return null
              const pts: NavPoint[] = [...(u.points ?? [])]
              if (u.prevNav != null && u.prevNavDate) pts.push({ date: u.prevNavDate, nav: u.prevNav })
              if (u.nav != null && u.navDate) pts.push({ date: u.navDate, nav: u.nav })
              return [code, pts] as const
            })
            .filter((x): x is readonly [number, NavPoint[]] => x != null),
        ]),
        navGapCheckedThrough: gapCheckedThrough ?? current.navGapCheckedThrough,
        lastNavRefresh: markRefreshed ? new Date().toISOString() : current.lastNavRefresh,
        checkIns:
          markRefreshed && !(current.checkIns ?? []).includes(today)
            ? [...(current.checkIns ?? []), today].slice(-365)
            : current.checkIns,
      }))
    }
    try {
      // Metals and MF NAVs in parallel — metals used to be awaited first,
      // with no timeout, before any fund fetch even started.
      const metalsPromise: Promise<void> = hasMetals
        ? fetchLiveMetalPrices(!quiet)
            .then((metalPrices) => {
              const updates: NavUpdate[] = []
              for (const h of holdings) {
                const at = h.assetType ?? 'mf'
                if ((at === 'gold' || at === 'silver') && (h.metalGrams ?? 0) > 0) {
                  updates.push({
                    id: h.id,
                    metalPricePerGram: at === 'gold' ? metalPrices.goldPerGramInr : metalPrices.silverPerGramInr,
                  })
                  succeeded += 1
                }
              }
              applyUpdates(updates, false)
            })
            .catch((e: unknown) => {
              errors.push(`Precious metals: ${e instanceof Error ? e.message : 'Live price fetch failed'}`)
            })
        : Promise.resolve()

      const mfPromise: Promise<void> = (async () => {
        // Resolve any missing scheme codes (deduped by name, in parallel).
        const codeByHolding = new Map<string, number | null>()
        const resolveCache = new Map<string, Promise<number | null>>()
        await Promise.all(
          mfHoldings.map(async (h) => {
            if (h.schemeCode != null) {
              codeByHolding.set(h.id, h.schemeCode)
              return
            }
            const key = h.name.trim().toLowerCase()
            if (!resolveCache.has(key)) {
              resolveCache.set(
                key,
                resolveSchemeCodeByName(h.name, h.isin).catch(() => null),
              )
            }
            codeByHolding.set(h.id, await resolveCache.get(key)!)
          }),
        )
        const codes = [...new Set([...codeByHolding.values()].filter((c): c is number => c != null))]
        if (codes.length === 0) {
          for (const h of mfHoldings) failedFunds.push(h.name.split(' — ')[0])
          if (mfHoldings.length > 0) errors.push('Could not identify any fund scheme — prices unchanged.')
          return
        }
        // ONE batch request for every fund (server: one AMFI download).
        // Partial results apply; missing schemes are named, not blocking.
        const batch = await fetchLatestNavBatch(codes)
        const updates: NavUpdate[] = []
        for (const h of mfHoldings) {
          const code = codeByHolding.get(h.id) ?? null
          const r = code != null ? batch.byCode.get(code) : undefined
          if (code != null && r) {
            updates.push({
              id: h.id,
              schemeCode: code,
              nav: r.nav,
              navDate: r.date,
              prevNav: r.prevNav ?? null,
              prevNavDate: r.prevDate ?? null,
            })
            succeeded += 1
          } else {
            failedFunds.push(h.name.split(' — ')[0])
            if (code != null) updates.push({ id: h.id, schemeCode: code })
          }
        }
        // Backfill missing weekday NAVs (mfapi history lags; AMFI batch
        // is latest-only, so a skipped day existed nowhere — SBI Midcap
        // 28 Dec 2026). One cached AMFI history request for the gap range.
        let gapCheckedThrough: string | undefined
        try {
          const gapCodes = new Set<number>()
          let from = ''
          let to = ''
          let latestSeen = ''
          for (const h of mfHoldings) {
            const code = codeByHolding.get(h.id) ?? null
            const r = code != null ? batch.byCode.get(code) : undefined
            if (code == null || !r) continue
            if (r.date > latestSeen) latestSeen = r.date
            const known = [
              ...snapshotNavPoints(state.navSnapshots, code).map((pt) => pt.date),
              ...storedNavPoints(h).map((pt) => pt.date),
              r.date,
            ]
            const since = new Date(`${r.date}T00:00:00Z`)
            since.setUTCDate(since.getUTCDate() - 14)
            const missing = missingNavWeekdays(known, since.toISOString().slice(0, 10))
            if (missing.length > 0) {
              gapCodes.add(code)
              if (!from || missing[0] < from) from = missing[0]
              if (missing[missing.length - 1] > to) to = missing[missing.length - 1]
            }
          }
          if (gapCodes.size > 0 && latestSeen > (state.navGapCheckedThrough ?? '')) {
            const backfill = await fetchNavBackfill([...gapCodes], from, to)
            for (const u of updates) {
              const pts = u.schemeCode != null ? backfill.get(u.schemeCode) : undefined
              if (pts && pts.length > 0) u.points = pts
            }
            gapCheckedThrough = latestSeen
          }
        } catch {
          // Backfill failed: gap stays, chart labels it honestly; the
          // attempt stamp + checked-through on next success prevent loops.
        }
        if (batch.missing.length > 0) {
          errors.push(
            `${batch.missing.length} fund(s) not found in the latest AMFI file — their saved prices stay as dated.`,
          )
        }
        applyUpdates(updates, succeeded > 0, gapCheckedThrough)
      })().catch((e: unknown) => {
        // Batch failed/timed out: end with a plain error, old values stay
        // labelled by their NAV date. Never spin forever.
        for (const h of mfHoldings) failedFunds.push(h.name.split(' — ')[0])
        const raw = e instanceof Error ? e.message : 'NAV fetch failed'
        errors.push(
          /abort|timed out/i.test(raw)
            ? 'NAV service took too long — showing saved prices with their dates. Tap Refresh NAV to retry.'
            : `NAV refresh failed (${raw}) — showing saved prices with their dates. Tap Refresh NAV to retry.`,
        )
      })

      await Promise.all([metalsPromise, mfPromise])
      setState((current) => ({
        ...current,
        navError: errors.length > 0 ? errors.join(' · ') : null,
        navFailedFunds: failedFunds,
      }))
      // Fresh NAVs must reach the cloud promptly: they are fingerprint-
      // invisible, so the dirty-push path never fired for them and the
      // stale cloud copy downgraded local on next open (30 Dec 2026).
      // The state effect persists locally and pushes via navDirtyRef
      // even if the user closes the app right after refresh.
      if (succeeded > 0) navDirtyRef.current = true
      if (!quiet) {
        setNotice(
          succeeded === 0
            ? 'NAV refresh failed — saved prices shown with their dates. Tap Refresh NAV to retry.'
            : errors.length > 0
              ? `NAV refreshed with ${errors.length} error(s) — see below.`
              : 'NAV refreshed from AMFI (official NAV file).',
        )
      }
    } finally {
      // Always end the refreshing state — a throw used to leave the pill
      // on "Refreshing NAV..." forever.
      setRefreshing(false)
    }
  }
  refreshNavRef.current = refreshNav

  /** True when NAV is due: not refreshed since the latest 23:00 IST
   *  publish, a fund lacks NAV/code, or stored NAV dates are stale despite
   *  a recent refresh (stale-source success — see navRefreshNeeded). */
  const needsDailyNavRefresh = (
    lastIso: string | null | undefined,
    list: Holding[],
    snapState: Pick<AppState, 'navSnapshots' | 'navGapCheckedThrough'> = state,
  ): boolean => {
    const mf = list.filter((h) => (h.assetType ?? 'mf') === 'mf')
    let lastAttemptIso: string | null = null
    try {
      lastAttemptIso = localStorage.getItem('mf-nav-refresh-attempt')
    } catch {
      lastAttemptIso = null
    }
    // A missing weekday between prev and latest NAV (not in snapshots,
    // not yet backfill-checked) also triggers refresh, so the gap fills
    // on next open instead of waiting for the next publish.
    const hasGap = mf.some((h) => {
      if (h.schemeCode == null || !h.navDate || !h.prevNavDate) return false
      if (h.navDate <= (snapState.navGapCheckedThrough ?? '')) return false
      const known = [
        ...snapshotNavPoints(snapState.navSnapshots, h.schemeCode).map((pt) => pt.date),
        h.prevNavDate,
        h.navDate,
      ]
      const since = new Date(`${h.navDate}T00:00:00Z`)
      since.setUTCDate(since.getUTCDate() - 14)
      return missingNavWeekdays(known, since.toISOString().slice(0, 10)).length > 0
    })
    return navRefreshNeeded({
      lastRefreshIso: lastIso,
      lastAttemptIso,
      mfNavDates: mf.map((h) => h.navDate),
      hasMissing: hasGap || mf.some((h) => h.schemeCode == null || h.nav == null),
    })
  }

  needsDailyNavRefreshRef.current = (s: AppState) =>
    needsDailyNavRefresh(s.lastNavRefresh, s.holdings, s)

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
    const nominal =
      txns.length === 0 || total <= 0 ? null : nominalXirrFn(txns, total, localDateString())
    return { value, nominal, included, excluded }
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
        navSnapshots: recordNavSnapshots(current.navSnapshots, [
          [
            holding.schemeCode as number,
            [
              ...(r.prevNav != null && r.prevDate ? [{ date: r.prevDate, nav: r.prevNav }] : []),
              { date: r.date, nav: r.nav },
            ],
          ] as const,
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

  // --- History-integrated navigation (fault 47 + owner rule 14 Dec) -----
  // Every tab/detail move pushes a browser history entry; Back pops one
  // entry at a time (detail -> list -> previous tab) instead of exiting
  // the PWA. The in-app Back button and the bucket-editor return context
  // (fault 35) ride the same stack. Tapping a bottom-nav tab button is
  // different (goTabRoot): it lands on that tab's root screen and drops
  // child history, so Back afterwards never resurrects a child screen.
  const currentNavEntry = (): NavEntry =>
    navStackRef.current[navIndexRef.current]?.entry ?? { tab }

  const syncTabStack = () =>
    setTabStack(
      navStackRef.current.slice(0, navIndexRef.current + 1).map((i) => i.entry.tab as Tab),
    )

  const writeHistory = (
    item: { id: number; seq: number; entry: NavEntry },
    mode: 'push' | 'replace',
  ) => {
    try {
      const state = { gtNav: item.entry, gtId: item.id, gtSeq: item.seq }
      if (mode === 'push') window.history.pushState(state, '', navEntryToSearch(item.entry))
      else window.history.replaceState(state, '', navEntryToSearch(item.entry))
    } catch {
      // history unavailable — in-app stack still works
    }
  }

  const applyNavEntry = (entry: NavEntry) => {
    setTab(entry.tab as Tab)
    setVisitedTabs((prev) => (prev.has(entry.tab as Tab) ? prev : new Set(prev).add(entry.tab as Tab)))
    if (entry.tab === 'goals') setOpenGoalId(entry.goalId ?? null)
    if (entry.tab === 'holdings') {
      if (entry.holdingId) setFocusHoldingId(entry.holdingId)
      else setCloseHoldingNonce((n) => n + 1)
    }
  }

  const navigate = (entry: NavEntry, opts: { replace?: boolean } = {}) => {
    const action = historyActionFor(
      navIndexRef.current >= 0 ? currentNavEntry() : null,
      entry,
      { replace: opts.replace },
    )
    if (action === 'push') {
      const item = { id: ++navIdRef.current, seq: ++navSeqRef.current, entry }
      navStackRef.current = navStackRef.current.slice(0, navIndexRef.current + 1)
      navStackRef.current.push(item)
      navIndexRef.current += 1
      physicalSeqRef.current = item.seq
      writeHistory(item, 'push')
    } else {
      const item = { id: ++navIdRef.current, seq: physicalSeqRef.current, entry }
      if (navIndexRef.current < 0) {
        navStackRef.current = [item]
        navIndexRef.current = 0
      } else {
        navStackRef.current[navIndexRef.current] = item
      }
      writeHistory(item, 'replace')
    }
    syncTabStack()
    applyNavEntry(entry)
  }

  // Seed the first history entry (replace, so Back at the root still
  // leaves) and listen for Back/Forward.
  useEffect(() => {
    const fromUrl = navEntryFromSearch(window.location.search, TABS.map((t) => t.id))
    const initial: NavEntry = fromUrl ?? { tab }
    const initialItem = { id: ++navIdRef.current, seq: 0, entry: initial }
    navStackRef.current = [initialItem]
    navIndexRef.current = 0
    physicalSeqRef.current = 0
    writeHistory(initialItem, 'replace')
    const onPop = (ev: PopStateEvent) => {
      const st = ev.state as { gtNav?: NavEntry; gtId?: number; gtSeq?: number } | null
      const entry = st?.gtNav ?? navEntryFromSearch(window.location.search, TABS.map((t) => t.id))
      if (!entry) return
      applyingPopStateRef.current = true
      const stackIndex =
        typeof st?.gtId === 'number'
          ? navStackRef.current.findIndex((i) => i.id === st.gtId)
          : -1
      if (stackIndex >= 0) {
        navIndexRef.current = stackIndex
        physicalSeqRef.current = navStackRef.current[stackIndex].seq
      } else if (typeof st?.gtSeq === 'number' && st.gtNav) {
        // A dropped entry (child history removed by a bottom-nav click):
        // keep moving in the same direction so Back/Forward never
        // resurrects it. Running out of entries exits as before.
        const direction = st.gtSeq < physicalSeqRef.current ? 'back' : 'forward'
        physicalSeqRef.current = st.gtSeq
        if (direction === 'back') window.history.back()
        else window.history.forward()
        window.setTimeout(() => {
          applyingPopStateRef.current = false
        }, 0)
        return
      } else {
        // Entry from outside our stack (e.g. a shared link): adopt it.
        const item = { id: ++navIdRef.current, seq: physicalSeqRef.current, entry }
        navStackRef.current = [item]
        navIndexRef.current = 0
      }
      syncTabStack()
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
    // detail included — the history entry names that detail. In-app
    // links keep this behaviour; only bottom-nav taps drop history.
    const cur = currentNavEntry()
    const entry: NavEntry = {
      tab: t,
      goalId: t === 'goals' ? openGoalId : null,
      holdingId: t === 'holdings' ? openHoldingId : null,
      parent: BOTTOM_TABS.includes(t)
        ? undefined
        : (cur.parent ?? (BOTTOM_TABS.includes(cur.tab as Tab) ? cur.tab : undefined)),
    }
    if (replace) {
      navStackRef.current = []
      navIndexRef.current = -1
    }
    navigate(entry, { replace })
    const bodyEl = document.getElementById('gt-app-body')
    if (bodyEl) bodyEl.scrollTop = 0
  }

  const openAddPolicy = () => {
    setProtectionFocus((cur) => ({ nonce: (cur?.nonce ?? 0) + 1, add: true }))
    goTab('saver', 'primary')
  }
  const openPolicy = (policyId: string) => {
    setProtectionFocus((cur) => ({ nonce: (cur?.nonce ?? 0) + 1, policyId }))
    goTab('saver', 'primary')
  }
  /** Holdings read-only Protection tap → Money Saver Safety net. */
  const manageProtectionInMoneySaver = (policyId?: string, add = false) => {
    if (policyId) openPolicy(policyId)
    else if (add) openAddPolicy()
    else {
      setProtectionFocus((cur) => ({ nonce: (cur?.nonce ?? 0) + 1 }))
      goTab('saver', 'primary')
    }
  }

  /**
   * Bottom-nav tab click (owner rule, 14 Dec 2026): land on the tab's
   * root/parent screen and drop child history — open details, the
   * bucket-editor context and every child entry leave the stack, so
   * Back afterwards walks root tabs only. Inside a child screen the
   * Back button still remembers history step by step (goBack/popstate).
   */
  const goTabRoot = (t: Tab, buzz: 'tap' | 'primary' = 'tap') => {
    if (buzz === 'tap') haptics.tap()
    else haptics.primary()
    setPendingReturn(null)
    setBucketFocus(null)
    setOpenGoalId(null)
    setOpenHoldingId(null)
    setFocusHoldingId(null)
    setCloseHoldingNonce((n) => n + 1)
    const items = navStackRef.current
    const result = tapTabRoot(
      items.map((i) => i.entry),
      navIndexRef.current,
      t,
      BOTTOM_TABS,
    )
    const kept = result.stack
      .slice(0, -1)
      .map((e) => items.find((i) => i.entry === e))
      .filter((i): i is NonNullable<typeof i> => i != null)
    const seq = result.action === 'push' ? ++navSeqRef.current : physicalSeqRef.current
    const top = { id: ++navIdRef.current, seq, entry: { tab: t } }
    navStackRef.current = [...kept, top]
    navIndexRef.current = navStackRef.current.length - 1
    physicalSeqRef.current = seq
    writeHistory(top, result.action)
    syncTabStack()
    applyNavEntry(top.entry)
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
    if (goalId && cur.goalId !== goalId) navigate({ tab: 'goals', goalId, parent: cur.parent ?? 'goals' })
    else if (!goalId && cur.goalId) window.history.back()
  }
  const handleHoldingDetailChange = (holdingId: string | null) => {
    const mirroredOpenId = openHoldingId
    setOpenHoldingId(holdingId)
    if (applyingPopStateRef.current) return
    const cur = currentNavEntry()
    // A null mirror report while nothing was mirrored open is the
    // HoldingsTab first-mount report, not a close — it must not
    // history.back() to Home (23 Dec 2026 first-tap bug).
    const action = holdingDetailMirrorAction(cur, mirroredOpenId, holdingId)
    if (action === 'navigate' && holdingId) navigate({ tab: 'holdings', holdingId, parent: cur.parent ?? 'more' })
    else if (action === 'back') window.history.back()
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
    const prev = navStackRef.current[navIndexRef.current - 1]?.entry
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
            <path d="M5 9.5V21h14V9.5" /><path d="M9.5 21v-6h5v6" />
          </svg>
        )
      case 'goals':
        return (
          <svg {...stroke} aria-hidden>
            <circle cx="12" cy="12" r="9" />
            <circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1.4" fill="currentColor" />
          </svg>
        )
      case 'holdings':
        return (
          <svg {...stroke} aria-hidden>
            <path d="m12 3 9 5-9 5-9-5 9-5Z" /><path d="m3 13 9 5 9-5" />
          </svg>
        )
      case 'analysis':
        return (
          <svg {...stroke} aria-hidden>
            <path d="M4 20V10" /><path d="M10 20V4" /><path d="M16 20v-8" /><path d="M22 20H2" />
          </svg>
        )
      case 'cas':
        return (
          <svg {...stroke} aria-hidden>
            <path d="M12 16V4m0 0 4 4m-4-4L8 8M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>
          </svg>
        )
      case 'expenses':
        return (
          <svg {...stroke} aria-hidden>
            <path d="M6 3h12v18l-2-1.5L14 21l-2-1.5L10 21l-2-1.5L6 21V3Z"/><path d="M9 8h6M9 12h6"/>
          </svg>
        )
      case 'retirement':
        return (
          <svg {...stroke} aria-hidden>
            <path d="M12 3a8 8 0 0 1 8 8H4a8 8 0 0 1 8-8Z"/><path d="M12 11v6a3 3 0 0 0 6 0"/>
          </svg>
        )
      case 'backup':
        return (
          <svg {...stroke} aria-hidden>
            <path d="M12 3v12m0 0 4-4m-4 4-4-4M4 19h16"/>
          </svg>
        )
      case 'rates':
        return (
          <svg {...stroke} aria-hidden>
            <path d="M19 5 5 19"/><circle cx="7.5" cy="7.5" r="2.5"/><circle cx="16.5" cy="16.5" r="2.5"/>
          </svg>
        )
      case 'emergency':
        return (
          <svg {...stroke} aria-hidden>
            <path d="M12 3 2 20h20L12 3Zm0 7v4m0 3v.5"/>
          </svg>
        )
      case 'family':
        return (
          <svg {...stroke} aria-hidden>
            <circle cx="9" cy="8" r="3.5"/><circle cx="17" cy="10" r="2.5"/><path d="M2.5 20c0-3.5 3-5.5 6.5-5.5s6.5 2 6.5 5.5M16 15c2.8.3 5 2 5 5"/>
          </svg>
        )
      case 'buylist':
        return (
          <svg {...stroke} aria-hidden>
            <path d="M4 5h2l2.5 12h10L21 8H7"/><circle cx="10" cy="21" r="1"/><circle cx="18" cy="21" r="1"/>
          </svg>
        )
      case 'sips':
        return (
          <svg {...stroke} aria-hidden>
            <path d="M21 12a9 9 0 1 1-2.6-6.4M21 4v5h-5"/>
          </svg>
        )
      case 'year':
        return (
          <svg {...stroke} aria-hidden>
            <rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>
          </svg>
        )
      case 'saver':
        return (
          <svg {...stroke} aria-hidden>
            <path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8"/>
          </svg>
        )
      default:
        return (
          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden>
            {[5, 12, 19].map((y) => [5, 12, 19].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.6" />))}
          </svg>
        )
    }
  }

  return (
    <div className={`gt-stage${sideFolded ? ' side-folded' : ''}`}>
      {/* Desktop sidebar (web UI) — hidden on mobile; Notifications/Help stay in top header only */}
      <aside className="gt-side" aria-label="Sidebar navigation">
        <div className="gt-side-logo"><img className="gt-logo-disc" src="/favicon.png" alt="" /><span className="gt-side-label"><b>Goal Tracker</b><small>Mutual fund goals · Web</small></span></div>
        {['dashboard','goals','holdings','cas','analysis','more','sips','saver','retirement','expenses','year','family','rates','emergency' ,'backup'].map((id) => TABS.find((x) => x.id === id)!).filter(Boolean).map((x, i) => (
          <>
            {i === 6 && <div className="gt-side-group gt-side-label">Money tools</div>}
            <button key={x.id} type="button" className={`gt-side-item${tab === x.id ? ' on' : ''}`} title={x.label} aria-label={x.label} onClick={() => goTabRoot(x.id, 'tap')}>
              <span aria-hidden>{navIconSvg(x.id)}</span><span className="gt-side-label">{x.id === 'more' ? 'More & Backup' : x.id === 'sips' ? 'SIPs & Payday' : x.label}</span>
            </button>
          </>
        ))}
        <div className="gt-side-foot">
          <div className="gt-side-who"><span className="gt-side-avatar">{user?.email?.slice(0, 2).toUpperCase() ?? 'TS'}</span><span className="gt-side-label"><b>{user?.email ?? 'Tushar Sahni'}</b><small>Cloud sync</small></span></div>
        </div>
      </aside>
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
          <button type="button" className="gt-icon-btn gt-hamburger" onClick={() => setSideFolded((v) => !v)} aria-label="Toggle sidebar" title="Toggle sidebar">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="M4 7h16M4 12h16M4 17h16" /></svg>
          </button>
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
            <div className="gt-crumb">{CRUMBS[tab] ?? ''}</div>
          </div>
          {state.lastNavRefresh && (
            <span className="gt-nav-pill">NAV as of {new Date(state.lastNavRefresh).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</span>
          )}
          <button type="button" className="gt-refresh-gold" disabled={refreshing} onClick={() => { haptics.primary(); handleRefreshNav() }}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={refreshing ? 'spin' : ''} aria-hidden><path d="M20 12a8 8 0 1 1-2.3-5.6M20 3v4h-4" /></svg>
            Refresh NAV
          </button>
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
              const items = buildNotifications(visibleHoldings, state.lastNavRefresh, liveXirrInfo.nominal != null ? liveXirrInfo.nominal * 100 : null, state.excludedSipIds ?? [], readHarvestReminder(), localDateString(), liveXirr != null ? liveXirr * 100 : null)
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
              const items = buildNotifications(visibleHoldings, state.lastNavRefresh, liveXirrInfo.nominal != null ? liveXirrInfo.nominal * 100 : null, state.excludedSipIds ?? [], readHarvestReminder(), localDateString(), liveXirr != null ? liveXirr * 100 : null)
              const sig = items.map((n) => `${n.id}:${n.title}:${n.when}`).join('|')
              return items.length > 0 && notifSeenSig !== sig ? (
                <span className="badge">{items.length}</span>
              ) : null
            })()}
          </button>
          {user ? (
            <div className="relative shrink-0">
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
        {syncConflict && (() => {
          const diffs = syncDiffLines(state, syncConflict.cloud)
          const lt = syncConflict.localModifiedAt ? new Date(syncConflict.localModifiedAt).getTime() : 0
          const ct = syncConflict.updatedAt ? new Date(syncConflict.updatedAt).getTime() : 0
          const timesKnown = lt > 0 && ct > 0 && lt !== ct
          const deviceNewer = timesKnown && lt > ct
          const cloudNewer = timesKnown && ct > lt
          const fmtT = (iso: string | null) => iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : 'time unknown'
          const resolving = syncResolving !== null
          return (
          <div className="mb-3 rounded-2xl border px-3.5 py-3 text-sm" style={{ borderColor: 'rgba(245,158,11,.45)', background: 'var(--highlight)', color: 'var(--text)' }} role="alert">
            <div className="flex flex-wrap items-center gap-2">
              <b>Sync conflict</b>
              <span className="rounded-full px-2 py-0.5 text-[11px] font-bold" style={{ background: 'var(--accent-soft)', color: 'var(--muted)' }}>Nothing overwritten</span>
              <span className="text-xs" style={{ color: 'var(--muted)' }}>Both sides changed since last sync. Choose which copy to keep.</span>
            </div>
            <div className="mt-2 grid grid-cols-[1fr_auto_auto] gap-x-3 gap-y-1 text-xs">
              <span style={{ color: 'var(--muted)' }}></span>
              <span className="font-bold">This device {deviceNewer && <span className="rounded-full px-1.5 py-0.5 text-[10px]" style={{ background: 'var(--gradient-brand)', color: 'var(--on-primary)' }}>Newer</span>}<br /><span className="font-normal" style={{ color: 'var(--muted)' }}>{fmtT(syncConflict.localModifiedAt)}</span></span>
              <span className="font-bold">Cloud {cloudNewer && <span className="rounded-full px-1.5 py-0.5 text-[10px]" style={{ background: 'var(--gradient-brand)', color: 'var(--on-primary)' }}>Newer</span>}<br /><span className="font-normal" style={{ color: 'var(--muted)' }}>{fmtT(syncConflict.updatedAt)}</span></span>
              {diffs.map((d, i) => (
                <Fragment key={i}><span className="truncate" style={{ color: 'var(--muted)' }}>{d.label}</span><span className="font-semibold">{d.device}</span><span>{d.cloud}</span></Fragment>
              ))}
            </div>
            {timesKnown ? (
              <p className="mt-2 text-xs" style={{ color: 'var(--muted)' }}>Recommended: <b style={{ color: 'var(--text)' }}>{deviceNewer ? 'Keep device' : 'Use cloud'}</b> — it was changed later.</p>
            ) : (
              <p className="mt-2 text-xs" style={{ color: 'var(--muted)' }}>Change times are not both known, so compare the differences above before choosing.</p>
            )}
            <details className="mt-1.5 text-xs" style={{ color: 'var(--muted)' }}>
              <summary className="cursor-pointer font-bold">How &amp; when this appears</summary>
              <p className="mt-1 leading-relaxed">Checked on sign-in and when the app comes back to the foreground. If only one side changed since last sync, it syncs silently. This banner appears only when both sides changed and differ; sync pauses and nothing is overwritten until you choose. Keep device uploads this device over the cloud; Use cloud downloads the cloud copy and discards this device&apos;s changes. After either, auto-sync continues.</p>
            </details>
            {syncResolveError && <p className="mt-2 text-xs font-bold" role="alert">{syncResolveError}</p>}
            {resolving ? (
              <p className="mt-2 text-xs font-bold">Syncing… {syncResolving === 'device' ? 'uploading this device to the cloud' : 'downloading cloud copy'}</p>
            ) : (
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <button type="button" className="rounded-full px-4 py-2 text-xs font-bold" style={{ minHeight: 38, background: deviceNewer ? 'var(--gradient-brand)' : 'transparent', color: deviceNewer ? 'var(--on-primary)' : 'var(--text)', border: deviceNewer ? 'none' : '1px solid var(--accent-border)' }} onClick={async () => {
                // User entries: device wins. NAV: newer date wins either way.
                const local = mergeNavData(stateRef.current, syncConflict.cloud).state
                setState(local)
                setSyncResolving('device')
                syncConflictRef.current = null
                cloudHydratedRef.current = true
                dirtyRef.current = true
                setSyncResolveError('')
                const ok = await pushCloudState(local)
                setSyncResolving(null)
                if (ok) {
                  setSyncConflict(null)
                  setSyncResolvedMsg('Synced ✓ · this device is now the cloud copy · auto-sync on')
                } else {
                  syncConflictRef.current = syncConflict
                  setSyncResolveError('Sync failed — nothing was overwritten. Check connection and tap Keep device to retry.')
                }
              }}>Keep device</button>
              <button type="button" className="rounded-full px-4 py-2 text-xs font-bold" style={{ minHeight: 38, background: cloudNewer ? 'var(--gradient-brand)' : 'transparent', color: cloudNewer ? 'var(--on-primary)' : 'var(--text)', border: cloudNewer ? 'none' : '1px solid var(--accent-border)' }} onClick={() => {
                setSyncResolving('cloud')
                applyCloudState(syncConflict.cloud, syncConflict.updatedAt)
                setSyncResolving(null)
                setSyncResolvedMsg('Synced ✓ · cloud copy now on this device · auto-sync on')
              }}>Use cloud</button>
              <button type="button" className="px-2 py-2 text-xs font-bold underline" style={{ color: 'var(--muted)' }} onClick={() => {
                const blob = new Blob([exportJson(stateRef.current)], { type: 'application/json' })
                const url = URL.createObjectURL(blob)
                const a = document.createElement('a')
                a.href = url
                a.download = `mf-goal-tracker-backup-${localDateString()}.json`
                a.click()
                URL.revokeObjectURL(url)
              }}>Download backup</button>
            </div>)}
          </div>
          )
        })()}
        {syncResolvedMsg && !syncConflict && (
          <div className="mb-3 flex items-center justify-between gap-3 rounded-2xl border px-3.5 py-2.5 text-xs font-bold" style={{ borderColor: 'var(--accent-border)', background: 'var(--accent-soft)', color: 'var(--text)' }} role="status"><span>{syncResolvedMsg}</span><button type="button" aria-label="Dismiss" className="rounded-full px-2 py-1" onClick={() => setSyncResolvedMsg('')}>×</button></div>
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
          <p className="mb-3 flex flex-wrap items-center gap-2 rounded-2xl border px-4 py-2.5 text-xs" style={{ borderColor: 'rgba(245,158,11,.35)', background: 'var(--amber-soft)', color: 'var(--amber)' }}>
            <span>{state.navError}</span>
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void refreshNav(state.holdings)}
              className="rounded-full border px-3 py-1 font-bold"
              style={{ borderColor: 'rgba(245,158,11,.5)', color: 'var(--amber)' }}
            >
              {refreshing ? 'Refreshing…' : 'Retry'}
            </button>
          </p>
        )}
        <div className="tab-panel">
        {visitedTabs.has('dashboard') && (<div hidden={tab !== 'dashboard'}>
          <Dashboard
            isActive={tab === 'dashboard'}
            holdings={visibleHoldings}
            goals={state.goals}
            allocations={state.allocations}
            selectedGoalId={effectiveGoalId}
            checkIns={state.checkIns ?? []}
            snapshotXirr={state.snapshotXirr}
            liveXirr={liveXirr}
            liveXirrScope={liveXirrInfo}
            lastNavRefresh={state.lastNavRefresh}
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
            onOpenHolding={(id) => {
              pendingFocusScrollRef.current = true
              setFocusHoldingId(id)
              navigate({ tab: 'holdings', holdingId: id })
            }}
            onOpenGoal={(id) => {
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
            policies={state.policies ?? []}
            onOpenPolicy={openPolicy}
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
              inflationPct={inflationPct}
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
            inflationPct={inflationPct}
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
            onUpdateBuckets={setBuckets}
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
            policies={state.policies ?? []}
            navSnapshots={state.navSnapshots}
            navGapCheckedThrough={state.navGapCheckedThrough}
            onManageProtection={manageProtectionInMoneySaver}
          />
        </div>)}
        {visitedTabs.has('cas') && (<div hidden={tab !== 'cas'}>
          <CasTab
            inflationPct={inflationPct}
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
            navSnapshots={state.navSnapshots}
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
            onPushCloud={async () => { cloudHydratedRef.current = true; dirtyRef.current = true; return pushCloudState(stateRef.current) }}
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
              // An older backup must not downgrade newer NAVs/snapshots.
              setState({ ...mergeNavData(normalized, stateRef.current).state, preCombine: null })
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
              update({ buckets: cascaded.buckets, allocations: cascaded.allocations, bucketsInitialized: true, goalEvents: [] })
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
          />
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
            inflationPct={inflationPct}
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
            policies={state.policies ?? []}
            onUpdatePolicies={updatePolicies}
            protectionFocus={protectionFocus}
            onProtectionFocusConsumed={() => setProtectionFocus(null)}
          />
        </div>)}
        {visitedTabs.has('more') && (<div hidden={tab !== 'more'}>
          <MoreTab
            user={user}
            totalValue={visibleHoldings.reduce((s, h) => s + (h.valuePending ? 0 : h.currentValue), 0)}
            holdingsCount={visibleHoldings.length}
            folioCount={countFolios(visibleHoldings)}
            xirrPct={liveXirrInfo.nominal != null ? liveXirrInfo.nominal * 100 : state.snapshotXirr > 0 ? state.snapshotXirr : null}
            xirrRealPct={liveXirr != null ? liveXirr * 100 : null}
            interestRates={state.interestRates}
            onNavigate={(t) => goTab(t)}
            onOpenRedeem={() => {
              goTab('analysis')
              setFocusRedeemNonce((n) => n + 1)
            }}
            onOpenProfile={() => setProfileOpen(true)}
            onOpenAuth={() => setAuthModalOpen(true)}
            onSignOut={() => void handleSignOut()}
            canInstall={installPrompt != null}
            onInstall={() => {
              const p = installPrompt
              if (!p) return
              void p.prompt().then(async () => {
                await p.userChoice.catch(() => null)
                setInstallPrompt(null)
              })
            }}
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
                  onClick={() => goTabRoot('cas', 'primary')}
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
              onClick={() => goTabRoot(t, 'tap')}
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
            className="gt-sheet-panel relative z-10 w-full max-w-md rounded-t-[32px] border-t px-5 pb-6 pt-3 sm:rounded-[32px] sm:border"
            style={{ background: 'var(--surface)', borderColor: 'var(--border)', maxHeight: '85dvh', overflowY: 'auto' }}
          >
            <div className="mx-auto mb-4 h-[5px] w-11 rounded-full sm:hidden" style={{ background: 'var(--border)' }} aria-hidden />
            {kpiSheet === 'xirr' ? (
              <>
                <h3 className="text-[19px] font-bold tracking-tight" style={{ color: 'var(--text)' }}>
                  Portfolio XIRR {liveXirrInfo.nominal != null ? `${(liveXirrInfo.nominal * 100).toFixed(2)}% p.a.` : state.snapshotXirr > 0 ? `${state.snapshotXirr.toFixed(2)}% p.a.` : '—'}{liveXirr != null && liveXirrInfo.nominal != null && <sub style={{ fontSize: 12, fontWeight: 700, marginLeft: 6, color: 'var(--muted)' }}>real {(liveXirr * 100).toFixed(2)}% after inflation</sub>}
                </h3>
                <p className="gt-sub mt-1">
                  {liveXirr != null
                    ? `Nominal money-weighted return; real after inflation (CPI-adjusted, ${inflationPct}% p.a. assumed ahead) in parentheses, across the ${liveXirrInfo.included} holding${liveXirrInfo.included === 1 ? '' : 's'} with complete purchase history${liveXirrInfo.excluded > 0 ? ` — ${liveXirrInfo.excluded} excluded for incomplete history or pending NAV` : ''}.`
                    : 'From your CAS snapshot, as reported there.'}
                </p>
                <div className="gt-rows mt-2">
                  <div className="gt-row">
                    <span className="main"><b>Your portfolio</b></span>
                    <span className="amt"><b>{liveXirrInfo.nominal != null ? `${(liveXirrInfo.nominal * 100).toFixed(2)}% p.a.` : state.snapshotXirr > 0 ? `${state.snapshotXirr.toFixed(2)}% p.a.` : '—'}</b>{liveXirr != null && liveXirrInfo.nominal != null && <span>real {(liveXirr * 100).toFixed(2)}% after inflation</span>}</span>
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
                const sipList = extractSipsFromHoldings(visibleHoldings)
                const sipTotal = sipList.reduce((s, x) => s + x.amount * 12, 0)
                const mfList = visibleHoldings.filter((h) => !h.assetType || h.assetType === 'mf').sort((a, b) => b.invested - a.invested)
                const otherList = visibleHoldings.filter((h) => h.assetType && h.assetType !== 'mf').sort((a, b) => b.invested - a.invested)
                const expandRow = (key: string, title: string, sub: string | null, amount: number, body: React.ReactNode) => (
                  <div key={key}>
                    <button type="button" className="gt-row" style={{ width: '100%', textAlign: 'left' }} aria-expanded={kpiExpand === key} onClick={() => setKpiExpand(kpiExpand === key ? null : key)}>
                      <span className="main"><b>{title}</b>{sub && <span>{sub}</span>}</span>
                      <span className="amt"><b>{inr(amount)}</b><span>{kpiExpand === key ? 'click to hide' : 'click for funds'}</span></span>
                    </button>
                    {kpiExpand === key && <div style={{ padding: '4px 2px 10px' }}>{body}</div>}
                  </div>
                )
                const fundRows = (rows: { name: string; detail: string; amount: number }[]) => (
                  <div className="gt-rows">
                    {rows.map((r, i) => (
                      <div className="gt-row" key={i}>
                        <span className="main"><b style={{ fontSize: 13.5 }}>{r.name}</b><span>{r.detail}</span></span>
                        <span className="amt"><b style={{ fontSize: 13.5 }}>{inr(r.amount)}</b></span>
                      </div>
                    ))}
                  </div>
                )
                const sipsApprox = Math.min(mfInv, sipTotal)
                const lumpApprox = Math.max(0, mfInv - sipsApprox)
                return (
                  <>
                    <h3 className="text-[19px] font-bold tracking-tight" style={{ color: 'var(--text)' }}>
                      Invested · {inr(totalInv)}
                    </h3>
                    <p className="gt-sub mt-1">SIPs, lump sums, and other assets across all holdings.</p>
                    <div className="gt-rows mt-2">
                      {expandRow('sips', 'SIPs (annualised)', 'Monthly SIP × 12, per fund', sipsApprox, <>
                        <p className="gt-sub">How: each running SIP's monthly amount × 12. This is one year of SIPs, capped at total MF invested.</p>
                        {fundRows(sipList.map((x) => ({ name: x.name, detail: `${inr(x.amount)}/month × 12`, amount: x.amount * 12 })))}
                      </>)}
                      {expandRow('lump', 'Lump sums & prior', 'MF invested minus annualised SIPs', lumpApprox, <>
                        <p className="gt-sub">How: total mutual-fund invested {inr(mfInv)} minus the annualised SIP estimate above. Per-fund invested below:</p>
                        {fundRows(mfList.map((h) => ({ name: h.name, detail: 'total invested in this fund', amount: h.invested })))}
                      </>)}
                      {expandRow('other', 'Other assets', 'Gold, PPF, EPF, Bank FD, RD & Stocks', otherInv, <>
                        <p className="gt-sub">How: invested/principal amount of each non-mutual-fund holding, added up.</p>
                        {fundRows(otherList.map((h) => ({ name: h.name, detail: h.assetType ?? 'other', amount: h.invested })))}
                      </>)}
                    </div>
                    <p className="gt-sub mt-2">Total = SIPs (annualised) + lump sums &amp; prior + other assets = {inr(totalInv)}.</p>
                  </>
                )
              })()
            )}
            <div className="gt-sheet-actions">
              <button type="button" className="gt-btn" onClick={() => setKpiSheet(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Notifications sheet (prototype Bell button) */}
      <NotificationsSheet
        open={notifOpen}
        onClose={() => setNotifOpen(false)}
        items={buildNotifications(visibleHoldings, state.lastNavRefresh, liveXirrInfo.nominal != null ? liveXirrInfo.nominal * 100 : null, state.excludedSipIds ?? [], readHarvestReminder(), localDateString(), liveXirr != null ? liveXirr * 100 : null)}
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
