import { useEffect, useState } from 'react'
import type { Allocations, AssetType, Goal, Holding } from '../lib/types'
import { allocationTotalForHolding } from '../lib/goals'
import { fmtDate, inr, uid } from '../lib/format'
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

export default function HoldingsTab({
  holdings,
  goals,
  allocations,
  onUpdateAllocations,
  onUpdateHoldings,
  onCombineHoldings,
  onAddHolding,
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
  onUpdateAllocations: (a: Allocations) => void
  onUpdateHoldings: (h: Holding[]) => void
  onCombineHoldings?: (
    h: Holding[],
    a: Allocations,
    preCombine: { holdings: Holding[]; allocations: Allocations } | null,
  ) => void
  onAddHolding: (h: Holding) => void
  onPreviewTax?: (holdingId: string) => void
  forceAdd?: boolean
  onForceAddConsumed?: () => void
  focusHoldingId?: string | null
  onFocusConsumed?: () => void
  cloudPreCombine?: { holdings: Holding[]; allocations: Allocations } | null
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
  const [move, setMove] = useState<Record<string, { from: string; to: string; pct: string }>>({})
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
    date: new Date().toISOString().slice(0, 10),
    kind: 'buy',
    amount: '',
    units: '',
    note: '',
  })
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

  const doMove = (holdingId: string) => {
    const m = move[holdingId]
    if (!m) return
    const pct = Math.max(0, Math.min(100, Number(m.pct) || 0))
    if (pct <= 0 || m.from === m.to) return
    const row = { ...(allocations[holdingId] ?? {}) }
    const fromVal = row[m.from] ?? 0
    const movePct = Math.min(pct, fromVal)
    if (movePct <= 0) return
    row[m.from] = fromVal - movePct
    row[m.to] = (row[m.to] ?? 0) + movePct
    onUpdateAllocations({ ...allocations, [holdingId]: row })
    setMove({ ...move, [holdingId]: { ...m, pct: '' } })
  }

  const setAlloc = (holdingId: string, goalId: string, value: number) => {
    const next = { ...allocations, [holdingId]: { ...(allocations[holdingId] ?? {}), [goalId]: value } }
    onUpdateAllocations(next)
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
    onAddHolding({
      id,
      name: picked.schemeName,
      schemeCode: picked.schemeCode,
      units: u,
      invested: inv,
      currentValue: inv, // revalued on the next NAV refresh
      snapshotDate: new Date().toISOString().slice(0, 10),
      source: 'manual',
      nav: null,
      navDate: null,
    })
    // Assign the new fund to its goal on the same screen — goals update instantly.
    const row: Record<string, number> = {}
    for (const g of goals) row[g.id] = 0
    if (goals.some((g) => g.id === assignGoal)) row[assignGoal] = 100
    onUpdateAllocations({ ...allocations, [id]: row })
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
    onAddHolding({
      id,
      name,
      assetType,
      units: units ? parseFloat(units) || null : null,
      invested: inv > 0 ? inv : cur,
      currentValue: cur,
      snapshotDate: new Date().toISOString().slice(0, 10),
      source: 'manual',
      interestRatePct: parseFloat(assetRate) || undefined,
      compoundingPerYear: parseInt(assetCompounding, 10) || undefined,
      maturityDate: assetMaturityDate || undefined,
      monthlyContribution: parseFloat(assetMonthly) || undefined,
      yearlyContribution: parseFloat(assetYearly) || undefined,
      tenureMonths: parseInt(assetTenureMonths, 10) || undefined,
      stockPrice: parseFloat(assetStockPrice) || undefined,
    })
    const defaultTarget = goals.some((g) => g.id === assignGoal) ? assignGoal : goals[0]?.id
    if (defaultTarget) {
      const row: Record<string, number> = {}
      for (const g of goals) row[g.id] = g.id === defaultTarget ? 100 : 0
      onUpdateAllocations({ ...allocations, [id]: row })
    }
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
              onClick={() => {
                if (!window.confirm('Combine duplicate folios (Demat + Non-Demat) of the same fund into one summed holding?')) return
                const prevSnap = { holdings, allocations }
                try {
                  localStorage.setItem('mf-goal-tracker-pre-combine', JSON.stringify(prevSnap))
                  setHasPreCombine(true)
                } catch {
                  // ignore storage quota errors
                }
                const merged = combineSameHoldings(holdings, allocations, goals)
                if (onCombineHoldings) {
                  onCombineHoldings(merged.holdings, merged.allocations, prevSnap)
                } else {
                  onUpdateHoldings(merged.holdings)
                  onUpdateAllocations(merged.allocations)
                }
                haptics.success()
              }}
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
                  const prev = cloudPreCombine ?? (raw ? (JSON.parse(raw) as { holdings: Holding[]; allocations: Allocations }) : null)
                  if (!prev) return
                  if (onCombineHoldings) {
                    onCombineHoldings(prev.holdings, prev.allocations, null)
                  } else {
                    onUpdateHoldings(prev.holdings)
                    onUpdateAllocations(prev.allocations)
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

      <div className="space-y-4">
        {holdings.map((h) => {
          const total = allocationTotalForHolding(allocations, h.id, goals.map((g) => g.id))
          const isLinking = linkingId === h.id
          return (
            <div key={h.id} id={`holding-card-${h.id}`} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="font-semibold text-slate-900">{h.name}</h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Invested {inr(h.invested)} · Current {inr(h.currentValue)} ·{' '}
                    {h.units != null ? `${h.units.toLocaleString('en-IN', { maximumFractionDigits: 3 })} units` : 'Units unknown — upload CAS or add units'}
                    {h.schemeCode ? ` · AMFI ${h.schemeCode}` : ' · NAV not linked'}
                    {h.nav != null && h.navDate ? ` · NAV ₹${h.nav} (${h.navDate})` : ''}
                  </p>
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
                    onClick={() => {
                      if (!window.confirm(`Remove ${h.name}? This cannot be undone — export a backup first if needed.`)) return
                      onUpdateHoldings(holdings.filter((x) => x.id !== h.id))
                    }}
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
                                  currentValue: Number(editDraft.currentValue) || 0,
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
                const txns = [...(h.transactions ?? [])].sort((a, b) => a.date.localeCompare(b.date))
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
                    date: new Date().toISOString().slice(0, 10),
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
                        Monthly Investment Breakdown &amp; All Orders (Start → End)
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

              <div className="mt-4">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Split across goals — must total 100%{' '}
                  <span className={total === 100 ? 'text-emerald-600' : 'text-rose-600'}>(now {total}%)</span>
                </p>
                <div className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
                  {goals.map((g) => (
                    <label key={g.id} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm">
                      <span className="truncate text-slate-700">{g.name}</span>
                      <span className="flex items-center gap-1">
                        <input
                          type="number"
                          min={0}
                          max={100}
                          placeholder="0"
                          value={(allocations[h.id]?.[g.id] ?? 0) === 0 ? '' : String(allocations[h.id][g.id])}
                          onFocus={(e) => e.currentTarget.select()}
                          onChange={(e) => {
                            const cleaned = e.target.value.replace(/^0+(?=\d)/, '')
                            setAlloc(h.id, g.id, Math.max(0, Math.min(100, Number(cleaned) || 0)))
                          }}
                          className="w-16 rounded-md border border-slate-300 px-2 py-1 text-right text-sm"
                          aria-label={`${g.name} percent for ${h.name}`}
                        />
                        <span className="text-xs text-slate-500">%</span>
                      </span>
                    </label>
                  ))}
                </div>
                {total !== 100 && (
                  <p className="mt-2 text-xs text-rose-600">
                    This holding totals {total}%, not 100% — the unallocated part is not counted in any goal.
                  </p>
                )}
              </div>

              <div className="mt-4 rounded-xl bg-slate-50 p-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Move between goals — both goals recalculate instantly
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <input
                    type="number"
                    min={0}
                    max={100}
                    placeholder="%"
                    value={move[h.id]?.pct ?? ''}
                    onChange={(e) => setMove({ ...move, [h.id]: { from: move[h.id]?.from ?? goals[0]?.id ?? '', to: move[h.id]?.to ?? goals[1]?.id ?? '', pct: e.target.value } })}
                    className="w-20 rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
                    aria-label="Percent to move"
                  />
                  <span className="text-xs text-slate-500">of this holding from</span>
                  <select
                    value={move[h.id]?.from ?? goals[0]?.id ?? ''}
                    onChange={(e) => setMove({ ...move, [h.id]: { from: e.target.value, to: move[h.id]?.to ?? goals[1]?.id ?? '', pct: move[h.id]?.pct ?? '' } })}
                    className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
                  >
                    {goals.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                  </select>
                  <span className="text-xs text-slate-500">to</span>
                  <select
                    value={move[h.id]?.to ?? goals[1]?.id ?? goals[0]?.id ?? ''}
                    onChange={(e) => setMove({ ...move, [h.id]: { from: move[h.id]?.from ?? goals[0]?.id ?? '', to: e.target.value, pct: move[h.id]?.pct ?? '' } })}
                    className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
                  >
                    {goals.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                  </select>
                  <button
                    onClick={() => doMove(h.id)}
                    className="rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-semibold text-white"
                  >
                    Move
                  </button>
                </div>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
