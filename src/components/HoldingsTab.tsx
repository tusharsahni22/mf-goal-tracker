import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Allocations, AssetType, Bucket, Goal, Holding, InterestRatesConfig } from '../lib/types'
import { classifyHolding, dayChangeForHolding } from '../lib/analysis'
import { fmtDate, inr, inrShort, localDateString, pct, uid } from '../lib/format'
import { realXirr } from '../lib/cpi'
import { searchSchemes, type SchemeSearchResult } from '../lib/nav'
import { holdingTaxSplit } from '../lib/tax'
import { haptics } from '../lib/haptics'
import { brokerDisplayName } from '../lib/broker'
import { combineSameHoldings, countDuplicateGroups, normalizeFundKey } from '../lib/holdingsMerge'
import { rateStale, resolveInterestRates, updateRateEntry } from '../lib/rates'
import { ppfMaturityFromOpened, projectEpfValue, projectPpfValue } from './InterestRatesTab'
import {
  ASSET_TYPE_LABELS,
  fdMaturityValue,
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
import { Collapsible } from './Accordion'
import Explain from './Explain'
import { SegmentedSelect, SheetSelect } from './StyledSelect'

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

function formatHoldingXirr(xirr: number | null, h: Holding): string {
  if (xirrTooNew(h)) return ' · XIRR — (shows after 7 days)'
  if (xirr != null && Number.isFinite(xirr)) return ` · XIRR ${pct(xirr * 100, 1)}`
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
  const primary = items[0]
  const uan = primary?.accountNumber ?? ''
  const rate = defaultRate
  const serviceYears = primary?.epfServiceYears ?? 0
  const projected = projectEpfValue(balance, rate)
  const pensionMonthly = serviceYears > 0 ? Math.round((15000 * serviceYears) / 70) : null
  return { uan, rate, serviceYears, projected, pensionMonthly }
}

export default function HoldingsTab({
  holdings,
  goals,
  allocations,
  buckets,
  onUpdateAllocations,
  onUpdateHoldings,
  onCombineHoldings,
  onAddHolding,
  onRefreshHoldingNav,
  onManageBuckets,
  onPreviewTax,
  onImportCas,
  forceAdd,
  onForceAddConsumed,
  focusHoldingId,
  onFocusConsumed,
  cloudPreCombine,
  showZeroValue: showZeroValueProp,
  onToggleZeroValue,
  interestRates,
  onUpdateInterestRates,
  onOpenRates,
  fdTdsPref,
  onUpdateFdTdsPref,
}: {
  holdings: Holding[]
  goals: Goal[]
  allocations: Allocations
  /** Current buckets — snapshotted with the combine so undo restores the slices. */
  buckets: Bucket[]
  /** Only used by the combine-fallback path (App always passes onCombineHoldings). Goal splits live in buckets now. */
  onUpdateAllocations?: (a: Allocations) => void
  onUpdateHoldings: (h: Holding[]) => void
  onCombineHoldings?: (
    h: Holding[],
    a: Allocations,
    preCombine: { holdings: Holding[]; allocations: Allocations; buckets?: Bucket[] } | null,
    idMap?: Record<string, string>,
    restoreBuckets?: Bucket[],
  ) => void
  /** Add a holding; the app routes it into the chosen goal's bucket and fetches its NAV. */
  onAddHolding: (h: Holding, goalId?: string | null) => void
  /** Re-fetch the latest NAV for one holding (used for the pending-NAV retry and after linking a scheme). */
  onRefreshHoldingNav?: (holdingId: string) => void
  /** Jump to the Analysis tab's buckets — funds reach goals through buckets now. */
  onManageBuckets?: () => void
  onPreviewTax?: (holdingId: string) => void
  /** Jump to the Upload CAS tab (the "Needs your CAS" banner's button). */
  onImportCas?: () => void
  forceAdd?: boolean
  onForceAddConsumed?: () => void
  focusHoldingId?: string | null
  onFocusConsumed?: () => void
  cloudPreCombine?: { holdings: Holding[]; allocations: Allocations; buckets?: Bucket[] } | null
  showZeroValue?: boolean
  onToggleZeroValue?: () => void
  interestRates?: InterestRatesConfig
  onUpdateInterestRates?: (rates: InterestRatesConfig) => void
  onOpenRates?: () => void
  fdTdsPref?: { show: boolean; rate: 10 | 20 }
  onUpdateFdTdsPref?: (pref: { show: boolean; rate: 10 | 20 }) => void
}) {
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
  const [linkingId, setLinkingId] = useState<string | null>(null)
  const [linkQuery, setLinkQuery] = useState('')
  const [linkResults, setLinkResults] = useState<SchemeSearchResult[]>([])
  const [assignGoal, setAssignGoal] = useState('')
  const [expandedChart, setExpandedChart] = useState<string | null>(null)
  const [expandedOrders, setExpandedOrders] = useState<string | null>(null)
  /** The ONE expanded holding — collapsed rows expand one at a time. */
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const toggleHolding = (id: string) => {
    setExpandedId((cur) => (cur === id ? null : id))
    // Chart / orders are sub-sections of the expanded holding only.
    setExpandedChart(null)
    setExpandedOrders(null)
  }
  const [editingHoldingId, setEditingHoldingId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState<{ name: string; invested: string; currentValue: string; units: string }>({
    name: '',
    invested: '',
    currentValue: '',
    units: '',
  })
  const [newOrder, setNewOrder] = useState<{ date: string; kind: 'buy' | 'sell'; amount: string; units: string; note: string }>({
    date: localDateString(),
    kind: 'buy',
    amount: '',
    units: '',
    note: '',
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
  const [retryingId, setRetryingId] = useState<string | null>(null)
  const [assetType, setAssetType] = useState<AssetType>('mf')
  const [assetName, setAssetName] = useState('')
  const [assetRate, setAssetRate] = useState('7.1')
  const [assetCompounding, setAssetCompounding] = useState('4')
  const [assetMaturityDate, setAssetMaturityDate] = useState('')
  const [assetMonthly, setAssetMonthly] = useState('')
  const [assetYearly, setAssetYearly] = useState('')
  const [assetTenureMonths, setAssetTenureMonths] = useState('12')
  const [assetCurrentVal, setAssetCurrentVal] = useState('')
  const [assetStockPrice, setAssetStockPrice] = useState('')
  const [bankAccountType, setBankAccountType] = useState<'savings' | 'salary' | 'current' | 'sweep'>('savings')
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
  const [hasPreCombine, setHasPreCombine] = useState<boolean>(() => {
    try {
      return Boolean(localStorage.getItem('mf-goal-tracker-pre-combine'))
    } catch {
      return false
    }
  })
  const [listSearch, setListSearch] = useState('')
  const [listType, setListType] = useState<'all' | 'equity' | 'debt' | 'metal' | 'bank'>('all')
  const [listLink, setListLink] = useState<'all' | 'linked' | 'unassigned'>('all')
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
      if (listLink !== 'all') {
        const sourceIds = sourceIdsByPrimaryId.get(h.id) ?? [h.id]
        const linkedPct = buckets.reduce(
          (s, b) => s + b.members.filter((m) => sourceIds.includes(m.holdingId)).reduce((ms, m) => ms + m.percent, 0),
          0,
        )
        if (listLink === 'linked' && linkedPct <= 0) return false
        if (listLink === 'unassigned' && linkedPct >= 100) return false
      }
      if (!q) return true
      const broker = (brokerDisplayName(h.broker) ?? '').toLowerCase()
      return (
        h.name.toLowerCase().includes(q) ||
        (h.folio ?? '').toLowerCase().includes(q) ||
        broker.includes(q) ||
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
  }, [displayHoldings, sourceIdsByPrimaryId, buckets, listSearch, listType, listLink, listSort])

  const [activeAssetIdx, setActiveAssetIdx] = useState(0)
  const [openFundId, setOpenFundId] = useState<string | null>(null)
  const [openAssetScreenId, setOpenAssetScreenId] = useState<AssetType | null>(null)
  const [showHiddenMf, setShowHiddenMf] = useState(false)
  const [showHiddenAssetEntries, setShowHiddenAssetEntries] = useState(false)
  const [openMenuEntryId, setOpenMenuEntryId] = useState<string | null>(null)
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
  const [assetTenure, setAssetTenure] = useState('1')
  const [assetTenureUnit, setAssetTenureUnit] = useState<'months' | 'years'>('years')
  const [assetFormRate, setAssetFormRate] = useState('')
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

  // Totals mirror the Dashboard: pending-NAV holdings are excluded, and the
  // strip says so — never a total that silently mixes known + unknown values.
  const investedTotal = activeHoldings.reduce((s, h) => s + h.invested, 0)
  const pendingInvested = activeHoldings.filter((h) => h.valuePending).reduce((s, h) => s + h.invested, 0)
  const knownInvested = investedTotal - pendingInvested
  const currentTotal = activeHoldings.filter((h) => !h.valuePending).reduce((s, h) => s + h.currentValue, 0)
  const gainTotal = currentTotal - knownInvested
  const gainTotalPct = knownInvested > 0 ? (gainTotal / knownInvested) * 100 : 0
  const withUnits = activeHoldings.filter((h) => h.units != null).length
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
    const cur = openAssetScreenId ? `asset:${openAssetScreenId}` : openFundId ? `fund:${openFundId}` : null
    if (prevSubScreenRef.current === cur) return
    prevSubScreenRef.current = cur
    const raf = window.requestAnimationFrame(() => {
      const bodyEl = document.getElementById('gt-app-body')
      if (bodyEl) bodyEl.scrollTop = 0
      window.scrollTo(0, 0)
    })
    return () => window.cancelAnimationFrame(raf)
  }, [openFundId, openAssetScreenId])

  // Redirected from Today's change popup: open the dedicated Fund Detail or Asset Account view.
  useEffect(() => {
    if (!focusHoldingId) return
    const target = holdings.find((x) => x.id === focusHoldingId)
    if (target && (target.assetType ?? 'mf') !== 'mf') {
      setOpenFundId(null)
      setOpenAssetScreenId(target.assetType!)
    } else {
      setOpenAssetScreenId(null)
      setOpenFundId(focusHoldingId)
    }
    onFocusConsumed?.()
  }, [focusHoldingId, holdings, onFocusConsumed])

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

  const doSearch = async (q: string, forLink: string | null) => {
    if (q.trim().length < 3) return
    setSearching(true)
    setSearchError('')
    try {
      const r = await searchSchemes(q.trim())
      if (forLink) setLinkResults(r)
      else setResults(r)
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
    const inv = parseFloat(invested)
    if (!Number.isFinite(u) || u <= 0 || !Number.isFinite(inv) || inv < 0) return
    const id = uid('h')
    // Current value is NOT the invested amount — it is unknown until the NAV
    // arrives. The app marks it pending and fetches the NAV right away (see
    // App.handleAddHolding); the card shows "pending NAV" until then.
    onAddHolding(
      {
        id,
        name: picked.schemeName,
        schemeCode: picked.schemeCode,
        units: u,
        invested: inv,
        currentValue: inv,
        valuePending: true,
        snapshotDate: localDateString(),
        purchaseDate: mfFirstInvested || localDateString(),
        source: 'manual',
        nav: null,
        navDate: null,
      },
      goals.some((g) => g.id === assignGoal) ? assignGoal : null,
    )
    setShowAdd(false)
    setPicked(null)
    setUnits('')
    setInvested('')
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
        yearlyContribution: parseFloat(assetYearly) || undefined,
        tenureMonths: parseInt(assetTenureMonths, 10) || undefined,
        stockPrice: parseFloat(assetStockPrice) || undefined,
        bankAccountType: assetType === 'bank' ? bankAccountType : undefined,
        metalPurity: isMetal ? metalPurity : undefined,
        metalGrams: isMetal && grams > 0 ? grams : undefined,
        metalPricePerGram: isMetal && liveSpot > 0 ? liveSpot : undefined,
        metalPriceUpdatedAt: isMetal && liveMetals?.updatedAt ? liveMetals.updatedAt : undefined,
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
    <div className="space-y-6">
      {openFundId && !openAssetScreenId ? (() => {
        const h = displayHoldings.find((x) => x.id === openFundId) ?? holdings.find((x) => x.id === openFundId)
        if (!h) {
          setOpenFundId(null)
          return null
        }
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
        const xirr = pending ? null : realXirr(effectiveTxns, h.currentValue, localDateString())
        const sourceIds = sourceIdsByPrimaryId.get(h.id) ?? [h.id]
        const slices = buckets.flatMap((b) =>
          b.members.filter((m) => sourceIds.includes(m.holdingId)).map((m) => ({ bucket: b, percent: m.percent })),
        )
        const assignedPct = slices.reduce((s, x) => s + x.percent, 0)
        const via = brokerDisplayName(h.broker)
        const primaryGoal = slices[0] ? goals.find((g) => g.id === slices[0].bucket.goalId)?.name ?? slices[0].bucket.name : 'Unlinked'
        const txList = [...(h.transactions ?? [])].sort((a, b) => b.date.localeCompare(a.date))

        return (
          <div>
            <button
              type="button"
              className="gt-ppf-back"
              onClick={() => {
                haptics.tap()
                setOpenFundId(null)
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
                  {h.folio ? ` · folio …${h.folio.replace(/\s+/g, '').slice(-4)}` : ''}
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
                  {formatHoldingXirr(xirr, h)}
                </>
              )}
            </p>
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
                <small>{assignedPct > 0 ? `${Math.round(assignedPct)}% of this holding` : 'In Unassigned'}</small>
              </div>
              <div className="gt-kpi">
                <span>Today</span>
                <b style={{ fontSize: 16, color: dc ? (dc.amount >= 0 ? 'var(--green)' : 'var(--red)') : undefined }}>
                  {dc ? `${dc.amount >= 0 ? '+' : '−'}${inr(Math.abs(dc.amount))}` : '—'}
                </b>
                <small>{dc ? `${dc.pct >= 0 ? '+' : ''}${pct(dc.pct, 2)}` : '1-day change'}</small>
              </div>
            </div>

            {(h.transactions ?? []).length > 0 && <HoldingChart holding={h} />}

            <div className="gt-sec-head">
              <h3>Goal split</h3>
              {onManageBuckets && (
                <button type="button" className="gt-link" onClick={onManageBuckets}>
                  Edit
                </button>
              )}
            </div>
            {slices.length === 0 ? (
              <div className="gt-bar-row">
                <span className="bl">Unassigned</span>
                <span className="bt"><i style={{ width: '100%', background: 'var(--blue)' }} /></span>
                <span className="bv">100%</span>
              </div>
            ) : (
              <>
                {slices.map(({ bucket, percent }) => {
                  const goalName = goals.find((g) => g.id === bucket.goalId)?.name ?? bucket.name
                  return (
                    <div key={bucket.id} className="gt-bar-row">
                      <span className="bl">{goalName}</span>
                      <span className="bt"><i style={{ width: `${Math.min(100, percent)}%`, background: 'var(--primary)' }} /></span>
                      <span className="bv">{Math.round(percent)}%</span>
                    </div>
                  )
                })}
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
                    setOpenFundId(null)
                    onManageBuckets()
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
          No holdings yet. Add your first fund below, or import a Detailed CAS on the Upload tab —
          your holdings will appear here, ready to link to goals.
        </p>
      )}
      {/* Prototype Hero: Holdings */}
      {activeHoldings.length > 0 && (() => {
        const mfFolioSet = new Set<string>()
        let mfVal = 0
        let otherVal = 0
        for (const x of activeHoldings) {
          if (x.valuePending) continue
          if ((x.assetType ?? 'mf') === 'mf') {
            mfVal += x.currentValue
            if (x.folio) {
              for (const part of x.folio.split(',')) {
                const tr = part.trim()
                if (tr) mfFolioSet.add(tr)
              }
            }
          } else {
            otherVal += x.currentValue
          }
        }
        const otherParts = sortedOtherAssets.filter((a) => a.items.length > 0 && a.balance > 0)
        return (
          <div>
            <div className="gt-hero-label">
              Current value · {activeHoldings.length} holding{activeHoldings.length === 1 ? '' : 's'} · {mfFolioSet.size} folio{mfFolioSet.size === 1 ? '' : 's'}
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

      {/* Other assets swipeable carousel (sorted highest balance first) */}
      <div>
        <div className="gt-sec-head gt-asset-head" style={{ marginTop: 8 }}>
          <h3>Other assets</h3>
          <span className="gt-sub">Swipe left for more →</span>
        </div>
        <div
          ref={assetStripRef}
          className="gt-asset-strip"
          aria-label="Other assets — swipe left for PPF, Gold, Bank FD, RD, EPF and Stocks"
          onScroll={() => {
            const strip = assetStripRef.current
            if (!strip) return
            const firstCard = strip.children[0] as HTMLElement | undefined
            if (!firstCard) return
            const idx = Math.max(
              0,
              Math.min(
                sortedOtherAssets.length - 1,
                Math.round(strip.scrollLeft / (firstCard.offsetWidth + 12)),
              ),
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
                className="gt-asset-card"
                onClick={() => {
                  haptics.tap()
                  setShowHiddenAssetEntries(false)
                  setOpenMenuEntryId(null)
                  setOpenAssetScreenId(a.id)
                  document.getElementById('gt-app-body')?.scrollTo({ top: 0, behavior: 'auto' })
                }}
                aria-label={`${a.name} account, balance ${inr(a.balance)}. Tap to open.`}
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
                <span className="gt-asset-amt-label">
                  {a.id === 'fd' ? 'Principal' : a.id === 'rd' ? 'Amount paid' : 'Current value'}
                </span>
                <span className="gt-asset-amt">{inr(a.balance)}</span>
                {cardMeta && <span className="gt-asset-meta">{cardMeta}</span>}
                <span className="gt-asset-note">Separate from mutual funds</span>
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

      {/* Mutual funds sub-header + toggle rows: Combine same funds + Show ₹0 holdings */}
      {holdings.length > 0 && (
        <>
          <div className="gt-sec-head">
            <h3>
              Mutual funds · {displayHoldings.length} {combineView ? 'schemes' : 'holdings'}
              {zeroValueCount > 0 && showZeroValue ? ` · +${zeroValueCount} zero-value` : ''}
            </h3>
          </div>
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
                  ? 'No fully redeemed folios'
                  : showZeroValue
                    ? `${zeroValueCount} zero-value folio${zeroValueCount === 1 ? '' : 's'} shown`
                    : `${zeroValueCount} fully redeemed folio${zeroValueCount === 1 ? '' : 's'} hidden`}
              </span>
            </span>
            <button
              type="button"
              className={`gt-toggle ${showZeroValue ? 'on' : ''}`}
              onClick={toggleZeroValue}
              disabled={zeroValueCount === 0}
              aria-label="Show ₹0 holdings"
              aria-pressed={showZeroValue}
              style={{ opacity: zeroValueCount === 0 ? 0.45 : 1 }}
            />
          </div>
          {(cloudPreCombine || hasPreCombine) && (
            <div className="gt-row">
              <span className="main">
                <b>Combined folios saved</b>
                <span>Restore separate folio rows</span>
              </span>
              <button
                type="button"
                className="gt-btn small ghost"
                onClick={() => {
                  try {
                    const raw = localStorage.getItem('mf-goal-tracker-pre-combine')
                    const prev = cloudPreCombine ?? (raw ? (JSON.parse(raw) as { holdings: Holding[]; allocations: Allocations; buckets?: Bucket[] }) : null)
                    if (!prev) return
                    if (onCombineHoldings) {
                      onCombineHoldings(prev.holdings, prev.allocations, null, undefined, prev.buckets)
                    } else {
                      onUpdateHoldings(prev.holdings)
                      onUpdateAllocations?.(prev.allocations)
                    }
                    localStorage.removeItem('mf-goal-tracker-pre-combine')
                    setHasPreCombine(false)
                    haptics.tap()
                  } catch {
                    // ignore
                  }
                }}
              >
                Separate
              </button>
            </div>
          )}
        </div>
        </>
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
            {needsCasHoldings.length === 1 ? 'has' : 'have'} no units or purchase dates yet. Tap to import Detailed CAS →
          </p>
        </button>
      )}

      {showAdd && (
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--card-bg)] p-5 shadow-sm">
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
                  if (next === 'epf') setAssetRate(String(STATUTORY_RATES.epf.ratePct))
                  else if (next === 'ppf') setAssetRate(String(STATUTORY_RATES.ppf.ratePct))
                  else if (next === 'fd' || next === 'rd') setAssetRate('7.0')
                  else if (next === 'bank') setAssetRate('3.0')
                  else if (next === 'gold') setMetalPurity('24K')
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
                  onClick={() => doSearch(query, null)}
                  disabled={searching}
                  className="rounded-lg px-4 py-2 text-sm font-semibold disabled:opacity-50" style={{ background: 'var(--gradient-brand)', color: 'var(--on-primary)' }}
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
                      value={assetRate}
                      onChange={(e) => setAssetRate(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"
                    />
                  </label>
                )}
              </div>

              {assetType === 'bank' && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="text-xs font-medium text-[var(--muted)]">
                    Account type
                    <div className="mt-1">
                      <SegmentedSelect
                        value={bankAccountType}
                        options={[
                          { value: 'savings', label: 'Savings' },
                          { value: 'salary', label: 'Salary' },
                          { value: 'current', label: 'Current' },
                          { value: 'sweep', label: 'Sweep FD' },
                        ]}
                        onChange={(v) => setBankAccountType(v as 'savings' | 'salary' | 'current' | 'sweep')}
                        ariaLabel="Bank account type"
                      />
                    </div>
                  </div>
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
                        className="rounded-lg border px-3 py-2 text-xs font-semibold disabled:opacity-50"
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

              {assetType === 'fd' && Number(invested) > 0 && (
                <p className="text-xs font-medium text-[var(--text-secondary)]">
                  Projected maturity value:{' '}
                  {inr(
                    fdMaturityValue(
                      Number(invested),
                      Number(assetRate) || 0,
                      (Number(assetTenureMonths) || 12) / 12,
                      Number(assetCompounding) || 4,
                    ),
                  )}
                </p>
              )}
              {assetType === 'rd' && Number(assetMonthly) > 0 && (
                <p className="text-xs font-medium text-[var(--text-secondary)]">
                  Projected RD maturity:{' '}
                  {inr(
                    rdMaturityValue(
                      Number(assetMonthly),
                      Number(assetRate) || 0,
                      Number(assetTenureMonths) || 12,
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
                      ...goals.map((g) => ({ value: g.id, label: g.name })),
                    ]}
                    onChange={setAssignGoal}
                    label="Link to goal (optional)"
                    ariaLabel="Link to goal"
                  />
                </div>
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
                    ...goals.map((g) => ({ value: g.id, label: g.name })),
                  ]}
                  onChange={setAssignGoal}
                  label="Assign to goal (optional — adjust split afterwards)"
                  ariaLabel="Assign to goal"
                />
              </div>
            </div>
          )}
          {picked && (
            <div className="mt-4 grid gap-3 sm:grid-cols-4">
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
                Invested (₹)
                <input
                  type="number"
                  value={invested}
                  onChange={(e) => setInvested(e.target.value)}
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
              <div className="flex items-end">
                <button
                  onClick={submitAdd}
                  disabled={!units || !invested}
                  className="w-full rounded-lg px-4 py-2 text-sm font-semibold disabled:opacity-50" style={{ background: 'var(--gradient-brand)', color: 'var(--on-primary)' }}
                >
                  Add holding
                </button>
              </div>
              <p className="text-xs text-[var(--muted)] sm:col-span-4">
                XIRR shows after 7 days — a holding younger than that shows XIRR —.
              </p>
            </div>
          )}
        </div>
      )}

      {activeHoldings.length > 0 && (
        <>
          <div className="gt-search">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14Zm10 3-4.3-4.3" />
            </svg>
            <input
              type="search"
              value={listSearch}
              onChange={(e) => setListSearch(e.target.value)}
              placeholder="Search fund, folio…"
              aria-label="Search funds"
            />
          </div>
          <div className="gt-chips">
            {([
              ['all', 'All'],
              ['equity', 'Equity'],
              ['debt', 'Debt'],
              ['metal', 'Gold fund'],
            ] as const).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={listType === k ? 'on' : ''}
                onClick={() => {
                  haptics.tap()
                  setListType(k)
                }}
              >
                {label}
              </button>
            ))}
            <select
              value={listSort}
              onChange={(e) => setListSort(e.target.value as typeof listSort)}
              aria-label="Sort funds"
              style={{
                marginLeft: 'auto',
                background: 'var(--row)',
                border: '1px solid var(--border)',
                borderRadius: 999,
                padding: '9px 12px',
                fontWeight: 700,
                minHeight: 40,
                color: 'var(--text)',
              }}
            >
              <option value="current">Value</option>
              <option value="gain">Gain</option>
              <option value="gainPct">Gain %</option>
              <option value="invested">Invested</option>
              <option value="name">Name</option>
            </select>
          </div>
        </>
      )}

      {activeHoldings.length > 0 && filteredSortedHoldings.length === 0 && (
        <div className="gt-empty">
          <b>No funds match</b>
          Try a different search or category.
        </div>
      )}

      <div className="gt-rows">
        {filteredSortedHoldings.map((h) => {
          const isLinking = linkingId === h.id
          const pending = h.valuePending === true
          // Gain is meaningless while the value is pending (currentValue only
          // holds the invested amount as a storage placeholder) — never show it.
          const gain = pending ? 0 : h.currentValue - h.invested
          const gainPct = !pending && h.invested > 0 ? (gain / h.invested) * 100 : 0
          const dc = pending ? null : dayChangeForHolding(h)
          const effectiveTxns =
            h.transactions && h.transactions.length > 0
              ? h.transactions
              : h.purchaseDate && h.invested > 0
                ? [{ date: h.purchaseDate, amount: h.invested }]
                : []
          const xirr = pending ? null : realXirr(effectiveTxns, h.currentValue, localDateString())
          const sourceIds = sourceIdsByPrimaryId.get(h.id) ?? [h.id]
          const isCombinedRow = combineView && sourceIds.length > 1
          // Read-only bucket slices for this holding (buckets are the routing layer).
          const slices = buckets.flatMap((b) =>
            b.members.filter((m) => sourceIds.includes(m.holdingId)).map((m) => ({ bucket: b, percent: m.percent })),
          )
          const via = brokerDisplayName(h.broker)
          return (
            <div key={h.id} id={`holding-card-${h.id}`} className="gt-goal-item">
              <div className="gt-goal-row-wrap" style={{ alignItems: 'flex-start' }}>
                <div className="min-w-0 flex-1">
              <Collapsible
                open={expandedId === h.id}
                onToggle={() => {
                  haptics.tap()
                  if (expandedId === h.id) {
                    setExpandedId(null)
                  } else {
                    setOpenFundId(h.id)
                    document.getElementById('gt-app-body')?.scrollTo({ top: 0, behavior: 'auto' })
                  }
                }}
                ariaLabel={`${shortName(h.name)} — ${pending ? 'value pending NAV' : `current value ${inr(h.currentValue)}`}`}
                headerClassName="py-3"
                bodyClassName="pb-4 pt-1"
                hideChevron
                summary={
                  <span className="gt-row" style={{ borderTop: 0, padding: 0 }}>
                    <span className={`ic ${pending ? 'gt-ic-amber' : 'gt-ic-gold'}`} aria-hidden="true">
                      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21.2 15.9A10 10 0 1 1 8 2.8M22 12A10 10 0 0 0 12 2v10h10Z" />
                      </svg>
                    </span>
                    <span className="main">
                      <b>
                        {shortName(h.name)}
                        {via && <span className="gt-pill gt-pill-grey" style={{ marginLeft: 6 }}>{via}</span>}
                      </b>
                      <span>
                        {ASSET_TYPE_LABELS[h.assetType ?? 'mf'] ?? 'Mutual Fund'}
                        {!pending ? formatHoldingXirr(xirr, h) : ''}
                        {!pending && dc ? ` · Today ${dc.amount >= 0 ? '+' : '−'}${inr(Math.abs(dc.amount))}` : ''}
                      </span>
                    </span>
                    <span className="amt">
                      <b style={pending ? { color: 'var(--amber)' } : undefined}>
                        {pending ? '— pending NAV' : inr(h.currentValue)}
                      </b>
                      {!pending && (
                        <span style={{ color: gain >= 0 ? 'var(--green)' : 'var(--red)', fontWeight: 700 }}>
                          {gain >= 0 ? '+' : '−'}{inr(Math.abs(gain))}
                        </span>
                      )}
                    </span>
                  </span>
                }
              >
                {pending && (
                  <p className="mt-1 text-xs leading-relaxed text-[var(--amber)]">
                    Current value not known yet — the NAV has not loaded. It is not counted in
                    totals until then.{' '}
                    <button
                      type="button"
                      disabled={retryingId === h.id}
                      onClick={() => {
                        setRetryingId(h.id)
                        onRefreshHoldingNav?.(h.id)
                        window.setTimeout(() => setRetryingId((cur) => (cur === h.id ? null : cur)), 5000)
                      }}
                      className="font-semibold underline disabled:opacity-50"
                    >
                      {retryingId === h.id ? 'Retrying…' : 'Retry NAV'}
                    </button>
                  </p>
                )}
                <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-sm sm:grid-cols-3">
                  <div>
                    <dt className="text-[11px]" style={{ color: 'var(--text-2)' }}>Units</dt>
                    <dd className="font-semibold" style={{ color: 'var(--text)' }}>
                      {h.units != null ? h.units.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : 'Unknown'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px]" style={{ color: 'var(--text-2)' }}>NAV</dt>
                    <dd className="font-semibold" style={{ color: 'var(--text)' }}>
                      {h.nav != null ? (
                        <>₹{h.nav}{h.navDate ? ` (${h.navDate})` : ''}</>
                      ) : h.schemeCode ? (
                        'Not loaded yet'
                      ) : (
                        'NAV not linked'
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px]" style={{ color: 'var(--text-2)' }}>Invested</dt>
                    <dd className="font-semibold" style={{ color: 'var(--text)' }}>{inr(h.invested)}</dd>
                  </div>
                  <div>
                    <dt className="text-[11px]" style={{ color: 'var(--text-2)' }}>Current value</dt>
                    <dd className="font-semibold" style={{ color: 'var(--text)' }}>
                      {pending ? '— pending NAV' : inr(h.currentValue)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px]" style={{ color: 'var(--text-2)' }}>XIRR (yearly return)</dt>
                    <dd className="font-semibold" style={{ color: 'var(--text)' }}>
                      {xirr != null && Number.isFinite(xirr)
                        ? pct(xirr * 100)
                        : effectiveTxns.length === 0
                          ? 'Needs purchase dates'
                          : `${pct(gainPct)} abs. (short period)`}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px]" style={{ color: 'var(--text-2)' }}>Scheme</dt>
                    <dd className="font-semibold" style={{ color: 'var(--text)' }}>
                      {h.schemeCode ? `AMFI ${h.schemeCode}` : 'Not linked'}
                    </dd>
                  </div>
                </dl>
                <Explain label="What is XIRR?">
                  XIRR is your real yearly return — it looks at WHEN you put money in and took it
                  out, not just how much. It needs your purchase dates to calculate.
                </Explain>
                {(() => {
                  const via = brokerDisplayName(h.broker)
                  const at = h.assetType ?? 'mf'
                  const bits = [
                    via ? `via ${via}` : null,
                    at === 'bank' && h.bankAccountType ? `${h.bankAccountType} account` : null,
                    h.folio ? (at === 'bank' ? `A/c ••${h.folio}` : `Folio ${h.folio}`) : null,
                    (at === 'gold' || at === 'silver') && h.metalPurity ? `${h.metalPurity}` : null,
                    (at === 'gold' || at === 'silver') && h.metalGrams ? `${h.metalGrams}g` : null,
                    (at === 'gold' || at === 'silver') && h.purchaseDate ? `Bought ${fmtDate(h.purchaseDate)}` : null,
                    (at === 'gold' || at === 'silver') && h.metalPricePerGram ? `Live spot ${inr(Math.round(h.metalPricePerGram * metalPurityFactor(at, h.metalPurity)))}/g` : null,
                  ].filter(Boolean)
                  return bits.length > 0 ? (
                    <p className="mt-2 text-xs font-medium text-[var(--muted)]">{bits.join(' · ')}</p>
                  ) : null
                })()}
                <div className="mt-3 flex flex-wrap gap-2">
                  {h.schemeCode && (
                    <button
                      onClick={() => setExpandedChart(expandedChart === h.id ? null : h.id)}
                      className="rounded-lg border border-[var(--border-strong)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--input-bg)]"
                      aria-expanded={expandedChart === h.id}
                    >
                      {expandedChart === h.id ? 'Hide P&L / NAV chart' : 'Growth & P/L chart'}
                    </button>
                  )}
                  <button
                    onClick={() => setExpandedOrders(expandedOrders === h.id ? null : h.id)}
                    className="rounded-lg border border-[var(--border-strong)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--input-bg)]"
                    aria-expanded={expandedOrders === h.id}
                  >
                    {expandedOrders === h.id
                      ? 'Hide orders'
                      : `Orders & monthly (${(h.transactions ?? []).length})`}
                  </button>
                  {!isCombinedRow && (
                    <>
                      <button
                        onClick={() => {
                          if (editingHoldingId === h.id) {
                            setEditingHoldingId(null)
                          } else {
                            setEditingHoldingId(h.id)
                            setEditDraft({
                              name: h.name,
                              invested: String(h.invested),
                              currentValue: String(h.currentValue),
                              units: h.units != null ? String(h.units) : '',
                            })
                          }
                        }}
                        className="rounded-lg border border-[var(--border-strong)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--input-bg)]"
                      >
                        {editingHoldingId === h.id ? 'Cancel edit' : 'Edit asset'}
                      </button>
                      {!h.schemeCode && (
                        <button
                          onClick={() => { setLinkingId(isLinking ? null : h.id); setLinkResults([]); setLinkQuery('') }}
                          className="rounded-lg border border-[var(--border-strong)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--input-bg)]"
                        >
                          Link NAV scheme
                        </button>
                      )}
                      <button
                        onClick={() => setConfirmRemoveId(h.id)}
                        className="rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-[var(--rose-soft)]" style={{ borderColor: 'color-mix(in srgb, var(--error) 45%, transparent)', color: 'var(--error)' }}
                      >
                        Remove
                      </button>
                    </>
                  )}
                </div>
                {isCombinedRow && (
                  <p className="mt-2 text-xs text-[var(--muted)]">
                    Combined view ({sourceIds.length} folios) — tap &ldquo;Separate combined funds&rdquo; above to edit or remove individual folios. Goal &amp; bucket allocations stay separate per folio.
                  </p>
                )}

              {editingHoldingId === h.id && (
                <div className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--input-bg)] p-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
                    Manage asset details
                  </p>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    <label className="text-xs text-[var(--muted)]">
                      Name
                      <input
                        value={editDraft.name}
                        onChange={(e) => setEditDraft((d) => ({ ...d, name: e.target.value }))}
                        className="mt-1 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--card-bg)] px-2.5 py-1.5 text-sm"
                      />
                    </label>
                    <label className="text-xs text-[var(--muted)]">
                      Invested (₹)
                      <input
                        type="number"
                        value={editDraft.invested}
                        onChange={(e) => setEditDraft((d) => ({ ...d, invested: e.target.value }))}
                        className="mt-1 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--card-bg)] px-2.5 py-1.5 text-sm"
                      />
                    </label>
                    <label className="text-xs text-[var(--muted)]">
                      Current Value (₹)
                      <input
                        type="number"
                        value={editDraft.currentValue}
                        onChange={(e) => setEditDraft((d) => ({ ...d, currentValue: e.target.value }))}
                        className="mt-1 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--card-bg)] px-2.5 py-1.5 text-sm"
                      />
                    </label>
                    <label className="text-xs text-[var(--muted)]">
                      Units (optional)
                      <input
                        type="number"
                        step="any"
                        value={editDraft.units}
                        onChange={(e) => setEditDraft((d) => ({ ...d, units: e.target.value }))}
                        className="mt-1 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--card-bg)] px-2.5 py-1.5 text-sm"
                      />
                    </label>
                  </div>
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateHoldings(
                          holdings.map((x) =>
                            x.id === h.id
                              ? {
                                  ...x,
                                  name: editDraft.name.trim() || x.name,
                                  invested: Number(editDraft.invested) || 0,
                                  // A hand-entered value is known — it clears the pending flag.
                                  currentValue: Number(editDraft.currentValue) || 0,
                                  valuePending: false,
                                  units: editDraft.units.trim() ? Number(editDraft.units) || 0 : null,
                                }
                              : x,
                          ),
                        )
                        setEditingHoldingId(null)
                        haptics.success()
                      }}
                      className="rounded-lg px-3 py-1.5 text-xs font-semibold"
                      style={{ minHeight: 0, background: 'var(--gradient-brand)', color: 'var(--on-primary)' }}
                    >
                      Save asset
                    </button>
                  </div>
                </div>
              )}

              {expandedChart === h.id && <HoldingChart holding={h} />}

              {expandedOrders === h.id && (() => {
                const txns = [...(h.transactions ?? [])].sort((a, b) => b.date.localeCompare(a.date))
                const monthlyMap = new Map<string, { orders: number; added: number }>()
                for (const t of txns) {
                  const ym = t.date.slice(0, 7)
                  const cur = monthlyMap.get(ym) ?? { orders: 0, added: 0 }
                  cur.orders += 1
                  cur.added += t.amount
                  monthlyMap.set(ym, cur)
                }
                let running = 0
                const monthlyRows = [...monthlyMap.entries()]
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([ym, info]) => {
                    running += info.added
                    const label = new Date(`${ym}-01T00:00:00`).toLocaleDateString('en-IN', {
                      month: 'short',
                      year: 'numeric',
                    })
                    return { ym, label, orders: info.orders, added: info.added, cumulative: running }
                  })
                  .reverse()

                const addOrderToHolding = () => {
                  const rawAmt = parseFloat(newOrder.amount)
                  if (!newOrder.date || !Number.isFinite(rawAmt) || rawAmt <= 0) return
                  const signedAmt = newOrder.kind === 'sell' ? -Math.abs(rawAmt) : Math.abs(rawAmt)
                  const rawUnits = parseFloat(newOrder.units)
                  const signedUnits =
                    Number.isFinite(rawUnits) && rawUnits > 0
                      ? newOrder.kind === 'sell'
                        ? -Math.abs(rawUnits)
                        : Math.abs(rawUnits)
                      : null
                  const nextTxns = [
                    ...(h.transactions ?? []),
                    {
                      date: newOrder.date,
                      amount: signedAmt,
                      units: signedUnits,
                      description:
                        newOrder.note.trim() || (newOrder.kind === 'sell' ? 'Redemption (Manual)' : 'Purchase / SIP (Manual)'),
                    },
                  ]
                  onUpdateHoldings(
                    holdings.map((x) =>
                      x.id === h.id
                        ? {
                            ...x,
                            transactions: nextTxns,
                            invested: Math.max(0, x.invested + signedAmt),
                            currentValue: Math.max(0, x.currentValue + signedAmt),
                            units: signedUnits != null ? Math.max(0, (x.units ?? 0) + signedUnits) : x.units,
                          }
                        : x,
                    ),
                  )
                  setNewOrder({
                    date: localDateString(),
                    kind: 'buy',
                    amount: '',
                    units: '',
                    note: '',
                  })
                  haptics.success()
                }

                const deleteOrderFromHolding = (idxInSorted: number) => {
                  const target = txns[idxInSorted]
                  if (!target) return
                  const remaining = [...(h.transactions ?? [])]
                  const pos = remaining.findIndex(
                    (t) => t.date === target.date && t.amount === target.amount && t.description === target.description,
                  )
                  if (pos >= 0) remaining.splice(pos, 1)
                  onUpdateHoldings(
                    holdings.map((x) =>
                      x.id === h.id
                        ? {
                            ...x,
                            transactions: remaining,
                            invested: Math.max(0, x.invested - target.amount),
                            units:
                              target.units != null && x.units != null
                                ? Math.max(0, x.units - target.units)
                                : x.units,
                          }
                        : x,
                    ),
                  )
                }

                return (
                  <div className="mt-3 space-y-4 rounded-xl border border-[var(--border)] bg-[var(--input-bg)] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
                        Monthly Investment Breakdown &amp; All Orders (Latest → Oldest)
                      </p>
                      <span className="text-xs text-[var(--muted)]">
                        Total Invested: <strong className="text-[var(--text)]">{inr(h.invested)}</strong> · Current:{' '}
                        <strong className="text-[var(--text)]">{inr(h.currentValue)}</strong>
                      </span>
                    </div>

                    {monthlyRows.length > 0 ? (
                      <div>
                        <p className="mb-1.5 text-xs font-semibold text-[var(--text-secondary)]">Month-by-month additions</p>
                        <div className="max-h-60 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--card-bg)]">
                          {/* Mobile list */}
                          <div className="divide-y divide-[var(--border)] sm:hidden">
                            {monthlyRows.map((r) => (
                              <div key={r.ym} className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs">
                                <div className="min-w-0">
                                  <p className="font-semibold text-[var(--text)]">{r.label}</p>
                                  <p className="text-[11px] text-[var(--muted)]">
                                    {r.orders} {r.orders === 1 ? 'order' : 'orders'}
                                  </p>
                                </div>
                                <div className="shrink-0 text-right tabular-nums">
                                  <p className={`font-semibold whitespace-nowrap ${r.added >= 0 ? 'text-[var(--success)]' : 'text-[var(--error)]'}`}>
                                    {r.added >= 0 ? '+' : ''}{inr(r.added)}
                                  </p>
                                  <p className="text-[11px] text-[var(--muted)] whitespace-nowrap">
                                    Total {inr(r.cumulative)}
                                  </p>
                                </div>
                              </div>
                            ))}
                          </div>
                          {/* Desktop table */}
                          <div className="hidden overflow-x-auto sm:block">
                            <table className="w-full text-left text-xs">
                              <thead>
                                <tr className="border-b border-[var(--border)] text-[var(--muted)]">
                                  <th className="px-3 py-1.5 font-medium whitespace-nowrap">Month</th>
                                  <th className="px-3 py-1.5 font-medium whitespace-nowrap">Orders</th>
                                  <th className="px-3 py-1.5 font-medium whitespace-nowrap">Added in month</th>
                                  <th className="px-3 py-1.5 font-medium whitespace-nowrap">Cumulative invested</th>
                                </tr>
                              </thead>
                              <tbody>
                                {monthlyRows.map((r) => (
                                  <tr key={r.ym} className="border-b border-[var(--border)] last:border-0">
                                    <td className="px-3 py-1.5 font-medium whitespace-nowrap text-[var(--text)]">{r.label}</td>
                                    <td className="px-3 py-1.5 tabular-nums text-[var(--muted)]">{r.orders}</td>
                                    <td className={`px-3 py-1.5 font-semibold whitespace-nowrap tabular-nums ${r.added >= 0 ? 'text-[var(--success)]' : 'text-[var(--error)]'}`}>
                                      {r.added >= 0 ? '+' : ''}{inr(r.added)}
                                    </td>
                                    <td className="px-3 py-1.5 font-medium whitespace-nowrap tabular-nums text-[var(--text)]">{inr(r.cumulative)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs text-[var(--muted)]">
                        No individual orders recorded yet — add an order below.
                      </p>
                    )}

                    {txns.length > 0 && (
                      <div>
                        <p className="mb-1.5 text-xs font-semibold text-[var(--text-secondary)]">All orders ({txns.length})</p>
                        <div className="max-h-72 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--card-bg)]">
                          {/* Mobile list */}
                          <div className="divide-y divide-[var(--border)] sm:hidden">
                            {txns.map((t, idx) => (
                              <div key={`${t.date}-${idx}`} className="space-y-1 px-3 py-2.5 text-xs">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-medium whitespace-nowrap text-[var(--text)]">{fmtDate(t.date)}</span>
                                  <div className="flex items-center gap-2">
                                    <span className={`font-semibold whitespace-nowrap tabular-nums ${t.amount >= 0 ? 'text-[var(--text)]' : 'text-[var(--error)]'}`}>
                                      {t.amount >= 0 ? '+' : ''}{inr(t.amount)}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => deleteOrderFromHolding(idx)}
                                      className="min-h-0 rounded px-1.5 py-0.5 text-[var(--error)] hover:underline"
                                      title="Delete order"
                                      aria-label="Delete order"
                                    >
                                      ✕
                                    </button>
                                  </div>
                                </div>
                                <p className="text-[var(--text-secondary)] leading-snug">
                                  {t.description || (t.amount >= 0 ? 'Purchase' : 'Redemption')}
                                </p>
                                {(t.units != null || t.nav != null) && (
                                  <p className="text-[11px] text-[var(--muted)] tabular-nums">
                                    {t.units != null ? `Units: ${t.units.toLocaleString('en-IN', { maximumFractionDigits: 3 })}` : ''}
                                    {t.units != null && t.nav != null ? ' · ' : ''}
                                    {t.nav != null ? `NAV: ₹${t.nav.toFixed(2)}` : ''}
                                  </p>
                                )}
                              </div>
                            ))}
                          </div>
                          {/* Desktop table */}
                          <div className="hidden overflow-x-auto sm:block">
                            <table className="w-full text-left text-xs">
                              <thead>
                                <tr className="border-b border-[var(--border)] text-[var(--muted)]">
                                  <th className="px-3 py-1.5 font-medium whitespace-nowrap">Date</th>
                                  <th className="px-3 py-1.5 font-medium">Order / Description</th>
                                  <th className="px-3 py-1.5 font-medium whitespace-nowrap">Units</th>
                                  <th className="px-3 py-1.5 font-medium whitespace-nowrap">NAV</th>
                                  <th className="px-3 py-1.5 font-medium whitespace-nowrap">Amount</th>
                                  <th className="px-3 py-1.5 font-medium" />
                                </tr>
                              </thead>
                              <tbody>
                                {txns.map((t, idx) => (
                                  <tr key={`${t.date}-${idx}`} className="border-b border-[var(--border)] last:border-0">
                                    <td className="px-3 py-1.5 whitespace-nowrap text-[var(--text-secondary)]">{fmtDate(t.date)}</td>
                                    <td className="px-3 py-1.5 text-[var(--text-secondary)]">{t.description || (t.amount >= 0 ? 'Purchase' : 'Redemption')}</td>
                                    <td className="px-3 py-1.5 whitespace-nowrap tabular-nums text-[var(--muted)]">
                                      {t.units != null ? t.units.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '—'}
                                    </td>
                                    <td className="px-3 py-1.5 whitespace-nowrap tabular-nums text-[var(--muted)]">{t.nav != null ? `₹${t.nav.toFixed(2)}` : '—'}</td>
                                    <td className={`px-3 py-1.5 font-semibold whitespace-nowrap tabular-nums ${t.amount >= 0 ? 'text-[var(--text)]' : 'text-[var(--error)]'}`}>
                                      {t.amount >= 0 ? '+' : ''}{inr(t.amount)}
                                    </td>
                                    <td className="px-2 py-1.5 text-right">
                                      <button
                                        type="button"
                                        onClick={() => deleteOrderFromHolding(idx)}
                                        className="min-h-0 text-[var(--error)] hover:underline"
                                        title="Delete order"
                                        aria-label="Delete order"
                                      >
                                        ✕
                                      </button>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Add Buy / Sell / SIP order */}
                    <div className="border-t border-[var(--border)] pt-3">
                      <p className="mb-2 text-xs font-semibold text-[var(--text-secondary)]">+ Add Buy / Sell / SIP order</p>
                      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
                        <input
                          type="date"
                          value={newOrder.date}
                          onChange={(e) => setNewOrder((o) => ({ ...o, date: e.target.value }))}
                          className="rounded-lg border border-[var(--border-strong)] bg-[var(--card-bg)] px-2.5 py-1.5 text-xs"
                        />
                        <SegmentedSelect
                          value={newOrder.kind}
                          options={[
                            { value: 'buy', label: 'Buy / SIP (+)' },
                            { value: 'sell', label: 'Sell / Redeem (−)' },
                          ]}
                          onChange={(v) => setNewOrder((o) => ({ ...o, kind: v as 'buy' | 'sell' }))}
                          ariaLabel="Order type"
                        />
                        <input
                          type="number"
                          placeholder="Amount (₹)"
                          value={newOrder.amount}
                          onChange={(e) => setNewOrder((o) => ({ ...o, amount: e.target.value }))}
                          className="rounded-lg border border-[var(--border-strong)] bg-[var(--card-bg)] px-2.5 py-1.5 text-xs"
                        />
                        <input
                          type="number"
                          step="any"
                          placeholder="Units (optional)"
                          value={newOrder.units}
                          onChange={(e) => setNewOrder((o) => ({ ...o, units: e.target.value }))}
                          className="rounded-lg border border-[var(--border-strong)] bg-[var(--card-bg)] px-2.5 py-1.5 text-xs"
                        />
                        <div className="flex gap-2">
                          <input
                            placeholder="Note (e.g. Monthly SIP)"
                            value={newOrder.note}
                            onChange={(e) => setNewOrder((o) => ({ ...o, note: e.target.value }))}
                            className="min-w-0 flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--card-bg)] px-2.5 py-1.5 text-xs"
                          />
                          <button
                            type="button"
                            onClick={addOrderToHolding}
                            className="shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold"
                            style={{ minHeight: 0, background: 'var(--gradient-brand)', color: 'var(--on-primary)' }}
                          >
                            Add
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                )
              })()}

              {/* Tax if you sell today — from CAS purchase dates (FIFO). Estimate, not tax advice. */}
              {(() => {
                const tax = holdingTaxSplit(h)
                if (!tax.hasTransactions) {
                  return (
                    <p className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm leading-relaxed text-[var(--muted)]">
                      Tax if you sell: without purchase dates we can&rsquo;t split your gain into
                      short-term and long-term.
                    </p>
                  )
                }
                return (
                  <div className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm leading-relaxed text-[var(--text-secondary)]">
                    <p>
                      <strong className="text-[var(--text)]">Tax if you sell all {tax.units.toLocaleString('en-IN', { maximumFractionDigits: 2 })} units today</strong>
                      {' '}({inr(tax.currentValue)}): gain {inr(tax.totalGain)} —{' '}
                      {tax.type === 'debt' ? (
                        <>all taxed at your slab rate (debt funds have no long-term benefit for units bought after Apr 2023). Set your slab in Redeem preview to see the amount.</>
                      ) : (
                        <>
                          {inr(Math.max(0, tax.stcgGain))} short-term (held under 12 months, taxed at 20%) +{' '}
                          {inr(Math.max(0, tax.ltcgGain))} long-term (held over 12 months, taxed at 12.5% after the ₹1.25L yearly exemption).{' '}
                          Estimated tax about <strong className="text-[var(--text)]">{inr(tax.totalTax)}</strong> — you keep about{' '}
                          <strong className="text-[var(--text)]">{inr(tax.netAfterTax)}</strong>.
                        </>
                      )}
                      {tax.oldestLotDate && (
                        <span className="text-[var(--muted)]"> Oldest units bought {fmtDate(tax.oldestLotDate)}.</span>
                      )}
                    </p>
                    {onPreviewTax && (
                      <button
                        onClick={() => onPreviewTax(h.id)}
                        className="mt-2 rounded-lg px-3 py-1.5 text-xs font-semibold" style={{ background: 'var(--gradient-brand)', color: 'var(--on-primary)' }}
                      >
                        Preview a redemption
                      </button>
                    )}
                  </div>
                )
              })()}

              {isLinking && (
                <div className="mt-3 rounded-xl bg-[var(--input-bg)] p-3">
                  <div className="flex gap-2">
                    <input
                      value={linkQuery}
                      onChange={(e) => setLinkQuery(e.target.value)}
                      placeholder="Search scheme name, e.g. SBI Gold Fund"
                      className="flex-1 rounded-lg border border-[var(--border-strong)] px-3 py-2 text-sm"
                    />
                    <button
                      onClick={() => doSearch(linkQuery, h.id)}
                      className="rounded-lg px-3 py-2 text-sm font-semibold" style={{ background: 'var(--gradient-brand)', color: 'var(--on-primary)' }}
                    >
                      Search
                    </button>
                  </div>
                  {linkResults.length > 0 && (
                    <ul className="mt-2 divide-y divide-[var(--border)] rounded-lg border border-[var(--border)] bg-[var(--card-bg)]">
                      {linkResults.map((r) => (
                        <li key={r.schemeCode}>
                          <button
                            onClick={() => {
                              onUpdateHoldings(holdings.map((x) => (x.id === h.id ? { ...x, schemeCode: r.schemeCode, name: r.schemeName } : x)))
                              setLinkingId(null)
                              // Fetch the NAV right away so the linked fund gets a real value.
                              onRefreshHoldingNav?.(h.id)
                            }}
                            className="block w-full px-3 py-2 text-left text-sm hover:bg-[var(--accent-soft)]"
                          >
                            {r.schemeName} <span className="text-xs text-[var(--muted)]">· AMFI {r.schemeCode}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              <div className="mt-4 rounded-xl bg-[var(--input-bg)] p-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
                  Which buckets hold this fund?
                </p>
                {slices.length === 0 ? (
                  <p className="mt-1 text-sm leading-relaxed text-[var(--text-secondary)]">
                    Not in any bucket yet — its value sits in Unassigned.
                  </p>
                ) : (
                  <ul className="mt-1 space-y-1 text-sm leading-relaxed text-[var(--text-secondary)]">
                    {slices.map(({ bucket, percent }) => {
                      const goal = goals.find((g) => g.id === bucket.goalId)
                      return (
                        <li key={bucket.id}>
                          {percent}% in {bucket.name}
                          {goal ? ` → ${goal.name}` : ' · no goal, just a group'}
                        </li>
                      )
                    })}
                  </ul>
                )}
                <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">
                  Funds reach goals through buckets now — one place to split a fund across
                  goals, so the split can never disagree with the goal totals.
                </p>
                {onManageBuckets && (
                  <button
                    type="button"
                    onClick={onManageBuckets}
                    className="mt-2 rounded-lg px-3 py-1.5 text-xs font-semibold" style={{ background: 'var(--gradient-brand)', color: 'var(--on-primary)' }}
                  >
                    Manage buckets →
                  </button>
                )}
              </div>
              </Collapsible>
                </div>
                <div className="gt-kebab-wrap" style={{ paddingTop: 10 }}>
                  <button
                    type="button"
                    className="gt-kebab-btn"
                    aria-label={`More actions for ${shortName(h.name)}`}
                    aria-haspopup="menu"
                    aria-expanded={openMenuHoldingId === h.id}
                    onClick={(e) => {
                      haptics.tap()
                      const rect = e.currentTarget.getBoundingClientRect()
                      const scroller = document.getElementById('gt-app-body')
                      const bottomLimit = scroller ? scroller.getBoundingClientRect().bottom - 8 : window.innerHeight - 80
                      setHoldingMenuUp(rect.bottom + 180 > bottomLimit)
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
                    <div className={`gt-goal-menu${holdingMenuUp ? ' up' : ''}`} role="menu" aria-label={`${shortName(h.name)} actions`}>
                      {onPreviewTax && (h.transactions ?? []).length > 0 && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            haptics.tap()
                            setOpenMenuHoldingId(null)
                            onPreviewTax(h.id)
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
                          setBrokerTagInput(via ?? '')
                          setBrokerTagTarget({ ids: sourceIds, name: shortName(h.name) })
                        }}
                      >
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8ZM7 7h.01" />
                        </svg>
                        Broker tag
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
        {hiddenMfHoldings.length > 0 && (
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
                          <b>{shortName(h.name)}</b>
                          <span>{h.folio ? `Folio …${h.folio.replace(/\s+/g, '').slice(-4)} · ` : ''}Hidden</span>
                        </span>
                        <span className="amt">
                          <b>{inr(h.currentValue)}</b>
                          <span className={gain >= 0 ? 'gt-gain-pos' : 'gt-gain-neg'}>
                            {gain >= 0 ? '+' : '−'}{inr(Math.abs(gain))}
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
                          onClick={() => {
                            haptics.tap()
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
                          <div className="gt-goal-menu up" role="menu">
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
        </>
      ) : (() => {
        const asset = sortedOtherAssets.find((a) => a.id === openAssetScreenId)
        if (!asset) return null
        const gain = asset.balance - asset.invested
        const kpi2Label = asset.id === 'stock' || asset.id === 'gold' ? 'Gain' : 'Interest earned'
        const kpi2Sub = asset.id === 'stock' || asset.id === 'gold' ? 'Current value minus invested' : asset.id === 'ppf' || asset.id === 'epf' ? 'Credited to the account' : 'Credited by the bank'
        const hasMultipleOpts = asset.id !== 'stock'
        const allAssetItems = [...asset.items, ...asset.hiddenItems]
        const assetTxns = allAssetItems
          .flatMap((it) => (it.transactions ?? []).map((tx) => ({ ...tx, holdingName: it.name })))
          .sort((a, b) => b.date.localeCompare(a.date))

        const ppfInfo = asset.id === 'ppf' ? ppfAccountInfo(allAssetItems, asset.balance, resolvedRates.ppf.rate) : null
        const epfInfo = asset.id === 'epf' ? epfAccountInfo(allAssetItems, asset.balance, resolvedRates.epf.rate) : null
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
          const entryXirr = realXirr(txnsForXirr, e.currentValue, localDateString())
          const xirrTxt = xirrTooNew(e)
            ? ' · XIRR — (shows after 7 days)'
            : entryXirr != null && entryXirr * 100 > -90
              ? ` · XIRR ${pct(entryXirr * 100, 1)}`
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
                      {eg >= 0 ? '+' : '−'}{inr(Math.abs(eg))}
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
                    onClick={() => {
                      haptics.tap()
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
                    <div className="gt-goal-menu" role="menu" aria-label={`${e.name} actions`}>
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
          <div>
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
            <div className="gt-hero-label" style={{ marginTop: 14, marginBottom: 2 }}>
              {asset.id === 'fd' ? 'Principal' : asset.id === 'rd' ? 'Amount paid' : 'Current value'}
            </div>
            <div className="gt-hero-num" style={{ marginTop: 0 }}>{inr(asset.balance)}</div>
            <p className="gt-sub" style={{ marginTop: 8 }}>
              {asset.items.length > 0 || assetTxns.length > 0
                ? `Total invested ${inr(asset.invested)} · ${kpi2Label.toLowerCase()} ${gain >= 0 ? '+' : '−'}${inr(Math.abs(gain))}`
                : 'No transactions yet — add an entry or transaction below.'}
            </p>
            <div className="gt-kpi-pair">
              <div className="gt-kpi">
                <span>Total invested</span>
                <b>{inr(asset.invested)}</b>
                <small>{asset.id === 'ppf' ? 'Deposits you made' : 'Money you put in'}</small>
              </div>
              <div className="gt-kpi">
                <span>{kpi2Label}</span>
                <b>{gain >= 0 ? '+' : '−'}{inr(Math.abs(gain))}</b>
                <small>{kpi2Sub}</small>
              </div>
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
                        The PPF rate was last checked {fmtDate(resolvedRates.ppf.lastChecked)} and its next review (~{fmtDate(resolvedRates.ppf.nextReview)}) has passed. Tap to update it in Interest rates.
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
                    <label className="gt-field-label" htmlFor="gtPpfPlanned">Planned yearly deposit (₹, optional)</label>
                    <div className="gt-inline-field">
                      <input
                        id="gtPpfPlanned"
                        inputMode="numeric"
                        placeholder={ppfInfo.plannedYearly > 0 ? ppfInfo.plannedYearly.toLocaleString('en-IN') : 'e.g. 60,000'}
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
              const primaryEpf = allAssetItems[0]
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
                    <span className="gt-sub">Single EPF account</span>
                  </div>
                  {rateStale(resolvedRates.epf) && (
                    <button type="button" className="gt-banner amber" onClick={() => onOpenRates?.()}>
                      <b>Rate may be revised — check and update</b>
                      <p>
                        The EPF rate was last checked {fmtDate(resolvedRates.epf.lastChecked)} and its next review (~{fmtDate(resolvedRates.epf.nextReview)}) has passed. Tap to update it in Interest rates.
                      </p>
                    </button>
                  )}
                  <div className="gt-acct-panel">
                    <div className="gt-row">
                      <span className="main">
                        <b>UAN</b>
                        <span>Optional · shown masked</span>
                      </span>
                      <span className="amt"><b>{epfInfo.uan ? maskTail(epfInfo.uan) : 'Not added'}</b></span>
                    </div>
                    <div className="gt-row">
                      <span className="main">
                        <b>Interest rate</b>
                        <span>{resolvedRates.epf.asOf} · last checked {fmtDate(resolvedRates.epf.lastChecked)} · edit in Interest rates</span>
                      </span>
                      <span className="amt"><b>{epfInfo.rate}% p.a.</b></span>
                    </div>
                    <div className="gt-row">
                      <span className="main">
                        <b>Projected value at age 58</b>
                        <span>In 2058, at {epfInfo.rate}% p.a.</span>
                      </span>
                      <span className="amt"><b>{epfInfo.projected != null ? inr(epfInfo.projected) : '—'}</b></span>
                    </div>
                    <p className="gt-proj-note">Projection — today&apos;s balance only, future contributions not included.</p>
                    <div className="gt-row">
                      <span className="main">
                        <b>Pension (EPS) estimate</b>
                        <span>
                          {epfInfo.pensionMonthly != null
                            ? `Estimate · (₹15,000 × ${epfInfo.serviceYears} years of service) / 70`
                            : 'Enter years of service below to estimate it'}
                        </span>
                      </span>
                      <span className="amt"><b>{epfInfo.pensionMonthly != null ? `${inr(epfInfo.pensionMonthly)}/month` : '—'}</b></span>
                    </div>
                    <label className="gt-field-label" htmlFor="gtEpfServiceYears">Years of service</label>
                    <div className="gt-inline-field">
                      <input
                        id="gtEpfServiceYears"
                        inputMode="decimal"
                        placeholder={epfInfo.serviceYears > 0 ? String(epfInfo.serviceYears) : 'e.g. 10'}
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
                        }}
                      >
                        Save
                      </button>
                    </div>
                    <p className="gt-proj-note">
                      Pension is separate — the projection above is the EPF balance only. Estimate uses the ₹15,000 wage ceiling: monthly pension ≈ (₹15,000 × years of service) / 70.
                    </p>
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
                      <button type="button" className="gt-btn ghost" onClick={() => { haptics.tap(); onOpenRates() }}>
                        Edit interest rates
                      </button>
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
                        <span>{anyPayout ? 'Payout FD interest is paid out during the tenure, not at maturity' : 'Principal + interest at maturity'}</span>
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
                setAssetTenure(asset.id === 'fd' ? '1' : '12')
                setAssetTenureUnit(asset.id === 'fd' ? 'years' : 'months')
                setAssetFormRate(asset.id === 'fd' ? '7.1' : asset.id === 'rd' ? '6.5' : '')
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
            <div className="gt-asset-actions">
              <button
                type="button"
                className="gt-btn ghost"
                disabled={asset.balance <= 0}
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
              <button
                type="button"
                className="gt-btn ghost"
                style={{ color: 'var(--red)' }}
                onClick={() => {
                  haptics.tap()
                  setConfirmRemoveAssetId(asset.id)
                }}
              >
                Remove {asset.name}
              </button>
            </div>

            <div className="gt-sec-head">
              <h3>Entries</h3>
              <span className="gt-sub">{asset.items.length} shown</span>
            </div>
            {asset.items.length === 0 && asset.hiddenItems.length === 0 ? (
              <div className="gt-empty">
                <b>No entries yet</b>
                Add a transaction to create the first entry.
              </div>
            ) : (
              <div className="gt-rows">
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
            </div>
            {assetTxns.length === 0 ? (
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
        return createPortal(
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
              className="gt-sheet-panel relative z-10 w-full max-w-[430px] overflow-y-auto px-[22px] pt-3"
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
              <button
                type="button"
                className="gt-btn"
                disabled={!canWithdraw}
                onClick={handleWithdraw}
              >
                Withdraw
              </button>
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

        return createPortal(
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
              className="gt-sheet-panel relative z-10 w-full max-w-[430px] overflow-y-auto px-[22px] pt-3"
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
                  <div className="gt-hero-label">{asset.sub} · {asset.id === 'fd' ? 'Principal' : asset.id === 'rd' ? 'Amount paid' : 'Current value'}</div>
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
                  <button
                    type="button"
                    className="gt-btn"
                    disabled={parsedTxnAmt <= 0}
                    onClick={saveAssetTransaction}
                  >
                    {activeOption.label.replace('Add ', 'Save ')}
                  </button>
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

        return createPortal(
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
              className="gt-sheet-panel relative z-10 w-full max-w-[430px] overflow-y-auto px-[22px] pt-3"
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
          </div>,
          document.body,
        )
      })()}

      {brokerTagTarget &&
        createPortal(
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
              className="gt-sheet-panel relative z-10 w-full max-w-[430px] overflow-y-auto px-[22px] pt-3"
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
                Tag where you bought {brokerTagTarget.name}. CAS statements only include an advisor code when a platform reports one.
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
          </div>,
          document.body,
        )}
    </div>
  )
}
