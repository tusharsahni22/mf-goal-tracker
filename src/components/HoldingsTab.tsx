import { useEffect, useState } from 'react'
import type { Allocations, Goal, Holding } from '../lib/types'
import { allocationTotalForHolding } from '../lib/goals'
import { fmtDate, inr, uid } from '../lib/format'
import { searchSchemes, type SchemeSearchResult } from '../lib/nav'
import { holdingTaxSplit } from '../lib/tax'
import { haptics } from '../lib/haptics'
import { brokerDisplayName } from '../lib/broker'
import HoldingChart from './HoldingChart'

export default function HoldingsTab({
  holdings,
  goals,
  allocations,
  onUpdateAllocations,
  onUpdateHoldings,
  onAddHolding,
  onPreviewTax,
  forceAdd,
  onForceAddConsumed,
}: {
  holdings: Holding[]
  goals: Goal[]
  allocations: Allocations
  onUpdateAllocations: (a: Allocations) => void
  onUpdateHoldings: (h: Holding[]) => void
  onAddHolding: (h: Holding) => void
  onPreviewTax?: (holdingId: string) => void
  forceAdd?: boolean
  onForceAddConsumed?: () => void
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

  // "Add a fund" from the Dashboard opens this form straight away.
  useEffect(() => {
    if (forceAdd) {
      setShowAdd(true)
      onForceAddConsumed?.()
    }
  }, [forceAdd, onForceAddConsumed])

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
        <button
          onClick={() => setShowAdd((v) => !v)}
          className="w-full rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 sm:w-auto"
        >
          + Add holding manually
        </button>
      </div>

      {showAdd && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h3 className="font-semibold text-slate-900">Add a holding</h3>
          <p className="mt-1 text-xs text-slate-500">
            Search by fund name (mfapi.in / AMFI data), pick the Direct Growth scheme, then enter your units
            and invested amount. The next NAV refresh values it from the live NAV.
          </p>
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
            <div key={h.id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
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
                <div className="flex gap-2">
                  {h.schemeCode && (
                    <button
                      onClick={() => setExpandedChart(expandedChart === h.id ? null : h.id)}
                      className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      aria-expanded={expandedChart === h.id}
                    >
                      {expandedChart === h.id ? 'Hide NAV chart' : 'NAV chart'}
                    </button>
                  )}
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

              {expandedChart === h.id && <HoldingChart holding={h} />}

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
                <div className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {goals.map((g) => (
                    <label key={g.id} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm">
                      <span className="truncate text-slate-700">{g.name}</span>
                      <span className="flex items-center gap-1">
                        <input
                          type="number"
                          min={0}
                          max={100}
                          value={allocations[h.id]?.[g.id] ?? 0}
                          onChange={(e) => setAlloc(h.id, g.id, Math.max(0, Math.min(100, Number(e.target.value) || 0)))}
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
