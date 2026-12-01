import { useEffect, useMemo, useState } from 'react'
import type { Allocations, AssetType, Bucket, Goal, Holding } from '../lib/types'
import { classifyHolding } from '../lib/analysis'
import { fmtDate, inr, localDateString, uid } from '../lib/format'
import { searchSchemes, type SchemeSearchResult } from '../lib/nav'
import { holdingTaxSplit } from '../lib/tax'
import { haptics } from '../lib/haptics'
import { brokerDisplayName } from '../lib/broker'
import { combineSameHoldings, countDuplicateGroups } from '../lib/holdingsMerge'
import {
  ASSET_TYPE_LABELS,
  fdMaturityValue,
  rdMaturityValue,
  STATUTORY_RATES,
} from '../lib/assets'
import HoldingChart from './HoldingChart'
import ConfirmSheet from './ConfirmSheet'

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
  forceAdd,
  onForceAddConsumed,
  focusHoldingId,
  onFocusConsumed,
  cloudPreCombine,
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
  forceAdd?: boolean
  onForceAddConsumed?: () => void
  focusHoldingId?: string | null
  onFocusConsumed?: () => void
  cloudPreCombine?: { holdings: Holding[]; allocations: Allocations; buckets?: Bucket[] } | null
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
  const [assignGoal, setAssignGoal] = useState('goal-retirement')
  const [expandedChart, setExpandedChart] = useState<string | null>(null)
  const [expandedOrders, setExpandedOrders] = useState<string | null>(null)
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
  const [confirmCombine, setConfirmCombine] = useState(false)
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
  const [hasPreCombine, setHasPreCombine] = useState<boolean>(() => {
    try {
      return Boolean(localStorage.getItem('mf-goal-tracker-pre-combine'))
    } catch {
      return false
    }
  })
  const [listSearch, setListSearch] = useState('')
  const [listType, setListType] = useState<'all' | 'equity' | 'debt' | 'gold'>('all')
  const [listLink, setListLink] = useState<'all' | 'linked' | 'unassigned'>('all')
  const [listSort, setListSort] = useState<'current' | 'gain' | 'gainPct' | 'invested' | 'name'>('current')

  const filteredSortedHoldings = useMemo(() => {
    const q = listSearch.trim().toLowerCase()
    const list = holdings.filter((h) => {
      if (listType !== 'all' && classifyHolding(h) !== listType) return false
      if (listLink !== 'all') {
        const linkedPct = Object.values(allocations[h.id] ?? {}).reduce((s, v) => s + v, 0)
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
  }, [holdings, allocations, listSearch, listType, listLink, listSort])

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
    setExpandedChart(focusHoldingId)
    setExpandedOrders(focusHoldingId)
    window.setTimeout(() => {
      document.getElementById(`holding-card-${focusHoldingId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 80)
    onFocusConsumed?.()
  }, [focusHoldingId, onFocusConsumed])

  const doCombine = () => {
    const prevSnap = { holdings, allocations, buckets }
    try {
      localStorage.setItem('mf-goal-tracker-pre-combine', JSON.stringify(prevSnap))
      setHasPreCombine(true)
    } catch {
      // ignore storage quota errors
    }
    const merged = combineSameHoldings(holdings, allocations, goals)
    if (onCombineHoldings) {
      onCombineHoldings(merged.holdings, merged.allocations, prevSnap, merged.idMap)
    } else {
      onUpdateHoldings(merged.holdings)
      onUpdateAllocations?.(merged.allocations)
    }
    setConfirmCombine(false)
    haptics.success()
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
    const name = assetName.trim() || ASSET_TYPE_LABELS[assetType]
    const inv = parseFloat(invested) || 0
    const cur =
      assetType === 'stock' && units && assetStockPrice
        ? (parseFloat(units) || 0) * (parseFloat(assetStockPrice) || 0)
        : parseFloat(assetCurrentVal) || inv
    if (cur <= 0 && inv <= 0) return
    const id = uid('h')
    // Non-MF values are entered by the user, so the value is known (not pending).
    const defaultTarget = goals.some((g) => g.id === assignGoal) ? assignGoal : goals[0]?.id
    onAddHolding(
      {
        id,
        name,
        assetType,
        units: units ? parseFloat(units) || null : null,
        invested: inv > 0 ? inv : cur,
        currentValue: cur,
        snapshotDate: localDateString(),
        source: 'manual',
        interestRatePct: parseFloat(assetRate) || undefined,
        compoundingPerYear: parseInt(assetCompounding, 10) || undefined,
        maturityDate: assetMaturityDate || undefined,
        monthlyContribution: parseFloat(assetMonthly) || undefined,
        yearlyContribution: parseFloat(assetYearly) || undefined,
        tenureMonths: parseInt(assetTenureMonths, 10) || undefined,
        stockPrice: parseFloat(assetStockPrice) || undefined,
      },
      defaultTarget ?? null,
    )
    setAssetName('')
    setInvested('')
    setAssetCurrentVal('')
    setUnits('')
    setAssetStockPrice('')
    setShowAdd(false)
    haptics.success()
  }

  return (
    <div className="space-y-6">
      {holdings.length === 0 && (
        <p className="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm leading-relaxed text-indigo-900">
          No holdings yet. Add your first fund below, or import a Detailed CAS on the Upload tab —
          your holdings will appear here, ready to link to goals.
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-slate-900">Holdings &amp; goal linking</h2>
        <div className="flex flex-wrap items-center gap-2">
          {countDuplicateGroups(holdings) > 0 ? (
            <button
              type="button"
              onClick={() => setConfirmCombine(true)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Combine same funds ({countDuplicateGroups(holdings)})
            </button>
          ) : (cloudPreCombine || hasPreCombine) ? (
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
              className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Separate combined funds (Undo)
            </button>
          ) : null}
          <button
            onClick={() => setShowAdd((v) => !v)}
            className="w-full rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 sm:w-auto"
          >
            + Add holding manually
          </button>
        </div>
      </div>

      {showAdd && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-semibold text-slate-900">Add a holding or non-MF asset</h3>
              <p className="mt-1 text-xs text-slate-500">
                Track Mutual Funds, EPF, PPF, NPS, Fixed Deposits, Recurring Deposits, Stocks, or Bonds/SGBs in one portfolio.
              </p>
            </div>
            <select
              value={assetType}
              onChange={(e) => {
                const next = e.target.value as AssetType
                setAssetType(next)
                if (next === 'epf') setAssetRate(String(STATUTORY_RATES.epf.ratePct))
                else if (next === 'ppf') setAssetRate(String(STATUTORY_RATES.ppf.ratePct))
                else if (next === 'fd' || next === 'rd') setAssetRate('7.0')
              }}
              aria-label="Asset type"
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold"
            >
              {(Object.keys(ASSET_TYPE_LABELS) as AssetType[]).map((k) => (
                <option key={k} value={k}>
                  {ASSET_TYPE_LABELS[k]}
                </option>
              ))}
            </select>
          </div>

          {assetType === 'mf' ? (
            <>
              <div className="mt-4 flex gap-2">
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="e.g. HDFC Flexi Cap"
                  className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <button
                  onClick={() => doSearch(query, null)}
                  disabled={searching}
                  className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
                >
                  {searching ? 'Searching…' : 'Search'}
                </button>
              </div>
              {searchError && <p className="mt-2 text-xs text-rose-600">{searchError}</p>}
            </>
          ) : (
            <div className="mt-4 space-y-3">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <label className="text-xs font-medium text-slate-500">
                  Name / Bank / Ticker
                  <input
                    value={assetName}
                    onChange={(e) => setAssetName(e.target.value)}
                    placeholder={`e.g. ${ASSET_TYPE_LABELS[assetType]}`}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </label>
                <label className="text-xs font-medium text-slate-500">
                  Invested / Principal (₹)
                  <input
                    type="number"
                    value={invested}
                    onChange={(e) => setInvested(e.target.value)}
                    placeholder="100000"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </label>
                {assetType === 'stock' ? (
                  <>
                    <label className="text-xs font-medium text-slate-500">
                      Shares / Units
                      <input
                        type="number"
                        step="any"
                        value={units}
                        onChange={(e) => setUnits(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                    </label>
                    <label className="text-xs font-medium text-slate-500">
                      Current price (₹)
                      <input
                        type="number"
                        step="any"
                        value={assetStockPrice}
                        onChange={(e) => setAssetStockPrice(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                    </label>
                  </>
                ) : (
                  <label className="text-xs font-medium text-slate-500">
                    Current balance / value (₹)
                    <input
                      type="number"
                      value={assetCurrentVal}
                      onChange={(e) => setAssetCurrentVal(e.target.value)}
                      placeholder="Same as principal if new"
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </label>
                )}
                {(assetType === 'epf' || assetType === 'ppf' || assetType === 'fd' || assetType === 'rd' || assetType === 'bond') && (
                  <label className="text-xs font-medium text-slate-500">
                    Interest rate (% p.a.)
                    <input
                      type="number"
                      step="0.05"
                      value={assetRate}
                      onChange={(e) => setAssetRate(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </label>
                )}
              </div>

              {(assetType === 'fd' || assetType === 'rd') && (
                <div className="grid gap-3 sm:grid-cols-3">
                  <label className="text-xs font-medium text-slate-500">
                    Tenure (months)
                    <input
                      type="number"
                      value={assetTenureMonths}
                      onChange={(e) => setAssetTenureMonths(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </label>
                  {assetType === 'rd' && (
                    <label className="text-xs font-medium text-slate-500">
                      Monthly instalment (₹)
                      <input
                        type="number"
                        value={assetMonthly}
                        onChange={(e) => setAssetMonthly(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                    </label>
                  )}
                  <label className="text-xs font-medium text-slate-500">
                    Compounding / year
                    <select
                      value={assetCompounding}
                      onChange={(e) => setAssetCompounding(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    >
                      <option value="4">Quarterly (4)</option>
                      <option value="12">Monthly (12)</option>
                      <option value="1">Yearly (1)</option>
                    </select>
                  </label>
                  <label className="text-xs font-medium text-slate-500">
                    Maturity date
                    <input
                      type="date"
                      value={assetMaturityDate}
                      onChange={(e) => setAssetMaturityDate(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </label>
                </div>
              )}

              {(assetType === 'epf' || assetType === 'ppf') && (
                <p className="text-xs text-slate-500">
                  {assetType === 'epf'
                    ? `Default EPF rate ${STATUTORY_RATES.epf.ratePct}% (verified ${STATUTORY_RATES.epf.verifiedAsOf}; subject to yearly EPFO notification).`
                    : `Default PPF rate ${STATUTORY_RATES.ppf.ratePct}% (verified ${STATUTORY_RATES.ppf.verifiedAsOf}; subject to quarterly Govt revision).`}
                </p>
              )}

              {assetType === 'fd' && Number(invested) > 0 && (
                <p className="text-xs font-medium text-slate-700">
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
                <p className="text-xs font-medium text-slate-700">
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
                <label className="block text-xs font-medium text-slate-500">
                  Link to goal (100% on add)
                  <select
                    value={assignGoal}
                    onChange={(e) => setAssignGoal(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:max-w-xs"
                  >
                    {goals.map((g) => (
                      <option key={g.id} value={g.id}>{g.name}</option>
                    ))}
                  </select>
                </label>
                <button
                  onClick={submitNonMf}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white"
                >
                  Add {ASSET_TYPE_LABELS[assetType]}
                </button>
              </div>
            </div>
          )}
          {results.length > 0 && (
            <ul className="mt-3 divide-y divide-slate-100 rounded-lg border border-slate-200">
              {results.map((r) => (
                <li key={r.schemeCode}>
                  <button
                    onClick={() => setPicked(r)}
                    className={`block w-full px-3 py-2 text-left text-sm hover:bg-indigo-50 ${
                      picked?.schemeCode === r.schemeCode ? 'bg-indigo-50 font-semibold text-indigo-700' : ''
                    }`}
                  >
                    {r.schemeName} <span className="text-xs text-slate-500">· AMFI {r.schemeCode}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {picked && (
            <div className="mt-4">
              <label className="block text-xs font-medium text-slate-500">
                Assign to goal (100% on add — adjust the split below afterwards)
                <select
                  value={assignGoal}
                  onChange={(e) => setAssignGoal(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:max-w-xs"
                >
                  {goals.map((g) => (
                    <option key={g.id} value={g.id}>{g.name}</option>
                  ))}
                </select>
              </label>
            </div>
          )}
          {picked && (
            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              <label className="text-xs font-medium text-slate-500">
                Units
                <input
                  type="number"
                  step="any"
                  value={units}
                  onChange={(e) => setUnits(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </label>
              <label className="text-xs font-medium text-slate-500">
                Invested (₹)
                <input
                  type="number"
                  value={invested}
                  onChange={(e) => setInvested(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </label>
              <div className="flex items-end">
                <button
                  onClick={submitAdd}
                  disabled={!units || !invested}
                  className="w-full rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
                >
                  Add holding
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {holdings.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
          <div className="flex flex-wrap items-center gap-1.5">
            {([
              ['all', 'All'],
              ['equity', 'Equity'],
              ['debt', 'Debt'],
              ['gold', 'Gold'],
            ] as const).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setListType(k)}
                className="rounded-full border px-2.5 py-1 text-xs font-semibold transition"
                style={
                  listType === k
                    ? { borderColor: 'var(--primary)', background: 'var(--primary)', color: '#fff' }
                    : { borderColor: 'var(--border)', color: 'var(--text-secondary)' }
                }
              >
                {label}
              </button>
            ))}
            <span className="mx-1 hidden h-4 w-px bg-slate-200 sm:inline-block" aria-hidden />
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
              className="min-w-0 flex-1 rounded-full border px-3 py-1 text-xs sm:w-52 sm:flex-none"
            />
            <select
              value={listSort}
              onChange={(e) => setListSort(e.target.value as typeof listSort)}
              aria-label="Sort holdings"
              className="rounded-full border px-2.5 py-1 text-xs font-medium"
            >
              <option value="current">Value: High → Low</option>
              <option value="gain">Gain ₹: High → Low</option>
              <option value="gainPct">Gain %: High → Low</option>
              <option value="invested">Invested: High → Low</option>
              <option value="name">Name: A → Z</option>
            </select>
            <span className="text-[11px] text-slate-500">
              {filteredSortedHoldings.length}/{holdings.length}
            </span>
          </div>
        </div>
      )}

      {holdings.length > 0 && filteredSortedHoldings.length === 0 && (
        <p className="rounded-2xl border border-slate-200 bg-white px-4 py-8 text-center text-sm text-slate-500">
          No holdings match your search or filter.
        </p>
      )}

      <div className="space-y-4">
        {filteredSortedHoldings.map((h) => {
          const isLinking = linkingId === h.id
          const pending = h.valuePending === true
          return (
            <div key={h.id} id={`holding-card-${h.id}`} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="font-semibold text-slate-900">{h.name}</h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Invested {inr(h.invested)} · Current{' '}
                    {pending ? (
                      <span className="font-semibold text-amber-600">— pending NAV</span>
                    ) : (
                      inr(h.currentValue)
                    )}{' '}
                    ·{' '}
                    {h.units != null ? `${h.units.toLocaleString('en-IN', { maximumFractionDigits: 3 })} units` : 'Units unknown — upload CAS or add units'}
                    {h.schemeCode ? ` · AMFI ${h.schemeCode}` : ' · NAV not linked'}
                    {h.nav != null && h.navDate ? ` · NAV ₹${h.nav} (${h.navDate})` : ''}
                  </p>
                  {pending && (
                    <p className="mt-1 text-xs leading-relaxed text-amber-700">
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
                  {(() => {
                    const via = brokerDisplayName(h.broker)
                    const bits = [via ? `via ${via}` : null, h.folio ? `Folio ${h.folio}` : null].filter(Boolean)
                    return bits.length > 0 ? (
                      <p className="mt-0.5 text-xs font-medium text-slate-500">{bits.join(' · ')}</p>
                    ) : null
                  })()}
                </div>
                <div className="flex flex-wrap gap-2">
                  {h.schemeCode && (
                    <button
                      onClick={() => setExpandedChart(expandedChart === h.id ? null : h.id)}
                      className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      aria-expanded={expandedChart === h.id}
                    >
                      {expandedChart === h.id ? 'Hide P&L / NAV chart' : 'Growth & P/L chart'}
                    </button>
                  )}
                  <button
                    onClick={() => setExpandedOrders(expandedOrders === h.id ? null : h.id)}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    aria-expanded={expandedOrders === h.id}
                  >
                    {expandedOrders === h.id
                      ? 'Hide orders'
                      : `Orders & monthly (${(h.transactions ?? []).length})`}
                  </button>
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
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    {editingHoldingId === h.id ? 'Cancel edit' : 'Edit asset'}
                  </button>
                  {!h.schemeCode && (
                    <button
                      onClick={() => { setLinkingId(isLinking ? null : h.id); setLinkResults([]); setLinkQuery('') }}
                      className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Link NAV scheme
                    </button>
                  )}
                  <button
                    onClick={() => setConfirmRemoveId(h.id)}
                    className="rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50"
                  >
                    Remove
                  </button>
                </div>
              </div>

              {editingHoldingId === h.id && (
                <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Manage asset details
                  </p>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    <label className="text-xs text-slate-500">
                      Name
                      <input
                        value={editDraft.name}
                        onChange={(e) => setEditDraft((d) => ({ ...d, name: e.target.value }))}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
                      />
                    </label>
                    <label className="text-xs text-slate-500">
                      Invested (₹)
                      <input
                        type="number"
                        value={editDraft.invested}
                        onChange={(e) => setEditDraft((d) => ({ ...d, invested: e.target.value }))}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
                      />
                    </label>
                    <label className="text-xs text-slate-500">
                      Current Value (₹)
                      <input
                        type="number"
                        value={editDraft.currentValue}
                        onChange={(e) => setEditDraft((d) => ({ ...d, currentValue: e.target.value }))}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
                      />
                    </label>
                    <label className="text-xs text-slate-500">
                      Units (optional)
                      <input
                        type="number"
                        step="any"
                        value={editDraft.units}
                        onChange={(e) => setEditDraft((d) => ({ ...d, units: e.target.value }))}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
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
                      className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white"
                      style={{ minHeight: 0 }}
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
                  <div className="mt-3 space-y-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                        Monthly Investment Breakdown &amp; All Orders (Latest → Oldest)
                      </p>
                      <span className="text-xs text-slate-600">
                        Total Invested: <strong className="text-slate-900">{inr(h.invested)}</strong> · Current:{' '}
                        <strong className="text-slate-900">{inr(h.currentValue)}</strong>
                      </span>
                    </div>

                    {monthlyRows.length > 0 ? (
                      <div>
                        <p className="mb-1.5 text-xs font-semibold text-slate-700">Month-by-month additions</p>
                        <div className="max-h-52 overflow-y-auto rounded-lg border border-slate-200 bg-white">
                          <table className="w-full text-left text-xs">
                            <thead>
                              <tr className="border-b border-slate-200 text-slate-500">
                                <th className="px-3 py-1.5 font-medium">Month</th>
                                <th className="px-3 py-1.5 font-medium">Orders</th>
                                <th className="px-3 py-1.5 font-medium">Added in month</th>
                                <th className="px-3 py-1.5 font-medium">Cumulative invested</th>
                              </tr>
                            </thead>
                            <tbody>
                              {monthlyRows.map((r) => (
                                <tr key={r.ym} className="border-b border-slate-100 last:border-0">
                                  <td className="px-3 py-1.5 font-medium text-slate-900">{r.label}</td>
                                  <td className="px-3 py-1.5 text-slate-600">{r.orders}</td>
                                  <td className={`px-3 py-1.5 font-semibold ${r.added >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                                    {r.added >= 0 ? '+' : ''}{inr(r.added)}
                                  </td>
                                  <td className="px-3 py-1.5 font-medium text-slate-900">{inr(r.cumulative)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs text-slate-500">
                        No individual orders recorded yet — import a Detailed CAS or add an order below.
                      </p>
                    )}

                    {txns.length > 0 && (
                      <div>
                        <p className="mb-1.5 text-xs font-semibold text-slate-700">All orders ({txns.length})</p>
                        <div className="max-h-60 overflow-y-auto rounded-lg border border-slate-200 bg-white">
                          <table className="w-full text-left text-xs">
                            <thead>
                              <tr className="border-b border-slate-200 text-slate-500">
                                <th className="px-3 py-1.5 font-medium">Date</th>
                                <th className="px-3 py-1.5 font-medium">Order / Description</th>
                                <th className="px-3 py-1.5 font-medium">Units</th>
                                <th className="px-3 py-1.5 font-medium">NAV</th>
                                <th className="px-3 py-1.5 font-medium">Amount</th>
                                <th className="px-3 py-1.5 font-medium" />
                              </tr>
                            </thead>
                            <tbody>
                              {txns.map((t, idx) => (
                                <tr key={`${t.date}-${idx}`} className="border-b border-slate-100 last:border-0">
                                  <td className="px-3 py-1.5 whitespace-nowrap text-slate-700">{fmtDate(t.date)}</td>
                                  <td className="px-3 py-1.5 text-slate-800">{t.description || (t.amount >= 0 ? 'Purchase' : 'Redemption')}</td>
                                  <td className="px-3 py-1.5 text-slate-600">
                                    {t.units != null ? t.units.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '—'}
                                  </td>
                                  <td className="px-3 py-1.5 text-slate-600">{t.nav != null ? `₹${t.nav.toFixed(2)}` : '—'}</td>
                                  <td className={`px-3 py-1.5 font-semibold whitespace-nowrap ${t.amount >= 0 ? 'text-slate-900' : 'text-rose-600'}`}>
                                    {t.amount >= 0 ? '+' : ''}{inr(t.amount)}
                                  </td>
                                  <td className="px-2 py-1.5 text-right">
                                    <button
                                      type="button"
                                      onClick={() => deleteOrderFromHolding(idx)}
                                      className="text-rose-600 hover:underline"
                                      title="Delete order"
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
                    )}

                    {/* Add Buy / Sell / SIP order */}
                    <div className="border-t border-slate-200 pt-3">
                      <p className="mb-2 text-xs font-semibold text-slate-700">+ Add Buy / Sell / SIP order</p>
                      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
                        <input
                          type="date"
                          value={newOrder.date}
                          onChange={(e) => setNewOrder((o) => ({ ...o, date: e.target.value }))}
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                        />
                        <select
                          value={newOrder.kind}
                          onChange={(e) => setNewOrder((o) => ({ ...o, kind: e.target.value as 'buy' | 'sell' }))}
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold"
                        >
                          <option value="buy">Buy / SIP (+)</option>
                          <option value="sell">Sell / Redeem (−)</option>
                        </select>
                        <input
                          type="number"
                          placeholder="Amount (₹)"
                          value={newOrder.amount}
                          onChange={(e) => setNewOrder((o) => ({ ...o, amount: e.target.value }))}
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                        />
                        <input
                          type="number"
                          step="any"
                          placeholder="Units (optional)"
                          value={newOrder.units}
                          onChange={(e) => setNewOrder((o) => ({ ...o, units: e.target.value }))}
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                        />
                        <div className="flex gap-2">
                          <input
                            placeholder="Note (e.g. Monthly SIP)"
                            value={newOrder.note}
                            onChange={(e) => setNewOrder((o) => ({ ...o, note: e.target.value }))}
                            className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                          />
                          <button
                            type="button"
                            onClick={addOrderToHolding}
                            className="shrink-0 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white"
                            style={{ minHeight: 0 }}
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
                    <p className="mt-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm leading-relaxed text-slate-500">
                      Tax if you sell: upload your CAS to see your exact tax — without purchase dates we
                      can&rsquo;t split your gain into short-term and long-term.
                    </p>
                  )
                }
                return (
                  <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm leading-relaxed text-slate-700">
                    <p>
                      <strong className="text-slate-900">Tax if you sell all {tax.units.toLocaleString('en-IN', { maximumFractionDigits: 2 })} units today</strong>
                      {' '}({inr(tax.currentValue)}): gain {inr(tax.totalGain)} —{' '}
                      {tax.type === 'debt' ? (
                        <>all taxed at your slab rate (debt funds have no long-term benefit for units bought after Apr 2023). Set your slab in Redeem preview to see the amount.</>
                      ) : (
                        <>
                          {inr(Math.max(0, tax.stcgGain))} short-term (held under 12 months, taxed at 20%) +{' '}
                          {inr(Math.max(0, tax.ltcgGain))} long-term (held over 12 months, taxed at 12.5% after the ₹1.25L yearly exemption).{' '}
                          Estimated tax about <strong className="text-slate-900">{inr(tax.totalTax)}</strong> — you keep about{' '}
                          <strong className="text-slate-900">{inr(tax.netAfterTax)}</strong>.
                        </>
                      )}
                      {tax.oldestLotDate && (
                        <span className="text-slate-500"> Oldest units bought {fmtDate(tax.oldestLotDate)}.</span>
                      )}
                    </p>
                    {onPreviewTax && (
                      <button
                        onClick={() => onPreviewTax(h.id)}
                        className="mt-2 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white"
                      >
                        Preview a redemption
                      </button>
                    )}
                  </div>
                )
              })()}

              {isLinking && (
                <div className="mt-3 rounded-xl bg-slate-50 p-3">
                  <div className="flex gap-2">
                    <input
                      value={linkQuery}
                      onChange={(e) => setLinkQuery(e.target.value)}
                      placeholder="Search scheme name, e.g. SBI Gold Fund"
                      className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                    <button
                      onClick={() => doSearch(linkQuery, h.id)}
                      className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white"
                    >
                      Search
                    </button>
                  </div>
                  {linkResults.length > 0 && (
                    <ul className="mt-2 divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
                      {linkResults.map((r) => (
                        <li key={r.schemeCode}>
                          <button
                            onClick={() => {
                              onUpdateHoldings(holdings.map((x) => (x.id === h.id ? { ...x, schemeCode: r.schemeCode, name: r.schemeName } : x)))
                              setLinkingId(null)
                              // Fetch the NAV right away so the linked fund gets a real value.
                              onRefreshHoldingNav?.(h.id)
                            }}
                            className="block w-full px-3 py-2 text-left text-sm hover:bg-indigo-50"
                          >
                            {r.schemeName} <span className="text-xs text-slate-500">· AMFI {r.schemeCode}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              <div className="mt-4 rounded-xl bg-slate-50 p-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Which goals does this fund feed?
                </p>
                {(() => {
                  const row = allocations[h.id] ?? {}
                  const linked = goals.filter((g) => (row[g.id] ?? 0) > 0)
                  const total = goals.reduce((s, g) => s + (row[g.id] ?? 0), 0)
                  return (
                    <>
                      <p className="mt-1 text-sm leading-relaxed text-slate-700">
                        {linked.length === 0
                          ? 'Not linked to any goal yet — its value sits in Unassigned.'
                          : linked.map((g) => `${row[g.id]}% → ${g.name}`).join(' · ')}
                        {total < 100 && linked.length > 0 && (
                          <span className="text-slate-500"> · {100 - total}% unassigned</span>
                        )}
                      </p>
                      <p className="mt-1 text-xs leading-relaxed text-slate-500">
                        Funds reach goals through buckets now — one place to split a fund across
                        goals, so the split can never disagree with the goal totals.
                      </p>
                      {onManageBuckets && (
                        <button
                          type="button"
                          onClick={onManageBuckets}
                          className="mt-2 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white"
                        >
                          Manage buckets →
                        </button>
                      )}
                    </>
                  )
                })()}
              </div>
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
      {confirmCombine && (
        <ConfirmSheet
          open
          title="Combine duplicate folios?"
          body="Combine duplicate folios (Demat + Non-Demat) of the same fund into one summed holding? You can undo this afterwards from the same button."
          confirmLabel="Combine funds"
          onConfirm={doCombine}
          onCancel={() => setConfirmCombine(false)}
        />
      )}
    </div>
  )
}
