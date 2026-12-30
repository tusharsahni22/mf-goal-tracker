import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Allocations, AssetType, Bucket, Goal, Holding, InsurancePolicy, InterestRatesConfig } from '../lib/types'
import ProtectionSection from './ProtectionSection'
import { classifyHolding, dayChangeForHolding } from '../lib/analysis'
import { fmtDate, inr, localDateString, pct, uid } from '../lib/format'
import { realXirr } from '../lib/cpi'
import { xirr as nominalXirr } from '../lib/xirr'
import { xirrLabel } from '../lib/xirrLabel'
import { searchSchemes, weekdayDatesBetween, type SchemeSearchResult } from '../lib/nav'
import { haptics } from '../lib/haptics'
import { menuShouldFlipUp, nearestCardIndex } from '../lib/uiGuards'
import { brokerDisplayName } from '../lib/broker'
import { nomineeForHolding } from '../lib/nominees'
import type { BucketFocus } from '../lib/bucketFocus'
import { applyHoldingEdit, holdingEditDraft } from '../lib/holdingEdit'
import {
  combineSameHoldings,
  countDuplicateGroups,
  holdingsCountLabel,
  noMatchHeading,
  normalizeFundKey,
  platformLabelForHoldings,
} from '../lib/holdingsMerge'
import { combinedLinkShares } from '../lib/linkShares'
import {
  detailActionForHoldingRow,
  resolveFundDetail,
  singleFundDetail,
  type FundDetailSelection,
} from '../lib/holdingDetail'
import { rateStale, resolveInterestRates, updateRateEntry } from '../lib/rates'
import { ppfMaturityFromOpened, projectEpfValue, projectPpfValue } from './InterestRatesTab'
import {
  ASSET_TYPE_LABELS,
  fdMaturityValue,
  fdRdTermsError,
  GOLD_PURITIES,
  metalCurrentValue,
  metalPurityFactor,
  rdMaturityValue,
  SILVER_PURITIES,
  STATUTORY_RATES,
} from '../lib/assets'
import { fetchLiveMetalPrices, type LiveMetalPrices } from '../lib/metals'
import HoldingChart from './HoldingChart'
import ConfirmSheet from './ConfirmSheet'
import EpfImportSheet from './EpfImportSheet'
import { epfDetailDisplay, selectPrimaryEpfHolding } from '../lib/epfPassbook'
import { SegmentedSelect, SheetSelect } from './StyledSelect'
import { goalEmoji } from '../lib/goalIcons'
import { goalSelectLabel } from '../lib/pickerLabels'
import { countedHoldings } from '../lib/holdingsSet'
import {
  HOLDINGS_ACCORDION_STORAGE_KEY,
  mfSeeAllLabel,
  protectionSeeAllLabel,
  protectionVisibleCount,
  mfVisibleCount,
  parseHoldingsAccordionState,
  protectionAccordionSummary,
  type HoldingsAccordionState,
} from '../lib/holdingsAccordion'
import { countFolios } from '../lib/folios'

/** Short display name — same rule as the day-change sheet: text before " — ". */
function shortName(name: string): string {
  return name.split(' — ')[0]
}

function holdingAgeDays(h: Holding): number | null {
  const candidates: string[] = []
  if (h.purchaseDate && /^\d{4}-\d{2}-\d{2}/.test(h.purchaseDate)) candidates.push(h.purchaseDate.slice(0, 10))
  for (const t of h.transactions ?? []) {
    if (t.date && /^\d{4}-\d{2}-\d{2}/.test(t.date)) candidates.push(t.date.slice(0, 10))
  }
  if (candidates.length === 0) return null
  candidates.sort()
  const earliest = new Date(`${candidates[0]}T00:00:00`).getTime()
  const today = new Date(`${localDateString()}T00:00:00`).getTime()
  if (Number.isNaN(earliest) || Number.isNaN(today)) return null
  return Math.round((today - earliest) / 86400000)
}

function xirrTooNew(h: Holding): boolean {
  const age = holdingAgeDays(h)
  return age != null && age < 7
}

function formatHoldingXirr(nominal: number | null, real: number | null, h: Holding): string {
  if (xirrTooNew(h)) return ' · XIRR — (shows after 7 days) · this holding'
  if (nominal != null && Number.isFinite(nominal))
    return ` · ${xirrLabel({ nominal, real, scope: 'this holding' })}`
  return ''
}

function maskTail(v?: string | null): string {
  const s = String(v || '').trim()
  if (!s) return ''
  return s.length > 4 ? `••••${s.slice(-4)}` : s
}

function addMonthsIso(iso: string, months: number): string {
  if (!iso) return ''
  if (!months) return iso
  const parts = iso.split('-').map(Number)
  if (parts.length !== 3 || parts.some(Number.isNaN)) return ''
  const [y, m, d] = parts
  const dt = new Date(y, m - 1 + months, d)
  const yy = dt.getFullYear()
  const mm = String(dt.getMonth() + 1).padStart(2, '0')
  const dd = String(dt.getDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}

function fmtTenure(months?: number): string {
  if (!months || months <= 0) return ''
  if (months % 12 === 0) {
    const yrs = months / 12
    return `${yrs} ${yrs === 1 ? 'yr' : 'yrs'}`
  }
  return `${months} mo`
}

function rdPaidCount(h: Holding): number {
  const tenure = h.tenureMonths ?? 0
  if (tenure <= 0) return 0
  const paid = h.rdPaidInstalments ?? (h.transactions?.filter((t) => t.amount > 0).length || 1)
  return Math.max(0, Math.min(tenure, paid))
}

function entryMaturity(
  assetId: AssetType,
  h: Holding,
): { date: string; amount: number; gross: number; principal: number; interest: number; payout: 'cumulative' | 'payout' } | null {
  const startDate = h.purchaseDate || h.snapshotDate
  const tenure = h.tenureMonths ?? 0
  if (!startDate || tenure <= 0) return null
  const rate = h.interestRatePct ?? 0
  const comp = h.compoundingPerYear ?? 4
  const principal = assetId === 'fd' ? h.invested || h.currentValue : assetId === 'rd' ? (h.monthlyContribution ?? h.invested) * tenure : 0
  const gross =
    assetId === 'fd'
      ? fdMaturityValue(h.invested || h.currentValue, rate, tenure / 12, comp)
      : assetId === 'rd'
        ? rdMaturityValue(h.monthlyContribution ?? h.invested, rate, tenure, comp)
        : 0
  if (!(gross > 0)) return null
  const payout: 'cumulative' | 'payout' = assetId === 'fd' && h.fdPayout === 'payout' ? 'payout' : 'cumulative'
  const date = h.maturityDate || addMonthsIso(startDate, tenure)
  return date
    ? {
        date,
        amount: payout === 'payout' ? principal : gross,
        gross,
        principal,
        interest: Math.max(0, gross - principal),
        payout,
      }
    : null
}

function maturityBasis(assetId: AssetType, h: Holding): string {
  const rateTxt = h.interestRatePct != null ? `${h.interestRatePct}%` : '—'
  if (assetId === 'fd' && h.fdPayout === 'payout') {
    return `at ${rateTxt} compounded quarterly · interest paid out · maturity amount is principal only, before TDS`
  }
  return `at ${rateTxt} compounded quarterly, before TDS`
}

function ppfAccountInfo(items: Holding[], balance: number, defaultRate: number) {
  const primary = items[0]
  const accountNo = primary?.accountNumber ?? ''
  const opened = primary?.purchaseDate ?? ''
  const rate = defaultRate
  const extensions = primary?.ppfExtensions ?? 0
  const extendDeposits = primary?.ppfExtendDeposits ?? true
  const plannedYearly = primary?.ppfPlannedYearly ?? 0
  const fyEndYear = opened ? (() => { const [y, m] = opened.split('-').map(Number); return m >= 4 ? y + 1 : y })() : null
  const maturityIso = opened ? ppfMaturityFromOpened(opened, extensions) : ''
  const projected =
    maturityIso && balance > 0
      ? projectPpfValue(balance, opened, rate, extensions, extendDeposits, plannedYearly)
      : null
  return { accountNo, opened, rate, extensions, extendDeposits, plannedYearly, fyEndYear, maturityIso, projected }
}

function epfAccountInfo(items: Holding[], balance: number, defaultRate: number) {
  const primary = selectPrimaryEpfHolding(items)
  const uan = primary?.accountNumber ?? primary?.epfPassbook?.uanMasked ?? ''
  const rate = defaultRate
  const serviceYears = primary?.epfServiceYears ?? 0
  const projected = projectEpfValue(balance, rate)
  const pensionMonthly = serviceYears > 0 ? Math.round((25000 * serviceYears) / 70) : null
  return { uan, rate, serviceYears, projected, pensionMonthly }
}


export default function HoldingsTab({
  isActive = true,
  holdings,
  goals,
  allocations,
  buckets,
  onUpdateHoldings,
  onAddHolding,
  onUpdateBuckets,
  onManageBuckets,
  onPreviewTax,
  onImportCas,
  forceAdd,
  onForceAddConsumed,
  focusHoldingId,
  onFocusConsumed,
  closeDetailNonce,
  onDetailChange,
  showZeroValue: showZeroValueProp,
  onToggleZeroValue,
  interestRates,
  onUpdateInterestRates,
  onOpenRates,
  fdTdsPref,
  onUpdateFdTdsPref,
  nominees: nomineesProp,
  policies = [],
  navSnapshots,
  navGapCheckedThrough,
  inflationPct = 6,
  onManageProtection,
}: {
  isActive?: boolean
  holdings: Holding[]
  nominees?: Record<string, string>
  goals: Goal[]
  allocations: Allocations
  /** Current buckets — the routing layer. */
  buckets: Bucket[]
  /** Only used by the combine-fallback path (App always passes onCombineHoldings). Goal splits live in buckets now. */
  onUpdateHoldings: (h: Holding[]) => void
  /** Add a holding; the app routes it into the chosen goal's bucket and fetches its NAV. */
  onAddHolding: (h: Holding, goalId?: string | null) => void
  /** Bucket routing updates (EPF import Goal-link choice). */
  onUpdateBuckets?: (b: Bucket[]) => void
  /** Re-fetch the latest NAV for one holding (used for the pending-NAV retry and after linking a scheme). */
  /** Open the Analysis bucket editor scoped to a holding (fault 35). */
  onManageBuckets?: (focus: BucketFocus) => void
  onPreviewTax?: (holdingId: string) => void
  /** Jump to the Upload CAS tab (the "Needs your CAS" banner's button). */
  onImportCas?: () => void
  forceAdd?: boolean
  onForceAddConsumed?: () => void
  focusHoldingId?: string | null
  onFocusConsumed?: () => void
  /** Bumped by App when history Back lands on the holdings list. */
  closeDetailNonce?: number
  /** Mirrors the open detail id to App for history entries (fault 47). */
  onDetailChange?: (holdingId: string | null) => void
  showZeroValue?: boolean
  onToggleZeroValue?: () => void
  interestRates?: InterestRatesConfig
  onUpdateInterestRates?: (rates: InterestRatesConfig) => void
  onOpenRates?: () => void
  fdTdsPref?: { show: boolean; rate: 10 | 20 }
  onUpdateFdTdsPref?: (pref: { show: boolean; rate: 10 | 20 }) => void
  /** Protection policies — outside holdings, never in totals. Read-only
   * here; every tap redirects to Money Saver protection management. */
  policies?: InsurancePolicy[]
  navSnapshots?: import('../lib/nav').NavSnapshots
  /** Planner inflation assumption for real XIRR — same value portfolio XIRR uses. */
  inflationPct?: number
  navGapCheckedThrough?: string | null
  onManageProtection?: (policyId?: string, add?: boolean) => void
}) {
  // Keep-alive tabs (fault 47): portaled sheets hide while their tab is
  // inactive instead of floating over the tab the user moved to; the
  // draft/sheet state itself survives for the return.
  const portalIfActive = (...args: Parameters<typeof createPortal>) =>
    isActive ? createPortal(...args) : null
  const resolvedRates = resolveInterestRates(interestRates)
  // First run (no holdings): show the add form straight away.
  const [showAdd, setShowAdd] = useState(holdings.length === 0)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<SchemeSearchResult[]>([])
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [picked, setPicked] = useState<SchemeSearchResult | null>(null)
  const [units, setUnits] = useState('')
  const [invested, setInvested] = useState('')
  const [mfFirstInvested, setMfFirstInvested] = useState(() => localDateString())
  const [mfFolio, setMfFolio] = useState('')
  const [mfNav, setMfNav] = useState('')
  const [mfBroker, setMfBroker] = useState('')
  // Combined-row actions route through this picker (fault 38): the
  // chosen folio — never silently the primary under combined totals.
  const [folioPickerTarget, setFolioPickerTarget] = useState<{
    name: string
    rows: Holding[]
    action: 'detail' | 'edit' | 'redeem' | 'transfer' | 'broker'
    returnToDetail?: boolean
  } | null>(null)
  const [investHandoff, setInvestHandoff] = useState<{ fund: string; broker: string } | null>(null)
  const addBoxRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (showAdd) {
      window.setTimeout(() => {
        addBoxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      }, 60)
    }
  }, [showAdd])
  const [assignGoal, setAssignGoal] = useState('')
  const [editingHoldingId, setEditingHoldingId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState<ReturnType<typeof holdingEditDraft>>({
    name: '',
    invested: '',
    currentValue: '',
    units: '', rate: '', tenure: '', maturity: '', account: '', ticker: '', grams: '', purity: '', monthly: '', nominee: '',
  })
  // In-app confirms (no window.confirm — native dialogs are auto-dismissed by automated browsers).
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null)
  const [brokerTagTarget, setBrokerTagTarget] = useState<{ ids: string[]; name: string } | null>(null)
  const [brokerTagInput, setBrokerTagInput] = useState('')
  const [combineView, setCombineView] = useState<boolean>(() => {
    try {
      return localStorage.getItem('mf-goal-tracker-funds-combine-view') === 'true'
    } catch {
      return false
    }
  })
  const [assetType, setAssetType] = useState<AssetType>('mf')
  const [assetName, setAssetName] = useState('')
  const [assetRate, setAssetRate] = useState('')
  const [assetCompounding, setAssetCompounding] = useState('4')
  const [assetMaturityDate, setAssetMaturityDate] = useState('')
  const [assetMonthly, setAssetMonthly] = useState('')
  const [assetTenureMonths, setAssetTenureMonths] = useState('')
  const [assetCurrentVal, setAssetCurrentVal] = useState('')
  const [assetStockPrice, setAssetStockPrice] = useState('')
  const [bankAccountRef, setBankAccountRef] = useState('')
  const [metalPurity, setMetalPurity] = useState('24K')
  const [metalGrams, setMetalGrams] = useState('')
  const [purchaseDate, setPurchaseDate] = useState(localDateString())
  const [liveMetals, setLiveMetals] = useState<LiveMetalPrices | null>(null)
  const [fetchingMetals, setFetchingMetals] = useState(false)
  const [metalError, setMetalError] = useState('')

  const loadMetalPrices = async (force = false) => {
    setFetchingMetals(true)
    setMetalError('')
    try {
      const data = await fetchLiveMetalPrices(force)
      setLiveMetals(data)
    } catch (e) {
      setMetalError(e instanceof Error ? e.message : 'Could not fetch live metal prices')
    } finally {
      setFetchingMetals(false)
    }
  }

  useEffect(() => {
    if (showAdd && (assetType === 'gold' || assetType === 'silver') && !liveMetals && !fetchingMetals) {
      void loadMetalPrices(false)
    }
  }, [showAdd, assetType])
  const [listSearch, setListSearch] = useState('')
  const [listType, setListType] = useState<'all' | 'equity' | 'debt' | 'metal' | 'bank'>('all')
  const [listSort, setListSort] = useState<'current' | 'gain' | 'gainPct' | 'invested' | 'name'>('current')
  const [localShowZeroValue, setLocalShowZeroValue] = useState(false)
  const showZeroValue = showZeroValueProp ?? localShowZeroValue
  const toggleZeroValue = onToggleZeroValue ?? (() => setLocalShowZeroValue((v) => !v))

  const zeroValueCount = useMemo(
    () => holdings.filter((h) => !h.valuePending && Math.round(h.currentValue) <= 0).length,
    [holdings],
  )
  const activeHoldings = useMemo(
    () => holdings.filter((h) => !h.hidden && (showZeroValue || h.valuePending || Math.round(h.currentValue) > 0)),
    [holdings, showZeroValue],
  )
  const hiddenMfHoldings = useMemo(
    () => holdings.filter((h) => Boolean(h.hidden) && (h.assetType ?? 'mf') === 'mf'),
    [holdings],
  )

  const mfActiveHoldings = useMemo(
    () => activeHoldings.filter((h) => (h.assetType ?? 'mf') === 'mf'),
    [activeHoldings],
  )
  const duplicateGroupCount = useMemo(() => countDuplicateGroups(mfActiveHoldings), [mfActiveHoldings])
  const duplicateGroupSummary = useMemo(() => {
    if (duplicateGroupCount === 0) return ''
    const groups = new Map<string, { name: string; count: number }>()
    for (const h of mfActiveHoldings) {
      const k = normalizeFundKey(h)
      const g = groups.get(k)
      if (g) g.count++
      else groups.set(k, { name: shortName(h.name), count: 1 })
    }
    return [...groups.values()]
      .filter((g) => g.count > 1)
      .map((g) => `${g.name} (${g.count} folios)`)
      .join(', ')
  }, [duplicateGroupCount, mfActiveHoldings])
  const combinedPreview = useMemo(
    () => (combineView && duplicateGroupCount > 0 ? combineSameHoldings(mfActiveHoldings, allocations, goals) : null),
    [combineView, duplicateGroupCount, mfActiveHoldings, allocations, goals],
  )
  const displayHoldings = combinedPreview ? combinedPreview.holdings : mfActiveHoldings
  const sourceIdsByPrimaryId = useMemo(() => {
    const map = new Map<string, string[]>()
    if (!combinedPreview) return map
    for (const [origId, primaryId] of Object.entries(combinedPreview.idMap)) {
      const list = map.get(primaryId) ?? []
      list.push(origId)
      map.set(primaryId, list)
    }
    return map
  }, [combinedPreview])

  const filteredSortedHoldings = useMemo(() => {
    const q = listSearch.trim().toLowerCase()
    const list = displayHoldings.filter((h) => {
      if (listType === 'bank') {
        if (h.assetType !== 'bank') return false
      } else if (listType === 'metal') {
        if (classifyHolding(h) !== 'gold' && h.assetType !== 'gold' && h.assetType !== 'silver') return false
      } else if (listType === 'debt') {
        if (classifyHolding(h) !== 'debt' || h.assetType === 'bank') return false
      } else if (listType === 'equity') {
        if (classifyHolding(h) !== 'equity') return false
      }
      if (!q) return true
      const sourceIds = sourceIdsByPrimaryId.get(h.id) ?? [h.id]
      const sourceHoldings = sourceIds
        .map((id) => holdings.find((x) => x.id === id))
        .filter((x): x is Holding => Boolean(x))
      const broker = (platformLabelForHoldings(sourceHoldings.length > 0 ? sourceHoldings : [h]) ?? '').toLowerCase()
      // The placeholder promises goal search — match linked goal names too.
      const goalNames = sourceIds.flatMap((id) =>
        Object.entries(allocations[id] ?? {})
          .filter(([, pct]) => pct > 0)
          .map(([goalId]) => goals.find((g) => g.id === goalId)?.name ?? ''),
      )
      return (
        h.name.toLowerCase().includes(q) ||
        broker.includes(q) ||
        goalNames.some((n) => n.toLowerCase().includes(q)) ||
        String(h.schemeCode ?? '').includes(q)
      )
    })
    return [...list].sort((a, b) => {
      if (listSort === 'name') return a.name.localeCompare(b.name)
      if (listSort === 'invested') return b.invested - a.invested
      if (listSort === 'gain') return (b.currentValue - b.invested) - (a.currentValue - a.invested)
      if (listSort === 'gainPct') {
        const pa = a.invested > 0 ? (a.currentValue - a.invested) / a.invested : 0
        const pb = b.invested > 0 ? (b.currentValue - b.invested) / b.invested : 0
        return pb - pa
      }
      return b.currentValue - a.currentValue
    })
  }, [displayHoldings, sourceIdsByPrimaryId, buckets, holdings, allocations, goals, listSearch, listType, listSort])

  const [activeAssetIdx, setActiveAssetIdx] = useState(0)
  const [openFund, setOpenFund] = useState<FundDetailSelection | null>(null)
  const [openAssetScreenId, setOpenAssetScreenId] = useState<AssetType | null>(null)
  const [showHiddenMf, setShowHiddenMf] = useState(false)
  // MF + Protection top-4 previews by default, both open; See-all remembered.
  const [accordionOpen, setAccordionOpen] = useState<HoldingsAccordionState>(() => {
    try {
      return parseHoldingsAccordionState(localStorage.getItem(HOLDINGS_ACCORDION_STORAGE_KEY))
    } catch {
      return parseHoldingsAccordionState(null)
    }
  })
  const persistAccordion = (next: HoldingsAccordionState) => {
    try {
      localStorage.setItem(HOLDINGS_ACCORDION_STORAGE_KEY, JSON.stringify(next))
    } catch {
      // private mode — state still works for the session
    }
    return next
  }
  const toggleMfSeeAll = () =>
    setAccordionOpen((cur) => persistAccordion({ ...cur, mfSeeAll: !cur.mfSeeAll }))
  const toggleProtectionSeeAll = () =>
    setAccordionOpen((cur) => persistAccordion({ ...cur, protectionSeeAll: !cur.protectionSeeAll }))
  const [showHiddenAssetEntries, setShowHiddenAssetEntries] = useState(false)
  const [showAllEpfTxns, setShowAllEpfTxns] = useState(false)
  const [openMenuEntryId, setOpenMenuEntryId] = useState<string | null>(null)
  const [entryMenuUp, setEntryMenuUp] = useState(false)
  const [withdrawAssetId, setWithdrawAssetId] = useState<AssetType | null>(null)
  const [withdrawAmt, setWithdrawAmt] = useState('')
  const [withdrawDate, setWithdrawDate] = useState(() => localDateString())
  const [withdrawNote, setWithdrawNote] = useState('')
  const [confirmRemoveAssetId, setConfirmRemoveAssetId] = useState<AssetType | null>(null)
  const [openAssetSheetId, setOpenAssetSheetId] = useState<AssetType | null>(null)
  const [assetStep, setAssetStep] = useState<'account' | 'choose' | 'form'>('account')
  const [assetTxnType, setAssetTxnType] = useState<'amount' | 'extra' | 'instalment'>('amount')
  const [assetTxnAmt, setAssetTxnAmt] = useState('')
  const [assetTxnDate, setAssetTxnDate] = useState(() => localDateString())
  const [assetTxnNote, setAssetTxnNote] = useState('')
  const [assetTxnFy, setAssetTxnFy] = useState(() => {
    const now = new Date()
    const start = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1
    return `${start}–${String(start + 1).slice(2)}`
  })
  const [assetBank, setAssetBank] = useState('')
  const [assetTenure, setAssetTenure] = useState('')
  const [assetTenureUnit, setAssetTenureUnit] = useState<'months' | 'years'>('years')
  const [assetFormRate, setAssetFormRate] = useState('')
  const [assetTermsError, setAssetTermsError] = useState('')
  const [addTermsError, setAddTermsError] = useState('')
  const [assetPayout, setAssetPayout] = useState<'cumulative' | 'payout'>('cumulative')
  const [assetReceipt, setAssetReceipt] = useState('')
  const [assetNickname, setAssetNickname] = useState('')
  const [assetAcctNo, setAssetAcctNo] = useState('')
  const [assetGrams, setAssetGrams] = useState('')
  const [assetPurity, setAssetPurity] = useState('')
  const [assetTicker, setAssetTicker] = useState('')
  const [assetShares, setAssetShares] = useState('')
  const [assetBuyPrice, setAssetBuyPrice] = useState('')
  const [assetUan, setAssetUan] = useState('')
  const [assetEntrySel, setAssetEntrySel] = useState('')
  const [editingAssetAccount, setEditingAssetAccount] = useState<'ppf' | 'epf' | null>(null)
  const [acctEditNo, setAcctEditNo] = useState('')
  const [acctEditDate, setAcctEditDate] = useState('')
  const [acctEditRate, setAcctEditRate] = useState('')
  const [ppfPlannedInput, setPpfPlannedInput] = useState('')
  const [epfServiceInput, setEpfServiceInput] = useState('')
  const [epfPensionOpen, setEpfPensionOpen] = useState<boolean | null>(null)
  const [epfImportOpen, setEpfImportOpen] = useState(false)
  const [epfShowIds, setEpfShowIds] = useState<Record<string, boolean>>({})
  const [localFdShowTds, setLocalFdShowTds] = useState(true)
  const [localFdTdsRate, setLocalFdTdsRate] = useState<10 | 20>(10)
  const fdShowTds = fdTdsPref?.show ?? localFdShowTds
  const fdTdsRate = fdTdsPref?.rate ?? localFdTdsRate
  const setFdShowTds = (show: boolean) => {
    if (onUpdateFdTdsPref) onUpdateFdTdsPref({ show, rate: fdTdsRate })
    else setLocalFdShowTds(show)
  }
  const setFdTdsRate = (rate: 10 | 20) => {
    if (onUpdateFdTdsPref) onUpdateFdTdsPref({ show: fdShowTds, rate })
    else setLocalFdTdsRate(rate)
  }
  const assetStripRef = useRef<HTMLDivElement>(null)
  const [openMenuHoldingId, setOpenMenuHoldingId] = useState<string | null>(null)
  const [holdingMenuUp, setHoldingMenuUp] = useState(false)

  useEffect(() => {
    if (!openMenuHoldingId && !openMenuEntryId) return
    const onDocClick = (ev: MouseEvent) => {
      if (!(ev.target as HTMLElement)?.closest?.('.gt-kebab-wrap')) {
        setOpenMenuHoldingId(null)
        setOpenMenuEntryId(null)
      }
    }
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setOpenMenuHoldingId(null)
        setOpenMenuEntryId(null)
      }
    }
    document.addEventListener('click', onDocClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('click', onDocClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [openMenuHoldingId, openMenuEntryId])

  const sortedOtherAssets = useMemo(() => {
    const defs: {
      id: AssetType
      name: string
      sub: string
      full: string
      tone: 'gold' | 'amber' | 'blue' | 'green' | 'teal' | 'violet'
      iconPath: string
    }[] = [
      { id: 'ppf', name: 'PPF', sub: 'Public Provident Fund', full: 'Public Provident Fund', tone: 'green', iconPath: 'M12 3 5 5.5V11c0 4.5 3 8.4 7 10 4-1.6 7-5.5 7-10V5.5L12 3Z' },
      { id: 'gold', name: 'Gold', sub: 'Gold you hold', full: 'Gold holdings', tone: 'amber', iconPath: 'M6 3h12l4 6-10 12L2 9l4-6Zm-4 6h20M11 3 8 9l4 12 4-12-3-6' },
      { id: 'fd', name: 'Bank FD', sub: 'Bank fixed deposit', full: 'Bank Fixed Deposit', tone: 'blue', iconPath: 'M6 11h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1Zm2 0V7a4 4 0 0 1 8 0v4M12 15v2.5' },
      { id: 'rd', name: 'RD', sub: 'Recurring deposit', full: 'Recurring Deposit', tone: 'teal', iconPath: 'M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Zm-1 5h16M8 3v4m8-4v4M8 14h.01M12 14h.01M16 14h.01M8 17.5h.01M12 17.5h.01' },
      { id: 'epf', name: 'EPF', sub: 'Employee Provident Fund', full: 'Employee Provident Fund', tone: 'violet', iconPath: 'M3 8a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8Zm6-1V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v1M3 13h7m4 0h7M10 11.5h4V15h-4z' },
      { id: 'stock', name: 'Stocks', sub: 'Shares you hold', full: 'Stock holdings', tone: 'green', iconPath: 'M6.5 3v3.5m0 8V19M3.5 6.5h6v8h-6zM17.5 5v3m0 9v4M14.5 8h6v9h-6z' },
    ]
    return defs
      .map((d, idx) => {
        const matched = holdings.filter((h) => (h.assetType ?? 'mf') === d.id && !h.valuePending && !h.hidden)
        const hiddenItems = holdings.filter((h) => (h.assetType ?? 'mf') === d.id && Boolean(h.hidden))
        const balance = matched.reduce((s, h) => s + h.currentValue, 0)
        const invested = matched.reduce((s, h) => s + h.invested, 0)
        return { ...d, idx, balance, invested, count: matched.length, items: matched, hiddenItems }
      })
      .sort((a, b) => (b.balance !== a.balance ? b.balance - a.balance : a.idx - b.idx))
  }, [holdings])

  // Totals use THE counted set (fault 18) — identical on Home, Goals,
  // Analysis and here. The "Show ₹0 holdings" toggle only changes which
  // rows are listed; it never changes a total. Pending-NAV invested is
  // labelled separately, never counted as a loss (fault 17).
  const counted = countedHoldings(holdings)
  const investedTotal = counted.reduce((s, h) => s + h.invested, 0)
  const pendingInvested = counted.filter((h) => h.valuePending).reduce((s, h) => s + h.invested, 0)
  const knownInvested = investedTotal - pendingInvested
  const currentTotal = counted.filter((h) => !h.valuePending).reduce((s, h) => s + h.currentValue, 0)
  const gainTotal = currentTotal - knownInvested
  const gainTotalPct = knownInvested > 0 ? (gainTotal / knownInvested) * 100 : 0
  const mfSeeAll = accordionOpen.mfSeeAll
  // Preview = top funds by value; See-all = full filtered/sorted list.
  const mfVisibleHoldings = mfSeeAll
    ? filteredSortedHoldings
    : [...filteredSortedHoldings]
        .sort((a, b) => b.currentValue - a.currentValue)
        .slice(0, mfVisibleCount(filteredSortedHoldings.length, false))
  const protectionSummary = protectionAccordionSummary(policies)
  // MF holdings whose units / purchase history only a CAS can supply.
  const needsCasHoldings = activeHoldings.filter((h) => (h.assetType ?? 'mf') === 'mf' && h.units == null)

  // "Add a fund" from the Dashboard opens this form straight away.
  useEffect(() => {
    if (forceAdd) {
      setShowAdd(true)
      onForceAddConsumed?.()
    }
  }, [forceAdd, onForceAddConsumed])

  // Scroll to top when entering or leaving Fund Detail / Asset Account screens.
  const prevSubScreenRef = useRef<string | null>(null)
  useEffect(() => {
    const cur = openAssetScreenId ? `asset:${openAssetScreenId}` : openFund ? `fund:${openFund.holdingId}:${openFund.combined ? 'combined' : 'single'}` : null
    if (prevSubScreenRef.current === cur) return
    prevSubScreenRef.current = cur
    const raf = window.requestAnimationFrame(() => {
      const bodyEl = document.getElementById('gt-app-body')
      if (bodyEl) bodyEl.scrollTop = 0
      window.scrollTo(0, 0)
    })
    return () => window.cancelAnimationFrame(raf)
  }, [openFund, openAssetScreenId])

  // Redirected from Today's change popup: open the dedicated Fund Detail or Asset Account view.
  useEffect(() => {
    if (!focusHoldingId) return
    const target = holdings.find((x) => x.id === focusHoldingId)
    if (target && (target.assetType ?? 'mf') !== 'mf') {
      setOpenFund(null)
      setOpenAssetScreenId(target.assetType!)
    } else {
      setOpenAssetScreenId(null)
      setOpenFund(singleFundDetail(focusHoldingId))
    }
    onFocusConsumed?.()
  }, [focusHoldingId, holdings, onFocusConsumed])

  // Mirror the open detail to App; close it when Back lands on the list.
  // Skip the mount report: keep-alive tabs mount on first visit, which
  // can be a deep-link straight into a fund detail (Latest NAV change
  // sheet tap) — reporting the initial null there read as "detail
  // closed" and bounced the user back Home on the first tap
  // (23 Dec 2026). Only real open/close changes mirror.
  const detailChangeRef = useRef(onDetailChange)
  detailChangeRef.current = onDetailChange
  const detailMirrorMountedRef = useRef(false)
  useEffect(() => {
    if (!detailMirrorMountedRef.current) {
      detailMirrorMountedRef.current = true
      return
    }
    detailChangeRef.current?.(openFund?.holdingId ?? null)
  }, [openFund])
  const prevCloseNonceRef = useRef(closeDetailNonce ?? 0)
  useEffect(() => {
    if ((closeDetailNonce ?? 0) === prevCloseNonceRef.current) return
    prevCloseNonceRef.current = closeDetailNonce ?? 0
    setOpenFund(null)
    setOpenAssetScreenId(null)
  }, [closeDetailNonce])

  const toggleCombineView = () => {
    setCombineView((prev) => {
      const next = !prev
      try {
        localStorage.setItem('mf-goal-tracker-funds-combine-view', String(next))
      } catch {
        // ignore storage quota errors
      }
      return next
    })
    haptics.tap()
  }

  // --- Combined-row folio actions (fault 38) ---
  const openEditFor = (src: Holding) => {
    setEditDraft(holdingEditDraft(src))
    setEditingHoldingId(src.id)
  }
  const runFolioAction = (
    action: 'detail' | 'edit' | 'redeem' | 'transfer' | 'broker',
    row: Holding,
    name: string,
    returnToDetail = false,
  ) => {
    if (action === 'detail') {
      setOpenFund(singleFundDetail(row.id))
      document.getElementById('gt-app-body')?.scrollTo({ top: 0, behavior: 'auto' })
    } else if (action === 'edit') {
      openEditFor(row)
    } else if (action === 'redeem') {
      onPreviewTax?.(row.id)
    } else if (action === 'transfer') {
      onManageBuckets?.({ holdingId: row.id, returnToDetail })
    } else {
      // Broker tag applies to the chosen folio only — other folios keep
      // their own tags.
      setBrokerTagInput(row.broker ?? '')
      setBrokerTagTarget({ ids: [row.id], name })
    }
  }
  /** Combined row: pick a folio first. Single row: act directly. */
  const folioAction = (
    action: 'detail' | 'edit' | 'redeem' | 'transfer' | 'broker',
    rowHolding: Holding,
    sourceIds: string[],
    name: string,
    returnToDetail = false,
  ) => {
    if (combineView && sourceIds.length > 1) {
      const rows = sourceIds
        .map((id) => holdings.find((x) => x.id === id))
        .filter((x): x is Holding => Boolean(x))
      if (rows.length > 1) {
        setFolioPickerTarget({ name, rows, action, returnToDetail })
        return
      }
    }
    const src = holdings.find((x) => x.id === rowHolding.id) ?? rowHolding
    runFolioAction(action, src, name, returnToDetail)
  }

  // PPF planned deposit / EPF service years (fault 40): initialise the
  // inputs from the saved values when the account screen opens, so
  // Save untouched rewrites the same value instead of wiping it to 0.
  // (The saved value used to be placeholder-only over an empty field.)
  const assetInputInitRef = useRef('')
  useEffect(() => {
    if (!openAssetScreenId) {
      assetInputInitRef.current = ''
      return
    }
    if (assetInputInitRef.current === openAssetScreenId) return
    assetInputInitRef.current = openAssetScreenId
    if (openAssetScreenId === 'ppf') {
      const primary =
        holdings.find((x) => (x.assetType ?? 'mf') === 'ppf' && !x.hidden) ??
        holdings.find((x) => (x.assetType ?? 'mf') === 'ppf')
      const saved = primary?.ppfPlannedYearly ?? 0
      setPpfPlannedInput(saved > 0 ? saved.toLocaleString('en-IN') : '')
    }
    if (openAssetScreenId === 'epf') {
      const primary =
        holdings.find((x) => (x.assetType ?? 'mf') === 'epf' && !x.hidden) ??
        holdings.find((x) => (x.assetType ?? 'mf') === 'epf')
      const saved = primary?.epfServiceYears ?? 0
      setEpfServiceInput(saved > 0 ? String(saved) : '')
    }
  }, [openAssetScreenId, holdings])

  const doSearch = async (q: string) => {
    if (q.trim().length < 3) return
    setSearching(true)
    setSearchError('')
    try {
      const r = await searchSchemes(q.trim())
      setResults(r)
      if (r.length === 0) setSearchError('No schemes found for that name — try a shorter name (e.g. “Parag Parikh Flexi”).')
    } catch (e) {
      setSearchError(e instanceof Error ? e.message : 'Search failed — check your connection and try again.')
    } finally {
      setSearching(false)
    }
  }

  const submitAdd = () => {
    if (!picked) return
    const u = parseFloat(units)
    const navNum = parseFloat(mfNav)
    const hasNav = Number.isFinite(navNum) && navNum > 0
    const invRaw = parseFloat(invested)
    const inv = Number.isFinite(invRaw) && invRaw >= 0 ? invRaw : hasNav ? u * navNum : NaN
    if (!Number.isFinite(u) || u <= 0 || !Number.isFinite(inv) || inv < 0) return
    const id = uid('h')
    const firstDate = mfFirstInvested || localDateString()
    onAddHolding(
      {
        id,
        name: picked.schemeName,
        schemeCode: picked.schemeCode,
        folio: mfFolio.trim() || undefined,
        broker: mfBroker.trim() || undefined,
        units: u,
        invested: inv,
        currentValue: hasNav ? u * navNum : inv,
        valuePending: !hasNav,
        snapshotDate: localDateString(),
        purchaseDate: firstDate,
        source: 'manual',
        nav: hasNav ? navNum : null,
        navDate: hasNav ? firstDate : null,
      },
      goals.some((g) => g.id === assignGoal) ? assignGoal : null,
    )
    setShowAdd(false)
    setPicked(null)
    setUnits('')
    setInvested('')
    setMfFolio('')
    setMfNav('')
    setMfBroker('')
    setMfFirstInvested(localDateString())
    setResults([])
    setQuery('')
    haptics.success()
  }

  const submitNonMf = () => {
    const isMetal = assetType === 'gold' || assetType === 'silver'
    const grams = parseFloat(metalGrams) || 0
    const liveSpot =
      assetType === 'gold'
        ? (liveMetals?.goldPerGramInr ?? 0)
        : assetType === 'silver'
          ? (liveMetals?.silverPerGramInr ?? 0)
          : 0
    const defaultName = isMetal
      ? `${assetType === 'gold' ? 'Gold' : 'Silver'} ${metalPurity}${grams > 0 ? ` (${grams}g)` : ''}`
      : assetType === 'bank' && bankAccountRef.trim()
        ? `${ASSET_TYPE_LABELS.bank} ••${bankAccountRef.trim()}`
        : ASSET_TYPE_LABELS[assetType]
    const name = assetName.trim() || defaultName
    const inv = parseFloat(invested) || 0
    const cur =
      assetType === 'stock' && units && assetStockPrice
        ? (parseFloat(units) || 0) * (parseFloat(assetStockPrice) || 0)
        : isMetal && grams > 0 && liveSpot > 0
          ? metalCurrentValue(grams, liveSpot, assetType, metalPurity)
          : parseFloat(assetCurrentVal) || inv
    if (cur <= 0 && inv <= 0) return
    if (assetType === 'fd' || assetType === 'rd') {
      const err = fdRdTermsError(assetType, assetRate, parseInt(assetTenureMonths, 10) || 0)
      if (err) {
        setAddTermsError(err)
        return
      }
    }
    setAddTermsError('')
    const existingPpf = assetType === 'ppf' ? holdings.find((x) => (x.assetType ?? 'mf') === 'ppf') : undefined
    if (existingPpf) {
      const addInv = inv > 0 ? inv : cur
      onUpdateHoldings(
        holdings.map((x) =>
          x.id === existingPpf.id
            ? {
                ...x,
                invested: x.invested + addInv,
                currentValue: x.currentValue + cur,
                transactions: [
                  { date: purchaseDate || localDateString(), amount: cur, description: name },
                  ...(x.transactions ?? []),
                ],
              }
            : x,
        ),
      )
      setAssetName('')
      setInvested('')
      setAssetCurrentVal('')
      setShowAdd(false)
      haptics.success()
      return
    }
    const id = uid('h')
    // Non-MF values are entered by the user, so the value is known (not pending).
    const targetGoalId = assignGoal && goals.some((g) => g.id === assignGoal) ? assignGoal : null
    onAddHolding(
      {
        id,
        name,
        assetType,
        folio: assetType === 'bank' && bankAccountRef.trim() ? bankAccountRef.trim() : undefined,
        units: units ? parseFloat(units) || null : null,
        invested: inv > 0 ? inv : cur,
        currentValue: cur,
        snapshotDate: purchaseDate || localDateString(),
        source: 'manual',
        interestRatePct: parseFloat(assetRate) || undefined,
        compoundingPerYear: parseInt(assetCompounding, 10) || undefined,
        maturityDate: assetMaturityDate || undefined,
        monthlyContribution: parseFloat(assetMonthly) || undefined,
        tenureMonths: parseInt(assetTenureMonths, 10) || undefined,
        stockPrice: parseFloat(assetStockPrice) || undefined,
        metalPurity: isMetal ? metalPurity : undefined,
        metalGrams: isMetal && grams > 0 ? grams : undefined,
        metalPricePerGram: isMetal && liveSpot > 0 ? liveSpot : undefined,
        purchaseDate: isMetal ? (purchaseDate || localDateString()) : undefined,
        transactions:
          isMetal && (inv > 0 || cur > 0)
            ? [
                {
                  date: purchaseDate || localDateString(),
                  amount: inv > 0 ? inv : cur,
                  description: `${assetType === 'gold' ? 'Gold' : 'Silver'} purchase (${metalPurity}${grams > 0 ? ` · ${grams}g` : ''})`,
                },
              ]
            : undefined,
      },
      targetGoalId,
    )
    setAssetName('')
    setInvested('')
    setAssetCurrentVal('')
    setUnits('')
    setAssetStockPrice('')
    setBankAccountRef('')
    setMetalGrams('')
    setShowAdd(false)
    haptics.success()
  }

  return (
    <div className="space-y-6" style={{ paddingBottom: 96 }}>
      {openFund && !openAssetScreenId ? (() => {
        const resolved = resolveFundDetail(openFund, holdings, displayHoldings, sourceIdsByPrimaryId)
        if (!resolved) {
          setOpenFund(null)
          return null
        }
        const h = resolved.holding
        const pending = h.valuePending === true
        const gain = pending ? 0 : h.currentValue - h.invested
        const gainPct = !pending && h.invested > 0 ? (gain / h.invested) * 100 : 0
        const dc = pending ? null : dayChangeForHolding(h)
        const effectiveTxns =
          h.transactions && h.transactions.length > 0
            ? h.transactions
            : h.purchaseDate && h.invested > 0
              ? [{ date: h.purchaseDate, amount: h.invested }]
              : []
        const xirrReal = pending ? null : realXirr(effectiveTxns, h.currentValue, localDateString(), inflationPct)
        const xirrNominal = pending ? null : nominalXirr(effectiveTxns, h.currentValue, localDateString())
        const sourceHoldings = resolved.sourceHoldings
        // Member percents are per-folio, so combined shares are value-weighted
        // (two folios at 100% to one goal = 100% of the combined holding).
        const { shares: linkShares, assignedPct } = combinedLinkShares(
          sourceHoldings.length > 0 ? sourceHoldings : [h],
          buckets,
        )
        const goalLabel = (share: (typeof linkShares)[number]) =>
          goals.find((g) => g.id === share.goalId)?.name ?? share.bucketName
        // All platforms across the combined folios, not just the primary's.
        const via = platformLabelForHoldings(sourceHoldings.length > 0 ? sourceHoldings : [h])
        const primaryGoal = linkShares[0] ? goalLabel(linkShares[0]) : 'Unlinked'
        const linkedDetail =
          linkShares.length === 0
            ? 'In Unassigned'
            : linkShares.length === 1
              ? `${Math.round(assignedPct)}% of this holding`
              : `${linkShares.map((share) => `${goalLabel(share)} ${Math.round(share.sharePct)}%`).join(' · ')} of this holding`
        const txList = [...(h.transactions ?? [])].sort((a, b) => b.date.localeCompare(a.date))

        return (
          <div>
            <button
              type="button"
              className="gt-ppf-back"
              onClick={() => {
                haptics.tap()
                setOpenFund(null)
              }}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M15 5l-7 7 7 7" />
              </svg>
              Back to Holdings
            </button>
            <div className="gt-detail-head">
              <span className="ic gt-ic-gold" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21.2 15.9A10 10 0 1 1 8 2.8M22 12A10 10 0 0 0 12 2v10h10Z" />
                </svg>
              </span>
              <span className="main">
                <span className="gt-hero-label" style={{ display: 'block' }}>
                  {ASSET_TYPE_LABELS[h.assetType ?? 'mf'] ?? 'Mutual Fund'}
                  
                  {via ? ` · ${via}` : ''}
                </span>
                <span className="gt-detail-title" style={{ display: 'block' }}>
                  {shortName(h.name)}
                </span>
              </span>
            </div>
            <div className="gt-hero-label" style={{ marginTop: 14, marginBottom: 2 }}>Current value</div>
            <div className="gt-hero-num" style={{ marginTop: 0 }}>
              {pending ? '— pending NAV' : inr(h.currentValue)}
            </div>
            <p className="gt-sub" style={{ marginTop: 8 }}>
              Invested {inr(h.invested)}
              {!pending && h.invested > 0 && (
                <>
                  {' · '}
                  <span style={{ color: gain >= 0 ? 'var(--green)' : 'var(--red)', fontWeight: 700 }}>
                    Gain {gain >= 0 ? '+' : '−'}{inr(Math.abs(gain))} ({gain >= 0 ? '+' : ''}{pct(gainPct, 1)})
                  </span>
                  {dc && (
                    <>
                      {' · '}
                      <span style={{ color: dc.amount >= 0 ? 'var(--green)' : 'var(--red)', fontWeight: 700 }}>
                        {h.prevNavDate && h.navDate &&
                        weekdayDatesBetween(h.prevNavDate, h.navDate).some(
                          (d) => !(navSnapshots?.[String(h.schemeCode)] ?? {})[d],
                        )
                          ? `Since ${fmtDate(h.prevNavDate)}`
                          : h.navDate && h.navDate !== localDateString()
                            ? `Latest NAV (${fmtDate(h.navDate)})`
                            : 'Today'}{' '}
                        {dc.amount >= 0 ? '+' : '−'}{inr(Math.abs(dc.amount))}
                      </span>
                    </>
                  )}
                  {formatHoldingXirr(xirrNominal, xirrReal, h)}
                </>
              )}
            </p>
            {!pending && h.currentValue > 0 && (
              <button
                type="button"
                className="gt-btn"
                onClick={() => {
                  haptics.primary()
                  setInvestHandoff({ fund: shortName(h.name), broker: via ?? '' })
                }}
                aria-label={`Invest in ${shortName(h.name)}${via ? ` on ${via}` : ''}`}
              >
                Invest{via ? ` on ${via}` : ''}
              </button>
            )}
            <div className="gt-kpi-pair">
              <div className="gt-kpi">
                <span>NAV</span>
                <b>{h.nav != null ? `₹${h.nav.toLocaleString('en-IN')}` : '—'}</b>
                <small>{h.navDate ? fmtDate(h.navDate) : 'Latest NAV'}</small>
              </div>
              <div className="gt-kpi">
                <span>Units</span>
                <b>{h.units != null ? h.units.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '—'}</b>
                <small>{h.folio ? `Folio ${h.folio}` : 'Units held'}</small>
              </div>
              <div className="gt-kpi">
                <span>Linked goal</span>
                <b style={{ fontSize: 16 }}>{primaryGoal}</b>
                <small>{linkedDetail}</small>
              </div>
              {(() => {
                // CAS map first, then the nominee typed in Edit holding
                // (fault 41) — same resolution Money Saver uses.
                const nomMap = nomineesProp ?? {}
                const nomName = nomineeForHolding(h, nomMap)
                const typedOnly = Boolean(nomName && h.nominee?.trim() === nomName)
                return (
                  <div className="gt-kpi">
                    <span>Nominee</span>
                    <b style={{ fontSize: 16 }}>{nomName ?? 'Missing'}</b>
                    <small>
                      {nomName
                        ? typedOnly
                          ? 'Added by you — check it is also on the AMC record'
                          : 'On record'
                        : 'Add one on the AMC site'}
                    </small>
                  </div>
                )
              })()}
            </div>

            {(h.transactions ?? []).length > 0 && <HoldingChart holding={h} navSnapshots={navSnapshots} navGapCheckedThrough={navGapCheckedThrough} />}

            <div className="gt-sec-head">
              <h3>Goal split</h3>
              {onManageBuckets && (
                <button
                  type="button"
                  className="gt-link"
                  onClick={() =>
                    folioAction(
                      'transfer',
                      h,
                      sourceHoldings.map((x) => x.id),
                      shortName(h.name),
                      true,
                    )
                  }
                >
                  Edit
                </button>
              )}
            </div>
            {linkShares.length === 0 ? (
              <div className="gt-bar-row">
                <span className="bl">Unassigned</span>
                <span className="bt"><i style={{ width: '100%', background: 'var(--blue)' }} /></span>
                <span className="bv">100%</span>
              </div>
            ) : (
              <>
                {linkShares.map((share) => (
                  <div key={share.key} className="gt-bar-row">
                    <span className="bl">{goalLabel(share)}</span>
                    <span className="bt"><i style={{ width: `${Math.min(100, share.sharePct)}%`, background: 'var(--primary)' }} /></span>
                    <span className="bv">{Math.round(share.sharePct)}%</span>
                  </div>
                ))}
                {assignedPct < 100 && (
                  <div className="gt-bar-row">
                    <span className="bl">Unassigned</span>
                    <span className="bt"><i style={{ width: `${Math.max(0, 100 - assignedPct)}%`, background: 'var(--blue)' }} /></span>
                    <span className="bv">{Math.round(100 - assignedPct)}%</span>
                  </div>
                )}
              </>
            )}

            <div className="gt-sec-head">
              <h3>Recent transactions</h3>
              <span className="gt-sub">{txList.length} transaction{txList.length === 1 ? '' : 's'}</span>
            </div>
            {txList.length === 0 ? (
              <div className="gt-empty">
                <b>No transactions recorded</b>
                Import a Detailed CAS or add a transaction from the list.
              </div>
            ) : (
              <div className="gt-rows">
                {txList.slice(0, 12).map((tx, idx) => {
                  const isSell = tx.amount < 0
                  return (
                    <div key={`${tx.date}-${idx}`} className="gt-row">
                      <span className={`ic ${isSell ? 'gt-ic-red' : 'gt-ic-green'}`} aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                          <path d={isSell ? 'M7 17 17 7m0 0H9m8 0v8' : 'M12 5v14M5 12h14'} />
                        </svg>
                      </span>
                      <span className="main">
                        <b>{tx.description || (isSell ? 'Redemption' : 'Purchase')}</b>
                        <span>
                          {fmtDate(tx.date)}
                          {tx.nav ? ` · NAV ₹${tx.nav.toLocaleString('en-IN')}` : ''}
                          {tx.units ? ` · ${tx.units.toFixed(3)} units` : ''}
                        </span>
                      </span>
                      <span className="amt">
                        <b className={isSell ? 'gt-gain-neg' : undefined}>
                          {isSell ? `−${inr(Math.abs(tx.amount))}` : `Invested ${inr(Math.abs(tx.amount))}`}
                        </b>
                      </span>
                    </div>
                  )
                })}
              </div>
            )}

            <div className="gt-goal-actions" style={{ justifyContent: 'flex-start', flexWrap: 'wrap', paddingTop: 16 }}>
              {onManageBuckets && (
                <button
                  type="button"
                  className="gt-mini-btn"
                  onClick={() => {
                    haptics.tap()
                    // Scoped to this holding (fault 35); Back returns
                    // here — do not clear the detail first.
                    folioAction(
                      'transfer',
                      h,
                      sourceHoldings.map((x) => x.id),
                      shortName(h.name),
                      true,
                    )
                  }}
                >
                  Transfer to goal
                </button>
              )}
            </div>
          </div>
        )
      })() : !openAssetScreenId ? (
        <>
      {holdings.length === 0 && (
        <p className="rounded-xl border px-4 py-3 text-sm leading-relaxed" style={{ borderColor: 'var(--accent-border)', background: 'var(--accent-soft)', color: 'var(--text)' }}>
          No holdings yet. Add your first fund below, or import a Detailed CAS on the Import CAS —
          your holdings will appear here, ready to link to goals.
        </p>
      )}
      {/* Prototype Hero: Holdings */}
      {activeHoldings.length > 0 && (() => {
        // ONE folio-count rule (fault 52): same counted set + rule as
        // Home, More and Profile.
        const folioTotal = countFolios(counted)
        let mfVal = 0
        let otherVal = 0
        for (const x of activeHoldings) {
          if (x.valuePending) continue
          if ((x.assetType ?? 'mf') === 'mf') mfVal += x.currentValue
          else otherVal += x.currentValue
        }
        const otherParts = sortedOtherAssets.filter((a) => a.items.length > 0 && a.balance > 0)
        return (
          <div>
            <div className="gt-hero-label">
              Current value · {activeHoldings.length} holding{activeHoldings.length === 1 ? '' : 's'} · {folioTotal} folio{folioTotal === 1 ? '' : 's'}
              {zeroValueCount > 0 && showZeroValue ? ` · +${zeroValueCount} zero-value` : ''}
            </div>
            <div className="gt-hero-num">{inr(currentTotal)}</div>
            <p className="gt-sub" style={{ marginTop: 6 }}>
              Mutual funds <b style={{ color: 'var(--text)' }}>{inr(mfVal)}</b> · Other assets{' '}
              <b style={{ color: 'var(--text)' }}>{inr(otherVal)}</b>
            </p>
            {otherParts.length > 0 && (
              <p className="gt-sub" style={{ marginTop: 2 }}>
                {otherParts.map((a) => `${a.name} ${inr(a.balance)}`).join(' · ')}
              </p>
            )}
            <p className="gt-sub" style={{ marginTop: 6 }}>
              Invested {inr(investedTotal)} ·{' '}
              <span style={{ color: gainTotal >= 0 ? 'var(--green)' : 'var(--red)', fontWeight: 700 }}>
                Gain {gainTotal >= 0 ? '+' : '−'}{inr(Math.abs(gainTotal))} ({gainTotal >= 0 ? '+' : ''}{pct(gainTotalPct)})
              </span>
            </p>
          </div>
        )
      })()}

      {/* Other assets — always open, NO accordion (owner v5):
          existing heading + carousel exactly as live. */}
      <section aria-label="Other assets">
      <div className="gt-sec-head gt-asset-head" style={{ marginTop: 8 }}>
        <h3>Other assets</h3>
        <span className="gt-sub">Swipe left for more →</span>
      </div>
      {/* Other assets swipeable carousel (sorted highest balance first) */}
      <div>
        <div
          ref={assetStripRef}
          className="gt-asset-strip"
          aria-label="Other assets — swipe left for PPF, Gold, Bank FD, RD, EPF and Stocks"
          onScroll={() => {
            const strip = assetStripRef.current
            if (!strip) return
            const idx = nearestCardIndex(
              Array.from(strip.children).map((c) => (c as HTMLElement).offsetLeft),
              strip.scrollLeft,
              20,
            )
            if (idx !== activeAssetIdx) setActiveAssetIdx(idx)
          }}
        >
          {sortedOtherAssets.map((a) => {
            let cardMeta = ''
            if (a.id === 'ppf') {
              const info = ppfAccountInfo(a.items, a.balance, resolvedRates.ppf.rate)
              cardMeta = info.opened
                ? `Matures ${fmtDate(info.maturityIso)}${info.projected != null ? ` · projected ${inr(info.projected)}` : ''}`
                : 'Add opened date for maturity'
            } else if (a.id === 'epf') {
              const info = epfAccountInfo(a.items, a.balance, resolvedRates.epf.rate)
              cardMeta = info.projected != null
                ? `${info.uan ? `UAN ${maskTail(info.uan)} · ` : ''}Projected at 58 · ${inr(info.projected)}`
                : info.uan
                  ? `UAN ${maskTail(info.uan)} · single account`
                  : 'Single account'
            } else if (a.id === 'fd' || a.id === 'rd') {
              const mats = a.items
                .map((it) => ({ it, m: entryMaturity(a.id, it) }))
                .filter((x): x is { it: Holding; m: NonNullable<ReturnType<typeof entryMaturity>> } => Boolean(x.m))
                .sort((x, y) => x.m.date.localeCompare(y.m.date))
              if (mats.length > 0) {
                const near = mats[0]
                cardMeta = `${a.items.length > 1 ? `${a.items.length} deposits · next matures ` : 'Matures '}${fmtDate(near.m.date)} · est. ${inr(near.m.amount)} · ${maturityBasis(a.id, near.it)}`
              } else {
                cardMeta = 'Maturity shown per deposit'
              }
            } else if (a.id === 'gold') {
              const grams = a.items.reduce((s, it) => s + (it.metalGrams ?? 0), 0)
              cardMeta = grams > 0 ? `${grams.toLocaleString('en-IN')} g held` : ''
            } else if (a.id === 'stock') {
              cardMeta = a.items.length > 0 ? `${a.items.length} holding${a.items.length === 1 ? '' : 's'}` : ''
            }
            return (
              <button
                key={a.id}
                type="button"
                className={`gt-asset-card${a.id === 'epf' ? ' gt-asset-card-epf' : ''}`}
                onClick={() => {
                  haptics.tap()
                  setShowHiddenAssetEntries(false)
                  setOpenMenuEntryId(null)
                  setOpenAssetScreenId(a.id)
                  document.getElementById('gt-app-body')?.scrollTo({ top: 0, behavior: 'auto' })
                }}
                aria-label={`${a.name} account, balance ${inr(a.balance)}. Click to open.`}
              >
                <span className="gt-asset-top">
                  <span className="gt-asset-title-row">
                    <span className={`ic gt-ic-${a.tone}`} aria-hidden="true">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                        <path d={a.iconPath} />
                      </svg>
                    </span>
                    <span className="gt-asset-titles">
                      <span className="gt-asset-name">{a.name}</span>
                      <span className="gt-asset-sub">{a.sub}</span>
                    </span>
                  </span>
                  <span className="chev" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                      <path d="m9 5 7 7-7 7" />
                    </svg>
                  </span>
                </span>
                <span className="gt-asset-amt-label">Current value</span>
                <span className="gt-asset-amt">{inr(a.balance)}</span>
                {cardMeta && <span className="gt-asset-meta">{cardMeta}</span>}
              </button>
            )
          })}
        </div>
        <div className="gt-asset-dots">
          {sortedOtherAssets.map((a, i) => (
            <button
              key={a.id}
              type="button"
              className={`gt-asset-dot${i === activeAssetIdx ? ' on' : ''}`}
              aria-label={`Show ${a.name} card`}
              aria-current={i === activeAssetIdx ? 'true' : undefined}
              onClick={() => {
                haptics.tap()
                const strip = assetStripRef.current
                const card = strip?.children[i] as HTMLElement | undefined
                if (strip && card) {
                  setActiveAssetIdx(i)
                  strip.scrollTo({ left: card.offsetLeft - 20, behavior: 'smooth' })
                }
              }}
            >
              <i />
            </button>
          ))}
        </div>
      </div>

      </section>

      {/* Mutual funds — existing heading with a See-all button on the
          heading line. Default: top 4 funds. */}
      {holdings.length > 0 && (
      <section aria-label="Mutual funds">
      <div className="gt-sec-head">
        <h3>Mutual funds · {holdingsCountLabel(filteredSortedHoldings.length, displayHoldings.length, combineView ? 'schemes' : 'holdings')}{zeroValueCount > 0 && showZeroValue ? ` · +${zeroValueCount} zero-value` : ''}</h3>
        {filteredSortedHoldings.length > 4 && (
          <button
            type="button"
            className="gt-see-all-head"
            aria-expanded={mfSeeAll}
            onClick={() => {
              haptics.tap()
              toggleMfSeeAll()
            }}
          >
            {mfSeeAllLabel(filteredSortedHoldings.length, mfSeeAll)}
            <span className={`gt-expand-chev${mfSeeAll ? ' open' : ''}`} aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <path d="m9 5 7 7-7 7" />
              </svg>
            </span>
          </button>
        )}
      </div>
      {/* Mutual funds sub-header + toggle rows: Combine same funds + Show ₹0 holdings */}
      {mfSeeAll && holdings.length > 0 && (
        <>
          <div className="gt-rows">
          {duplicateGroupCount > 0 && (
            <div className="gt-row">
              <span className="main">
                <b>Combine same funds</b>
                <span>
                  Merge {duplicateGroupCount} duplicate scheme {duplicateGroupCount === 1 ? 'group' : 'groups'} into one row
                  {duplicateGroupSummary ? ` — ${duplicateGroupSummary}` : ''}
                </span>
              </span>
              <button
                type="button"
                className={`gt-toggle ${combineView ? 'on' : ''}`}
                onClick={toggleCombineView}
                aria-label="Combine same funds"
                aria-pressed={combineView}
              />
            </div>
          )}
          <div className="gt-row">
            <span className="main">
              <b>Show ₹0 holdings</b>
              <span>
                {zeroValueCount === 0
                  ? 'No fully redeemed holdings'
                  : showZeroValue
                    ? `${zeroValueCount} zero-value holding${zeroValueCount === 1 ? '' : 's'} shown in the list — totals unchanged`
                    : `${zeroValueCount} fully redeemed holding${zeroValueCount === 1 ? '' : 's'} hidden from the list — totals unchanged`}
              </span>
            </span>
            <button
              type="button"
              className={`gt-toggle ${showZeroValue ? 'on' : ''}`}
              onClick={toggleZeroValue}
              disabled={zeroValueCount === 0}
              aria-label="Show ₹0 holdings"
              aria-pressed={showZeroValue}
            />
          </div>
        </div>
        </>
      )}

      {mfSeeAll && activeHoldings.length > 0 && (
        <>
          <div className="gt-search">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14Zm10 3-4.3-4.3" />
            </svg>
            <input
              type="search"
              value={listSearch}
              onChange={(e) => setListSearch(e.target.value)}
              placeholder="Search mutual fund, goal or broker…"
              aria-label="Search mutual funds"
            />
          </div>
          <div className="gt-fund-controls">
            <div className="gt-fund-filters" role="group" aria-label="Filter mutual funds by category">
              {([
                ['all', 'All'],
                ['equity', 'Equity'],
                ['debt', 'Debt'],
                ['metal', 'Gold fund'],
              ] as const).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={listType === k}
                  className={listType === k ? 'on' : ''}
                  onClick={() => {
                    haptics.tap()
                    setListType(k)
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            <span className="gt-fund-sort-wrap">
              <svg className="sort-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M7 4v13m0 0-3.5-3.5M7 17l3.5-3.5M17 20V7m0 0 3.5 3.5M17 7l-3.5 3.5" />
              </svg>
              <select
                value={listSort}
                onChange={(e) => setListSort(e.target.value as typeof listSort)}
                aria-label="Sort mutual funds"
              >
                <option value="current">Value</option>
                <option value="gain">Gain</option>
                <option value="gainPct">Gain %</option>
                <option value="invested">Invested</option>
                <option value="name">Name</option>
              </select>
              <svg className="sort-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m6 9 6 6 6-6" />
              </svg>
            </span>
          </div>
        </>
      )}

      {mfSeeAll && activeHoldings.length > 0 && filteredSortedHoldings.length === 0 && (() => {
        const heading = noMatchHeading(listSearch, listType !== 'all')
        return (
          <div className="gt-empty">
            <b>{heading.title}</b>
            {heading.sub}
          </div>
        )
      })()}

      <div className="gt-rows gt-fund-rows">
        {mfVisibleHoldings.map((h) => {
          const pending = h.valuePending === true
          const gain = pending ? 0 : h.currentValue - h.invested
          const gainPct = !pending && h.invested > 0 ? (gain / h.invested) * 100 : 0
          const sourceIds = sourceIdsByPrimaryId.get(h.id) ?? [h.id]
          const isCombinedRow = combineView && sourceIds.length > 1
          const rowSources = sourceIds
            .map((id) => holdings.find((x) => x.id === id))
            .filter((x): x is Holding => Boolean(x))
          // Combined row: every folio's platform ("Groww + INDmoney").
          const via = platformLabelForHoldings(rowSources.length > 0 ? rowSources : [h])
          const fullSchemeName = h.name.replace(/^quant\b/i, 'Quant').replace(/Nifty50Index/g, 'Nifty 50 Index').trim()
          return (
            <div key={h.id} id={`holding-card-${h.id}`} className="gt-goal-item">
              <div className="gt-fund-row-wrap">
                <button
                  type="button"
                  className="gt-row-btn"
                  aria-label={`${fullSchemeName} — ${pending ? 'value pending NAV' : `current value ${inr(h.currentValue)}`}. Click for details.`}
                  onClick={() => {
                    haptics.tap()
                    setOpenMenuHoldingId(null)
                    const action = detailActionForHoldingRow(h.id, sourceIds, combineView)
                    if (action.kind === 'picker') {
                      const rows = action.sourceIds
                        .map((id) => holdings.find((x) => x.id === id))
                        .filter((x): x is Holding => Boolean(x))
                      if (rows.length > 1) {
                        setFolioPickerTarget({ name: fullSchemeName, rows, action: 'detail' })
                        return
                      }
                    }
                    setOpenFund(singleFundDetail(h.id))
                    document.getElementById('gt-app-body')?.scrollTo({ top: 0, behavior: 'auto' })
                  }}
                >
                  <span className={`ic ${pending ? 'gt-ic-amber' : 'gt-ic-gold'}`} aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M21.2 15.9A10 10 0 1 1 8 2.8M22 12A10 10 0 0 0 12 2v10h10Z" />
                    </svg>
                  </span>
                  <span className="main">
                    <b title={fullSchemeName}>{fullSchemeName}</b>
                    <span className="gt-fund-broker-line">
                      {via && <span className="gt-broker-pill">{via}</span>}
                    </span>
                  </span>
                  <span className="amt">
                    <span className="gt-amt-label">Current value</span>
                    <b style={pending ? { color: 'var(--amber)' } : undefined}>
                      {pending ? '— pending NAV' : inr(h.currentValue)}
                    </b>
                    {!pending && (
                      <span className={gain >= 0 ? 'gt-gain-pos' : 'gt-gain-neg'}>
                        Gain {gain >= 0 ? '+' : '−'}{inr(Math.abs(gain))}
                        {h.invested > 0 && (
                          <span className="gain-pct">({gain >= 0 ? '+' : ''}{pct(gainPct, 1)})</span>
                        )}
                      </span>
                    )}
                  </span>
                </button>
                <div className="gt-kebab-wrap">
                  <button
                    type="button"
                    className="gt-kebab-btn"
                    aria-label={`More actions for ${fullSchemeName}`}
                    aria-haspopup="menu"
                    aria-expanded={openMenuHoldingId === h.id}
                    onClick={(e) => {
                      haptics.tap()
                      const rect = e.currentTarget.getBoundingClientRect()
                      const scroller = document.getElementById('gt-app-body')
                      const bottomLimit = scroller ? scroller.getBoundingClientRect().bottom - 8 : window.innerHeight - 80
                      setHoldingMenuUp(menuShouldFlipUp(rect.bottom, bottomLimit, 330))
                      setOpenMenuHoldingId((cur) => (cur === h.id ? null : h.id))
                    }}
                  >
                    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <circle cx="12" cy="5" r="1.9" />
                      <circle cx="12" cy="12" r="1.9" />
                      <circle cx="12" cy="19" r="1.9" />
                    </svg>
                  </button>
                  {openMenuHoldingId === h.id && (
                    <div className={`gt-goal-menu${holdingMenuUp ? ' up' : ''}`} role="menu" aria-label={`${fullSchemeName} actions`}>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          haptics.tap()
                          setOpenMenuHoldingId(null)
                          const action = detailActionForHoldingRow(h.id, sourceIds, combineView)
                          if (action.kind === 'picker') {
                            const rows = action.sourceIds
                              .map((id) => holdings.find((x) => x.id === id))
                              .filter((x): x is Holding => Boolean(x))
                            if (rows.length > 1) {
                              setFolioPickerTarget({ name: fullSchemeName, rows, action: 'detail' })
                              return
                            }
                          }
                          setOpenFund(singleFundDetail(h.id))
                          document.getElementById('gt-app-body')?.scrollTo({ top: 0, behavior: 'auto' })
                        }}
                      >
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Zm10 2.8a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6Z" />
                        </svg>
                        View details
                      </button>
                      {onManageBuckets && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            haptics.tap()
                            setOpenMenuHoldingId(null)
                            folioAction('transfer', h, sourceIds, fullSchemeName)
                          }}
                        >
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M17 1l4 4-4 4M3 11V9a4 4 0 0 1 4-4h14M7 23l-4-4 4-4M21 13v2a4 4 0 0 1-4 4H3" />
                          </svg>
                          Transfer to goal
                        </button>
                      )}
                      {onPreviewTax && (h.transactions ?? []).length > 0 && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            haptics.tap()
                            setOpenMenuHoldingId(null)
                            folioAction('redeem', h, sourceIds, fullSchemeName)
                          }}
                        >
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M19 5 5 19M7.5 9a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5Zm9 11a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5Z" />
                          </svg>
                          Redeem preview
                        </button>
                      )}
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          haptics.tap()
                          setOpenMenuHoldingId(null)
                          if (isCombinedRow) {
                            folioAction('broker', h, sourceIds, fullSchemeName)
                          } else {
                            setBrokerTagInput(via ?? '')
                            setBrokerTagTarget({ ids: [h.id], name: fullSchemeName })
                          }
                        }}
                      >
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8ZM7 7h.01" />
                        </svg>
                        Broker tag
                      </button>
<button type="button" role="menuitem" onClick={() => { haptics.tap(); setOpenMenuHoldingId(null); folioAction('edit', h, sourceIds, fullSchemeName) }}>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" /></svg>
                        Edit
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          haptics.tap()
                          setOpenMenuHoldingId(null)
                          onUpdateHoldings(
                            holdings.map((x) => (sourceIds.includes(x.id) ? { ...x, hidden: !x.hidden } : x)),
                          )
                        }}
                      >
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M3 3l18 18M10.6 6.1A9.8 9.8 0 0 1 12 6c6.5 0 10 6 10 6a17.6 17.6 0 0 1-3.2 3.7M6.6 7.3A16.9 16.9 0 0 0 2 12s3.5 6 10 6c1.5 0 2.9-.3 4.1-.9M9.9 9.9a2.8 2.8 0 0 0 4.2 4.2" />
                        </svg>
                        Hide
                      </button>
                      {!isCombinedRow && (
                        <button
                          type="button"
                          role="menuitem"
                          className="danger"
                          onClick={() => {
                            haptics.tap()
                            setOpenMenuHoldingId(null)
                            setConfirmRemoveId(h.id)
                          }}
                        >
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m3 0-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6m5 5v6m4-6v6" />
                          </svg>
                          Remove
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )
        })}
        {mfSeeAll && hiddenMfHoldings.length > 0 && (
          <>
            <button
              type="button"
              className="gt-show-hidden-row"
              aria-expanded={showHiddenMf}
              onClick={() => {
                haptics.tap()
                setShowHiddenMf((v) => !v)
              }}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d={showHiddenMf
                  ? 'M3 3l18 18M10.6 6.1A9.8 9.8 0 0 1 12 6c6.5 0 10 6 10 6a17.6 17.6 0 0 1-3.2 3.7M6.6 7.3A16.9 16.9 0 0 0 2 12s3.5 6 10 6c1.5 0 2.9-.3 4.1-.9M9.9 9.9a2.8 2.8 0 0 0 4.2 4.2'
                  : 'M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Zm10 2.8a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6Z'} />
              </svg>
              <span className="main">
                {showHiddenMf ? 'Hide hidden' : 'Show hidden'}
                <span>
                  {hiddenMfHoldings.length} hidden holding{hiddenMfHoldings.length === 1 ? '' : 's'} · not in totals
                </span>
              </span>
              <span className={`gt-expand-chev${showHiddenMf ? ' open' : ''}`} aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m9 5 7 7-7 7" />
                </svg>
              </span>
            </button>
            {showHiddenMf &&
              hiddenMfHoldings.map((h) => {
                const gain = h.currentValue - h.invested
                return (
                  <div key={h.id} className="gt-fund-item gt-hidden-item">
                    <div className="gt-fund-row-wrap">
                      <div className="gt-row" style={{ flex: 1, minWidth: 0 }}>
                        <span className="ic gt-ic-gold" aria-hidden="true">
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M21.2 15.9A10 10 0 1 1 8 2.8M22 12A10 10 0 0 0 12 2v10h10Z" />
                          </svg>
                        </span>
                        <span className="main">
                          <b>{h.name.replace(/^quant\b/i, 'Quant').replace(/Nifty50Index/g, 'Nifty 50 Index')}</b>
                          <span>Hidden</span>
                        </span>
                        <span className="amt">
                          <b>{inr(h.currentValue)}</b>
                          <span className={gain >= 0 ? 'gt-gain-pos' : 'gt-gain-neg'}>
                            Gain {gain >= 0 ? '+' : '−'}{inr(Math.abs(gain))}
                          </span>
                        </span>
                      </div>
                      <div className="gt-kebab-wrap">
                        <button
                          type="button"
                          className="gt-kebab-btn"
                          aria-label={`More actions for ${shortName(h.name)}`}
                          aria-haspopup="menu"
                          aria-expanded={openMenuHoldingId === h.id}
                          onClick={(ev) => {
                            haptics.tap()
                            const rect = ev.currentTarget.getBoundingClientRect()
                            const scroller = document.getElementById('gt-app-body')
                            const bottomLimit = scroller ? scroller.getBoundingClientRect().bottom - 8 : window.innerHeight - 80
                            setHoldingMenuUp(menuShouldFlipUp(rect.bottom, bottomLimit, 160))
                            setOpenMenuHoldingId((cur) => (cur === h.id ? null : h.id))
                          }}
                        >
                          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <circle cx="12" cy="5" r="1.9" />
                            <circle cx="12" cy="12" r="1.9" />
                            <circle cx="12" cy="19" r="1.9" />
                          </svg>
                        </button>
                        {openMenuHoldingId === h.id && (
                          <div className={`gt-goal-menu${holdingMenuUp ? ' up' : ''}`} role="menu">
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                haptics.tap()
                                setOpenMenuHoldingId(null)
                                onUpdateHoldings(
                                  holdings.map((x) => (x.id === h.id ? { ...x, hidden: false } : x)),
                                )
                              }}
                            >
                              Unhide
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              className="danger"
                              onClick={() => {
                                haptics.tap()
                                setOpenMenuHoldingId(null)
                                setConfirmRemoveId(h.id)
                              }}
                            >
                              Remove
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
          </>
        )}
      </div>
      </section>
      )}
      <button
        type="button"
        onClick={() => setShowAdd((v) => !v)}
        className="gt-btn"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M12 5v14M5 12h14" />
        </svg>
        {showAdd ? 'Close add holding' : 'Add a fund manually'}
      </button>

      {needsCasHoldings.length > 0 && (
        <button type="button" onClick={onImportCas} className="gt-banner amber">
          <b>Needs your CAS</b>
          <p>
            {needsCasHoldings.length} fund{needsCasHoldings.length === 1 ? '' : 's'}{' '}
            {needsCasHoldings.length === 1 ? 'has' : 'have'} no units or purchase dates yet. Click to import Detailed CAS →
          </p>
        </button>
      )}

      {showAdd && (
        <div ref={addBoxRef} className="rounded-2xl border border-[var(--border)] bg-[var(--card-bg)] p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-semibold text-[var(--text)]">Add a holding or non-MF asset</h3>
              <p className="mt-1 text-xs text-[var(--muted)]">
                Track Mutual Funds, Bank Accounts, Gold &amp; Silver (live spot), EPF, PPF, NPS, FDs, RDs, Stocks, or Bonds/SGBs in one portfolio.
              </p>
            </div>
            <div className="w-full sm:w-60">
              <SheetSelect
                value={assetType}
                options={(Object.keys(ASSET_TYPE_LABELS) as AssetType[]).map((k) => ({ value: k, label: ASSET_TYPE_LABELS[k] }))}
                onChange={(v) => {
                  const next = v as AssetType
                  setAssetType(next)
                  // FD/RD/bank rates are never prefilled (fault 60) —
                  // only the published PPF/EPF statutory rates are, and
                  // they are labelled as defaults below.
                  if (next === 'epf') setAssetRate(String(STATUTORY_RATES.epf.ratePct))
                  else if (next === 'ppf') setAssetRate(String(STATUTORY_RATES.ppf.ratePct))
                  else setAssetRate('')
                  if (next === 'gold') setMetalPurity('24K')
                  else if (next === 'silver') setMetalPurity('999')
                }}
                label="Asset type"
                ariaLabel="Asset type"
              />
            </div>
          </div>

          {assetType === 'mf' ? (
            <>
              <div className="mt-4 flex gap-2">
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="e.g. HDFC Flexi Cap"
                  className="flex-1 rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"
                />
                <button
                  onClick={() => doSearch(query)}
                  disabled={searching}
                  className="rounded-lg px-4 py-2 text-sm font-semibold" style={{ background: 'var(--gradient-brand)', color: 'var(--on-primary)' }}
                >
                  {searching ? 'Searching…' : 'Search'}
                </button>
              </div>
              {searchError && <p className="mt-2 text-xs text-[var(--error)]">{searchError}</p>}
            </>
          ) : (
            <div className="mt-4 space-y-3">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <label className="text-xs font-medium text-[var(--muted)]">
                  {assetType === 'bank' ? 'Bank & account name' : assetType === 'gold' || assetType === 'silver' ? 'Label (optional)' : 'Name / Bank / Ticker'}
                  <input
                    value={assetName}
                    onChange={(e) => setAssetName(e.target.value)}
                    placeholder={
                      assetType === 'bank'
                        ? 'e.g. HDFC Savings'
                        : assetType === 'gold'
                          ? 'e.g. 24K Gold Coin'
                          : assetType === 'silver'
                            ? 'e.g. 999 Silver Bar'
                            : `e.g. ${ASSET_TYPE_LABELS[assetType]}`
                    }
                    className="mt-1 w-full rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"
                  />
                </label>
                <label className="text-xs font-medium text-[var(--muted)]">
                  {assetType === 'gold' || assetType === 'silver' ? 'Purchase price paid (₹)' : assetType === 'bank' ? 'Opening / Invested (₹)' : 'Invested / Principal (₹)'}
                  <input
                    type="number"
                    value={invested}
                    onChange={(e) => setInvested(e.target.value)}
                    placeholder="100000"
                    className="mt-1 w-full rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"
                  />
                </label>
                {assetType === 'stock' ? (
                  <>
                    <label className="text-xs font-medium text-[var(--muted)]">
                      Shares / Units
                      <input
                        type="number"
                        step="any"
                        value={units}
                        onChange={(e) => setUnits(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"
                      />
                    </label>
                    <label className="text-xs font-medium text-[var(--muted)]">
                      Current price (₹)
                      <input
                        type="number"
                        step="any"
                        value={assetStockPrice}
                        onChange={(e) => setAssetStockPrice(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"
                      />
                    </label>
                  </>
                ) : assetType === 'gold' || assetType === 'silver' ? (
                  <>
                    <label className="text-xs font-medium text-[var(--muted)]">
                      Weight (grams)
                      <input
                        type="number"
                        step="any"
                        min="0"
                        value={metalGrams}
                        onChange={(e) => setMetalGrams(e.target.value)}
                        placeholder="e.g. 10"
                        className="mt-1 w-full rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"
                      />
                    </label>
                    <label className="text-xs font-medium text-[var(--muted)]">
                      Purchase date
                      <input
                        type="date"
                        value={purchaseDate}
                        onChange={(e) => setPurchaseDate(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"
                      />
                    </label>
                  </>
                ) : (
                  <label className="text-xs font-medium text-[var(--muted)]">
                    Current balance / value (₹)
                    <input
                      type="number"
                      value={assetCurrentVal}
                      onChange={(e) => setAssetCurrentVal(e.target.value)}
                      placeholder="Same as principal if new"
                      className="mt-1 w-full rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"
                    />
                  </label>
                )}
                {(assetType === 'epf' || assetType === 'ppf' || assetType === 'fd' || assetType === 'rd' || assetType === 'bond' || assetType === 'bank') && (
                  <label className="text-xs font-medium text-[var(--muted)]">
                    Interest rate (% p.a.)
                    <input
                      type="number"
                      step="0.05"
                      placeholder={assetType === 'fd' ? 'e.g. 7.1' : assetType === 'rd' ? 'e.g. 6.5' : 'e.g. 3.0'}
                      value={assetRate}
                      onChange={(e) => setAssetRate(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"
                    />
                  </label>
                )}
              </div>

              {assetType === 'bank' && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-xs font-medium text-[var(--muted)]">
                    Account last 4 digits / ref (optional — add multiple accounts)
                    <input
                      value={bankAccountRef}
                      onChange={(e) => setBankAccountRef(e.target.value)}
                      placeholder="e.g. 4821"
                      className="mt-1 w-full rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"
                    />
                  </label>
                </div>
              )}

              {(assetType === 'gold' || assetType === 'silver') && (() => {
                const purities = assetType === 'gold' ? GOLD_PURITIES : SILVER_PURITIES
                const spotPure = assetType === 'gold' ? (liveMetals?.goldPerGramInr ?? 0) : (liveMetals?.silverPerGramInr ?? 0)
                const factor = metalPurityFactor(assetType, metalPurity)
                const effectivePerGram = spotPure * factor
                const g = parseFloat(metalGrams) || 0
                const liveVal = g > 0 && spotPure > 0 ? metalCurrentValue(g, spotPure, assetType, metalPurity) : 0
                return (
                  <div className="space-y-3 rounded-xl border p-3.5" style={{ borderColor: 'var(--border)', background: 'var(--input-bg)' }}>
                    <div className="flex flex-wrap items-end justify-between gap-3">
                      <div className="w-full sm:w-64">
                        <SheetSelect
                          value={metalPurity}
                          options={purities.map((p) => ({ value: p.value, label: p.label }))}
                          onChange={setMetalPurity}
                          label="Purity"
                          ariaLabel="Metal purity"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => void loadMetalPrices(true)}
                        disabled={fetchingMetals}
                        className="rounded-lg border px-3 py-2 text-xs font-semibold"
                        style={{ borderColor: 'var(--border-strong)', background: 'var(--card-bg)', color: 'var(--text)' }}
                      >
                        {fetchingMetals ? 'Fetching live rate…' : '↻ Refresh live price'}
                      </button>
                    </div>
                    {metalError && <p className="text-xs text-[var(--error)]">{metalError}</p>}
                    {spotPure > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
                        <span>
                          Live {assetType === 'gold' ? '24K' : '999'} spot: <strong style={{ color: 'var(--text)' }}>{inr(Math.round(spotPure))}/g</strong>
                          {' · '}
                          {metalPurity}: <strong style={{ color: 'var(--text)' }}>{inr(Math.round(effectivePerGram))}/g</strong>
                          {liveVal > 0 && (
                            <>
                              {' · '}Live value ({g}g): <strong style={{ color: 'var(--success)' }}>{inr(liveVal)}</strong>
                            </>
                          )}
                        </span>
                        <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          Source: {liveMetals?.source}
                        </span>
                      </div>
                    )}
                  </div>
                )
              })()}

              {(assetType === 'fd' || assetType === 'rd') && (
                <div className="grid gap-3 sm:grid-cols-3">
                  <label className="text-xs font-medium text-[var(--muted)]">
                    Tenure (months)
                    <input
                      type="number"
                      placeholder="e.g. 12"
                      value={assetTenureMonths}
                      onChange={(e) => setAssetTenureMonths(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"
                    />
                  </label>
                  {assetType === 'rd' && (
                    <label className="text-xs font-medium text-[var(--muted)]">
                      Monthly instalment (₹)
                      <input
                        type="number"
                        value={assetMonthly}
                        onChange={(e) => setAssetMonthly(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"
                      />
                    </label>
                  )}
                  <label className="text-xs font-medium text-[var(--muted)]">
                    Compounding / year
                    <div className="mt-1">
                      <SegmentedSelect
                        value={assetCompounding}
                        options={[
                          { value: '4', label: 'Quarterly (4)' },
                          { value: '12', label: 'Monthly (12)' },
                          { value: '1', label: 'Yearly (1)' },
                        ]}
                        onChange={setAssetCompounding}
                        ariaLabel="Compounding per year"
                      />
                    </div>
                  </label>
                  <label className="text-xs font-medium text-[var(--muted)]">
                    Maturity date
                    <input
                      type="date"
                      value={assetMaturityDate}
                      onChange={(e) => setAssetMaturityDate(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"
                    />
                  </label>
                </div>
              )}

              {(assetType === 'epf' || assetType === 'ppf') && (
                <p className="text-xs text-[var(--muted)]">
                  {assetType === 'epf'
                    ? `Default EPF rate ${STATUTORY_RATES.epf.ratePct}% (verified ${STATUTORY_RATES.epf.verifiedAsOf}; subject to yearly EPFO notification).`
                    : `Default PPF rate ${STATUTORY_RATES.ppf.ratePct}% (verified ${STATUTORY_RATES.ppf.verifiedAsOf}; subject to quarterly Govt revision).`}
                </p>
              )}

              {assetType === 'fd' && Number(invested) > 0 && Number(assetRate) > 0 && Number(assetTenureMonths) > 0 && (
                <p className="text-xs font-medium text-[var(--text-secondary)]">
                  Projected maturity value:{' '}
                  {inr(
                    fdMaturityValue(
                      Number(invested),
                      Number(assetRate) || 0,
                      (Number(assetTenureMonths) || 0) / 12,
                      Number(assetCompounding) || 4,
                    ),
                  )}
                </p>
              )}
              {assetType === 'rd' && Number(assetMonthly) > 0 && Number(assetRate) > 0 && Number(assetTenureMonths) > 0 && (
                <p className="text-xs font-medium text-[var(--text-secondary)]">
                  Projected RD maturity:{' '}
                  {inr(
                    rdMaturityValue(
                      Number(assetMonthly),
                      Number(assetRate) || 0,
                      Number(assetTenureMonths) || 0,
                      Number(assetCompounding) || 4,
                    ),
                  )}
                </p>
              )}

              <div className="flex flex-wrap items-end justify-between gap-3">
                <div className="w-full sm:max-w-xs">
                  <SheetSelect
                    value={assignGoal}
                    options={[
                      { value: '', label: 'Unassigned (no goal yet)' },
                      ...goals.map((g) => ({ value: g.id, label: `${goalEmoji(g)} ${goalSelectLabel(g, goals)}` })),
                    ]}
                    onChange={setAssignGoal}
                    label="Link to goal (optional)"
                    ariaLabel="Link to goal"
                  />
                </div>
                {addTermsError && (
                  <p role="alert" className="w-full text-sm font-medium" style={{ color: 'var(--red)' }}>
                    {addTermsError}
                  </p>
                )}
                <button
                  onClick={submitNonMf}
                  className="rounded-lg px-4 py-2 text-sm font-semibold" style={{ background: 'var(--gradient-brand)', color: 'var(--on-primary)' }}
                >
                  Add {ASSET_TYPE_LABELS[assetType]}
                </button>
              </div>
            </div>
          )}
          {results.length > 0 && (
            <ul className="mt-3 divide-y divide-[var(--border)] rounded-lg border border-[var(--border)]">
              {results.map((r) => (
                <li key={r.schemeCode}>
                  <button
                    onClick={() => setPicked(r)}
                    className={`block w-full px-3 py-2 text-left text-sm hover:bg-[var(--accent-soft)] ${
                      picked?.schemeCode === r.schemeCode ? 'bg-[var(--accent-soft)] font-semibold text-[var(--primary)]' : ''
                    }`}
                  >
                    {r.schemeName} <span className="text-xs text-[var(--muted)]">· AMFI {r.schemeCode}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {picked && (
            <div className="mt-4">
              <div className="w-full sm:max-w-xs">
                <SheetSelect
                  value={assignGoal}
                  options={[
                    { value: '', label: 'Unassigned (no goal yet)' },
                    ...goals.map((g) => ({ value: g.id, label: `${goalEmoji(g)} ${goalSelectLabel(g, goals)}` })),
                  ]}
                  onChange={setAssignGoal}
                  label="Assign to goal (optional — adjust split afterwards)"
                  ariaLabel="Assign to goal"
                />
              </div>
            </div>
          )}
          {picked && (
            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              <label className="text-xs font-medium text-[var(--muted)]">
                Folio (optional)
                <input
                  type="text"
                  value={mfFolio}
                  onChange={(e) => setMfFolio(e.target.value)}
                  placeholder="e.g. 12345678 / 90"
                  className="mt-1 w-full rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"
                />
              </label>
              <label className="text-xs font-medium text-[var(--muted)]">
                Units
                <input
                  type="number"
                  step="any"
                  value={units}
                  onChange={(e) => setUnits(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"
                />
              </label>
              <label className="text-xs font-medium text-[var(--muted)]">
                NAV (₹, optional)
                <input
                  type="number"
                  step="any"
                  value={mfNav}
                  onChange={(e) => setMfNav(e.target.value)}
                  placeholder="Auto-fetched if blank"
                  className="mt-1 w-full rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"
                />
              </label>
              <label className="text-xs font-medium text-[var(--muted)]">
                Invested (₹)
                <input
                  type="number"
                  value={invested}
                  onChange={(e) => setInvested(e.target.value)}
                  placeholder={units && mfNav && Number(units) > 0 && Number(mfNav) > 0 ? String(Math.round(Number(units) * Number(mfNav))) : ''}
                  className="mt-1 w-full rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"
                />
              </label>
              <label className="text-xs font-medium text-[var(--muted)]">
                First invested
                <input
                  type="date"
                  value={mfFirstInvested}
                  max={localDateString()}
                  onChange={(e) => setMfFirstInvested(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"
                />
              </label>
              <label className="text-xs font-medium text-[var(--muted)]">
                Broker tag (optional)
                <input
                  type="text"
                  value={mfBroker}
                  onChange={(e) => setMfBroker(e.target.value)}
                  placeholder="e.g. Groww, INDmoney, Coin"
                  className="mt-1 w-full rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"
                />
              </label>
              {Number(units) > 0 && Number(mfNav) > 0 && (
                <p className="text-xs font-semibold text-[var(--text)] sm:col-span-3">
                  Live preview: {Number(units).toLocaleString('en-IN')} units × ₹{Number(mfNav).toLocaleString('en-IN')} = {inr(Number(units) * Number(mfNav))}
                </p>
              )}
              <div className="flex flex-col items-stretch justify-end sm:col-span-3">
                <button
                  onClick={submitAdd}
                  disabled={!units || (!invested && !(Number(units) > 0 && Number(mfNav) > 0))}
                  className="w-full rounded-lg px-4 py-2 text-sm font-semibold" style={{ background: 'var(--gradient-brand)', color: 'var(--on-primary)' }}
                >
                  Add holding
                </button>
                {(!units || (!invested && !(Number(units) > 0 && Number(mfNav) > 0))) && (
                  <p className="mt-2 text-xs" style={{ color: 'var(--muted)' }}>
                    Enter units, plus either the invested amount or a NAV, to turn Add holding on.
                  </p>
                )}
              </div>
              <p className="text-xs text-[var(--muted)] sm:col-span-3">
                XIRR shows after 7 days — a holding younger than that shows XIRR —. XIRR is the nominal (before inflation) figure; real, after inflation, follows in parentheses.
              </p>
            </div>
          )}
        </div>
      )}


      {/* Protection — last, same heading style, OPEN like Mutual
          funds: up to 4 policies, See-all pill on heading when more.
          Read-only here; taps redirect to Money Saver management. */}
      <section aria-label="Protection" id="protection">
      <div className="gt-sec-head gt-protection-head">
        <h3>Protection{policies.length > 0 ? ` · ${policies.length}` : ''}</h3>
        <span className="gt-sec-head-right">
          {protectionSummary.warning ? (
            <span className="gt-pill gt-pill-amber">{protectionSummary.warning}</span>
          ) : (
            <span className="gt-sub gt-sec-summary">{protectionSummary.text}</span>
          )}
          {policies.length > 4 && (
            <button
              type="button"
              className="gt-see-all-head"
              aria-expanded={accordionOpen.protectionSeeAll}
              onClick={() => {
                haptics.tap()
                toggleProtectionSeeAll()
              }}
            >
              {protectionSeeAllLabel(policies.length, accordionOpen.protectionSeeAll)}
              <span className={`gt-expand-chev${accordionOpen.protectionSeeAll ? ' open' : ''}`} aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m9 5 7 7-7 7" />
                </svg>
              </span>
            </button>
          )}
        </span>
      </div>
      <ProtectionSection
        mode="readonly"
        hideHeader
        policies={policies}
        totalValue={currentTotal}
        previewLimit={protectionVisibleCount(policies.length, accordionOpen.protectionSeeAll)}
        onManageInMoneySaver={onManageProtection}
      />
      </section>


        </>
      ) : (() => {
        const asset = sortedOtherAssets.find((a) => a.id === openAssetScreenId)
        if (!asset) return null
        // EPF: passbook holding may be excluded from the aggregate (hidden /
        // valuePending) or shadowed by an empty manual entry — hero figures
        // come from the primary passbook holding when one exists.
        const primaryEpfHolding = asset.id === 'epf' ? selectPrimaryEpfHolding(holdings) : undefined
        const epfDisplay = asset.id === 'epf'
          ? epfDetailDisplay(primaryEpfHolding, asset.balance, asset.invested)
          : null
        const displayBalance = epfDisplay?.balance ?? asset.balance
        const displayInvested = epfDisplay?.invested ?? asset.invested
        const gain = displayBalance - displayInvested
        const kpi2Label = asset.id === 'stock' || asset.id === 'gold' ? 'Gain' : 'Interest earned'
        const kpi2Sub = asset.id === 'stock' || asset.id === 'gold' ? 'Current value minus invested' : asset.id === 'ppf' || asset.id === 'epf' ? 'Credited to the account' : 'Credited by the bank'
        const hasMultipleOpts = asset.id !== 'stock'
        const allAssetItems = [...asset.items, ...asset.hiddenItems]
        const assetTxns = allAssetItems
          .flatMap((it) => (it.transactions ?? []).map((tx) => ({ ...tx, holdingName: it.name })))
          .sort((a, b) => b.date.localeCompare(a.date))

        const ppfInfo = asset.id === 'ppf' ? ppfAccountInfo(allAssetItems, asset.balance, resolvedRates.ppf.rate) : null
        const epfInfo = asset.id === 'epf' ? epfAccountInfo(holdings, displayBalance, resolvedRates.epf.rate) : null
        const matList =
          asset.id === 'fd' || asset.id === 'rd'
            ? asset.items
                .map((e) => ({ e, m: entryMaturity(asset.id, e) }))
                .filter((x): x is { e: Holding; m: NonNullable<ReturnType<typeof entryMaturity>> } => Boolean(x.m))
                .sort((a, b) => a.m.date.localeCompare(b.m.date))
            : []

        const renderEntryRow = (e: Holding, isHidden: boolean) => {
          const eg = e.currentValue - e.invested
          const txnsForXirr =
            e.transactions && e.transactions.length > 0
              ? e.transactions
              : e.invested > 0 && (e.purchaseDate || e.snapshotDate)
                ? [{ date: e.purchaseDate || e.snapshotDate, amount: e.invested }]
                : []
          const entryXirrReal = realXirr(txnsForXirr, e.currentValue, localDateString(), inflationPct)
          const entryXirr = nominalXirr(txnsForXirr, e.currentValue, localDateString())
          const xirrTxt = xirrTooNew(e)
            ? ' · XIRR — (shows after 7 days)'
            : entryXirr != null && entryXirr * 100 > -90
              ? ` · ${xirrLabel({ nominal: entryXirr, real: entryXirrReal, scope: 'this holding' })}`
              : ' · XIRR —'
          let sub = `${asset.name} · invested ${inr(e.invested)}${xirrTxt}`
          if (asset.id === 'ppf') {
            sub = `PPF · invested ${inr(e.invested)} · interest ${inr(Math.max(0, e.currentValue - e.invested))}${ppfInfo?.opened ? ` · matures ${fmtDate(ppfInfo.maturityIso)}` : ''}`
          } else if (asset.id === 'gold') {
            sub = `Gold · invested ${inr(e.invested)}${e.metalGrams ? ` · ${e.metalGrams} g` : ''}${e.metalPurity ? ` · ${e.metalPurity}` : ''}${xirrTxt}`
          } else if (asset.id === 'fd' || asset.id === 'rd') {
            const m = entryMaturity(asset.id, e)
            const bits: string[] = []
            if (e.amc) bits.push(e.amc)
            if (asset.id === 'fd' && e.accountNumber) bits.push(`Receipt ${e.accountNumber}`)
            if (asset.id === 'rd' && e.accountNumber) bits.push(`A/c ${maskTail(e.accountNumber)}`)
            if (asset.id === 'rd' && e.monthlyContribution) bits.push(`${inr(e.monthlyContribution)}/month`)
            if (e.interestRatePct != null) bits.push(`${e.interestRatePct}% p.a.`)
            if (e.tenureMonths) bits.push(fmtTenure(e.tenureMonths))
            if (e.purchaseDate) bits.push(`started ${fmtDate(e.purchaseDate)}`)
            if (asset.id === 'fd' && e.fdPayout) bits.push(e.fdPayout === 'payout' ? 'Payout' : 'Cumulative')
            if (asset.id === 'rd' && e.tenureMonths) bits.push(`${rdPaidCount(e)} of ${e.tenureMonths} instalments paid`)
            if (m) bits.push(`matures ${fmtDate(m.date)} · est. ${inr(m.amount)} · ${maturityBasis(asset.id, e)}`)
            sub = bits.length > 0 ? `${bits.join(' · ')}${xirrTxt}` : `${asset.name} · invested ${inr(e.invested)}${xirrTxt}`
          } else if (asset.id === 'stock') {
            const bits = [`Stocks · invested ${inr(e.invested)}`]
            if (e.ticker) bits.push(e.ticker)
            if (e.units != null && e.units > 0) bits.push(`${e.units.toLocaleString('en-IN')} shares`)
            sub = `${bits.join(' · ')}${xirrTxt}`
          }
          return (
            <div key={e.id} className={`gt-fund-item${isHidden ? ' gt-hidden-item' : ''}`}>
              <div className="gt-fund-row-wrap">
                <div className="gt-row" style={{ flex: 1, minWidth: 0 }}>
                  <span className={`ic gt-ic-${asset.tone}`} aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                      <path d={asset.iconPath} />
                    </svg>
                  </span>
                  <span className="main">
                    <b title={e.name}>{e.name}</b>
                    <span>{sub}</span>
                  </span>
                  <span className="amt">
                    <b>{inr(e.currentValue)}</b>
                    <span className={eg >= 0 ? 'gt-gain-pos' : 'gt-gain-neg'}>
                      Gain {eg >= 0 ? '+' : '−'}{inr(Math.abs(eg))}
                    </span>
                  </span>
                </div>
                <div className="gt-kebab-wrap">
                  <button
                    type="button"
                    className="gt-kebab-btn"
                    aria-label={`More actions for ${e.name}`}
                    aria-haspopup="menu"
                    aria-expanded={openMenuEntryId === e.id}
                    onClick={(ev) => {
                      haptics.tap()
                      const rect = ev.currentTarget.getBoundingClientRect()
                      const scroller = document.getElementById('gt-app-body')
                      const bottomLimit = scroller ? scroller.getBoundingClientRect().bottom - 8 : window.innerHeight - 80
                      // Menu is 3 rows x 44px + padding; flip up if it would
                      // run under the bottom nav.
                      setEntryMenuUp(menuShouldFlipUp(rect.bottom, bottomLimit, 150))
                      setOpenMenuEntryId((cur) => (cur === e.id ? null : e.id))
                    }}
                  >
                    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <circle cx="12" cy="5" r="1.9" />
                      <circle cx="12" cy="12" r="1.9" />
                      <circle cx="12" cy="19" r="1.9" />
                    </svg>
                  </button>
                  {openMenuEntryId === e.id && (
                    <div className={`gt-goal-menu${entryMenuUp ? ' up' : ''}`} role="menu" aria-label={`${e.name} actions`}>
<button type="button" role="menuitem" onClick={() => { haptics.tap(); setOpenMenuEntryId(null); const src = holdings.find((x) => x.id === e.id); if (src) openEditFor(src) }}>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" /></svg>
                        Edit
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          haptics.tap()
                          setOpenMenuEntryId(null)
                          onUpdateHoldings(
                            holdings.map((x) => (x.id === e.id ? { ...x, hidden: !e.hidden } : x)),
                          )
                        }}
                      >
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d={e.hidden
                            ? 'M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Zm10 2.8a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6Z'
                            : 'M3 3l18 18M10.6 6.1A9.8 9.8 0 0 1 12 6c6.5 0 10 6 10 6a17.6 17.6 0 0 1-3.2 3.7M6.6 7.3A16.9 16.9 0 0 0 2 12s3.5 6 10 6c1.5 0 2.9-.3 4.1-.9M9.9 9.9a2.8 2.8 0 0 0 4.2 4.2'} />
                        </svg>
                        {e.hidden ? 'Unhide' : 'Hide'}
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="danger"
                        onClick={() => {
                          haptics.tap()
                          setOpenMenuEntryId(null)
                          setConfirmRemoveId(e.id)
                        }}
                      >
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m3 0-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6m5 5v6m4-6v6" />
                        </svg>
                        Remove
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )
        }

        return (
          <div className={asset.id === 'epf' ? 'gt-epf-detail' : undefined}>
            <button
              type="button"
              className="gt-ppf-back"
              onClick={() => {
                haptics.tap()
                setOpenAssetScreenId(null)
              }}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M15 5l-7 7 7 7" />
              </svg>
              Back to Holdings
            </button>
            <div className="gt-detail-head">
              <span className={`ic gt-ic-${asset.tone}`} aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d={asset.iconPath} />
                </svg>
              </span>
              <span className="main">
                <span className="gt-hero-label" style={{ display: 'block' }}>{asset.full}</span>
                <span className="gt-detail-title" style={{ display: 'block' }}>{asset.name}</span>
              </span>
            </div>
            <div className="gt-hero-label" style={{ marginTop: 14, marginBottom: 2 }}>Current value</div>
            <div className="gt-hero-num" style={{ marginTop: 0 }}>{inr(displayBalance)}</div>
            <p className="gt-sub" style={{ marginTop: 8 }}>
              {asset.items.length > 0 || assetTxns.length > 0 || (primaryEpfHolding?.epfPassbook?.transactions.length ?? 0) > 0
                ? `Current value ${inr(displayBalance)} · Total invested ${inr(displayInvested)} · ${kpi2Label} ${gain >= 0 ? '+' : '−'}${inr(Math.abs(gain))}${primaryEpfHolding?.epfPassbook ? ` · Passbook updated ${fmtDate(primaryEpfHolding.epfPassbook.lastUpdated)}` : ''}`
                : 'No transactions yet — add an entry or transaction below.'}
            </p>
            <div className="gt-epf-kpis">
            <div className="gt-kpi-pair">
              <div className="gt-kpi">
                <span>Total invested</span>
                <b>{inr(displayInvested)}</b>
                <small>{asset.id === 'ppf' ? 'Deposits you made' : 'Money you put in'}</small>
              </div>
              <div className="gt-kpi">
                <span>{asset.id === 'epf' && primaryEpfHolding?.epfPassbook ? 'Interest credited' : kpi2Label}</span>
                <b>{gain >= 0 ? '+' : '−'}{inr(Math.abs(gain))}</b>
                <small>{asset.id === 'epf' && primaryEpfHolding?.epfPassbook?.interestByFy && Object.keys(primaryEpfHolding.epfPassbook.interestByFy).length
                  ? Object.entries(primaryEpfHolding.epfPassbook.interestByFy).map(([fy, v]) => `FY ${fy} ${inr(v)}`).join(' · ')
                  : kpi2Sub}</small>
              </div>
            </div>
            {asset.id === 'epf' && primaryEpfHolding?.epfPassbook && (
              <>
                <div className="gt-kpi-pair">
                  <div className="gt-kpi">
                    <span>Employee share</span>
                    <b>{inr(primaryEpfHolding.epfPassbook.employeeShare)}</b>
                    <small>Your 12% contributions + interest</small>
                  </div>
                  <div className="gt-kpi">
                    <span>Employer share</span>
                    <b>{inr(primaryEpfHolding.epfPassbook.employerShare)}</b>
                    <small>Employer EPF part + interest</small>
                  </div>
                </div>
                <div className="gt-kpi-pair">
                  <div className="gt-kpi" style={{ gridColumn: '1 / -1' }}>
                    <span>Pension (EPS)</span>
                    <b>{inr(primaryEpfHolding.epfPassbook.pension)}</b>
                    <small>Separate — pays pension later, not in balance</small>
                  </div>
                </div>
              </>
            )}
            </div>
            {ppfInfo && (() => {
              const primaryPpf = allAssetItems[0]
              const updatePpfPrimary = (patch: Partial<Holding>) => {
                if (primaryPpf) {
                  onUpdateHoldings(holdings.map((x) => (x.id === primaryPpf.id ? { ...x, ...patch } : x)))
                } else {
                  onAddHolding({
                    id: uid('asset'),
                    name: 'PPF Account',
                    assetType: 'ppf',
                    invested: 0,
                    currentValue: 0,
                    source: 'manual',
                    snapshotDate: localDateString(),
                    transactions: [],
                    ...patch,
                  })
                }
              }
              return (
                <>
                  <div className="gt-sec-head">
                    <h3>Account details</h3>
                    <span className="gt-sub">Single PPF account</span>
                  </div>
                  {rateStale(resolvedRates.ppf) && (
                    <button type="button" className="gt-banner amber" onClick={() => onOpenRates?.()}>
                      <b>Rate may be revised — check and update</b>
                      <p>
                        The PPF rate was last checked {fmtDate(resolvedRates.ppf.lastChecked)} and its next review (~{fmtDate(resolvedRates.ppf.nextReview)}) has passed. Click to update it in Interest rates.
                      </p>
                    </button>
                  )}
                  <div className="gt-acct-panel">
                    <div className="gt-row">
                      <span className="main">
                        <b>Account number</b>
                        <span>Optional · shown masked</span>
                      </span>
                      <span className="amt"><b>{ppfInfo.accountNo ? maskTail(ppfInfo.accountNo) : 'Not added'}</b></span>
                    </div>
                    <div className="gt-row">
                      <span className="main">
                        <b>Account opened</b>
                        <span>{ppfInfo.opened && ppfInfo.fyEndYear ? `Financial year ends 31 Mar ${ppfInfo.fyEndYear}` : 'Add the opened date to see maturity'}</span>
                      </span>
                      <span className="amt"><b>{ppfInfo.opened ? fmtDate(ppfInfo.opened) : 'Not added'}</b></span>
                    </div>
                    <div className="gt-row">
                      <span className="main">
                        <b>Maturity date</b>
                        <span>
                          {ppfInfo.extensions > 0
                            ? `Includes a ${ppfInfo.extensions * 5}-year extension`
                            : '15 years from the end of the FY you opened in'}
                        </span>
                      </span>
                      <span className="amt"><b>{ppfInfo.opened ? fmtDate(ppfInfo.maturityIso) : '—'}</b></span>
                    </div>
                    {ppfInfo.opened && ppfInfo.fyEndYear && (
                      <p className="gt-proj-note">
                        Rule: PPF matures 15 years from the end of the financial year in which it was opened (31 Mar {ppfInfo.fyEndYear} + 15 years
                        {ppfInfo.extensions > 0 ? ` + ${ppfInfo.extensions * 5} extension years` : ''}).
                      </p>
                    )}
                    <div className="gt-row">
                      <span className="main">
                        <b>Interest rate</b>
                        <span>As of {resolvedRates.ppf.asOf} · last checked {fmtDate(resolvedRates.ppf.lastChecked)} · edit in Interest rates</span>
                      </span>
                      <span className="amt"><b>{ppfInfo.rate}% p.a.</b></span>
                    </div>
                    <div className="gt-row">
                      <span className="main">
                        <b>Projected maturity value</b>
                        <span>At {ppfInfo.rate}% p.a. compounded annually till maturity</span>
                      </span>
                      <span className="amt"><b>{ppfInfo.projected != null ? inr(ppfInfo.projected) : '—'}</b></span>
                    </div>
                    <p className="gt-proj-note">
                      {ppfInfo.plannedYearly > 0
                        ? `Projection includes planned deposits of ${inr(ppfInfo.plannedYearly)}/year${
                            ppfInfo.extensions > 0
                              ? ppfInfo.extendDeposits
                                ? ' through the extension.'
                                : ' until the original maturity, not during the extension.'
                              : ' until maturity.'
                          }`
                        : "Projected — today's balance only, future deposits not included."}
                    </p>
                    {!ppfInfo.opened && (
                      <p className="gt-proj-note">
                        Extension options appear once you add the account opened date — a PPF
                        extension only applies after the 15-year maturity.
                      </p>
                    )}
                    {ppfInfo.opened && (<>
                    <div className="gt-row">
                      <span className="main">
                        <b>Extension</b>
                        <span>
                          {ppfInfo.extensions > 0
                            ? `+${ppfInfo.extensions * 5} years (${ppfInfo.extensions} block${ppfInfo.extensions === 1 ? '' : 's'})${ppfInfo.opened ? ` · matures ${fmtDate(ppfInfo.maturityIso)}` : ''} · ${ppfInfo.extendDeposits ? 'with fresh deposits' : 'without fresh deposits'}`
                            : 'None yet — extend in 5-year blocks after maturity'}
                        </span>
                      </span>
                    </div>
                    <div className="gt-btn-row">
                      <button
                        type="button"
                        className="gt-btn ghost"
                        onClick={() => {
                          haptics.tap()
                          updatePpfPrimary({ ppfExtensions: ppfInfo.extensions + 1 })
                        }}
                      >
                        Extend by 5 years
                      </button>
                      {ppfInfo.extensions > 0 && (
                        <button
                          type="button"
                          className="gt-btn ghost"
                          onClick={() => {
                            haptics.tap()
                            updatePpfPrimary({ ppfExtensions: Math.max(0, ppfInfo.extensions - 1) })
                          }}
                        >
                          Remove extension
                        </button>
                      )}
                    </div>
                    {ppfInfo.extensions > 0 && (
                    <div className="gt-row">
                      <span className="main">
                        <b>Fresh deposits during extension</b>
                        <span>{ppfInfo.extendDeposits ? 'You keep depositing in the extension years' : 'No fresh deposits — balance keeps earning interest'}</span>
                      </span>
                      <button
                        type="button"
                        className={`gt-toggle${ppfInfo.extendDeposits ? ' on' : ''}`}
                        aria-label="Fresh deposits during extension"
                        aria-pressed={ppfInfo.extendDeposits}
                        onClick={() => {
                          haptics.tap()
                          updatePpfPrimary({ ppfExtendDeposits: !ppfInfo.extendDeposits })
                        }}
                      />
                    </div>
                    )}
                    </>)}
                    <label className="gt-field-label" htmlFor="gtPpfPlanned">Planned yearly deposit (₹, optional)</label>
                    <div className="gt-inline-field">
                      <input
                        id="gtPpfPlanned"
                        inputMode="numeric"
                        placeholder="e.g. 60,000"
                        value={ppfPlannedInput}
                        onChange={(e) => setPpfPlannedInput(e.target.value)}
                      />
                      <button
                        type="button"
                        className="gt-btn"
                        onClick={() => {
                          const raw = ppfPlannedInput.trim()
                          const amt = Math.min(150000, Math.max(0, parseInt(raw.replace(/[^0-9]/g, ''), 10) || 0))
                          haptics.success()
                          updatePpfPrimary({ ppfPlannedYearly: raw === '' ? 0 : amt })
                          setPpfPlannedInput(amt > 0 ? amt.toLocaleString('en-IN') : '')
                        }}
                      >
                        Save
                      </button>
                    </div>
                    <p className="gt-proj-note">
                      {ppfInfo.plannedYearly > 0
                        ? "Planned deposits are included in the projection above. Clear the field to go back to today's balance only."
                        : "Leave empty and the projection stays today's-balance-only. PPF deposits are capped at ₹1,50,000 per financial year."}
                    </p>
                    <button
                      type="button"
                      className="gt-btn ghost"
                      onClick={() => {
                        haptics.tap()
                        setAcctEditNo(ppfInfo.accountNo)
                        setAcctEditDate(ppfInfo.opened)
                        setAcctEditRate(String(ppfInfo.rate))
                        setEditingAssetAccount('ppf')
                      }}
                    >
                      {ppfInfo.accountNo || ppfInfo.opened ? 'Edit account details' : 'Add account details'}
                    </button>
                    {onOpenRates && (
                      <button type="button" className="gt-btn ghost" onClick={() => { haptics.tap(); onOpenRates() }}>
                        Edit interest rates
                      </button>
                    )}
                  </div>
                </>
              )
            })()}
            {epfInfo && (() => {
              const primaryEpf = primaryEpfHolding
              const updateEpfPrimary = (patch: Partial<Holding>) => {
                if (primaryEpf) {
                  onUpdateHoldings(holdings.map((x) => (x.id === primaryEpf.id ? { ...x, ...patch } : x)))
                } else {
                  onAddHolding({
                    id: uid('asset'),
                    name: 'EPF Account',
                    assetType: 'epf',
                    invested: 0,
                    currentValue: 0,
                    source: 'manual',
                    snapshotDate: localDateString(),
                    transactions: [],
                    ...patch,
                  })
                }
              }
              return (
                <>
                  <div className="gt-sec-head">
                    <h3>Account details</h3>
                    {(primaryEpf?.epfPassbook?.accounts?.length ?? 0) > 1 ? <span className="gt-sub">{primaryEpf!.epfPassbook!.accounts!.length} Member ID accounts</span> : <span className="gt-sub">Single EPF account</span>}
                  </div>
                  {rateStale(resolvedRates.epf) && (
                    <button type="button" className="gt-banner amber" onClick={() => onOpenRates?.()}>
                      <b>Rate may be revised — check and update</b>
                      <p>
                        The EPF rate was last checked {fmtDate(resolvedRates.epf.lastChecked)} and its next review (~{fmtDate(resolvedRates.epf.nextReview)}) has passed. Click to update it in Interest rates.
                      </p>
                    </button>
                  )}
                  <div className="gt-acct-panel gt-epf-acct">
                    {(() => {
                      const fullUan = (primaryEpf?.accountNumber && !primaryEpf.accountNumber.includes('•') ? primaryEpf.accountNumber : primaryEpf?.epfPassbook?.uan) ?? ''
                      const maskedUan = primaryEpf?.epfPassbook?.uanMasked ?? (fullUan ? maskTail(fullUan) : epfInfo.uan)
                      const showUan = !!epfShowIds.uan
                      const eye = (key: string, label: string) => (
                        <button type="button" className="gt-epf-eye" aria-label={`${epfShowIds[key] ? 'Hide' : 'Show'} ${label}`} aria-pressed={!!epfShowIds[key]}
                          onClick={() => { haptics.tap(); setEpfShowIds((v) => ({ ...v, [key]: !v[key] })) }}>
                          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                            <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" />
                            {epfShowIds[key] && <path d="m4 4 16 16" />}
                          </svg>
                        </button>
                      )
                      const memberAccounts = primaryEpf?.epfPassbook
                        ? (primaryEpf.epfPassbook.accounts?.length ? primaryEpf.epfPassbook.accounts : [{ memberIdMasked: primaryEpf.epfPassbook.memberIdMasked, memberId: primaryEpf.epfPassbook.memberId, employer: primaryEpf.epfPassbook.employer }])
                        : []
                      return (<>
                    <div className="gt-row">
                      <span className="main">
                        <b>UAN</b>
                        <span>{maskedUan && !fullUan ? 'Full UAN shows after next passbook update' : 'Optional · shown masked'}</span>
                      </span>
                      <span className="amt gt-epf-id-amt"><b>{maskedUan ? (showUan && fullUan ? fullUan : maskedUan) : 'Not added'}</b>{maskedUan ? eye('uan', 'UAN') : null}</span>
                    </div>
                    {memberAccounts.map((a, i) => {
                      const key = `member-${i}`
                      const masked = a.memberIdMasked ?? (a.memberId ? maskTail(a.memberId) : '')
                      if (!masked) return null
                      return (
                        <div className="gt-row" key={key}>
                          <span className="main">
                            <b>Member ID{memberAccounts.length > 1 ? ` ${i + 1}` : ''}</b>
                            <span>{a.memberId ? (a.employer ?? 'Shown masked') : 'Full Member ID shows after next passbook update'}</span>
                          </span>
                          <span className="amt gt-epf-id-amt"><b>{epfShowIds[key] && a.memberId ? a.memberId : masked}</b>{eye(key, 'Member ID')}</span>
                        </div>
                      )
                    })}
                      </>)
                    })()}
                    <div className="gt-row">
                      <span className="main">
                        <b>Interest rate</b>
                        <span>{resolvedRates.epf.asOf} · last checked {fmtDate(resolvedRates.epf.lastChecked)} · edit in Interest rates</span>
                      </span>
                      <span className="amt"><b>{epfInfo.rate}% p.a.</b></span>
                    </div>
                    {displayBalance > 0 && epfInfo.projected != null ? (
                      <div className="gt-row">
                        <span className="main">
                          <b>Projected value at age 58</b>
                          <span>At {epfInfo.rate}% p.a. on today&apos;s balance · future contributions not included</span>
                        </span>
                        <span className="amt"><b>{inr(epfInfo.projected)}</b></span>
                      </div>
                    ) : (
                      <div className="gt-row">
                        <span className="main">
                          <b>Projected value at age 58</b>
                          <span>Add your EPF balance to see a projection — nothing to project from ₹0</span>
                        </span>
                        <span className="amt"><b>—</b></span>
                      </div>
                    )}
                    <div className="gt-epf-pension">
                      <div className="gt-row gt-epf-pension-head">
                        <span className="main">
                          <b>Pension (EPS) estimate</b>
                          <span>
                            {epfInfo.pensionMonthly != null
                              ? `${epfInfo.serviceYears} years of service · (₹25,000 × ${epfInfo.serviceYears}) / 70`
                              : 'Add years of service to estimate it'}
                          </span>
                        </span>
                        <span className="amt"><b>{epfInfo.pensionMonthly != null ? `${inr(epfInfo.pensionMonthly)}/month` : '—'}</b></span>
                        <button
                          type="button"
                          className="gt-epf-edit-years"
                          aria-expanded={epfPensionOpen ?? false}
                          onClick={() => { haptics.tap(); setEpfPensionOpen(!(epfPensionOpen ?? false)) }}
                        >
                          {(epfPensionOpen ?? false) ? 'Hide' : 'Edit years'}
                        </button>
                      </div>
                      {(epfPensionOpen ?? false) && (
                        <div className="gt-epf-service">
                          <label className="gt-field-label" htmlFor="gtEpfServiceYears">Years of service</label>
                          <div className="gt-inline-field">
                            <input
                              id="gtEpfServiceYears"
                              inputMode="decimal"
                              placeholder="e.g. 10"
                              value={epfServiceInput}
                              onChange={(e) => setEpfServiceInput(e.target.value)}
                            />
                            <button
                              type="button"
                              className="gt-btn"
                              onClick={() => {
                                const raw = epfServiceInput.trim()
                                const yrs = Math.min(50, Math.max(0, parseFloat(raw) || 0))
                                haptics.success()
                                updateEpfPrimary({ epfServiceYears: raw === '' ? 0 : yrs })
                                setEpfServiceInput(yrs > 0 ? String(yrs) : '')
                                if (yrs > 0) setEpfPensionOpen(false)
                              }}
                            >
                              Save
                            </button>
                          </div>
                          <p className="gt-proj-note">
                            Estimate only: monthly pension ≈ (₹25,000 wage ceiling from Sep 2026 × years of service) / 70, from age 58.
                            Monthly pension needs a minimum 10 years of service{epfInfo.serviceYears > 0 && epfInfo.serviceYears < 10 ? ` — at ${epfInfo.serviceYears} years you are below that yet` : ''}.
                            This does not affect your EPF balance or projection — pension (EPS) is separate.
                          </p>
                        </div>
                      )}
                    </div>
                    <div className="gt-epf-actions">
                    <button
                      type="button"
                      className="gt-btn ghost"
                      onClick={() => {
                        haptics.tap()
                        setAcctEditNo(epfInfo.uan)
                        setAcctEditDate('')
                        setAcctEditRate(String(epfInfo.rate))
                        setEditingAssetAccount('epf')
                      }}
                    >
                      {epfInfo.uan ? 'Edit account details' : 'Add account details'}
                    </button>
                    {onOpenRates && (
                      <button type="button" className="gt-btn ghost gt-epf-rates-btn" onClick={() => { haptics.tap(); onOpenRates() }}>
                        Edit interest rates
                      </button>
                    )}
                    </div>
                    <button type="button" className="gt-row gt-epf-passbook-row" onClick={() => { haptics.tap(); setEpfImportOpen(true) }}>
                      <span className="ic gt-ic-violet" aria-hidden>
                        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="7" width="18" height="13" rx="3" /><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 13h18" /></svg>
                      </span>
                      <span className="main">
                        <b>EPF passbook</b>
                        <span>{primaryEpf?.epfPassbook ? `Updated ${fmtDate(primaryEpf.epfPassbook.lastUpdated)} · tap to update and refresh` : 'Import passbook PDF to set balance + transactions'}</span>
                      </span>
                      <span className="amt"><b>{primaryEpf?.epfPassbook ? inr(primaryEpf.epfPassbook.closingBalance) : 'Not set'}</b><span>{primaryEpf?.epfPassbook ? 'Current value' : 'EPFO / UMANG PDF'}</span></span>
                    </button>
                    <button
                      type="button"
                      className="gt-btn gt-epf-reupload"
                      onClick={() => { haptics.tap(); setEpfImportOpen(true) }}
                    >
                      {primaryEpf?.epfPassbook ? 'Update passbook PDF' : 'Import passbook PDF'}
                    </button>
                    {primaryEpf?.epfPassbook && (
                      <p className="gt-proj-note">
                        Passbook last updated {fmtDate(primaryEpf.epfPassbook.lastUpdated)}
                        {primaryEpf.epfPassbook.fy ? ` · FY ${primaryEpf.epfPassbook.fy}` : ''}{(primaryEpf.epfPassbook.accounts?.length ?? 0) > 1 ? ` · ${primaryEpf.epfPassbook.accounts!.length} Member ID accounts added` : ''} · pension (EPS) {inr(primaryEpf.epfPassbook.pension)} separate
                      </p>
                    )}
                  </div>
                </>
              )
            })()}
            {matList.length > 0 && (() => {
              const totalMat = matList.reduce((s, x) => s + x.m.amount, 0)
              const totalInterest = matList.reduce((s, x) => s + x.m.interest, 0)
              const anyPayout = matList.some((x) => x.m.payout === 'payout')
              const afterTdsOf = (m: NonNullable<ReturnType<typeof entryMaturity>>) =>
                m.principal + m.interest * (1 - fdTdsRate / 100)
              const totalAfterTds = matList.reduce((s, x) => s + afterTdsOf(x.m), 0)
              return (
                <>
                  <div className="gt-sec-head">
                    <h3>Maturity</h3>
                    <span className="gt-sub">Estimate · before TDS</span>
                  </div>
                  <div className="gt-acct-panel">
                    <div className="gt-row">
                      <span className="main">
                        <b>Next maturity</b>
                        <span>{matList[0].e.name}</span>
                      </span>
                      <span className="amt"><b>{fmtDate(matList[0].m.date)}</b></span>
                    </div>
                    {matList.map(({ e, m }) => (
                      <div key={e.id} className="gt-row">
                        <span className="main">
                          <b>{e.name}</b>
                          <span>
                            Matures {fmtDate(m.date)} · {maturityBasis(asset.id, e)}
                            {asset.id === 'rd' && e.tenureMonths ? ` · ${rdPaidCount(e)} of ${e.tenureMonths} instalments paid` : ''}
                          </span>
                        </span>
                        <span className="amt">
                          <b>{inr(m.amount)}</b>
                          {asset.id === 'fd' && fdShowTds && <span>after TDS {inr(afterTdsOf(m))}</span>}
                        </span>
                      </div>
                    ))}
                    <div className="gt-row">
                      <span className="main">
                        <b>{matList.length > 1 ? 'Total maturity amount (est., before TDS)' : 'Maturity amount (est., before TDS)'}</b>
                        <span>
                          {matList.length > 1
                            ? `${matList.length} deposits combined · each at its own rate, compounded quarterly, before TDS`
                            : maturityBasis(asset.id, matList[0].e)}
                        </span>
                      </span>
                      <span className="amt">
                        <b>{inr(totalMat)}</b>
                        {asset.id === 'fd' && fdShowTds && <span>after TDS {inr(totalAfterTds)}</span>}
                      </span>
                    </div>
                    <div className="gt-row">
                      <span className="main">
                        <b>Interest (est., before TDS)</b>
                        <span>{anyPayout ? 'Payout FD interest is paid out during the tenure, not at maturity' : 'Interest at maturity (before TDS)'}</span>
                      </span>
                      <span className="amt"><b>{inr(totalInterest)}</b></span>
                    </div>
                    {asset.id === 'fd' && (
                      <>
                        <div className="gt-row">
                          <span className="main">
                            <b>Show after TDS</b>
                            <span>TDS is deducted on interest only, not principal</span>
                          </span>
                          <button
                            type="button"
                            className={`gt-toggle${fdShowTds ? ' on' : ''}`}
                            aria-label="Show after TDS"
                            aria-pressed={fdShowTds}
                            onClick={() => { haptics.tap(); setFdShowTds(!fdShowTds) }}
                          />
                        </div>
                        {fdShowTds && (
                          <>
                            <div className="gt-seg" role="group" aria-label="TDS rate">
                              <button
                                type="button"
                                className={fdTdsRate === 10 ? 'on' : ''}
                                aria-pressed={fdTdsRate === 10}
                                onClick={() => { haptics.tap(); setFdTdsRate(10) }}
                              >
                                10% (PAN)
                              </button>
                              <button
                                type="button"
                                className={fdTdsRate === 20 ? 'on' : ''}
                                aria-pressed={fdTdsRate === 20}
                                onClick={() => { haptics.tap(); setFdTdsRate(20) }}
                              >
                                20% (no PAN)
                              </button>
                            </div>
                            <div className="gt-row">
                              <span className="main">
                                <b>{anyPayout ? 'Total received after TDS (est.)' : 'Maturity amount after TDS (est.)'}</b>
                                <span>Principal + interest after {fdTdsRate}% TDS on interest ({fdTdsRate === 10 ? 'PAN' : 'no PAN'})</span>
                              </span>
                              <span className="amt"><b>{inr(totalAfterTds)}</b></span>
                            </div>
                            <p className="gt-proj-note">
                              Before TDS {inr(anyPayout ? totalMat + totalInterest : totalMat)} · after TDS {inr(totalAfterTds)}. Actual TDS depends on total interest across banks and your PAN status.
                            </p>
                          </>
                        )}
                      </>
                    )}
                    {asset.id === 'rd' && (
                      <p className="gt-proj-note">Maturity estimate assumes the remaining instalments are paid on time.</p>
                    )}
                  </div>
                </>
              )
            })()}
            {asset.id === 'rd' && asset.items.filter((e) => (e.purchaseDate || e.snapshotDate) && (e.tenureMonths ?? 0) > 0).length > 0 && (
              <>
                <div className="gt-sec-head">
                  <h3>Instalment schedule</h3>
                  <span className="gt-sub">Paid / Pending</span>
                </div>
                {asset.items
                  .filter((e) => (e.purchaseDate || e.snapshotDate) && (e.tenureMonths ?? 0) > 0)
                  .map((e) => {
                    const tenure = e.tenureMonths ?? 0
                    const paid = rdPaidCount(e)
                    const start = e.purchaseDate || e.snapshotDate
                    const instAmt = e.monthlyContribution ?? e.invested
                    return (
                      <div key={`sched-${e.id}`} style={{ marginTop: 8 }}>
                        {asset.items.length > 1 && <div className="gt-sub-head">{e.name}</div>}
                        <p className="gt-sub" style={{ margin: '6px 0 0' }}>
                          <b style={{ color: 'var(--text)' }}>{paid} of {tenure} instalments paid</b> · {inr(instAmt)}/month · maturity estimate assumes the remaining instalments are paid on time.
                        </p>
                        <div className="gt-acct-panel gt-sched-panel">
                          {Array.from({ length: tenure }, (_, idx) => {
                            const done = idx < paid
                            return (
                              <div key={idx} className="gt-row">
                                <span className="main">
                                  <b>Instalment {idx + 1}</b>
                                  <span>{fmtDate(addMonthsIso(start, idx))}</span>
                                </span>
                                <span className="amt">
                                  <b>{inr(instAmt)}</b>
                                  <span className={`gt-pill ${done ? 'gt-pill-green' : 'gt-pill-grey'}`}>
                                    {done ? 'Paid' : 'Pending'}
                                  </span>
                                </span>
                              </div>
                            )
                          })}
                        </div>
                      </div>
                    )
                  })}
              </>
            )}
            {asset.id !== 'epf' && (
            <button
              type="button"
              className="gt-btn"
              onClick={() => {
                haptics.tap()
                setAssetTxnAmt('')
                setAssetTxnNote('')
                setAssetTxnDate(localDateString())
                setAssetTxnType('amount')
                setAssetBank('')
                // No invented FD/RD terms (fault 60): empty fields,
                // placeholder examples only, validated on save.
                setAssetTenure('')
                setAssetTenureUnit(asset.id === 'fd' ? 'years' : 'months')
                setAssetFormRate('')
                setAssetTermsError('')
                setAssetPayout('cumulative')
                setAssetReceipt('')
                setAssetNickname('')
                setAssetAcctNo('')
                setAssetGrams('')
                setAssetPurity('')
                setAssetTicker('')
                setAssetShares('')
                setAssetBuyPrice('')
                setAssetUan('')
                setAssetEntrySel(asset.items[0]?.id ?? '')
                setAssetStep(hasMultipleOpts ? 'choose' : 'form')
                setOpenAssetSheetId(asset.id)
              }}
            >
              + Add transaction
            </button>
            )}
            <div className="gt-asset-actions">
              <button
                type="button"
                className="gt-btn ghost"
                disabled={displayBalance <= 0}
                onClick={() => {
                  haptics.tap()
                  setWithdrawAmt('')
                  setWithdrawDate(localDateString())
                  setWithdrawNote('')
                  setWithdrawAssetId(asset.id)
                }}
              >
                Withdraw
              </button>
              {(asset.items.length > 0 || asset.hiddenItems.length > 0) && (
                <button
                  type="button"
                  className="gt-btn ghost"
                  style={{ color: 'var(--red)' }}
                  disabled={displayBalance <= 0 && displayInvested <= 0}
                  onClick={() => {
                    haptics.tap()
                    setConfirmRemoveAssetId(asset.id)
                  }}
                >
                  Remove {asset.name}
                </button>
              )}
            </div>
            {displayBalance <= 0 && (
              <p className="gt-sub" style={{ marginTop: 8 }}>
                {asset.id === 'epf'
                  ? 'Withdraw is off because the balance is ₹0 — import your passbook PDF first.'
                  : 'Withdraw is off because the balance is ₹0 — add a transaction first.'}
                {asset.items.length === 0 && asset.hiddenItems.length === 0
                  ? ` There is no ${asset.name} entry to remove yet.`
                  : displayInvested <= 0
                    ? ' Remove is off while the entry is ₹0 — remove the single entry from its ⋮ menu if you added it by mistake.'
                    : ''}
              </p>
            )}

            <div className="gt-sec-head">
              <h3>Entries</h3>
              <span className="gt-sub">{asset.items.length} shown</span>
            </div>
            {asset.items.length === 0 && asset.hiddenItems.length === 0 ? (
              <div className="gt-empty">
                <b>No entries yet</b>
                {asset.id === 'epf'
                  ? 'Import your passbook PDF to create the first entry.'
                  : 'Add a transaction to create the first entry.'}
              </div>
            ) : (
              <div className={`gt-rows${asset.id === 'epf' ? ' gt-epf-entries' : ''}`}>
                {asset.items.map((e) => renderEntryRow(e, false))}
                {asset.hiddenItems.length > 0 && (
                  <>
                    <button
                      type="button"
                      className="gt-show-hidden-row"
                      aria-expanded={showHiddenAssetEntries}
                      onClick={() => {
                        haptics.tap()
                        setShowHiddenAssetEntries((v) => !v)
                      }}
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d={showHiddenAssetEntries
                          ? 'M3 3l18 18M10.6 6.1A9.8 9.8 0 0 1 12 6c6.5 0 10 6 10 6a17.6 17.6 0 0 1-3.2 3.7M6.6 7.3A16.9 16.9 0 0 0 2 12s3.5 6 10 6c1.5 0 2.9-.3 4.1-.9M9.9 9.9a2.8 2.8 0 0 0 4.2 4.2'
                          : 'M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Zm10 2.8a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6Z'} />
                      </svg>
                      <span className="main">
                        {showHiddenAssetEntries ? 'Hide hidden' : 'Show hidden'}
                        <span>
                          {asset.hiddenItems.length} hidden {asset.hiddenItems.length === 1 ? 'entry' : 'entries'} · not in totals
                        </span>
                      </span>
                      <span className={`gt-expand-chev${showHiddenAssetEntries ? ' open' : ''}`} aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                          <path d="m9 5 7 7-7 7" />
                        </svg>
                      </span>
                    </button>
                    {showHiddenAssetEntries && asset.hiddenItems.map((e) => renderEntryRow(e, true))}
                  </>
                )}
              </div>
            )}

            <div className="gt-sec-head">
              <h3>Recent transactions</h3>
              {asset.id === 'epf' && (primaryEpfHolding?.epfPassbook?.transactions.length ?? 0) > 0 && (
                <span className="gt-sub">{primaryEpfHolding!.epfPassbook!.transactions.length} passbook rows</span>
              )}
            </div>
            {asset.id === 'epf' && (primaryEpfHolding?.epfPassbook?.transactions.length ?? 0) > 0 ? (
              <div className="gt-rows gt-epf-txns">
                {[...primaryEpfHolding!.epfPassbook!.transactions].reverse().slice(0, showAllEpfTxns ? undefined : 4).map((tx, idx) => {
                  const total = tx.employeeShare + tx.employerShare
                  const isInterest = /interest/i.test(tx.particulars ?? '')
                  return (
                    <div key={`${tx.wageMonth}-${tx.date ?? ''}-${idx}`} className="gt-row">
                      <span className={`ic ${isInterest ? 'gt-ic-green' : 'gt-ic-violet'}`} aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                          <path d={asset.iconPath} />
                        </svg>
                      </span>
                      <span className="main">
                        <b>{isInterest ? 'Interest credited' : `Contribution · ${tx.wageMonth}`}</b>
                        <span>
                          Employee {inr(tx.employeeShare)} · Employer {inr(tx.employerShare)}
                          {tx.pension > 0 ? ` · Pension ${inr(tx.pension)} separate` : ''}
                          {tx.memberIdMasked ? ` · ${tx.memberIdMasked}` : ''}
                        </span>
                      </span>
                      <span className="amt"><b>+{inr(total)}</b></span>
                    </div>
                  )
                })}
                {primaryEpfHolding!.epfPassbook!.transactions.length > 4 && (
                  <button
                    type="button"
                    className="gt-show-hidden-row"
                    aria-expanded={showAllEpfTxns}
                    onClick={() => {
                      haptics.tap()
                      setShowAllEpfTxns((v) => !v)
                    }}
                  >
                    <span className="main">
                      {showAllEpfTxns ? 'Show less' : `Show all (${primaryEpfHolding!.epfPassbook!.transactions.length})`}
                    </span>
                    <span className={`gt-expand-chev${showAllEpfTxns ? ' open' : ''}`} aria-hidden="true">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                        <path d="m9 5 7 7-7 7" />
                      </svg>
                    </span>
                  </button>
                )}
              </div>
            ) : assetTxns.length === 0 ? (
              <div className="gt-empty">
                <b>No {asset.name} transactions yet</b>
                Your additions and withdrawals will show here.
              </div>
            ) : (
              <div className="gt-rows">
                {assetTxns.map((tx, idx) => {
                  const isWd = tx.amount < 0
                  return (
                    <div key={`${tx.date}-${idx}`} className="gt-row">
                      <span className={`ic ${isWd ? 'gt-ic-red' : `gt-ic-${asset.tone}`}`} aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                          <path d={isWd ? 'M7 17 17 7m0 0H9m8 0v8' : asset.iconPath} />
                        </svg>
                      </span>
                      <span className="main">
                        <b>{tx.description || (isWd ? 'Withdrawn' : asset.name)}</b>
                        <span>{fmtDate(tx.date)}{tx.holdingName ? ` · ${tx.holdingName}` : ''}</span>
                      </span>
                      <span className="amt">
                        <b className={isWd ? 'gt-gain-neg' : undefined}>
                          {isWd ? '−' : '+'}{inr(Math.abs(tx.amount))}
                        </b>
                      </span>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )
      })()}

      {editingHoldingId && (
        <div className="fixed inset-0 z-50 flex items-end justify-center" role="dialog" aria-modal="true" aria-label="Edit holding">
          <div className="fixed inset-0" style={{ background: 'rgba(4, 8, 18, 0.55)' }} onClick={() => setEditingHoldingId(null)} />
          <div className="gt-sheet-panel gt-sheet-px22 relative z-10 w-full max-w-[430px] overflow-y-auto px-[22px] pt-3" style={{ background: 'var(--surface)', borderTop: '1px solid var(--border)', borderRadius: '32px 32px 0 0', maxHeight: '88vh', paddingBottom: 'calc(24px + env(safe-area-inset-bottom, 0px))', color: 'var(--text)' }}>
            <div style={{ width: 44, height: 5, borderRadius: 999, background: 'var(--border)', margin: '2px auto 16px' }} aria-hidden />
            {(() => { const eh = holdings.find((x) => x.id === editingHoldingId); const at = eh?.assetType ?? 'mf'; return (<><h3 className="text-[19px] font-bold tracking-tight">Edit {at === 'fd' ? 'FD' : at === 'rd' ? 'RD' : at === 'gold' ? 'gold' : at === 'stock' ? 'stock' : 'holding'}</h3>
            <p className="gt-sub mt-1">Everything manually entered can be corrected here.</p>
            <div className="gt-field"><label>Name</label><input value={editDraft.name} onChange={(e) => setEditDraft({ ...editDraft, name: e.target.value })} /></div>
            <div className="gt-field-row">
              <div className="gt-field"><label>Invested / principal (₹)</label><input inputMode="decimal" value={editDraft.invested} onChange={(e) => setEditDraft({ ...editDraft, invested: e.target.value })} /></div>
              <div className="gt-field"><label>Current value (₹)</label><input inputMode="decimal" value={editDraft.currentValue} onChange={(e) => setEditDraft({ ...editDraft, currentValue: e.target.value })} /></div>
            </div>
            <div className="gt-field-row">
              {(at === 'mf' || at === 'stock') && (<div className="gt-field"><label>Units / shares</label><input inputMode="decimal" value={editDraft.units} onChange={(e) => setEditDraft({ ...editDraft, units: e.target.value })} /></div>)}
              {(at === 'fd' || at === 'rd' || at === 'ppf' || at === 'epf' || at === 'bond') && (<div className="gt-field"><label>Interest rate (% p.a.)</label><input inputMode="decimal" value={editDraft.rate} onChange={(e) => setEditDraft({ ...editDraft, rate: e.target.value })} /></div>)}
            </div>
            {(at === 'fd' || at === 'rd' || at === 'bond') && (<div className="gt-field-row">
              <div className="gt-field"><label>Tenure (months)</label><input inputMode="numeric" value={editDraft.tenure} onChange={(e) => setEditDraft({ ...editDraft, tenure: e.target.value })} /></div>
              <div className="gt-field"><label>Maturity date</label><input type="date" value={editDraft.maturity} onChange={(e) => setEditDraft({ ...editDraft, maturity: e.target.value })} /></div>
            </div>)}
            <div className="gt-field-row">
              {(at === 'rd' || at === 'ppf' || at === 'epf' || at === 'nps') && (<div className="gt-field"><label>Monthly contribution (₹)</label><input inputMode="decimal" value={editDraft.monthly} onChange={(e) => setEditDraft({ ...editDraft, monthly: e.target.value })} /></div>)}
              {(at === 'fd' || at === 'rd' || at === 'bank' || at === 'ppf' || at === 'epf') && (<div className="gt-field"><label>Account number</label><input value={editDraft.account} onChange={(e) => setEditDraft({ ...editDraft, account: e.target.value })} /></div>)}
            </div>
            <div className="gt-field-row">
              {at === 'stock' && (<div className="gt-field"><label>Ticker</label><input value={editDraft.ticker} onChange={(e) => setEditDraft({ ...editDraft, ticker: e.target.value })} /></div>)}
              {(at === 'gold' || at === 'silver') && (<div className="gt-field"><label>Grams</label><input inputMode="decimal" value={editDraft.grams} onChange={(e) => setEditDraft({ ...editDraft, grams: e.target.value })} /></div>)}
            </div>
            {(at === 'gold' || at === 'silver') && (<div className="gt-field"><label>Purity (e.g. 24K)</label><input value={editDraft.purity} onChange={(e) => setEditDraft({ ...editDraft, purity: e.target.value })} /></div>)}
            <div className="gt-field"><label>Nominee name</label><input placeholder="e.g. Mother name" value={editDraft.nominee} onChange={(e) => setEditDraft({ ...editDraft, nominee: e.target.value })} /></div>
            <div className="gt-sheet-actions">
            <button type="button" className="gt-btn" onClick={() => {
              onUpdateHoldings(holdings.map((x) => x.id === editingHoldingId ? applyHoldingEdit(x, editDraft) : x))
              setEditingHoldingId(null)
            }}>Save changes</button>
            <button type="button" className="gt-btn ghost" onClick={() => setEditingHoldingId(null)}>Cancel</button>
            </div></>) })()}
          </div>
        </div>
      )}
      {confirmRemoveId && (
        <ConfirmSheet
          open
          title={`Remove ${holdings.find((x) => x.id === confirmRemoveId)?.name ?? 'this holding'}?`}
          body="This cannot be undone — export a backup first if needed. Its goal links and bucket slices go with it."
          confirmLabel="Remove holding"
          danger
          onConfirm={() => {
            onUpdateHoldings(holdings.filter((x) => x.id !== confirmRemoveId))
            setConfirmRemoveId(null)
          }}
          onCancel={() => setConfirmRemoveId(null)}
        />
      )}

      {confirmRemoveAssetId && (() => {
        const asset = sortedOtherAssets.find((a) => a.id === confirmRemoveAssetId)
        if (!asset) return null
        const count = asset.items.length + asset.hiddenItems.length
        return (
          <ConfirmSheet
            open
            title={`Remove ${asset.name}?`}
            body={
              count > 0
                ? `All ${count} ${count === 1 ? 'entry' : 'entries'} (${inr(asset.balance)}) and its transaction history will be removed permanently. This cannot be undone.`
                : 'This asset has no entries. Removing clears its view.'
            }
            confirmLabel="Remove"
            danger
            onConfirm={() => {
              onUpdateHoldings(holdings.filter((x) => (x.assetType ?? 'mf') !== confirmRemoveAssetId))
              setConfirmRemoveAssetId(null)
              setOpenAssetScreenId(null)
              setShowHiddenAssetEntries(false)
            }}
            onCancel={() => setConfirmRemoveAssetId(null)}
          />
        )
      })()}

      {withdrawAssetId && (() => {
        const asset = sortedOtherAssets.find((a) => a.id === withdrawAssetId)
        if (!asset) return null
        const parsedWdAmt = Math.max(0, Math.round(Number(withdrawAmt.replace(/[^0-9.]/g, '')) || 0))
        const canWithdraw = parsedWdAmt > 0 && parsedWdAmt <= asset.balance && Boolean(withdrawDate)
        const handleWithdraw = () => {
          if (!canWithdraw) return
          let left = parsedWdAmt
          const sortedIds = [...asset.items].sort((a, b) => b.currentValue - a.currentValue).map((e) => e.id)
          const cuts = new Map<string, number>()
          for (const id of sortedIds) {
            if (left <= 0) break
            const item = asset.items.find((e) => e.id === id)
            if (!item || item.currentValue <= 0) continue
            const cut = Math.min(left, item.currentValue)
            cuts.set(id, cut)
            left -= cut
          }
          const wdTx = {
            date: withdrawDate || localDateString(),
            amount: -parsedWdAmt,
            description: withdrawNote.trim() || 'Withdrawn',
          }
          let txAttached = false
          onUpdateHoldings(
            holdings.map((x) => {
              const cut = cuts.get(x.id)
              if (!cut) return x
              const invCut = x.currentValue > 0 ? (x.invested * cut) / x.currentValue : 0
              const attachTx = !txAttached
              txAttached = true
              return {
                ...x,
                currentValue: Math.max(0, Math.round(x.currentValue - cut)),
                invested: Math.max(0, Math.round(x.invested - invCut)),
                transactions: attachTx ? [wdTx, ...(x.transactions ?? [])] : x.transactions,
              }
            }),
          )
          haptics.success()
          setWithdrawAssetId(null)
        }
        return portalIfActive(
          <div className="fixed inset-0 z-50 flex items-end justify-center" role="dialog" aria-modal="true" aria-label={`Withdraw from ${asset.name}`}>
            <div
              className="fixed inset-0"
              style={{ background: 'rgba(4, 8, 18, 0.55)' }}
              onClick={() => {
                haptics.tap()
                setWithdrawAssetId(null)
              }}
            />
            <div
              className="gt-sheet-panel gt-sheet-px22 relative z-10 w-full max-w-[430px] overflow-y-auto px-[22px] pt-3"
              style={{
                background: 'var(--surface)',
                borderTop: '1px solid var(--border)',
                borderRadius: '32px 32px 0 0',
                maxHeight: '88vh',
                paddingBottom: 'calc(24px + env(safe-area-inset-bottom, 0px))',
                color: 'var(--text)',
              }}
            >
              <div style={{ width: 44, height: 5, borderRadius: 999, background: 'var(--border)', margin: '2px auto 16px' }} aria-hidden />
              <h3 className="text-[19px] font-bold tracking-tight" style={{ color: 'var(--text)' }}>
                Withdraw from {asset.name}
              </h3>
              <p className="gt-sub mt-1">
                Current balance {inr(asset.balance)}. The withdrawal is recorded in {asset.name} history.
              </p>
              <div className="gt-field">
                <label htmlFor="gtWithdrawAmt">Amount (₹)</label>
                <div className="gt-amount-input gt-ppf-amount">
                  <span>₹</span>
                  <input
                    id="gtWithdrawAmt"
                    inputMode="numeric"
                    placeholder="e.g. 1,000"
                    value={withdrawAmt}
                    onChange={(e) => setWithdrawAmt(e.target.value)}
                  />
                </div>
              </div>
              <div className="gt-chips gt-ppf-quick">
                {[1000, 5000, 10000, 25000].map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => {
                      haptics.tap()
                      setWithdrawAmt(v.toLocaleString('en-IN'))
                    }}
                  >
                    {inr(v)}
                  </button>
                ))}
              </div>
              <div className="gt-ppf-preview">
                New balance {inr(Math.max(0, asset.balance - parsedWdAmt))} · available {inr(asset.balance)}
              </div>
              <div className="gt-field">
                <label htmlFor="gtWithdrawDate">Date</label>
                <input
                  id="gtWithdrawDate"
                  type="date"
                  value={withdrawDate}
                  max={localDateString()}
                  onChange={(e) => setWithdrawDate(e.target.value)}
                />
              </div>
              <div className="gt-field">
                <label htmlFor="gtWithdrawNote">Note (optional)</label>
                <input
                  id="gtWithdrawNote"
                  placeholder="e.g. Sold / withdrawn"
                  value={withdrawNote}
                  onChange={(e) => setWithdrawNote(e.target.value)}
                />
              </div>
              <div className="gt-sheet-actions">
              <button
                type="button"
                className="gt-btn"
                disabled={!canWithdraw}
                onClick={handleWithdraw}
              >
                Withdraw
              </button>
              {!canWithdraw && (
                <p className="gt-sub">
                  {parsedWdAmt > asset.balance
                    ? `That is more than the ${inr(asset.balance)} available — lower the amount to turn Withdraw on.`
                    : 'Enter an amount above ₹0 (and a date) to turn Withdraw on.'}
                </p>
              )}
              <button
                type="button"
                className="gt-btn ghost"
                onClick={() => {
                  haptics.tap()
                  setWithdrawAssetId(null)
                }}
              >
                Cancel
              </button>
              </div>
            </div>
          </div>,
          document.body,
        )
      })()}

      {openAssetSheetId && (() => {
        const asset = sortedOtherAssets.find((a) => a.id === openAssetSheetId)
        if (!asset) return null
        const gain = asset.balance - asset.invested
        const assetTxns = asset.items
          .flatMap((it) => (it.transactions ?? []).map((tx) => ({ ...tx, holdingName: it.name })))
          .sort((a, b) => b.date.localeCompare(a.date))

        const assetOptionsMap: Record<string, { type: 'amount' | 'extra' | 'instalment'; label: string; sub: string; tone: 'gold' | 'green' | 'blue' | 'amber' | 'teal'; notePlaceholder: string }[]> = {
          ppf: [
            { type: 'amount', label: 'Add Amount', sub: 'Deposit you made into PPF', tone: 'gold', notePlaceholder: 'e.g. Monthly deposit' },
            { type: 'extra', label: 'Add Interest', sub: 'Interest credited by the bank', tone: 'green', notePlaceholder: 'e.g. FY interest' },
          ],
          gold: [
            { type: 'amount', label: 'Add Gold', sub: 'Gold you bought', tone: 'amber', notePlaceholder: 'e.g. Gold coin / jewellery' },
            { type: 'extra', label: 'Add Value', sub: 'Increase in gold value', tone: 'green', notePlaceholder: 'e.g. Price went up' },
          ],
          fd: [
            { type: 'amount', label: 'Add FD', sub: 'New fixed deposit — multiples allowed, each tracked separately', tone: 'blue', notePlaceholder: 'e.g. HDFC Bank · 1 year' },
            { type: 'extra', label: 'Add Interest', sub: 'Interest credited by the bank', tone: 'green', notePlaceholder: 'e.g. Quarterly interest' },
          ],
          rd: [
            { type: 'amount', label: 'Add RD', sub: 'New recurring deposit — multiples allowed, each tracked separately', tone: 'teal', notePlaceholder: 'e.g. Monthly instalment' },
            { type: 'instalment', label: 'Add Instalment', sub: 'Pay the next instalment on an existing RD', tone: 'teal', notePlaceholder: 'e.g. Monthly instalment' },
            { type: 'extra', label: 'Add Interest', sub: 'Interest credited by the bank', tone: 'green', notePlaceholder: 'e.g. Quarterly interest' },
          ],
          epf: [
            { type: 'amount', label: 'Add Contribution', sub: 'Into your single EPF account', tone: 'blue', notePlaceholder: 'e.g. Monthly contribution' },
            { type: 'extra', label: 'Add Interest', sub: 'Interest credited to the account', tone: 'green', notePlaceholder: 'e.g. Yearly interest' },
          ],
          stock: [
            { type: 'amount', label: 'Add Stock', sub: 'Stock you bought', tone: 'green', notePlaceholder: 'e.g. Company name' },
          ],
        }
        const options = assetOptionsMap[asset.id] ?? assetOptionsMap.ppf
        const activeOption = options.find((o) => o.type === assetTxnType) ?? options[0]
        const parsedTxnAmt = Math.max(0, Math.round(Number(assetTxnAmt.replace(/[^0-9.]/g, '')) || 0))
        const parsedTenure = Math.max(0, Number(assetTenure) || 0)
        const computedTenureMonths = parsedTenure > 0 ? Math.round(assetTenureUnit === 'years' ? parsedTenure * 12 : parsedTenure) : 0
        const parsedFormRate = Math.max(0, Number(assetFormRate) || 0)
        const parsedGrams = Math.max(0, Number(assetGrams) || 0)
        const parsedShares = Math.max(0, Number(assetShares) || 0)
        const parsedBuyPrice = Math.max(0, Number(assetBuyPrice) || 0)
        const quickChips =
          asset.id === 'ppf'
            ? [5000, 10000, 12500, 25000]
            : asset.id === 'fd'
              ? [25000, 50000, 100000, 200000]
              : asset.id === 'rd'
                ? [1000, 2500, 5000, 10000]
                : [5000, 10000, 25000, 50000]
        const kpi2Label = asset.id === 'stock' || asset.id === 'gold' ? 'Gain' : 'Interest earned'

        const liveMaturityPreview = (() => {
          if (assetTxnType !== 'amount' || parsedTxnAmt <= 0 || computedTenureMonths <= 0) return null
          const start = assetTxnDate || localDateString()
          const matDate = addMonthsIso(start, computedTenureMonths)
          const amt =
            asset.id === 'fd'
              ? fdMaturityValue(parsedTxnAmt, parsedFormRate, computedTenureMonths / 12, 4)
              : asset.id === 'rd'
                ? rdMaturityValue(parsedTxnAmt, parsedFormRate, computedTenureMonths, 4)
                : 0
          return amt > 0 && matDate ? { date: matDate, amount: amt } : null
        })()

        const saveAssetTransaction = () => {
          if (parsedTxnAmt <= 0) return
          if (assetTxnType === 'amount' && (asset.id === 'fd' || asset.id === 'rd')) {
            const err = fdRdTermsError(asset.id, assetFormRate, computedTenureMonths)
            if (err) {
              setAssetTermsError(err)
              return
            }
          }
          setAssetTermsError('')
          const targetExisting =
            (assetTxnType === 'extra' || assetTxnType === 'instalment') && assetEntrySel
              ? asset.items.find((x) => x.id === assetEntrySel) ?? asset.items[0]
              : asset.items[0]
          const desc =
            assetTxnType === 'amount'
              ? asset.id === 'fd'
                ? assetNickname.trim() || (assetBank.trim() ? `${assetBank.trim()} FD` : activeOption.label)
                : asset.id === 'rd'
                  ? assetBank.trim() ? `${assetBank.trim()} RD` : activeOption.label
                  : assetTxnNote.trim() || activeOption.label
              : assetTxnType === 'instalment' && targetExisting
                ? `${targetExisting.name} · instalment ${rdPaidCount(targetExisting) + 1} of ${targetExisting.tenureMonths ?? '?'} Paid`
                : asset.id === 'ppf'
                  ? `Interest credited (FY ${assetTxnFy})`
                  : assetTxnNote.trim() || activeOption.label
          const txnDate = assetTxnDate || localDateString()
          const newTx = {
            date: txnDate,
            amount: parsedTxnAmt,
            description: desc,
          }
          // PPF and EPF remain single accounts; extra/interest or RD instalment updates the selected (or first) entry.
          if (targetExisting && (asset.id === 'ppf' || asset.id === 'epf' || assetTxnType === 'extra' || assetTxnType === 'instalment')) {
            onUpdateHoldings(
              holdings.map((x) =>
                x.id === targetExisting.id
                  ? {
                      ...x,
                      invested: x.invested + (assetTxnType === 'amount' || assetTxnType === 'instalment' ? parsedTxnAmt : 0),
                      currentValue: x.currentValue + parsedTxnAmt,
                      rdPaidInstalments:
                        assetTxnType === 'instalment' && x.tenureMonths
                          ? Math.min(x.tenureMonths, rdPaidCount(x) + 1)
                          : x.rdPaidInstalments,
                      accountNumber: asset.id === 'epf' && assetUan.trim() && !x.accountNumber ? assetUan.trim() : x.accountNumber,
                      transactions: [newTx, ...(x.transactions ?? [])],
                    }
                  : x,
              ),
            )
          } else {
            const nameByType =
              asset.id === 'ppf'
                ? 'PPF Account'
                : asset.id === 'epf'
                  ? 'EPF Account'
                  : asset.id === 'fd'
                    ? assetNickname.trim() || (assetBank.trim() ? `${assetBank.trim()} FD` : 'Bank FD')
                    : asset.id === 'rd'
                      ? assetNickname.trim() || (assetBank.trim() ? `${assetBank.trim()} RD` : 'Recurring Deposit')
                      : asset.id === 'stock'
                        ? assetTxnNote.trim() || assetTicker.trim().toUpperCase() || 'Stock'
                        : assetTxnNote.trim() || asset.name
            const matIso = (asset.id === 'fd' || asset.id === 'rd') && computedTenureMonths > 0 ? addMonthsIso(txnDate, computedTenureMonths) : undefined
            onAddHolding({
              id: uid('asset'),
              name: nameByType,
              assetType: asset.id,
              amc: (asset.id === 'fd' || asset.id === 'rd') && assetBank.trim() ? assetBank.trim() : undefined,
              accountNumber:
                asset.id === 'fd' && assetReceipt.trim()
                  ? assetReceipt.trim()
                  : asset.id === 'rd' && assetAcctNo.trim()
                    ? assetAcctNo.trim()
                    : asset.id === 'epf' && assetUan.trim()
                      ? assetUan.trim()
                      : undefined,
              nickname: (asset.id === 'fd' || asset.id === 'rd') && assetNickname.trim() ? assetNickname.trim() : undefined,
              ticker: asset.id === 'stock' && assetTicker.trim() ? assetTicker.trim().toUpperCase() : undefined,
              units: asset.id === 'stock' && parsedShares > 0 ? parsedShares : undefined,
              stockPrice: asset.id === 'stock' && parsedBuyPrice > 0 ? parsedBuyPrice : undefined,
              metalGrams: asset.id === 'gold' && parsedGrams > 0 ? parsedGrams : undefined,
              metalPurity: asset.id === 'gold' && assetPurity ? assetPurity : undefined,
              monthlyContribution: asset.id === 'rd' ? parsedTxnAmt : undefined,
              rdPaidInstalments: asset.id === 'rd' ? 1 : undefined,
              fdPayout: asset.id === 'fd' ? assetPayout : undefined,
              tenureMonths: (asset.id === 'fd' || asset.id === 'rd') && computedTenureMonths > 0 ? computedTenureMonths : undefined,
              interestRatePct:
                asset.id === 'fd' || asset.id === 'rd'
                  ? parsedFormRate > 0 ? parsedFormRate : undefined
                  : asset.id === 'ppf'
                    ? STATUTORY_RATES.ppf.ratePct
                    : asset.id === 'epf'
                      ? STATUTORY_RATES.epf.ratePct
                      : undefined,
              compoundingPerYear: asset.id === 'fd' || asset.id === 'rd' ? 4 : undefined,
              maturityDate: matIso,
              invested: assetTxnType === 'amount' ? parsedTxnAmt : 0,
              currentValue: parsedTxnAmt,
              source: 'manual',
              snapshotDate: txnDate,
              purchaseDate: txnDate,
              transactions: [newTx],
            })
          }
          haptics.success()
          setAssetTxnAmt('')
          setAssetTxnNote('')
          setOpenAssetSheetId(null)
        }

        const nowYear = new Date().getFullYear()
        const fyStart = new Date().getMonth() >= 3 ? nowYear : nowYear - 1
        const fyOptions = Array.from({ length: 5 }, (_, i) => `${fyStart - i}–${String(fyStart - i + 1).slice(2)}`)

        return portalIfActive(
          <div className="fixed inset-0 z-50 flex items-end justify-center" role="dialog" aria-modal="true" aria-label={`${asset.name} account`}>
            <div
              className="fixed inset-0"
              style={{ background: 'rgba(4, 8, 18, 0.55)' }}
              onClick={() => {
                haptics.tap()
                setOpenAssetSheetId(null)
              }}
            />
            <div
              className="gt-sheet-panel gt-sheet-px22 relative z-10 w-full max-w-[430px] overflow-y-auto px-[22px] pt-3"
              style={{
                background: 'var(--surface)',
                borderTop: '1px solid var(--border)',
                borderRadius: '32px 32px 0 0',
                maxHeight: '88vh',
                paddingBottom: 'calc(24px + env(safe-area-inset-bottom, 0px))',
                color: 'var(--text)',
              }}
            >
              <div style={{ width: 44, height: 5, borderRadius: 999, background: 'var(--border)', margin: '2px auto 16px' }} aria-hidden />

              {assetStep === 'account' && (
                <>
                  <div className="gt-hero-label">{asset.sub} · Current value</div>
                  <div className="gt-hero-num">{inr(asset.balance)}</div>
                  <p className="gt-sub mt-2">
                    {asset.count > 0
                      ? `Total invested ${inr(asset.invested)} · ${kpi2Label.toLowerCase()} ${gain >= 0 ? '+' : '−'}${inr(Math.abs(gain))}`
                      : `No transactions yet — add an amount you deposited, or interest credited to the account.`}
                  </p>
                  <div className="gt-kpi-pair">
                    <div className="gt-kpi">
                      <span>Total invested</span>
                      <b>{inr(asset.invested)}</b>
                      <small>Money you put in</small>
                    </div>
                    <div className="gt-kpi">
                      <span>{kpi2Label}</span>
                      <b>{gain >= 0 ? '+' : '−'}{inr(Math.abs(gain))}</b>
                      <small>Credited / value change</small>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="gt-btn"
                    onClick={() => {
                      haptics.tap()
                      if (options.length === 1) {
                        setAssetTxnType(options[0].type)
                        setAssetStep('form')
                      } else {
                        setAssetStep('choose')
                      }
                    }}
                  >
                    + Add transaction
                  </button>
                  <div className="gt-sec-head">
                    <h3>Recent transactions</h3>
                  </div>
                  {assetTxns.length === 0 && asset.items.length === 0 ? (
                    <div className="gt-empty">
                      <b>No {asset.name} transactions yet</b>
                      Your deposits and credits will show here.
                    </div>
                  ) : (
                    <div className="gt-rows">
                      {assetTxns.length > 0
                        ? assetTxns.map((tx, idx) => (
                            <div key={`${tx.date}-${idx}`} className="gt-row">
                              <span className="ic gt-ic-gold" aria-hidden="true">
                                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                                  <path d={asset.iconPath} />
                                </svg>
                              </span>
                              <span className="main">
                                <b>{tx.description || asset.name}</b>
                                <span>{fmtDate(tx.date)}</span>
                              </span>
                              <span className="amt">
                                <b>{tx.amount >= 0 ? '+' : '−'}{inr(Math.abs(tx.amount))}</b>
                              </span>
                            </div>
                          ))
                        : asset.items.map((item) => (
                            <div key={item.id} className="gt-row">
                              <span className="main">
                                <b>{item.name}</b>
                                <span>Invested {inr(item.invested)}</span>
                              </span>
                              <span className="amt">
                                <b>{inr(item.currentValue)}</b>
                              </span>
                            </div>
                          ))}
                    </div>
                  )}
                  <div className="gt-sheet-actions">
                  <button
                    type="button"
                    className="gt-btn ghost"
                    onClick={() => {
                      haptics.tap()
                      setOpenAssetSheetId(null)
                    }}
                  >
                    Close
                  </button>
                  </div>
                </>
              )}

              {assetStep === 'choose' && (
                <>
                  <button
                    type="button"
                    className="gt-ppf-back"
                    onClick={() => {
                      haptics.tap()
                      setOpenAssetSheetId(null)
                    }}
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M15 5l-7 7 7 7" />
                    </svg>
                    Back to {asset.name}
                  </button>
                  <h3 className="text-[19px] font-bold tracking-tight" style={{ color: 'var(--text)' }}>
                    Add transaction
                  </h3>
                  <p className="gt-sub mt-1">
                    {asset.name} account · current balance {inr(asset.balance)}. What are you adding?
                  </p>
                  {options.map((opt) => (
                    <button
                      key={opt.type}
                      type="button"
                      className="gt-ppf-option"
                      onClick={() => {
                        haptics.tap()
                        setAssetTxnType(opt.type)
                        if (opt.type === 'instalment') {
                          const firstRd = asset.items[0]
                          if (firstRd) {
                            setAssetEntrySel(firstRd.id)
                            if (firstRd.monthlyContribution) {
                              setAssetTxnAmt(firstRd.monthlyContribution.toLocaleString('en-IN'))
                            }
                          }
                        }
                        setAssetStep('form')
                      }}
                    >
                      <span className={`ic gt-ic-${opt.tone}`} aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                          <path d={opt.type === 'amount' ? asset.iconPath : 'M19 5 5 19M7.5 9a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5Zm9 11a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5Z'} />
                        </svg>
                      </span>
                      <span className="main">
                        <b>{opt.label}</b>
                        <span>{opt.sub}</span>
                      </span>
                      <span className="chev" aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                          <path d="m9 5 7 7-7 7" />
                        </svg>
                      </span>
                    </button>
                  ))}
                  <div className="gt-sheet-actions">
                  <button
                    type="button"
                    className="gt-btn ghost"
                    onClick={() => {
                      haptics.tap()
                      setOpenAssetSheetId(null)
                    }}
                  >
                    Cancel
                  </button>
                  </div>
                </>
              )}

              {assetStep === 'form' && (
                <>
                  <button
                    type="button"
                    className="gt-ppf-back"
                    onClick={() => {
                      haptics.tap()
                      if (options.length > 1) setAssetStep('choose')
                      else setOpenAssetSheetId(null)
                    }}
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M15 5l-7 7 7 7" />
                    </svg>
                    {options.length > 1 ? 'Change type' : `Back to ${asset.name}`}
                  </button>
                  <h3 className="text-[19px] font-bold tracking-tight" style={{ color: 'var(--text)' }}>
                    {activeOption.label}
                  </h3>
                  <p className="gt-sub mt-1">
                    {activeOption.sub} · current balance {inr(asset.balance)}
                  </p>
                  {assetTxnType === 'amount' && (asset.id === 'fd' || asset.id === 'rd') && (
                    <div className="gt-field">
                      <label htmlFor="gtAssetBank">Bank name</label>
                      <input
                        id="gtAssetBank"
                        placeholder={asset.id === 'fd' ? 'e.g. HDFC Bank' : 'e.g. SBI'}
                        value={assetBank}
                        onChange={(e) => setAssetBank(e.target.value)}
                      />
                    </div>
                  )}
                  {assetTxnType === 'amount' && asset.id === 'stock' && (
                    <>
                      <div className="gt-field">
                        <label htmlFor="gtAssetStockName">Company name (optional)</label>
                        <input
                          id="gtAssetStockName"
                          placeholder="e.g. Reliance Industries"
                          value={assetTxnNote}
                          onChange={(e) => setAssetTxnNote(e.target.value)}
                        />
                      </div>
                      <div className="gt-field">
                        <label htmlFor="gtAssetTicker">Ticker / symbol (optional)</label>
                        <input
                          id="gtAssetTicker"
                          placeholder="e.g. RELIANCE"
                          value={assetTicker}
                          onChange={(e) => setAssetTicker(e.target.value)}
                        />
                      </div>
                      <div className="gt-field-row">
                        <div className="gt-field">
                          <label htmlFor="gtAssetShares">Shares (optional)</label>
                          <input
                            id="gtAssetShares"
                            inputMode="decimal"
                            placeholder="e.g. 10"
                            value={assetShares}
                            onChange={(e) => {
                              const v = e.target.value
                              setAssetShares(v)
                              const s = Number(v) || 0
                              const bp = Number(assetBuyPrice) || 0
                              if (s > 0 && bp > 0) setAssetTxnAmt(Math.round(s * bp).toLocaleString('en-IN'))
                            }}
                          />
                        </div>
                        <div className="gt-field">
                          <label htmlFor="gtAssetBuyPrice">Buy price (₹, optional)</label>
                          <input
                            id="gtAssetBuyPrice"
                            inputMode="decimal"
                            placeholder="e.g. 2,500"
                            value={assetBuyPrice}
                            onChange={(e) => {
                              const v = e.target.value
                              setAssetBuyPrice(v)
                              const s = Number(assetShares) || 0
                              const bp = Number(v) || 0
                              if (s > 0 && bp > 0) setAssetTxnAmt(Math.round(s * bp).toLocaleString('en-IN'))
                            }}
                          />
                        </div>
                      </div>
                    </>
                  )}
                  {assetTxnType === 'instalment' && asset.id === 'rd' && asset.items.length > 0 && (
                    <div className="gt-field">
                      <label htmlFor="gtAssetRdSel">Which RD?</label>
                      <select
                        id="gtAssetRdSel"
                        value={assetEntrySel || asset.items[0].id}
                        onChange={(e) => {
                          setAssetEntrySel(e.target.value)
                          const found = asset.items.find((x) => x.id === e.target.value)
                          if (found?.monthlyContribution) setAssetTxnAmt(found.monthlyContribution.toLocaleString('en-IN'))
                        }}
                      >
                        {asset.items.map((it) => (
                          <option key={it.id} value={it.id}>
                            {it.name} · {rdPaidCount(it)} of {it.tenureMonths ?? '?'} paid · {inr(it.monthlyContribution ?? it.invested)}/mo
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div className="gt-field">
                    <label htmlFor="gtAssetAmt">
                      {assetTxnType === 'amount' && asset.id === 'fd'
                        ? 'Principal (₹)'
                        : assetTxnType === 'amount' && asset.id === 'rd'
                          ? 'Monthly instalment (₹)'
                          : assetTxnType === 'amount' && asset.id === 'stock'
                            ? 'Invested amount (₹)'
                            : 'Amount (₹)'}
                    </label>
                    <div className="gt-amount-input gt-ppf-amount">
                      <span>₹</span>
                      <input
                        id="gtAssetAmt"
                        inputMode="numeric"
                        placeholder={
                          assetTxnType === 'amount' && asset.id === 'fd'
                            ? 'e.g. 1,00,000'
                            : assetTxnType === 'amount' && asset.id === 'rd'
                              ? 'e.g. 5,000'
                              : assetTxnType === 'amount' && asset.id === 'stock'
                                ? 'Shares × buy price, or type it'
                                : asset.id === 'ppf' && assetTxnType === 'amount'
                                  ? '12,500'
                                  : 'e.g. 10,000'
                        }
                        value={assetTxnAmt}
                        onChange={(e) => setAssetTxnAmt(e.target.value)}
                      />
                    </div>
                  </div>
                  {!(assetTxnType === 'amount' && asset.id === 'stock') && (
                    <div className="gt-chips gt-ppf-quick">
                      {quickChips.map((v) => (
                        <button
                          key={v}
                          type="button"
                          onClick={() => {
                            haptics.tap()
                            setAssetTxnAmt(v.toLocaleString('en-IN'))
                          }}
                        >
                          {inr(v)}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="gt-ppf-preview">
                    {liveMaturityPreview
                      ? asset.id === 'fd' && assetPayout === 'payout'
                        ? `Matures ${fmtDate(liveMaturityPreview.date)} · Maturity amount est. ${inr(parsedTxnAmt)} (principal only) · interest paid out est. ${inr(Math.max(0, liveMaturityPreview.amount - parsedTxnAmt))} · at ${parsedFormRate || 0}% compounded quarterly, before TDS`
                        : `Matures ${fmtDate(liveMaturityPreview.date)} · Maturity amount est. ${inr(liveMaturityPreview.amount)} · at ${parsedFormRate || 0}% compounded quarterly, before TDS`
                      : assetTxnType === 'instalment' && asset.id === 'rd'
                        ? (() => {
                            const selRd = asset.items.find((x) => x.id === assetEntrySel) ?? asset.items[0]
                            if (!selRd) return 'Add an RD first — instalments are paid into a specific RD.'
                            const paid = rdPaidCount(selRd)
                            const tenure = selRd.tenureMonths ?? 0
                            if (tenure > 0 && paid >= tenure) return `All ${tenure} instalments of ${selRd.name} are already paid.`
                            return `Marks instalment ${paid + 1} of ${tenure} Paid · new balance ${inr(asset.balance + parsedTxnAmt)}`
                          })()
                        : assetTxnType === 'amount'
                          ? `New balance ${inr(asset.balance + parsedTxnAmt)} · Total invested ${inr(asset.invested + parsedTxnAmt)}`
                          : `New balance ${inr(asset.balance + parsedTxnAmt)} · ${kpi2Label} ${inr(gain + parsedTxnAmt)}`}
                  </div>
                  <div className="gt-field">
                    <label htmlFor="gtAssetDate">{assetTxnType === 'amount' && (asset.id === 'fd' || asset.id === 'rd') ? 'Start date' : 'Date'}</label>
                    <input
                      id="gtAssetDate"
                      type="date"
                      value={assetTxnDate}
                      max={localDateString()}
                      onChange={(e) => setAssetTxnDate(e.target.value)}
                    />
                  </div>
                  {assetTxnType === 'amount' && (asset.id === 'fd' || asset.id === 'rd') && (
                    <>
                      <div className="gt-field-row">
                        <div className="gt-field">
                          <label htmlFor="gtAssetTenure">Tenure</label>
                          <input
                            id="gtAssetTenure"
                            inputMode="decimal"
                            placeholder={asset.id === 'fd' ? 'e.g. 1' : 'e.g. 12'}
                            value={assetTenure}
                            onChange={(e) => setAssetTenure(e.target.value)}
                          />
                        </div>
                        <div className="gt-field">
                          <label htmlFor="gtAssetTenureUnit">Tenure unit</label>
                          <select
                            id="gtAssetTenureUnit"
                            value={assetTenureUnit}
                            onChange={(e) => setAssetTenureUnit(e.target.value === 'years' ? 'years' : 'months')}
                          >
                            <option value="months">Months</option>
                            <option value="years">Years</option>
                          </select>
                        </div>
                      </div>
                      <div className="gt-field">
                        <label htmlFor="gtAssetRate">Interest rate (% p.a.)</label>
                        <input
                          id="gtAssetRate"
                          inputMode="decimal"
                          placeholder={asset.id === 'fd' ? 'e.g. 7.1' : 'e.g. 6.5'}
                          value={assetFormRate}
                          onChange={(e) => setAssetFormRate(e.target.value)}
                        />
                      </div>
                      {asset.id === 'fd' && (
                        <div className="gt-field">
                          <label htmlFor="gtAssetPayout">Interest payout</label>
                          <select
                            id="gtAssetPayout"
                            value={assetPayout}
                            onChange={(e) => setAssetPayout(e.target.value === 'payout' ? 'payout' : 'cumulative')}
                          >
                            <option value="cumulative">Cumulative — interest reinvested</option>
                            <option value="payout">Payout — interest paid out, maturity amount is principal only</option>
                          </select>
                        </div>
                      )}
                      {asset.id === 'fd' ? (
                        <div className="gt-field-row">
                          <div className="gt-field">
                            <label htmlFor="gtAssetReceipt">Receipt / account no. (optional)</label>
                            <input
                              id="gtAssetReceipt"
                              placeholder="e.g. FD123456"
                              value={assetReceipt}
                              onChange={(e) => setAssetReceipt(e.target.value)}
                            />
                          </div>
                          <div className="gt-field">
                            <label htmlFor="gtAssetNickname">Nickname (optional)</label>
                            <input
                              id="gtAssetNickname"
                              placeholder="e.g. Emergency FD"
                              value={assetNickname}
                              onChange={(e) => setAssetNickname(e.target.value)}
                            />
                          </div>
                        </div>
                      ) : (
                        <div className="gt-field-row">
                          <div className="gt-field">
                            <label htmlFor="gtAssetAcctNo">Account no. (optional)</label>
                            <input
                              id="gtAssetAcctNo"
                              placeholder="e.g. RD account number"
                              value={assetAcctNo}
                              onChange={(e) => setAssetAcctNo(e.target.value)}
                            />
                          </div>
                          <div className="gt-field">
                            <label htmlFor="gtAssetRdNick">Nickname (optional)</label>
                            <input
                              id="gtAssetRdNick"
                              placeholder="e.g. Marriage RD"
                              value={assetNickname}
                              onChange={(e) => setAssetNickname(e.target.value)}
                            />
                          </div>
                        </div>
                      )}
                      <p className="gt-sub" style={{ margin: '10px 0 0' }}>
                        {asset.id === 'fd'
                          ? 'Each FD stays separate — bank, receipt no. and nickname keep multiples identifiable. Maturity amount is an estimate with quarterly compounding.'
                          : 'Each RD stays separate — bank and account no. keep multiples identifiable. The first instalment is added to your balance now; maturity amount is an estimate with quarterly compounding.'}
                      </p>
                    </>
                  )}
                  {assetTxnType === 'amount' && asset.id === 'gold' && (
                    <>
                      <div className="gt-field">
                        <label htmlFor="gtAssetNote">Name (optional)</label>
                        <input
                          id="gtAssetNote"
                          placeholder={activeOption.notePlaceholder}
                          value={assetTxnNote}
                          onChange={(e) => setAssetTxnNote(e.target.value)}
                        />
                      </div>
                      <div className="gt-field-row">
                        <div className="gt-field">
                          <label htmlFor="gtAssetGrams">Grams (optional)</label>
                          <input
                            id="gtAssetGrams"
                            inputMode="decimal"
                            placeholder="e.g. 8"
                            value={assetGrams}
                            onChange={(e) => setAssetGrams(e.target.value)}
                          />
                        </div>
                        <div className="gt-field">
                          <label htmlFor="gtAssetPurity">Purity (optional)</label>
                          <select
                            id="gtAssetPurity"
                            value={assetPurity}
                            onChange={(e) => setAssetPurity(e.target.value)}
                          >
                            <option value="">Not specified</option>
                            {['24K', '22K', '18K', '14K'].map((k) => (
                              <option key={k} value={k}>{k}</option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </>
                  )}
                  {asset.id === 'ppf' && assetTxnType === 'extra' ? (
                    <div className="gt-field">
                      <label htmlFor="gtAssetFy">Financial year</label>
                      <select
                        id="gtAssetFy"
                        value={assetTxnFy}
                        onChange={(e) => setAssetTxnFy(e.target.value)}
                      >
                        {fyOptions.map((fy) => (
                          <option key={fy} value={fy}>{fy}</option>
                        ))}
                      </select>
                    </div>
                  ) : !(assetTxnType === 'amount' && (asset.id === 'fd' || asset.id === 'rd' || asset.id === 'gold' || asset.id === 'stock')) ? (
                    <>
                      <div className="gt-field">
                        <label htmlFor="gtAssetNote">Note (optional)</label>
                        <input
                          id="gtAssetNote"
                          placeholder={activeOption.notePlaceholder}
                          value={assetTxnNote}
                          onChange={(e) => setAssetTxnNote(e.target.value)}
                        />
                      </div>
                      {assetTxnType === 'amount' && asset.id === 'epf' && !(asset.items[0]?.accountNumber) && (
                        <div className="gt-field">
                          <label htmlFor="gtAssetUan">UAN (optional)</label>
                          <input
                            id="gtAssetUan"
                            placeholder="One-time — editable later in account details"
                            value={assetUan}
                            onChange={(e) => setAssetUan(e.target.value)}
                          />
                        </div>
                      )}
                      {assetTxnType === 'extra' && (asset.id === 'fd' || asset.id === 'rd' || asset.id === 'gold') && asset.items.length > 1 && (
                        <div className="gt-field">
                          <label htmlFor="gtAssetEntrySel">Which {asset.name}?</label>
                          <select
                            id="gtAssetEntrySel"
                            value={assetEntrySel}
                            onChange={(e) => setAssetEntrySel(e.target.value)}
                          >
                            {asset.items.map((it) => (
                              <option key={it.id} value={it.id}>
                                {it.name} · {inr(it.currentValue)}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </>
                  ) : null}
                  <div className="gt-sheet-actions">
                  <button
                    type="button"
                    className="gt-btn"
                    disabled={parsedTxnAmt <= 0}
                    onClick={saveAssetTransaction}
                  >
                    {activeOption.label.replace('Add ', 'Save ')}
                  </button>
                  {parsedTxnAmt <= 0 && (
                    <p className="gt-sub">Enter an amount above ₹0 to turn Save on.</p>
                  )}
                  {assetTermsError && (
                    <p role="alert" className="gt-sub" style={{ color: 'var(--red)', fontWeight: 600 }}>
                      {assetTermsError}
                    </p>
                  )}
                  <button
                    type="button"
                    className="gt-btn ghost"
                    onClick={() => {
                      haptics.tap()
                      setOpenAssetSheetId(null)
                    }}
                  >
                    Cancel
                  </button>
                  </div>
                </>
              )}
            </div>
          </div>,
          document.body,
        )
      })()}

      {editingAssetAccount && (() => {
        const isPpf = editingAssetAccount === 'ppf'
        const targetItems = holdings.filter((h) => (h.assetType ?? 'mf') === editingAssetAccount)
        const primary = targetItems[0]
        const saveAccountDetails = () => {
          const parsedRate = Math.max(0.1, Math.min(25, Number(acctEditRate) || (isPpf ? resolvedRates.ppf.rate : resolvedRates.epf.rate)))
          const cleanedNo = acctEditNo.trim()
          const openedDate = isPpf ? acctEditDate.trim() : ''
          const maturityIso = isPpf && openedDate ? ppfMaturityFromOpened(openedDate, primary?.ppfExtensions ?? 0) : undefined
          if (onUpdateInterestRates) {
            onUpdateInterestRates(updateRateEntry(resolvedRates, editingAssetAccount, parsedRate))
          }
          if (primary) {
            onUpdateHoldings(
              holdings.map((x) =>
                x.id === primary.id
                  ? {
                      ...x,
                      accountNumber: cleanedNo || undefined,
                      purchaseDate: isPpf ? openedDate || undefined : x.purchaseDate,
                      maturityDate: isPpf ? maturityIso : x.maturityDate,
                      interestRatePct: parsedRate,
                    }
                  : x,
              ),
            )
          } else {
            onAddHolding({
              id: uid('asset'),
              name: isPpf ? 'PPF Account' : 'EPF Account',
              assetType: editingAssetAccount,
              accountNumber: cleanedNo || undefined,
              purchaseDate: isPpf && openedDate ? openedDate : undefined,
              maturityDate: maturityIso,
              interestRatePct: parsedRate,
              invested: 0,
              currentValue: 0,
              source: 'manual',
              snapshotDate: localDateString(),
              transactions: [],
            })
          }
          haptics.success()
          setEditingAssetAccount(null)
        }

        return portalIfActive(
          <div className="fixed inset-0 z-50 flex items-end justify-center" role="dialog" aria-modal="true" aria-label={isPpf ? 'PPF account details' : 'EPF account details'}>
            <div
              className="fixed inset-0"
              style={{ background: 'rgba(4, 8, 18, 0.55)' }}
              onClick={() => {
                haptics.tap()
                setEditingAssetAccount(null)
              }}
            />
            <div
              className="gt-sheet-panel gt-sheet-px22 relative z-10 w-full max-w-[430px] overflow-y-auto px-[22px] pt-3"
              style={{
                background: 'var(--surface)',
                borderTop: '1px solid var(--border)',
                borderRadius: '32px 32px 0 0',
                maxHeight: '88vh',
                paddingBottom: 'calc(24px + env(safe-area-inset-bottom, 0px))',
                color: 'var(--text)',
              }}
            >
              <div style={{ width: 44, height: 5, borderRadius: 999, background: 'var(--border)', margin: '2px auto 16px' }} aria-hidden />
              <h3 className="text-[19px] font-bold tracking-tight" style={{ color: 'var(--text)' }}>
                {isPpf ? 'PPF account details' : 'EPF account details'}
              </h3>
              <p className="gt-sub mt-1">
                {isPpf
                  ? 'One PPF account only. These details drive the maturity date and projection.'
                  : 'Contributions merge into one EPF account. Projected to age 58.'}
              </p>
              <div className="gt-field">
                <label htmlFor="gtAcctEditNo">{isPpf ? 'Account number (optional)' : 'UAN (optional)'}</label>
                <input
                  id="gtAcctEditNo"
                  placeholder={isPpf ? 'e.g. 109284758901' : 'e.g. 100984321098'}
                  value={acctEditNo}
                  onChange={(e) => setAcctEditNo(e.target.value)}
                />
              </div>
              {isPpf && (
                <div className="gt-field">
                  <label htmlFor="gtAcctEditDate">Account opened date (optional)</label>
                  <input
                    id="gtAcctEditDate"
                    type="date"
                    max={localDateString()}
                    value={acctEditDate}
                    onChange={(e) => setAcctEditDate(e.target.value)}
                  />
                </div>
              )}
              <div className="gt-field">
                <label htmlFor="gtAcctEditRate">Interest rate (% p.a.)</label>
                <input
                  id="gtAcctEditRate"
                  inputMode="decimal"
                  placeholder={isPpf ? '7.1' : '8.25'}
                  value={acctEditRate}
                  onChange={(e) => setAcctEditRate(e.target.value)}
                />
              </div>
              <div className="gt-sheet-actions">
              <button type="button" className="gt-btn" onClick={saveAccountDetails}>
                Save details
              </button>
              <button
                type="button"
                className="gt-btn ghost"
                onClick={() => {
                  haptics.tap()
                  setEditingAssetAccount(null)
                }}
              >
                Cancel
              </button>
              </div>
            </div>
          </div>,
          document.body,
        )
      })()}

      {investHandoff &&
        portalIfActive(
          <div
            className="fixed inset-0 z-[100] flex items-end justify-center sm:items-center"
            role="dialog"
            aria-modal="true"
            aria-label={`Opening ${investHandoff.broker || 'your broker'}`}
          >
            <div
              className="fixed inset-0"
              style={{ background: 'rgba(4, 8, 18, 0.55)' }}
              onClick={() => {
                haptics.tap()
                setInvestHandoff(null)
              }}
            />
            <div
              className="gt-sheet-panel gt-sheet-px22 relative z-10 w-full max-w-[430px] overflow-y-auto px-[22px] pt-3"
              style={{
                background: 'var(--surface)',
                borderTop: '1px solid var(--border)',
                borderRadius: '32px 32px 0 0',
                maxHeight: '65vh',
                paddingBottom: 'calc(24px + env(safe-area-inset-bottom, 0px))',
                color: 'var(--text)',
              }}
            >
              <div style={{ width: 44, height: 5, borderRadius: 999, background: 'var(--border)', margin: '2px auto 16px' }} aria-hidden />
              <h3 style={{ margin: '0 0 6px', fontSize: 19, fontWeight: 800 }}>
                Opening {investHandoff.broker || 'your broker'} — {investHandoff.fund}
              </h3>
              <p className="gt-sub" style={{ margin: 0 }}>
                Type the amount in {investHandoff.broker ? `the ${investHandoff.broker} app` : 'your broker app'} and pay there — this app never touches your money or login.
              </p>
              <div className="gt-sheet-actions">
              <button
                type="button"
                className="gt-btn"
                onClick={() => {
                  haptics.tap()
                  setInvestHandoff(null)
                }}
              >
                Done
              </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {folioPickerTarget &&
        portalIfActive(
          <div
            className="fixed inset-0 z-[100] flex items-end justify-center sm:items-center"
            role="dialog"
            aria-modal="true"
            aria-label={`Choose ${folioPickerTarget.name} holding`}
          >
            <div
              className="fixed inset-0"
              style={{ background: 'rgba(4, 8, 18, 0.55)' }}
              onClick={() => {
                haptics.tap()
                setFolioPickerTarget(null)
              }}
            />
            <div
              className="gt-sheet-panel gt-sheet-px22 relative z-10 w-full max-w-[430px] overflow-y-auto px-[22px] pt-3"
              style={{
                background: 'var(--surface)',
                borderTop: '1px solid var(--border)',
                borderRadius: '32px 32px 0 0',
                maxHeight: '65vh',
                paddingBottom: 'calc(24px + env(safe-area-inset-bottom, 0px))',
                color: 'var(--text)',
              }}
            >
              <div style={{ width: 44, height: 5, borderRadius: 999, background: 'var(--border)', margin: '2px auto 16px' }} aria-hidden />
              <h3 style={{ margin: '0 0 6px', fontSize: 18, fontWeight: 700 }}>
                {folioPickerTarget.action === 'edit'
                  ? 'Edit which folio?'
                  : folioPickerTarget.action === 'redeem'
                    ? 'Redeem from which folio?'
                    : folioPickerTarget.action === 'transfer'
                      ? 'Transfer which folio?'
                      : folioPickerTarget.action === 'broker'
                        ? 'Tag which folio?'
                        : 'Choose holding'}
              </h3>
              <p className="gt-sub" style={{ margin: '0 0 14px' }}>
                {folioPickerTarget.name} — this row combines {folioPickerTarget.rows.length} folios.
                Values below are per folio, not the combined total.
              </p>
              <div className="gt-rows">
                {folioPickerTarget.rows.map((row) => {
                  const rowSlices = buckets.flatMap((b) =>
                    b.members.filter((m) => m.holdingId === row.id).map((m) => ({ bucket: b, percent: m.percent })),
                  )
                  const goalLabel = rowSlices.length > 0
                    ? rowSlices.map((s) => goals.find((g) => g.id === s.bucket.goalId)?.name ?? s.bucket.name).filter((v, i, a) => a.indexOf(v) === i).join(', ')
                    : 'Unassigned'
                  const rowBroker = brokerDisplayName(row.broker)
                  return (
                    <button
                      key={row.id}
                      type="button"
                      className="gt-row"
                      onClick={() => {
                        haptics.tap()
                        const { action, name, returnToDetail } = folioPickerTarget
                        setFolioPickerTarget(null)
                        runFolioAction(action, row, name, returnToDetail)
                      }}
                    >
                      <span className="ic gt-ic-gold" aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M21.2 15.9A10 10 0 1 1 8 2.8M22 12A10 10 0 0 0 12 2v10h10Z" />
                        </svg>
                      </span>
                      <span className="main">
                        <b>{goalLabel}</b>
                        <span>
                          {rowBroker && <><span className="gt-broker-pill">{rowBroker}</span>{' '}</>}
                          Mutual Fund · {goalLabel} · Invested {inr(row.invested)}
                        </span>
                      </span>
                      <span className="amt">
                        <span className="gt-amt-label">Current value</span>
                        <b>{inr(row.currentValue)}</b>
                      </span>
                    </button>
                  )
                })}
              </div>
              <div className="gt-sheet-actions">
              <button
                type="button"
                className="gt-btn ghost"
                onClick={() => {
                  haptics.tap()
                  setFolioPickerTarget(null)
                }}
              >
                Cancel
              </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {brokerTagTarget &&
        portalIfActive(
          <div
            className="fixed inset-0 z-[100] flex items-end justify-center sm:items-center"
            role="dialog"
            aria-modal="true"
            aria-label="Edit broker tag"
          >
            <div
              className="fixed inset-0"
              style={{ background: 'rgba(4, 8, 18, 0.55)' }}
              onClick={() => {
                haptics.tap()
                setBrokerTagTarget(null)
              }}
            />
            <div
              className="gt-sheet-panel gt-sheet-px22 relative z-10 w-full max-w-[430px] overflow-y-auto px-[22px] pt-3"
              style={{
                background: 'var(--surface)',
                borderTop: '1px solid var(--border)',
                borderRadius: '32px 32px 0 0',
                maxHeight: '88vh',
                paddingBottom: 'calc(24px + env(safe-area-inset-bottom, 0px))',
                color: 'var(--text)',
              }}
            >
              <div style={{ width: 44, height: 5, borderRadius: 999, background: 'var(--border)', margin: '2px auto 16px' }} aria-hidden />
              <h3 className="text-[19px] font-bold tracking-tight" style={{ color: 'var(--text)' }}>
                Broker tag
              </h3>
              <p className="gt-sub mt-1">
                Tag where you bought {brokerTagTarget.name}. This tag applies to this folio only — other folios keep their own tags. CAS statements only include an advisor code when a platform reports one.
              </p>
              <div className="gt-chips" style={{ marginTop: 14 }}>
                {['Groww', 'INDmoney', 'Zerodha Coin', 'Kuvera', 'Paytm Money', 'ET Money', 'Direct'].map((b) => (
                  <button
                    key={b}
                    type="button"
                    className={brokerTagInput.trim().toLowerCase() === b.toLowerCase() ? 'on' : ''}
                    onClick={() => {
                      haptics.tap()
                      setBrokerTagInput(b)
                    }}
                  >
                    {b}
                  </button>
                ))}
              </div>
              <div className="gt-field">
                <label htmlFor="gtBrokerTagInput">Broker / platform name</label>
                <input
                  id="gtBrokerTagInput"
                  placeholder="e.g. Groww, INDmoney, Zerodha Coin"
                  value={brokerTagInput}
                  onChange={(e) => setBrokerTagInput(e.target.value)}
                />
              </div>
              <div className="gt-sheet-actions">
              <button
                type="button"
                className="gt-btn"
                onClick={() => {
                  const nextBroker = brokerTagInput.trim() || null
                  onUpdateHoldings(
                    holdings.map((x) => (brokerTagTarget.ids.includes(x.id) ? { ...x, broker: nextBroker } : x)),
                  )
                  haptics.success()
                  setBrokerTagTarget(null)
                }}
              >
                Save broker tag
              </button>
              <button
                type="button"
                className="gt-btn ghost"
                onClick={() => {
                  haptics.tap()
                  setBrokerTagTarget(null)
                }}
              >
                Cancel
              </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
      <EpfImportSheet
        open={epfImportOpen}
        holdings={holdings}
        goals={goals}
        buckets={buckets}
        onUpdateHoldings={onUpdateHoldings}
        onAddHolding={onAddHolding}
        onUpdateBuckets={onUpdateBuckets}
        onClose={() => setEpfImportOpen(false)}
      />
    </div>
  )
}
