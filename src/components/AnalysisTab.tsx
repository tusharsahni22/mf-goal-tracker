import { useEffect, useMemo, useState } from 'react'
import type { Allocations, Bucket, Goal, Holding } from '../lib/types'
import { classifyHolding, dayChangeForHolding, fifoGains, glideEquityPct, riskFromNavHistory } from '../lib/analysis'
import { fetchLatestNav, fetchNavHistoryCached, type NavPoint } from '../lib/nav'
import { computeGoalStats } from '../lib/goals'
import { fmtDate, inr, inrShort, pct, uid } from '../lib/format'
import { xirr } from '../lib/xirr'
import { LTCG_EXEMPTION, priceOf, realisedGainsYTD, redeemPreview } from '../lib/tax'
import {
  drawdownSeries,
  monthlyFlowSeries,
  normalizeTo100,
  portfolioValueSeries,
  rollingReturns,
  toMs,
} from '../lib/charts'
import { GroupedBars, LineChart } from './charts'
import Explain from './Explain'

const NIFTY_CODE = 120716 // UTI Nifty 50 Index Fund — Direct Growth (benchmark proxy)

function Section({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="text-base font-semibold text-slate-900">{title}</h2>
      {sub && <p className="mt-1 text-xs leading-relaxed text-slate-500">{sub}</p>}
      <div className="mt-4">{children}</div>
    </div>
  )
}

export default function AnalysisTab({
  holdings,
  goals,
  allocations,
  buckets,
  onUpdateBuckets,
  redeemHoldingId,
}: {
  holdings: Holding[]
  goals: Goal[]
  allocations: Allocations
  buckets: Bucket[]
  onUpdateBuckets: (b: Bucket[]) => void
  redeemHoldingId?: string | null
}) {
  const [histories, setHistories] = useState<Record<number, NavPoint[]>>({})
  const [nifty, setNifty] = useState<NavPoint[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [newBucketName, setNewBucketName] = useState('')
  const [newBucketHoldings, setNewBucketHoldings] = useState<string[]>([])

  // --- Redeem preview state ---
  const [redeemId, setRedeemId] = useState<string | null>(null)
  const [redeemMode, setRedeemMode] = useState<'amount' | 'units'>('amount')
  const [redeemInput, setRedeemInput] = useState('50000')
  const [slabRate, setSlabRate] = useState(0.3)
  const [vsRange, setVsRange] = useState<'6M' | '1Y' | 'All'>('1Y')
  // "Preview a redemption" from a holding jumps here with that fund pre-picked.
  useEffect(() => {
    if (redeemHoldingId) setRedeemId(redeemHoldingId)
  }, [redeemHoldingId])
  const redeemHolding =
    holdings.find((h) => h.id === redeemId) ??
    holdings.find((h) => (h.transactions ?? []).length > 0) ??
    holdings[0]
  const ytd = useMemo(() => realisedGainsYTD(holdings), [holdings])
  const exemptionUsed = Math.min(ytd.ltcg, LTCG_EXEMPTION)
  const exemptionRemaining = Math.max(0, LTCG_EXEMPTION - exemptionUsed)
  const redeemUnits = useMemo(() => {
    if (!redeemHolding) return 0
    const n = parseFloat(redeemInput)
    if (!Number.isFinite(n) || n <= 0) return 0
    if (redeemMode === 'units') return n
    const price = priceOf(redeemHolding)
    return price > 0 ? n / price : 0
  }, [redeemHolding, redeemInput, redeemMode])
  const preview = redeemHolding
    ? redeemPreview(redeemHolding, redeemUnits, { slabRate, exemptionRemaining })
    : null

  // --- Charts from NAV history (portfolio value needs units; else "needs CAS") ---
  const valueSeries = useMemo(() => portfolioValueSeries(holdings, histories), [holdings, histories])
  const hasUnits = holdings.some((h) => h.units != null && h.units > 0)
  const valuePoints = useMemo(() => valueSeries.map((p) => ({ x: toMs(p.date), y: p.value })), [valueSeries])
  const niftyPoints = useMemo(() => (nifty ?? []).map((p) => ({ x: toMs(p.date), y: p.nav })), [nifty])
  const vsCutoff = vsRange === '6M' ? Date.now() - 182 * 86400000 : vsRange === '1Y' ? Date.now() - 365 * 86400000 : 0
  const vsPortfolio = useMemo(
    () => normalizeTo100(valuePoints.filter((p) => p.x >= vsCutoff)),
    [valuePoints, vsCutoff],
  )
  const vsNifty = useMemo(
    () => normalizeTo100(niftyPoints.filter((p) => p.x >= vsCutoff)),
    [niftyPoints, vsCutoff],
  )
  const rolling = useMemo(() => rollingReturns(valuePoints), [valuePoints])
  const drawdown = useMemo(() => drawdownSeries(valuePoints), [valuePoints])
  const monthlyFlows = useMemo(() => monthlyFlowSeries(holdings, histories, 12), [holdings, histories])

  const loadHistories = async () => {
    setLoading(true)
    setError('')
    try {
      const codes = [...new Set(holdings.map((h) => h.schemeCode).filter((c): c is number => c != null))]
      const entries = await Promise.all(
        codes.map(async (c) => [c, await fetchNavHistoryCached(c)] as const),
      )
      const map: Record<number, NavPoint[]> = {}
      for (const [c, h] of entries) map[c] = h
      setHistories(map)
      setNifty(map[NIFTY_CODE] ?? (await fetchNavHistoryCached(NIFTY_CODE)))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load NAV history.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadHistories()
    // Only on first mount — refresh with the button below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const stats = computeGoalStats(goals, holdings, allocations)

  // --- Rebalance: drift vs glide path, per goal ---
  const rebalance = stats.map((s) => {
    let equity = 0
    let total = 0
    for (const h of holdings) {
      const p = allocations[h.id]?.[s.goal.id] ?? 0
      if (p <= 0) continue
      const v = (h.currentValue * p) / 100
      total += v
      if (classifyHolding(h) === 'equity') equity += v
    }
    const currentEquityPct = total > 0 ? (equity / total) * 100 : 0
    const targetEquityPct = glideEquityPct(s.monthsLeft)
    const drift = currentEquityPct - targetEquityPct
    // ₹ to move to reach target equity: move |drift|% of the goal's value between equity and safe.
    const moveAmount = (Math.abs(drift) / 100) * total
    return { ...s, currentEquityPct, targetEquityPct, drift, moveAmount }
  })

  // --- Buckets: auto (Equity / Debt / Gold) + custom ---
  const autoBuckets: { name: string; holdings: Holding[] }[] = [
    { name: 'Equity', holdings: holdings.filter((h) => classifyHolding(h) === 'equity') },
    { name: 'Debt / Liquid', holdings: holdings.filter((h) => classifyHolding(h) === 'debt') },
    { name: 'Gold', holdings: holdings.filter((h) => classifyHolding(h) === 'gold') },
  ]
  const bucketView = (name: string, hs: Holding[]) => {
    const invested = hs.reduce((s, h) => s + h.invested, 0)
    const current = hs.reduce((s, h) => s + h.currentValue, 0)
    const txns = hs.flatMap((h) => h.transactions ?? [])
    const live = txns.length > 0 ? xirr(txns, current, new Date().toISOString().slice(0, 10)) : null
    const day = hs.reduce((s, h) => s + (dayChangeForHolding(h)?.amount ?? 0), 0)
    const dayKnown = hs.some((h) => dayChangeForHolding(h) !== null)
    return { name, invested, current, gainPct: invested > 0 ? ((current - invested) / invested) * 100 : 0, live, day, dayKnown, count: hs.length }
  }

  // --- Capital gains (FIFO) ---
  const gains = holdings.map((h) => ({ holding: h, g: fifoGains(h) }))
  const anyTxns = gains.some((x) => x.g.hasTransactions)
  const totalLtcg = gains.reduce((s, x) => s + Math.max(0, x.g.ltcg), 0)
  const totalStcg = gains.reduce((s, x) => s + Math.max(0, x.g.stcg), 0)
  const totalTaxableLtcg = Math.max(0, totalLtcg - 125000)

  // --- Risk + vs Nifty, from NAV history ---
  // Portfolio volatility is a value-weighted average of holding volatilities —
  // simplified, labelled as such in the UI; computed per holding in the table below.
  const windowReturn = (hist: NavPoint[] | undefined, tradingDays: number): number | null => {
    if (!hist || hist.length <= tradingDays) return null
    const last = hist[hist.length - 1].nav
    const prev = hist[hist.length - 1 - tradingDays].nav
    return (last / prev - 1) * 100
  }
  const portfolioWindowReturn = (tradingDays: number): number | null => {
    const total = holdings.reduce((s, h) => s + h.currentValue, 0)
    if (total <= 0) return null
    let sum = 0
    let covered = 0
    for (const h of holdings) {
      if (h.schemeCode == null) continue
      const r = windowReturn(histories[h.schemeCode], tradingDays)
      if (r == null) continue
      sum += (h.currentValue / total) * r
      covered += h.currentValue / total
    }
    return covered > 0 ? sum / covered : null
  }
  const niftyStats = nifty ? riskFromNavHistory(nifty.slice(-756)) : null
  const windows: { label: string; days: number }[] = [
    { label: '1m', days: 21 },
    { label: '3m', days: 63 },
    { label: '6m', days: 126 },
    { label: '1y', days: 252 },
    { label: '3y', days: 756 },
  ]

  return (
    <div className="space-y-6">
      {holdings.length === 0 && (
        <p className="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm leading-relaxed text-indigo-900">
          No holdings yet — import a Detailed CAS or add a fund first. Rebalance, buckets, capital
          gains, risk and the Nifty comparison will fill in once holdings exist.
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">
          InvestApps-style analysis, in plain form. Risk and Nifty figures come from live NAV history
          (mfapi.in) — simple, honest calculations, labelled where simplified.
        </p>
        <button
          onClick={() => void loadHistories()}
          disabled={loading}
          className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 shadow-sm disabled:opacity-50"
        >
          {loading ? 'Loading NAV history…' : 'Refresh history'}
        </button>
      </div>
      {error && <p className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}

      <Section
        title="Rebalance — drift against the glide path"
        sub="Target equity % falls as the goal approaches (80% when >5y away, 65% at 3–5y, 50% at 1–3y, 30% in the final year, 10% at target). Drift shows how far each goal's holdings sit from that glide path, and what to move."
      >
        <div className="space-y-2 md:hidden">
          {rebalance.map((r) => (
            <div key={r.goal.id} className="rounded-xl border border-slate-200 p-3">
              <div className="flex items-baseline justify-between gap-2">
                <p className="font-semibold text-slate-900">{r.goal.name}</p>
                <p className={`text-sm font-bold ${Math.abs(r.drift) < 5 ? 'text-emerald-600' : 'text-amber-600'}`}>
                  Drift {r.drift >= 0 ? '+' : ''}{pct(r.drift)}
                </p>
              </div>
              <p className="mt-1 text-xs text-slate-500">
                Equity now {pct(r.currentEquityPct)} ({inr(r.current)}) · glide target {r.targetEquityPct}%
              </p>
              <p className="mt-1 text-sm text-slate-600">
                {r.current === 0 ? 'No holdings yet' : Math.abs(r.drift) < 5
                  ? 'On track — no move needed'
                  : r.drift > 0
                    ? `Move ${inr(r.moveAmount)} from equity to safe`
                    : `Move ${inr(r.moveAmount)} from safe to equity`}
              </p>
            </div>
          ))}
        </div>
        <div className="hidden overflow-x-auto md:block">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                <th className="py-2 pr-3 font-semibold">Goal</th>
                <th className="py-2 pr-3 font-semibold">Equity now</th>
                <th className="py-2 pr-3 font-semibold">Glide target</th>
                <th className="py-2 pr-3 font-semibold">Drift</th>
                <th className="py-2 font-semibold">What to move</th>
              </tr>
            </thead>
            <tbody>
              {rebalance.map((r) => (
                <tr key={r.goal.id} className="border-b border-slate-100 last:border-0">
                  <td className="py-2 pr-3 font-medium">{r.goal.name}</td>
                  <td className="py-2 pr-3">{pct(r.currentEquityPct)} ({inr(r.current)})</td>
                  <td className="py-2 pr-3">{r.targetEquityPct}%</td>
                  <td className={`py-2 pr-3 font-medium ${Math.abs(r.drift) < 5 ? 'text-emerald-600' : 'text-amber-600'}`}>
                    {r.drift >= 0 ? '+' : ''}{pct(r.drift)}
                  </td>
                  <td className="py-2 text-slate-600">
                    {r.current === 0 ? 'No holdings yet' : Math.abs(r.drift) < 5
                      ? 'On track — no move needed'
                      : r.drift > 0
                        ? `Move ${inr(r.moveAmount)} from equity to safe`
                        : `Move ${inr(r.moveAmount)} from safe to equity`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section
        title="Buckets"
        sub="Group holdings portfolio-wide or inside a goal. Each bucket shows its own return and 1-day change. XIRR is live only where CAS transactions exist; otherwise the blended gain % is shown."
      >
        <div className="grid gap-3 sm:grid-cols-3">
          {autoBuckets.map((b) => {
            const v = bucketView(b.name, b.holdings)
            return (
              <div key={b.name} className="rounded-xl border border-slate-200 p-4">
                <p className="font-semibold text-slate-900">{v.name} <span className="text-xs font-normal text-slate-500">· {v.count} holdings</span></p>
                <p className="mt-2 text-lg font-bold">{inr(v.current)}</p>
                <p className="text-xs text-slate-500">Invested {inr(v.invested)} · {v.live != null ? `XIRR ${pct(v.live * 100, 2)}` : `Gain ${pct(v.gainPct)}`}</p>
                <p className={`mt-1 text-xs font-medium ${v.day >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                  1-day: {v.dayKnown ? `${v.day >= 0 ? '+' : ''}${inr(v.day)}` : '— (needs NAV)'}
                </p>
              </div>
            )
          })}
        </div>
        <div className="mt-5">
          <p className="text-sm font-semibold text-slate-900">Your buckets</p>
          {buckets.length === 0 && <p className="mt-1 text-xs text-slate-500">No custom buckets yet — create one below.</p>}
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            {buckets.map((b) => {
              const hs = holdings.filter((h) => b.holdingIds.includes(h.id))
              const v = bucketView(b.name, hs)
              return (
                <div key={b.id} className="rounded-xl border border-slate-200 p-4">
                  <div className="flex items-start justify-between">
                    <p className="font-semibold text-slate-900">{v.name} <span className="text-xs font-normal text-slate-500">· {v.count} holdings</span></p>
                    <button
                      onClick={() => onUpdateBuckets(buckets.filter((x) => x.id !== b.id))}
                      className="text-xs font-medium text-rose-600"
                    >
                      Delete
                    </button>
                  </div>
                  <p className="mt-2 text-lg font-bold">{inr(v.current)}</p>
                  <p className="text-xs text-slate-500">Invested {inr(v.invested)} · {v.live != null ? `XIRR ${pct(v.live * 100, 2)}` : `Gain ${pct(v.gainPct)}`}</p>
                  <p className={`mt-1 text-xs font-medium ${v.day >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                    1-day: {v.dayKnown ? `${v.day >= 0 ? '+' : ''}${inr(v.day)}` : '— (needs NAV)'}
                  </p>
                </div>
              )
            })}
          </div>
          <div className="mt-4 rounded-xl bg-slate-50 p-3">
            <input
              value={newBucketName}
              onChange={(e) => setNewBucketName(e.target.value)}
              placeholder="New bucket name, e.g. Core equity"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:max-w-xs"
            />
            <div className="mt-2 flex flex-wrap gap-2">
              {holdings.map((h) => (
                <label key={h.id} className="flex items-center gap-1.5 rounded-full border border-slate-300 bg-white px-3 py-1 text-xs">
                  <input
                    type="checkbox"
                    checked={newBucketHoldings.includes(h.id)}
                    onChange={(e) =>
                      setNewBucketHoldings(
                        e.target.checked ? [...newBucketHoldings, h.id] : newBucketHoldings.filter((x) => x !== h.id),
                      )
                    }
                  />
                  {h.name.split(' — ')[0]}
                </label>
              ))}
            </div>
            <button
              onClick={() => {
                if (!newBucketName.trim() || newBucketHoldings.length === 0) return
                onUpdateBuckets([...buckets, { id: uid('bucket'), name: newBucketName.trim(), holdingIds: newBucketHoldings }])
                setNewBucketName('')
                setNewBucketHoldings([])
              }}
              className="mt-3 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white"
            >
              Create bucket
            </button>
          </div>
        </div>
      </Section>

      <Section
        title="Capital gains — FIFO lots"
        sub="Lots are built from your CAS transactions (oldest buy sold first). Equity held > 12 months is LTCG; ≤ 12 months is STCG. Equity LTCG up to ₹1.25L per financial year is exempt. Debt / gold holding periods and rates differ — this is a simplified equity-first view, not tax advice."
      >
        <Explain label="What do LTCG, STCG and FIFO mean?">
          When you sell, your profit is a &ldquo;capital gain&rdquo;. Long-term (LTCG) means you held the
          units over 12 months — taxed at 12.5% after a ₹1.25L yearly exemption. Short-term (STCG) means
          under 12 months — taxed at 20% for equity funds. FIFO means the oldest units you bought are
          counted as sold first.
        </Explain>
        {!anyTxns ? (
          <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            No transactions yet — upload a Detailed CAS on the Import tab and the FIFO lots, LTCG/STCG split
            and exemption summary will appear here. Unrealised gain on the snapshot is{' '}
            {inr(holdings.reduce((s, h) => s + (h.currentValue - h.invested), 0))} in total, but without
            purchase dates it cannot be split into LTCG / STCG.
          </p>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Unrealised LTCG</p><p className="font-bold">{inr(totalLtcg)}</p></div>
              <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Unrealised STCG</p><p className="font-bold">{inr(totalStcg)}</p></div>
              <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">LTCG exemption used</p><p className="font-bold">{inr(Math.min(totalLtcg, 125000))} / ₹1,25,000</p></div>
              <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Taxable LTCG (above exemption)</p><p className="font-bold text-rose-600">{inr(totalTaxableLtcg)}</p></div>
            </div>

            {/* LTCG vs STCG split + exemption progress + year-to-date realised */}
            <div className="mt-4 rounded-xl border border-slate-200 p-4">
              <p className="text-sm font-semibold text-slate-900">How your gain splits — and your exemption this year</p>
              <div className="mt-3 space-y-2">
                {[
                  { label: 'Long-term gain (held over 12 months)', value: totalLtcg, color: 'var(--success)' },
                  { label: 'Short-term gain (held under 12 months)', value: totalStcg, color: 'var(--warning)' },
                ].map((row) => {
                  const max = Math.max(totalLtcg, totalStcg, 1)
                  return (
                    <div key={row.label}>
                      <p className="flex justify-between text-sm text-slate-500">
                        <span>{row.label}</span>
                        <span className="font-semibold text-slate-900">{inr(row.value)}</span>
                      </p>
                      <div className="mt-1 h-2.5 overflow-hidden rounded-full" style={{ background: 'var(--input-bg)' }}>
                        <div className="animate-bar h-full rounded-full" style={{ width: `${Math.max(2, (row.value / max) * 100)}%`, background: row.color }} />
                      </div>
                    </div>
                  )
                })}
              </div>
              <p className="mt-3 flex justify-between text-sm text-slate-500">
                <span>₹1.25L LTCG exemption used this year (from redemptions so far)</span>
                <span className="font-semibold text-slate-900">{inr(exemptionUsed)} of ₹1,25,000</span>
              </p>
              <div className="mt-1 h-2.5 overflow-hidden rounded-full" style={{ background: 'var(--input-bg)' }}>
                <div
                  className="animate-bar h-full rounded-full"
                  style={{ width: `${Math.min(100, (exemptionUsed / LTCG_EXEMPTION) * 100)}%`, background: 'var(--gradient-brand)' }}
                />
              </div>
              <p className="mt-2 text-sm leading-relaxed text-slate-500">
                Realised this financial year (from redemptions in your CAS): STCG {inr(ytd.stcg)} · LTCG {inr(ytd.ltcg)}.
                {exemptionRemaining > 0
                  ? ` You still have ${inr(exemptionRemaining)} of the ₹1.25L exemption left — long-term gains up to that amount are tax-free.`
                  : ' Your ₹1.25L exemption is fully used this year — further long-term gains are taxed at 12.5%.'}
              </p>
            </div>
            <div className="mt-4 space-y-2 md:hidden">
              {gains.filter((x) => x.g.hasTransactions).map((x) => (
                <div key={x.holding.id} className="rounded-xl border border-slate-200 p-3">
                  <p className="font-semibold text-slate-900">{x.holding.name}</p>
                  <p className="text-xs text-slate-500">{x.g.lots.length} lots · {x.g.totalUnits.toLocaleString('en-IN', { maximumFractionDigits: 2 })} units</p>
                  <p className="mt-1 text-sm">LTCG {inr(Math.max(0, x.g.ltcg))} · STCG {inr(Math.max(0, x.g.stcg))}</p>
                </div>
              ))}
            </div>
            <div className="mt-4 hidden overflow-x-auto md:block">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                    <th className="py-2 pr-3 font-semibold">Holding</th>
                    <th className="py-2 pr-3 font-semibold">Lots</th>
                    <th className="py-2 pr-3 font-semibold">LTCG</th>
                    <th className="py-2 font-semibold">STCG</th>
                  </tr>
                </thead>
                <tbody>
                  {gains.filter((x) => x.g.hasTransactions).map((x) => (
                    <tr key={x.holding.id} className="border-b border-slate-100 last:border-0">
                      <td className="py-2 pr-3 font-medium">{x.holding.name}</td>
                      <td className="py-2 pr-3">{x.g.lots.length} lots · {x.g.totalUnits.toLocaleString('en-IN', { maximumFractionDigits: 2 })} units</td>
                      <td className="py-2 pr-3">{inr(Math.max(0, x.g.ltcg))}</td>
                      <td className="py-2">{inr(Math.max(0, x.g.stcg))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Section>

      <Section
        title="Redeem preview — what tax will be cut?"
        sub="Pick a fund and an amount. See the tax BEFORE anything happens — this app never actually redeems anything, it is a preview only. Estimate, not tax advice: equity STCG 20% (≤12 months), LTCG 12.5% above the ₹1.25L yearly exemption (>12 months); debt funds at your slab rate; gold STCG at slab, LTCG 12.5%."
      >
        {holdings.length === 0 ? (
          <p className="text-sm text-slate-500">No holdings yet — import a CAS or add a fund first.</p>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-sm font-medium text-slate-700">
                Fund
                <select
                  value={redeemHolding?.id ?? ''}
                  onChange={(e) => setRedeemId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  {holdings.map((h) => (
                    <option key={h.id} value={h.id}>{h.name.split(' — ')[0]}</option>
                  ))}
                </select>
              </label>
              <label className="block text-sm font-medium text-slate-700">
                Your slab rate (for debt funds and gold short-term gains)
                <select
                  value={slabRate}
                  onChange={(e) => setSlabRate(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value={0.05}>5% slab</option>
                  <option value={0.1}>10% slab</option>
                  <option value={0.2}>20% slab</option>
                  <option value={0.3}>30% slab</option>
                </select>
              </label>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <div className="flex rounded-full border border-slate-300 p-1" role="group" aria-label="Redeem by amount or units">
                {(['amount', 'units'] as const).map((m) => (
                  <button
                    key={m}
                    onClick={() => setRedeemMode(m)}
                    aria-pressed={redeemMode === m}
                    className="rounded-full px-3 py-1.5 text-xs font-semibold"
                    style={redeemMode === m ? { background: 'var(--gradient-brand)', color: '#fff' } : { color: 'var(--text-secondary)' }}
                  >
                    {m === 'amount' ? 'By amount (₹)' : 'By units'}
                  </button>
                ))}
              </div>
              <input
                type="number"
                min={0}
                value={redeemInput}
                onChange={(e) => setRedeemInput(e.target.value)}
                className="w-40 rounded-lg border border-slate-300 px-3 py-2 text-sm"
                aria-label={redeemMode === 'amount' ? 'Amount to redeem in rupees' : 'Units to redeem'}
                placeholder={redeemMode === 'amount' ? '50000' : '100'}
              />
              {redeemHolding && redeemUnits > 0 && (
                <span className="text-sm text-slate-500">
                  ≈ {redeemUnits.toLocaleString('en-IN', { maximumFractionDigits: 2 })} units at ₹{priceOf(redeemHolding).toFixed(2)} each
                </span>
              )}
            </div>

            {!redeemHolding || (redeemHolding.transactions ?? []).length === 0 ? (
              <p className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                Upload your CAS to see your exact tax for this fund — without purchase dates we can&rsquo;t
                work out which units are short-term and which are long-term.
              </p>
            ) : preview == null || preview.units <= 0 ? (
              <p className="mt-4 text-sm text-slate-500">Enter an amount above ₹0 to see the preview.</p>
            ) : (
              <div className="mt-4 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <p className="text-base leading-relaxed text-slate-700">
                  If you sell {inr(preview.value)} of {redeemHolding.name.split(' — ')[0]} today, about{' '}
                  <strong className="text-slate-900">{inr(preview.totalTax)} goes as tax</strong> (
                  {inr(preview.stcgTax)} short-term + {inr(preview.ltcgTax)} long-term), you keep about{' '}
                  <strong className="text-slate-900">{inr(preview.net)}</strong>.
                </p>
                <div className="mt-3 space-y-1.5 text-sm">
                  <p className="flex justify-between"><span className="text-slate-500">Redemption value ({preview.units.toLocaleString('en-IN', { maximumFractionDigits: 2 })} units)</span><strong>{inr(preview.value)}</strong></p>
                  <p className="flex justify-between"><span className="text-slate-500">Total gain on those units</span><strong>{inr(preview.totalGain)}</strong></p>
                  <p className="flex justify-between"><span className="text-slate-500">Short-term gain · tax at {preview.stcgRateLabel}</span><strong>{inr(preview.stcgGain)} → {inr(preview.stcgTax)} tax</strong></p>
                  <p className="flex justify-between"><span className="text-slate-500">Long-term gain · tax at {preview.ltcgRateLabel}</span><strong>{inr(preview.ltcgGain)} → {inr(preview.ltcgTax)} tax</strong></p>
                  {preview.ltcgGain > 0 && exemptionRemaining > 0 && (
                    <p className="flex justify-between"><span className="text-slate-500">LTCG exemption used by this redemption</span><strong>{inr(Math.min(preview.ltcgGain, exemptionRemaining))} of {inr(exemptionRemaining)} left</strong></p>
                  )}
                  <p className="flex justify-between border-t border-slate-200 pt-2"><span className="font-semibold">You keep after tax</span><strong>{inr(preview.net)}</strong></p>
                </div>
                <p className="mt-3 text-xs leading-relaxed text-slate-500">
                  Oldest units are sold first (FIFO). Rates shown next to each line so you can see why.
                  This is an estimate for planning — your actual tax depends on your full year&rsquo;s gains
                  and your slab; consult a tax adviser for filing. Nothing is redeemed by this app.
                </p>
              </div>
            )}
          </>
        )}
      </Section>

      <Section
        title="Risk — from NAV history"
        sub="Simple, honest maths on daily NAV moves (mfapi.in / AMFI): annualised volatility = daily std-dev × √252; worst drawdown = largest peak-to-trough fall in the period shown. Rolling returns are point-to-point NAV changes. No Monte Carlo, no factor model — labelled as simplified."
      >
        <Explain label="What are volatility and drawdown?">
          Volatility is how jumpy a fund&rsquo;s price is — a high number means bigger daily ups and downs.
          Drawdown is the biggest fall from a peak: if a fund was ₹100, fell to ₹85, then recovered, its
          worst drawdown was 15%. Both come from past NAVs; they don&rsquo;t predict the future.
        </Explain>
        {loading && <p className="text-sm text-slate-500">Loading NAV history…</p>}
        {!loading && (
          <>
          <div className="space-y-2 md:hidden">
            {holdings.filter((h) => h.schemeCode != null).map((h) => {
              const hist = h.schemeCode ? histories[h.schemeCode] : undefined
              const r = hist ? riskFromNavHistory(hist.slice(-756)) : null
              return (
                <div key={h.id} className="rounded-xl border border-slate-200 p-3">
                  <p className="font-semibold text-slate-900">{h.name.split(' — ')[0]}</p>
                  <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
                    <p className="text-xs text-slate-500">Volatility (ann.)</p><p className="text-right font-medium">{r?.volatilityPct != null ? pct(r.volatilityPct) : '—'}</p>
                    <p className="text-xs text-slate-500">Worst drawdown</p><p className="text-right font-medium text-rose-600">{r?.maxDrawdownPct != null ? pct(r.maxDrawdownPct) : '—'}</p>
                    <p className="text-xs text-slate-500">1y return</p><p className="text-right font-medium">{r?.return1y != null ? pct(r.return1y) : '—'}</p>
                    <p className="text-xs text-slate-500">3y return</p><p className="text-right font-medium">{r?.return3y != null ? pct(r.return3y) : '—'}</p>
                  </div>
                </div>
              )
            })}
          </div>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                  <th className="py-2 pr-3 font-semibold">Fund</th>
                  <th className="py-2 pr-3 font-semibold">Volatility (ann.)</th>
                  <th className="py-2 pr-3 font-semibold">Worst drawdown</th>
                  <th className="py-2 pr-3 font-semibold">1y return</th>
                  <th className="py-2 font-semibold">3y return</th>
                </tr>
              </thead>
              <tbody>
                {holdings.filter((h) => h.schemeCode != null).map((h) => {
                  const hist = h.schemeCode ? histories[h.schemeCode] : undefined
                  const r = hist ? riskFromNavHistory(hist.slice(-756)) : null
                  return (
                    <tr key={h.id} className="border-b border-slate-100 last:border-0">
                      <td className="py-2 pr-3 font-medium">{h.name.split(' — ')[0]}</td>
                      <td className="py-2 pr-3">{r?.volatilityPct != null ? pct(r.volatilityPct) : '—'}</td>
                      <td className="py-2 pr-3 text-rose-600">{r?.maxDrawdownPct != null ? pct(r.maxDrawdownPct) : '—'}</td>
                      <td className="py-2 pr-3">{r?.return1y != null ? pct(r.return1y) : '—'}</td>
                      <td className="py-2">{r?.return3y != null ? pct(r.return3y) : '—'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          </>
        )}
        {/* Rolling returns + worst drawdown charts — need units; otherwise "needs CAS". */}
        {!hasUnits ? (
          <p className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            Rolling returns and drawdown charts need CAS upload — they are drawn from your units × NAV
            history, and there are no units yet.
          </p>
        ) : valuePoints.length > 30 ? (
          <div className="mt-5 space-y-5">
            <div>
              <p className="text-sm font-semibold text-slate-900">Rolling 1-year return</p>
              <p className="text-xs text-slate-500">Your portfolio&rsquo;s return over each trailing 12-month window, from real NAVs.</p>
              <div className="mt-2">
                <LineChart
                  height={180}
                  yFmt={(n) => `${n.toFixed(1)}%`}
                  xFmt={(ms) => new Date(ms).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' })}
                  series={[{ label: 'Rolling 1y return', color: 'var(--primary)', points: rolling }]}
                />
              </div>
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-900">Worst drawdown</p>
              <p className="text-xs text-slate-500">How far your portfolio fell from its peak at each point — the lowest point is your worst drawdown.</p>
              <div className="mt-2">
                <LineChart
                  height={180}
                  yFmt={(n) => `${n.toFixed(1)}%`}
                  xFmt={(ms) => new Date(ms).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' })}
                  series={[{ label: 'Drawdown', color: 'var(--error)', area: true, points: drawdown }]}
                />
              </div>
            </div>
          </div>
        ) : (
          <p className="mt-4 text-sm text-slate-500">Not enough NAV history yet to draw rolling returns — try again after a NAV refresh.</p>
        )}
      </Section>

      <Section
        title="Portfolio vs Nifty 50"
        sub="Your holdings' value-weighted NAV return vs the UTI Nifty 50 Index Fund (Direct Growth, AMFI 120716) over the same windows. Approximate — each fund's window is taken from its own NAV history, and the snapshot holdings have no purchase dates, so this compares NAV moves, not your personal XIRR."
      >
        <Explain label="What is the Nifty 50?">
          The Nifty 50 is India&rsquo;s 50 biggest companies, rolled into one index. The comparison fund
          simply tracks it. If your line is above the Nifty line, your funds grew faster than the big-50
          market over that period — and vice versa.
        </Explain>
        {!hasUnits ? (
          <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            The comparison chart needs CAS upload — it is drawn from your units × NAV history.
          </p>
        ) : vsPortfolio.length > 1 && vsNifty.length > 1 ? (
          <div className="mb-5">
            <div className="mb-3 flex gap-2" role="group" aria-label="Comparison range">
              {(['6M', '1Y', 'All'] as const).map((r) => (
                <button
                  key={r}
                  onClick={() => setVsRange(r)}
                  aria-pressed={vsRange === r}
                  className="rounded-full px-3.5 py-1.5 text-xs font-semibold"
                  style={
                    vsRange === r
                      ? { background: 'var(--gradient-brand)', color: '#fff', boxShadow: 'var(--shadow-glow)' }
                      : { border: '1px solid var(--card-border)', color: 'var(--text-secondary)', background: 'var(--card-bg)' }
                  }
                >
                  {r}
                </button>
              ))}
            </div>
            <LineChart
              height={220}
              yFmt={(n) => `${n.toFixed(0)}`}
              xFmt={(ms) => new Date(ms).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' })}
              series={[
                { label: 'Your portfolio', color: 'var(--primary)', points: vsPortfolio },
                { label: 'Nifty 50 fund', color: '#9ca3af', dashed: true, points: vsNifty },
              ]}
            />
            <p className="mt-1 text-xs text-slate-500">Both lines start at 100 — above 100 means growth since the start of the range.</p>
          </div>
        ) : (
          <p className="mb-5 text-sm text-slate-500">Loading comparison chart… (needs NAV history for your funds and the Nifty 50 fund).</p>
        )}
        <div className="space-y-2 md:hidden">
          {windows.map((w) => {
            const p = portfolioWindowReturn(w.days)
            const n = windowReturn(nifty ?? undefined, w.days)
            return (
              <div key={w.label} className="flex items-baseline justify-between gap-2 rounded-xl border border-slate-200 p-3">
                <p className="font-semibold text-slate-900">{w.label}</p>
                <p className="text-sm">
                  You {p != null ? pct(p) : '—'} · Nifty {n != null ? pct(n) : '—'}{' '}
                  <span className={`font-bold ${p != null && n != null ? (p - n >= 0 ? 'text-emerald-600' : 'text-rose-600') : ''}`}>
                    {p != null && n != null ? `(${p - n >= 0 ? '+' : ''}${pct(p - n)})` : ''}
                  </span>
                </p>
              </div>
            )
          })}
        </div>
        <div className="hidden overflow-x-auto md:block">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                <th className="py-2 pr-3 font-semibold">Window</th>
                <th className="py-2 pr-3 font-semibold">Your portfolio</th>
                <th className="py-2 pr-3 font-semibold">Nifty 50 fund</th>
                <th className="py-2 font-semibold">Difference</th>
              </tr>
            </thead>
            <tbody>
              {windows.map((w) => {
                const p = portfolioWindowReturn(w.days)
                const n = windowReturn(nifty ?? undefined, w.days)
                const nifty1y = niftyStats
                void nifty1y
                return (
                  <tr key={w.label} className="border-b border-slate-100 last:border-0">
                    <td className="py-2 pr-3 font-medium">{w.label}</td>
                    <td className="py-2 pr-3">{p != null ? pct(p) : '—'}</td>
                    <td className="py-2 pr-3">{n != null ? pct(n) : '—'}</td>
                    <td className={`py-2 font-medium ${p != null && n != null ? (p - n >= 0 ? 'text-emerald-600' : 'text-rose-600') : ''}`}>
                      {p != null && n != null ? `${p - n >= 0 ? '+' : ''}${pct(p - n)}` : '—'}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Section>

      <Section
        title="Monthly SIP vs growth"
        sub="Each month: what you put in (SIPs and buys, minus redemptions) vs how much your money grew from NAV moves. From your CAS transactions and real NAVs."
      >
        {!anyTxns ? (
          <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            Needs CAS upload — monthly invested vs growth is built from your CAS transactions.
          </p>
        ) : monthlyFlows.length === 0 ? (
          <p className="text-sm text-slate-500">No monthly data to draw yet.</p>
        ) : (
          <GroupedBars
            height={220}
            yFmt={(n) => inrShort(n)}
            groups={monthlyFlows.map((m) => ({
              label: new Date(m.month + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'short' }),
              bars: [
                { label: 'You put in', value: m.invested, color: 'var(--primary)' },
                { label: 'Growth', value: m.growth, color: '#22c55e' },
              ],
            }))}
          />
        )}
      </Section>
    </div>
  )
}
