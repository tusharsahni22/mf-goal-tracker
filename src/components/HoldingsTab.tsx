import { useEffect, useMemo, useState } from 'react'
import type { Allocations, AssetType, Bucket, Goal, Holding } from '../lib/types'
import { classifyHolding, dayChangeForHolding } from '../lib/analysis'
import { fmtDate, inr, inrShort, localDateString, pct, uid } from '../lib/format'
import { realXirr } from '../lib/cpi'
import { searchSchemes, type SchemeSearchResult } from '../lib/nav'
import { holdingTaxSplit } from '../lib/tax'
import { haptics } from '../lib/haptics'
import { brokerDisplayName } from '../lib/broker'
import { combineSameHoldings, countDuplicateGroups } from '../lib/holdingsMerge'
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
}) {
  // First run (no holdings): show the add form straight away.
  const [showAdd, setShowAdd] = useState(holdings.length === 0)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<SchemeSearchResult[]>([])
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [picked, setPicked] = useState<SchemeSearchResult | null>(null)
  const [units, setUnits] = useState('')
  const [invested, setInvested] = useState('')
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
    () => (showZeroValue ? holdings : holdings.filter((h) => h.valuePending || Math.round(h.currentValue) > 0)),
    [holdings, showZeroValue],
  )

  const duplicateGroupCount = useMemo(() => countDuplicateGroups(activeHoldings), [activeHoldings])
  const combinedPreview = useMemo(
    () => (combineView && duplicateGroupCount > 0 ? combineSameHoldings(activeHoldings, allocations, goals) : null),
    [combineView, duplicateGroupCount, activeHoldings, allocations, goals],
  )
  const displayHoldings = combinedPreview ? combinedPreview.holdings : activeHoldings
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

  const [filtersOpen, setFiltersOpen] = useState(false)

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

  // Redirected from Today's change popup: expand chart/orders and scroll to the fund card.
  useEffect(() => {
    if (!focusHoldingId) return
    setExpandedId(focusHoldingId)
    setExpandedChart(focusHoldingId)
    setExpandedOrders(focusHoldingId)
    window.setTimeout(() => {
      document.getElementById(`holding-card-${focusHoldingId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 80)
    onFocusConsumed?.()
  }, [focusHoldingId, onFocusConsumed])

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
      {holdings.length === 0 && (
        <p className="rounded-xl border px-4 py-3 text-sm leading-relaxed" style={{ borderColor: 'var(--accent-border)', background: 'var(--accent-soft)', color: 'var(--text)' }}>
          No holdings yet. Add your first fund below, or import a Detailed CAS on the Upload tab —
          your holdings will appear here, ready to link to goals.
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-[var(--text)]">Holdings &amp; goal linking</h2>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          {holdings.length > 0 && (
            <button
              type="button"
              onClick={toggleZeroValue}
              aria-pressed={showZeroValue}
              disabled={zeroValueCount === 0}
              className="w-full rounded-lg border px-3 py-2 text-center text-xs font-semibold transition hover:bg-[var(--input-bg)] disabled:opacity-50 sm:w-auto"
              style={
                showZeroValue
                  ? { borderColor: 'var(--primary)', background: 'var(--accent-soft)', color: 'var(--primary)' }
                  : { borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' }
              }
            >
              {showZeroValue ? `Hide ₹0 funds (${zeroValueCount})` : `Show ₹0 funds (${zeroValueCount})`}
            </button>
          )}
          {duplicateGroupCount > 0 && (
            <button
              type="button"
              onClick={toggleCombineView}
              aria-pressed={combineView}
              className="w-full rounded-lg border border-[var(--border-strong)] px-3 py-2 text-center text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--input-bg)] sm:w-auto"
              style={combineView ? { borderColor: 'var(--primary)', color: 'var(--primary)' } : undefined}
            >
              {combineView
                ? 'Separate combined funds'
                : `Combine same funds — ${duplicateGroupCount} ${duplicateGroupCount === 1 ? 'group' : 'groups'}`}
            </button>
          )}
          {(cloudPreCombine || hasPreCombine) && (
            <button
              type="button"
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
              className="w-full rounded-lg border border-[var(--border-strong)] px-3 py-2 text-center text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--input-bg)] sm:w-auto"
            >
              Separate combined funds (Undo)
            </button>
          )}
          <button
            onClick={() => setShowAdd((v) => !v)}
            className="w-full rounded-lg px-4 py-2 text-sm font-semibold shadow-sm sm:w-auto" style={{ background: 'var(--gradient-brand)', color: 'var(--on-primary)' }}
          >
            + Add holding manually
          </button>
        </div>
      </div>

      {needsCasHoldings.length > 0 && (
        <div
          className="rounded-2xl px-4 py-3"
          style={{ background: 'var(--amber-soft)', border: '1px solid var(--amber)' }}
        >
          <p className="text-sm font-semibold" style={{ color: 'var(--text)' }}>
            Needs your CAS
          </p>
          <p className="mt-0.5 text-xs leading-relaxed" style={{ color: 'var(--text-2)' }}>
            {needsCasHoldings.length} fund{needsCasHoldings.length === 1 ? '' : 's'}{' '}
            {needsCasHoldings.length === 1 ? 'has' : 'have'} no units or purchase dates yet, so
            exact values, tax splits and order history can&rsquo;t be shown for{' '}
            {needsCasHoldings.length === 1 ? 'it' : 'them'}. Import a Detailed CAS on the Upload
            tab to fill them in.
          </p>
          {onImportCas && (
            <button type="button" onClick={onImportCas} className="btn-primary mt-2 text-sm">
              Upload CAS
            </button>
          )}
        </div>
      )}

      {activeHoldings.length > 0 && (
        <div
          className="grid grid-cols-3 gap-2 rounded-2xl px-4 py-3"
          style={{ background: 'var(--card)', border: '1px solid var(--border)' }}
        >
          <div className="min-w-0">
            <p className="text-[11px]" style={{ color: 'var(--text-2)' }}>Invested</p>
            <p className="truncate text-sm font-bold" style={{ color: 'var(--text)' }}>{inr(investedTotal)}</p>
          </div>
          <div className="min-w-0">
            <p className="text-[11px]" style={{ color: 'var(--text-2)' }}>Current value</p>
            <p className="truncate text-sm font-bold" style={{ color: 'var(--text)' }}>{inr(currentTotal)}</p>
            {pendingInvested > 0 && (
              <p className="mt-0.5 text-[11px] leading-snug" style={{ color: 'var(--amber)' }}>
                Known value only — {inr(pendingInvested)} pending NAV ({withUnits} of {activeHoldings.length} have units)
              </p>
            )}
          </div>
          <div className="min-w-0">
            <p className="text-[11px]" style={{ color: 'var(--text-2)' }}>Gain / loss</p>
            <p className="truncate text-sm font-bold" style={{ color: gainTotal >= 0 ? 'var(--green)' : 'var(--rose)' }}>
              {gainTotal >= 0 ? '+' : ''}{inr(gainTotal)}
            </p>
            <p className="text-xs font-semibold" style={{ color: gainTotal >= 0 ? 'var(--green)' : 'var(--rose)' }}>
              ({gainTotal >= 0 ? '+' : ''}{pct(gainTotalPct)})
            </p>
          </div>
        </div>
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
            <div className="mt-4 grid gap-3 sm:grid-cols-3">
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
              <div className="flex items-end">
                <button
                  onClick={submitAdd}
                  disabled={!units || !invested}
                  className="w-full rounded-lg px-4 py-2 text-sm font-semibold disabled:opacity-50" style={{ background: 'var(--gradient-brand)', color: 'var(--on-primary)' }}
                >
                  Add holding
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {activeHoldings.length > 0 && (
        <div className="space-y-2 rounded-2xl border border-[var(--border)] bg-[var(--card-bg)] px-4 py-3 shadow-sm">
          {/* Mobile compact bar: search + Filters toggle + count */}
          <div className="flex items-center gap-2 sm:hidden">
            <input
              type="search"
              value={listSearch}
              onChange={(e) => setListSearch(e.target.value)}
              placeholder="Search fund, folio…"
              className="min-w-0 flex-1 rounded-full border px-3 py-1 text-xs"
            />
            <button
              type="button"
              onClick={() => setFiltersOpen((v) => !v)}
              aria-expanded={filtersOpen}
              className="min-h-0 shrink-0 rounded-full border border-[var(--border-strong)] px-3 py-1 text-xs font-semibold text-[var(--text-secondary)]"
            >
              Filters{(listType !== 'all' || listLink !== 'all') ? ` (${(listType !== 'all' ? 1 : 0) + (listLink !== 'all' ? 1 : 0)})` : ''} {filtersOpen ? '▴' : '▾'}
            </button>
            <span className="shrink-0 text-[11px] text-[var(--muted)]">
              {filteredSortedHoldings.length} of {displayHoldings.length} funds
            </span>
          </div>

          <div className={`${filtersOpen ? 'flex' : 'hidden'} flex-wrap items-center justify-between gap-2 sm:flex`}>
            <div className="flex flex-wrap items-center gap-1.5">
              {([
                ['all', 'All'],
                ['equity', 'Equity'],
                ['debt', 'Debt'],
                ['metal', 'Metal'],
                ['bank', 'Bank'],
              ] as const).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setListType(k)}
                  className="rounded-full border px-2.5 py-1 text-xs font-semibold transition"
                  style={
                    listType === k
                      ? { borderColor: 'var(--primary)', background: 'var(--primary)', color: 'var(--on-primary)' }
                      : { borderColor: 'var(--border)', color: 'var(--text-secondary)' }
                  }
                >
                  {label}
                </button>
              ))}
              <span className="mx-1 hidden h-4 w-px bg-[var(--border)] sm:inline-block" aria-hidden />
              {([
                ['all', 'All links'],
                ['linked', 'Linked'],
                ['unassigned', 'Unassigned'],
              ] as const).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setListLink(k)}
                  className="rounded-full border px-2.5 py-1 text-xs font-semibold transition"
                  style={
                    listLink === k
                      ? { borderColor: 'var(--accent-border)', background: 'var(--accent-soft)', color: 'var(--primary)' }
                      : { borderColor: 'var(--border)', color: 'var(--text-secondary)' }
                  }
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <input
                type="search"
                value={listSearch}
                onChange={(e) => setListSearch(e.target.value)}
                placeholder="Search fund, folio, broker…"
                className="hidden min-w-0 flex-1 rounded-full border px-3 py-1 text-xs sm:block sm:w-52 sm:flex-none"
              />
              <SegmentedSelect
                value={listSort}
                options={[
                  { value: 'current', label: 'Value: High → Low' },
                  { value: 'gain', label: 'Gain ₹: High → Low' },
                  { value: 'gainPct', label: 'Gain %: High → Low' },
                  { value: 'invested', label: 'Invested: High → Low' },
                  { value: 'name', label: 'Name: A → Z' },
                ]}
                onChange={(v) => setListSort(v as typeof listSort)}
                ariaLabel="Sort holdings"
              />
              <span className="hidden text-[11px] text-[var(--muted)] sm:inline">
                {filteredSortedHoldings.length} of {activeHoldings.length} funds
              </span>
            </div>
          </div>
        </div>
      )}

      {activeHoldings.length > 0 && filteredSortedHoldings.length === 0 && (
        <p className="rounded-2xl border border-[var(--border)] bg-[var(--card-bg)] px-4 py-8 text-center text-sm text-[var(--muted)]">
          No holdings match your search or filter.
        </p>
      )}

      <div className="space-y-4">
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
          return (
            <div key={h.id} id={`holding-card-${h.id}`}>
              <Collapsible
                open={expandedId === h.id}
                onToggle={() => toggleHolding(h.id)}
                ariaLabel={`${shortName(h.name)} — ${pending ? 'value pending NAV' : `current value ${inr(h.currentValue)}`}`}
                className="rounded-2xl border border-[var(--border)] bg-[var(--card-bg)] px-5 py-3 shadow-sm"
                summary={
                  <span className="block min-w-0">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="min-w-0 flex-1 font-semibold text-[var(--text)]">
                        {shortName(h.name)}
                        {displayHoldings.filter((x) => x.name === h.name).length > 1 && h.folio && (
                          <span className="ml-1.5 inline-block rounded-full border border-[var(--border)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--muted)]">
                            Folio …{h.folio.replace(/\s+/g, '').slice(-4)}
                          </span>
                        )}
                      </span>
                      <span
                        className="shrink-0 whitespace-nowrap text-sm font-semibold"
                        style={{ color: pending ? 'var(--amber)' : 'var(--text)' }}
                      >
                        {pending ? '— pending NAV' : inr(h.currentValue)}
                      </span>
                    </span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                      {pending ? (
                        <span style={{ color: 'var(--amber)' }}>NAV not loaded yet</span>
                      ) : (
                        <>
                          <span style={{ color: gain >= 0 ? 'var(--green)' : 'var(--rose)' }} className="font-semibold">
                            {gain >= 0 ? '+' : ''}{inr(gain)} ({gain >= 0 ? '+' : ''}{pct(gainPct)})
                          </span>
                          {dc ? (
                            <span style={{ color: dc.amount >= 0 ? 'var(--green)' : 'var(--rose)' }}>
                              Today {dc.amount >= 0 ? '+' : ''}{inr(dc.amount)} ({dc.pct >= 0 ? '+' : ''}{pct(dc.pct)})
                            </span>
                          ) : (
                            <span style={{ color: 'var(--muted)' }}>Today —</span>
                          )}
                        </>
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
          )
        })}
      </div>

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
    </div>
  )
}
