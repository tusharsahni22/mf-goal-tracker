import { useMemo, useState } from 'react'
import { fetchNavHistoryCached, searchSchemes, type NavPoint, type SchemeSearchResult } from '../lib/nav'
import {
  allMonthlyRollingReturns,
  annualisedVolatilityPct,
  BENCHMARK_NIFTY50_FUND,
  compareWithBenchmark,
  planTypeOf,
  trailingReturnPct,
  worstDrawdownPct,
} from '../lib/research'
import { normalizeTo100 } from '../lib/charts'
import { pct } from '../lib/format'
import { LineChart } from './charts'

const COMPARE_COLORS = ['#e5392b', '#3b82f6', '#22c55e', '#f59e0b', '#a855f7']

export default function DiscoverTab() {
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [error, setError] = useState('')
  const [results, setResults] = useState<SchemeSearchResult[]>([])
  const [selected, setSelected] = useState<SchemeSearchResult[]>([])
  const [histories, setHistories] = useState<Record<number, NavPoint[]>>({})
  const [benchHistory, setBenchHistory] = useState<NavPoint[] | null>(null)
  const [loadingCode, setLoadingCode] = useState<number | null>(null)
  const [benchYears, setBenchYears] = useState<1 | 3 | 5>(3)

  const runSearch = async () => {
    if (query.trim().length < 3) return
    setSearching(true)
    setError('')
    try {
      const r = await searchSchemes(query.trim())
      setResults(r)
      if (r.length === 0) setError('No matching schemes found — try a shorter query.')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Search failed.')
    } finally {
      setSearching(false)
    }
  }

  const toggleSelect = async (s: SchemeSearchResult) => {
    if (selected.some((x) => x.schemeCode === s.schemeCode)) {
      setSelected((prev) => prev.filter((x) => x.schemeCode !== s.schemeCode))
      return
    }
    if (selected.length >= 5) {
      setError('You can compare up to 5 funds at once.')
      return
    }
    setError('')
    setSelected((prev) => [...prev, s])
    if (!histories[s.schemeCode]) {
      setLoadingCode(s.schemeCode)
      try {
        const [h, bench] = await Promise.all([
          fetchNavHistoryCached(s.schemeCode),
          benchHistory ? Promise.resolve(benchHistory) : fetchNavHistoryCached(BENCHMARK_NIFTY50_FUND.schemeCode),
        ])
        setHistories((prev) => ({ ...prev, [s.schemeCode]: h }))
        if (!benchHistory) setBenchHistory(bench)
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not load fund NAV history.')
      } finally {
        setLoadingCode(null)
      }
    }
  }

  const chartSeries = useMemo(() => {
    return selected
      .map((s, idx) => {
        const h = histories[s.schemeCode]
        if (!h || h.length < 2) return null
        const recent = h.slice(-252 * 3) // last 3Y for clean comparison
        const norm = normalizeTo100(recent.map((p) => ({ x: new Date(p.date + 'T00:00:00').getTime(), y: p.nav })))
        return {
          label: `${s.schemeName.slice(0, 28)} (${planTypeOf(s.schemeName)})`,
          color: COMPARE_COLORS[idx % COMPARE_COLORS.length],
          points: norm,
        }
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
  }, [selected, histories])

  const primary = selected[0]
  const primaryHist = primary ? histories[primary.schemeCode] : undefined

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-base font-semibold text-slate-900">Discover &amp; Compare Mutual Funds</h2>
        <p className="mt-1 text-xs text-slate-500">
          Search AMFI schemes via mfapi.in, inspect trailing &amp; all-month rolling returns, volatility, worst drawdown,
          and compare up to 5 funds. Benchmark uses a real index fund&rsquo;s NAV ({BENCHMARK_NIFTY50_FUND.name}), never a raw index.
          No rankings, stars, or recommendations.
        </p>
        <div className="mt-3 flex gap-2">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void runSearch()}
            placeholder="Search fund name (e.g. Parag Parikh Flexi Cap, HDFC Mid-Cap)"
            className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <button
            onClick={() => void runSearch()}
            disabled={searching || query.trim().length < 3}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            {searching ? 'Searching…' : 'Search'}
          </button>
        </div>
        {error && <p className="mt-2 text-xs text-rose-600">{error}</p>}

        {results.length > 0 && (
          <ul className="mt-3 max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200">
            {results.slice(0, 40).map((r) => {
              const plan = planTypeOf(r.schemeName)
              const picked = selected.some((x) => x.schemeCode === r.schemeCode)
              return (
                <li key={r.schemeCode} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                  <div className="min-w-0 flex-1">
                    <span className="font-medium text-slate-900">{r.schemeName}</span>
                    <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                      {plan}
                    </span>
                  </div>
                  <button
                    onClick={() => void toggleSelect(r)}
                    className={`shrink-0 rounded-lg px-3 py-1 text-xs font-semibold ${
                      picked
                        ? 'bg-indigo-600 text-white'
                        : 'border border-slate-300 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {loadingCode === r.schemeCode ? 'Loading…' : picked ? 'Selected ✓' : '+ Compare'}
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      {selected.length > 0 && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-semibold text-slate-900">
              Selected Funds ({selected.length}/5) — Normalised Growth (Base 100)
            </h3>
            <div className="flex gap-1.5">
              {([1, 3, 5] as const).map((y) => (
                <button
                  key={y}
                  onClick={() => setBenchYears(y)}
                  className={`rounded-full px-3 py-1 text-xs font-semibold ${
                    benchYears === y ? 'bg-indigo-600 text-white' : 'border border-slate-300 text-slate-700'
                  }`}
                >
                  {y}Y
                </button>
              ))}
            </div>
          </div>

          {chartSeries.length > 0 && (
            <div className="mt-4">
              <LineChart
                height={240}
                series={chartSeries}
                yFmt={(n) => n.toFixed(0)}
                xFmt={(x) => new Date(x).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' })}
              />
            </div>
          )}

          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-3 font-semibold">Scheme</th>
                  <th className="py-2 pr-3 font-semibold">Plan</th>
                  <th className="py-2 pr-3 font-semibold">1Y CAGR</th>
                  <th className="py-2 pr-3 font-semibold">3Y CAGR</th>
                  <th className="py-2 pr-3 font-semibold">5Y CAGR</th>
                  <th className="py-2 pr-3 font-semibold">Volatility</th>
                  <th className="py-2 pr-3 font-semibold">Worst DD</th>
                  <th className="py-2 font-semibold">vs Nifty 50 ({benchYears}Y)</th>
                </tr>
              </thead>
              <tbody>
                {selected.map((s) => {
                  const h = histories[s.schemeCode] ?? []
                  const r1 = trailingReturnPct(h, 1)
                  const r3 = trailingReturnPct(h, 3)
                  const r5 = trailingReturnPct(h, 5)
                  const vol = annualisedVolatilityPct(h)
                  const dd = worstDrawdownPct(h)
                  const cmp = benchHistory ? compareWithBenchmark(h, benchHistory, benchYears) : null
                  return (
                    <tr key={s.schemeCode} className="border-b border-slate-100 last:border-0">
                      <td className="py-2 pr-3 font-medium text-slate-900">{s.schemeName}</td>
                      <td className="py-2 pr-3">{planTypeOf(s.schemeName)}</td>
                      <td className="py-2 pr-3">{r1 != null ? pct(r1, 2) : '—'}</td>
                      <td className="py-2 pr-3">{r3 != null ? pct(r3, 2) : '—'}</td>
                      <td className="py-2 pr-3">{r5 != null ? pct(r5, 2) : '—'}</td>
                      <td className="py-2 pr-3">{vol != null ? pct(vol, 2) : '—'}</td>
                      <td className="py-2 pr-3 text-rose-600">{dd != null ? pct(dd, 2) : '—'}</td>
                      <td className="py-2">
                        {cmp == null
                          ? '—'
                          : cmp.ok
                            ? `${cmp.excessPct >= 0 ? '+' : ''}${pct(cmp.excessPct, 2)}`
                            : cmp.reason}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {primaryHist && primaryHist.length > 0 && (() => {
            const roll = allMonthlyRollingReturns(primaryHist, benchYears)
            if (roll.length === 0) return null
            const vals = roll.map((r) => r.cagrPct).sort((a, b) => a - b)
            const min = vals[0]
            const med = vals[Math.floor(vals.length / 2)]
            const max = vals[vals.length - 1]
            return (
              <div className="mt-4 rounded-xl bg-slate-50 p-3 text-xs text-slate-700">
                <strong>{primary?.schemeName}</strong> — {benchYears}Y rolling returns across{' '}
                <strong>{roll.length}</strong> monthly start dates: Min {pct(min, 2)} · Median {pct(med, 2)} · Max{' '}
                {pct(max, 2)}.
              </div>
            )
          })()}
        </div>
      )}
    </div>
  )
}
