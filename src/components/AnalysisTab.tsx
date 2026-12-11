import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Allocations, Bucket, Goal, Holding } from '../lib/types'
import { classifyHolding, fifoGains, rebalanceRecommendation, riskFromNavHistory, type RebalanceAction } from '../lib/analysis'
import { brokerDisplayName } from '../lib/broker'
import { haptics } from '../lib/haptics'
import { fetchNavHistoryCached, type NavPoint } from '../lib/nav'
import { computeGoalStats } from '../lib/goals'
import { inr, inrShort, pct, uid } from '../lib/format'
import { holdingLotSummary, LTCG_EXEMPTION, priceOf, realisedGainsYTD, redeemPreview, redeemTaxSplitPlan, taxTypeOf } from '../lib/tax'
import { fetchSchemeExitLoad, type ExitLoadRule } from '../lib/exitLoad'
import {
  dailyChangeSeries,
  drawdownSeries,
  monthlyFlowSeries,
  normalizeTo100,
  portfolioValueSeries,
  rollingReturns,
  toMs,
  twrSeries,
} from '../lib/charts'
import { GroupedBars, LineChart, PrototypeLineChart } from './charts'
import { signedInr } from '../lib/dayChange'
import ConfirmSheet from './ConfirmSheet'
import {
  bucketPercentTotals,
  bucketValue,
  freePercentForHolding,
  overCapHoldings,
  unassignedValue,
} from '../lib/buckets'
import Explain from './Explain'
import InfoTip from './InfoTip'
import FundPicker from './FundPicker'
import TaxHarvestSection from './TaxHarvestSection'
import { Collapsible } from './Accordion'
import { SegmentedSelect, SheetSelect } from './StyledSelect'

const NIFTY_CODE = 120716 // UTI Nifty 50 Index Fund — Direct Growth (benchmark proxy)

function Section({ title, sub, info, children }: { title: React.ReactNode; sub?: string; info?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="pt-3">
      <div className="gt-sub-head" style={{ marginTop: 0 }}>
        {title} {info}
      </div>
      {sub && <p className="gt-sub" style={{ marginTop: 2 }}>{sub}</p>}
      <div className="mt-2">{children}</div>
    </div>
  )
}

function Pill({ tone, children }: { tone: 'primary' | 'rose' | 'grey' | 'mint' | 'amber'; children: React.ReactNode }) {
  const style: React.CSSProperties =
    tone === 'primary'
      ? { background: 'var(--gradient-brand)', color: 'var(--on-primary)' }
      : tone === 'rose'
        ? { background: 'color-mix(in srgb, var(--error) 12%, transparent)', color: 'var(--error)' }
        : tone === 'mint'
          ? { background: 'color-mix(in srgb, var(--success) 12%, transparent)', color: 'var(--success)' }
          : tone === 'amber'
            ? { background: 'color-mix(in srgb, var(--warning) 14%, transparent)', color: 'var(--warning)' }
            : { background: 'var(--bg-surface)', color: 'var(--text-secondary)' }
  return (
    <span className="inline-flex shrink-0 items-center rounded-full px-2.5 py-1 text-[11px] font-bold" style={style}>
      {children}
    </span>
  )
}

function Rowline({ label, value, info }: { label: string; value: React.ReactNode; info?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-1.5 text-sm">
      <span className="min-w-0 flex-1" style={{ color: 'var(--text-secondary)' }}>
        {label} {info}
      </span>
      <span className="min-w-0 text-right font-semibold" style={{ color: 'var(--text-primary)' }}>{value}</span>
    </div>
  )
}

/** One wording for a rebalance recommendation, used by the single rowline
 *  list on mobile and desktop so they can never drift apart. The pill
 *  names the direction the money moves ("Move ₹1.50 L — equity"). */
function rebalanceAction(r: { action: RebalanceAction; moveAmount: number }): {
  label: string
  tone: 'amber' | 'mint' | 'grey'
} {
  switch (r.action) {
    case 'no-holdings':
      return { label: '—', tone: 'grey' }
    case 'on-track':
      return { label: 'Keep', tone: 'mint' }
    case 'equity-to-safe':
      return {
        label: `Move ${inr(r.moveAmount)} — safe`,
        tone: 'amber',
      }
    case 'safe-to-equity':
      return {
        label: `Move ${inr(r.moveAmount)} — equity`,
        tone: 'amber',
      }
  }
}

function driftText(r: { action: RebalanceAction; drift: number }): string {
  if (r.action === 'no-holdings') return 'No holdings'
  if (r.action === 'on-track') return 'On target'
  return r.drift > 0
    ? `Equity +${pct(Math.abs(r.drift), 0)} over`
    : `Equity −${pct(Math.abs(r.drift), 0)} under`
}

/** Plain words for an exit-load rule: the fetched schedule when the rule
 *  has one, else the SEBI 7-day graded liquid-fund schedule (the draft's
 *  static text) as the fallback. */
function exitLoadScheduleText(rule: ExitLoadRule | null): string {
  if (!rule) {
    return 'Exit load of 0.0070% if redeemed within 1 day, 0.0065% within 2 days, 0.0060% within 3 days, 0.0055% within 4 days, 0.0050% within 5 days, 0.0045% within 6 days. Units held over 6 days pay no exit load.'
  }
  if (rule.isLiquidGraded) {
    return 'SEBI graded exit load for liquid funds: 0.0070% if redeemed within 1 day, 0.0065% within 2 days, 0.0060% within 3 days, 0.0055% within 4 days, 0.0050% within 5 days, 0.0045% within 6 days. Units held over 6 days pay no exit load.'
  }
  if (rule.tiers.length > 0) {
    const parts = rule.tiers.map((t) => {
      const when = t.minDays > 0 ? `after ${t.minDays} days and within ${t.maxDays} days` : `within ${t.maxDays} days`
      return `${t.pct}% if redeemed ${when}`
    })
    return `Exit load: ${parts.join('; ')}.${rule.freePct > 0 ? ` First ${rule.freePct}% of the redemption is exempt.` : ''}`
  }
  return rule.text
}

/** "Parag Parikh Flexi Cap Fund" from either "… — Direct Growth" (demo) or
 *  "… - Direct Plan Growth" (CAS) names. */
function shortFundName(name: string): string {
  return name.split(' — ')[0].split(' - ')[0].trim()
}

export default function AnalysisTab({
  holdings,
  goals,
  allocations,
  buckets,
  onUpdateBuckets,
  redeemHoldingId,
  focusBucketsNonce,
  focusBucketId,
  focusTaxNonce,
  focusRedeemNonce,
  onImportCas,
}: {
  holdings: Holding[]
  goals: Goal[]
  allocations: Allocations
  buckets: Bucket[]
  onUpdateBuckets: (b: Bucket[]) => void
  redeemHoldingId?: string | null
  focusBucketsNonce?: number
  focusBucketId?: string | null
  focusTaxNonce?: number
  focusRedeemNonce?: number
  /** Jump to the Upload CAS tab (the "Needs your CAS" banner's button). */
  onImportCas?: () => void
}) {
  const [histories, setHistories] = useState<Record<number, NavPoint[]>>({})
  const [nifty, setNifty] = useState<NavPoint[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  // Bucket editor draft: null = no editor open. Members are holdingId -> % of that fund.
  const [bucketDraft, setBucketDraft] = useState<{
    id: string | null
    name: string
    goalId: string | null
    targetAmount: string
    members: Record<string, number>
  } | null>(null)
  const [detailBucketId, setDetailBucketId] = useState<string | null>(null)
  const [bucketPickId, setBucketPickId] = useState<string>('')
  const [bucketSearch, setBucketSearch] = useState('')
  const [bucketFilter, setBucketFilter] = useState<'all' | 'selected'>('all')
  const [bucketListSearch, setBucketListSearch] = useState('')
  const [bucketListFilter, setBucketListFilter] = useState<'all' | 'linked' | 'unlinked'>('all')
  const [bucketListSort, setBucketListSort] = useState<'value' | 'name'>('value')
  const [deleteBucketId, setDeleteBucketId] = useState<string | null>(null)
  // Hide-and-see groups: one open at a time; Actions open by default (or Tax & buckets when jumped from Goals/Funds).
  const [openGroup, setOpenGroup] = useState<'buckets' | 'actions' | 'performance' | 'tax' | null>(
    (focusBucketsNonce ?? 0) > 0 ? 'buckets' : 'actions',
  )
  const [expandedBuckets, setExpandedBuckets] = useState<Record<string, boolean>>(() =>
    focusBucketId ? { [focusBucketId]: true } : {},
  )
  const [highlightedBucketId, setHighlightedBucketId] = useState<string | null>(null)
  const bucketsSectionRef = useRef<HTMLDivElement>(null)
  const taxSectionRef = useRef<HTMLDivElement>(null)
  const redeemBtnRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!focusBucketsNonce) return
    setOpenGroup('buckets')
    if (focusBucketId) {
      setExpandedBuckets({ [focusBucketId]: true })
      setHighlightedBucketId(focusBucketId)
    }
    const scrollTimer = window.setTimeout(() => {
      if (focusBucketId) {
        const el = document.getElementById(`bucket-card-${focusBucketId}`)
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' })
          return
        }
      }
      const target = bucketsSectionRef.current ?? document.getElementById('bucketsSection')
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 180)
    const clearTimer = window.setTimeout(() => setHighlightedBucketId(null), 3000)
    return () => {
      window.clearTimeout(scrollTimer)
      window.clearTimeout(clearTimer)
    }
  }, [focusBucketsNonce, focusBucketId])
  useEffect(() => {
    if (!focusTaxNonce) return
    setOpenGroup('tax')
    const scrollTimer = window.setTimeout(() => {
      const target = taxSectionRef.current ?? document.getElementById('taxSection')
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 180)
    return () => window.clearTimeout(scrollTimer)
  }, [focusTaxNonce])
  useEffect(() => {
    if (!focusRedeemNonce) return
    setOpenGroup('tax')
    setRedeemMode('amount')
    setRedeemCapped(false)
    const scrollTimer = window.setTimeout(() => {
      const target = redeemBtnRef.current ?? document.getElementById('redeemPreviewBtn')
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      setRedeemSheetOpen(true)
    }, 180)
    return () => window.clearTimeout(scrollTimer)
  }, [focusRedeemNonce])
  const toggleGroup = (g: 'buckets' | 'actions' | 'performance' | 'tax') =>
    setOpenGroup((cur) => (cur === g ? null : g))
  // Redeem preview: the summary rowline is always visible; the full editor
  // (fund / slab / amount) opens only when the rowline is tapped.
  const [showRedeem, setShowRedeem] = useState(false)
  // NAV strip (one line + ⓘ + dismiss), rebalance "+1 more move" expander,
  // and the tax-saver split rowline — all collapsed by default.
  const [showNavStrip, setShowNavStrip] = useState(true)
  const [vvRect, setVvRect] = useState<{ top: number; height: number } | null>(null)
  const [showAllMoves, setShowAllMoves] = useState(false)
  const [showSplit, setShowSplit] = useState(false)
  const [redeemSheetOpen, setRedeemSheetOpen] = useState(false)
  const [redeemCapped, setRedeemCapped] = useState(false)

  useEffect(() => {
    if (!bucketDraft) return
    setBucketSearch('')
    setBucketFilter('all')
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        haptics.tap()
        setBucketDraft(null)
      }
    }
    window.addEventListener('keydown', onKey)
    const vv = window.visualViewport
    const syncVv = () => {
      if (!vv) return
      setVvRect({ top: vv.offsetTop, height: vv.height })
    }
    syncVv()
    vv?.addEventListener('resize', syncVv)
    vv?.addEventListener('scroll', syncVv)
    return () => {
      window.removeEventListener('keydown', onKey)
      vv?.removeEventListener('resize', syncVv)
      vv?.removeEventListener('scroll', syncVv)
      setVvRect(null)
    }
  }, [bucketDraft != null])

  useEffect(() => {
    if (!detailBucketId) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        haptics.tap()
        setDetailBucketId(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [detailBucketId])

  // --- Redeem preview state ---
  const [redeemId, setRedeemId] = useState<string | null>(null)
  const [redeemMode, setRedeemMode] = useState<'amount' | 'units'>('amount')
  const [redeemInput, setRedeemInput] = useState('50000')
  const [slabRate, setSlabRate] = useState(0.3)
  const [vsRange, setVsRange] = useState<'6M' | '1Y' | 'All'>('1Y')
  const [analysisRange, setAnalysisRange] = useState<'1M' | '6M' | '1Y' | 'All'>('1Y')
  const [cashflowMode, setCashflowMode] = useState<'both' | 'in' | 'out'>('both')
  const [cashflowRange, setCashflowRange] = useState<'3M' | '6M' | '1Y' | '3Y' | '5Y' | 'All'>('6M')
  const [hoveredFlowMonth, setHoveredFlowMonth] = useState<string | null>(null)
  // "Preview a redemption" from a holding jumps here with that fund pre-picked.
  useEffect(() => {
    if (redeemHoldingId) setRedeemId(redeemHoldingId)
  }, [redeemHoldingId])
  const defaultRedeemHolding = useMemo(
    () =>
      [...holdings]
        .filter((h) => (h.transactions ?? []).length > 0)
        .sort((a, b) => b.currentValue - a.currentValue)[0] ??
      [...holdings].sort((a, b) => b.currentValue - a.currentValue)[0],
    [holdings],
  )
  const redeemHolding = holdings.find((h) => h.id === redeemId) ?? defaultRedeemHolding
  const [exitLoadRule, setExitLoadRule] = useState<ExitLoadRule | null>(null)
  const [exitLoadLoading, setExitLoadLoading] = useState(false)
  useEffect(() => {
    if (!redeemHolding || (redeemHolding.assetType ?? 'mf') !== 'mf') {
      setExitLoadRule(null)
      return
    }
    let cancelled = false
    setExitLoadLoading(true)
    fetchSchemeExitLoad(redeemHolding.schemeCode, redeemHolding.name)
      .then((rule) => {
        if (!cancelled) setExitLoadRule(rule)
      })
      .catch(() => {
        if (!cancelled) setExitLoadRule(null)
      })
      .finally(() => {
        if (!cancelled) setExitLoadLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [redeemHolding?.id, redeemHolding?.schemeCode, redeemHolding?.name])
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
    ? redeemPreview(redeemHolding, redeemUnits, { slabRate, exemptionRemaining, exitLoadRule })
    : null
  const splitPlan = redeemHolding
    ? redeemTaxSplitPlan(redeemHolding, redeemUnits, { slabRate, exemptionRemaining, exitLoadRule })
    : null
  // The summary rowline always shows the default preview: sell up to ₹50,000 from
  // the first fund with transactions, at the selected slab rate.
  const defaultRedeemPreview = useMemo(() => {
    if (!redeemHolding) return null
    const price = priceOf(redeemHolding)
    if (price <= 0) return null
    return redeemPreview(redeemHolding, 50000 / price, { slabRate, exemptionRemaining })
  }, [redeemHolding, slabRate, exemptionRemaining])

  // --- Charts from NAV history (portfolio value needs units; else "needs CAS") ---
  const valueSeries = useMemo(() => portfolioValueSeries(holdings, histories), [holdings, histories])
  const hasUnits = holdings.some((h) => h.units != null && h.units > 0)
  const valuePoints = useMemo(() => valueSeries.map((p) => ({ x: toMs(p.date), y: p.value })), [valueSeries])
  const twrPoints = useMemo(() => twrSeries(holdings, histories), [holdings, histories])
  const niftyPoints = useMemo(() => (nifty ?? []).map((p) => ({ x: toMs(p.date), y: p.nav })), [nifty])
  const vsCutoff = vsRange === '6M' ? Date.now() - 182 * 86400000 : vsRange === '1Y' ? Date.now() - 365 * 86400000 : 0
  const vsPortfolio = useMemo(
    () => normalizeTo100((twrPoints.length > 0 ? twrPoints : valuePoints).filter((p) => p.x >= vsCutoff)),
    [twrPoints, valuePoints, vsCutoff],
  )
  const vsNifty = useMemo(
    () => normalizeTo100(niftyPoints.filter((p) => p.x >= vsCutoff)),
    [niftyPoints, vsCutoff],
  )
  const rolling = useMemo(() => rollingReturns(twrPoints.length > 0 ? twrPoints : valuePoints), [twrPoints, valuePoints])
  const drawdown = useMemo(() => drawdownSeries(twrPoints.length > 0 ? twrPoints : valuePoints), [twrPoints, valuePoints])
  const monthlyFlows = useMemo(() => monthlyFlowSeries(holdings, histories, 12), [holdings, histories])
  const dayChanges = useMemo(() => dailyChangeSeries(holdings, histories, 30), [holdings, histories])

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
    // Safe goals (Emergency, Gold Reserve) target 0% equity via the helper,
    // so they can never be told to move safe → equity.
    const rec = rebalanceRecommendation({
      currentEquityPct,
      monthsLeft: s.monthsLeft,
      current: s.current,
      safe: s.goal.safe,
    })
    return { ...s, ...rec }
  })

  // --- Buckets: auto (Equity / Debt / Gold) are computed VIEWS, not allocation
  // buckets — the same fund always sits in exactly one view, so they never
  // double-count and must never be summed with each other. ---
  const autoBuckets: Bucket[] = (['equity', 'debt', 'gold'] as const).map((cls) => ({
    id: `auto-${cls}`,
    name: cls === 'equity' ? 'Equity' : cls === 'debt' ? 'Debt / Liquid' : 'Gold',
    members: holdings
      .filter((h) => classifyHolding(h) === cls)
      .map((h) => ({ holdingId: h.id, percent: 100 })),
  }))
  // Holdings whose bucket %s add up to over 100% (legacy data only — the editor blocks it).
  const overCap = overCapHoldings(buckets)
  const unassigned = unassignedValue(holdings, buckets)
  const bucketTotals = bucketPercentTotals(buckets)
  const unassignedCount = holdings.filter((h) => (bucketTotals[h.id] ?? 0) < 100).length
  const totalCurrent = holdings.reduce((s, h) => s + h.currentValue, 0)
  const unassignedPct = totalCurrent > 0 ? (unassigned.current / totalCurrent) * 100 : 0

  // --- Capital gains (FIFO) ---
  const gains = holdings.map((h) => ({ holding: h, g: fifoGains(h) }))
  const anyTxns = gains.some((x) => x.g.hasTransactions)
  const totalLtcg = gains.reduce((s, x) => s + x.g.ltcg, 0)
  const totalStcg = gains.reduce((s, x) => s + x.g.stcg, 0)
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
  const windows: { label: string; days: number }[] = [
    { label: '1m', days: 21 },
    { label: '3m', days: 63 },
    { label: '6m', days: 126 },
    { label: '1y', days: 252 },
    { label: '3y', days: 756 },
  ]
  // Summary-rowline numbers for Performance: portfolio-level volatility
  // (value-weighted average of the per-holding volatilities) and the worst
  // drawdown from the value series.
  const portfolioVol = useMemo(() => {
    if (totalCurrent <= 0) return null
    let sum = 0
    let covered = 0
    for (const h of holdings) {
      if (h.schemeCode == null) continue
      const hist = histories[h.schemeCode]
      if (!hist) continue
      const r = riskFromNavHistory(hist)
      if (r.volatilityPct == null) continue
      sum += (h.currentValue / totalCurrent) * r.volatilityPct
      covered += h.currentValue / totalCurrent
    }
    return covered > 0 ? sum / covered : null
  }, [holdings, histories, totalCurrent])
  const worstDrawdown = useMemo(
    () => (drawdown.length > 0 ? Math.min(...drawdown.map((p) => p.y)) : null),
    [drawdown],
  )
  const rolling1y = portfolioWindowReturn(252)
  const rolling3y = portfolioWindowReturn(756)
  const rolling5y = portfolioWindowReturn(1260)
  const vs1mPortfolio = portfolioWindowReturn(21)
  const vs1mNifty = windowReturn(nifty ?? undefined, 21)
  const plannedSip = goals.reduce((s, g) => s + (g.monthlySip ?? 0), 0)
  const growth12m = monthlyFlows.reduce((s, m) => s + m.growth, 0)

  // --- Group summary numbers (the one number that matters per group) ---
  const movesNeeded = rebalance.filter((r) => r.action === 'equity-to-safe' || r.action === 'safe-to-equity')
  // Single "Needs your CAS" banner: shown when holdings, transactions or
  // units are missing. The Upload button jumps to the Import tab.
  const needsCas = holdings.length === 0 || !anyTxns || !hasUnits

  const groupCardStyle: React.CSSProperties = {
    background: 'var(--row)',
    borderColor: 'var(--border)',
  }

  return (
    <div className="w-full space-y-4">
      {false && showNavStrip && (
        <div
          className="flex flex-wrap items-center gap-2 rounded-xl border px-4 py-2.5"
          style={{
            background: 'var(--bg-surface)',
            borderColor: 'var(--card-border)',
          }}
        >
          <span className="min-w-0 flex-1 text-sm" style={{ color: 'var(--text-primary)' }}>
            <b style={{ color: 'var(--warning)' }}>NAV refreshes overnight, ~11pm IST</b>
            {' — not live intraday. '}
            <InfoTip label="Why NAV is not live">
              MF NAV is published once a day by ~11pm IST — values refresh overnight, not intraday live.
              NAV data is AMFI&apos;s own, via mfapi.in. This is a tracking tool, not investment advice.
            </InfoTip>
          </span>
          <button
            type="button"
            onClick={() => setShowNavStrip(false)}
            aria-label="Dismiss NAV note"
            className="ml-auto rounded-full px-2 py-0.5 text-base font-bold leading-none"
            style={{ color: 'var(--text-secondary)' }}
          >
            ×
          </button>
        </div>
      )}
      {needsCas && (
        <button type="button" className="gt-banner amber" style={{ marginTop: 0 }} onClick={onImportCas}>
          <b>Needs your CAS</b>
          <p>
            {holdings.length === 0
              ? 'Upload your Detailed CAS to populate rebalance, buckets, capital gains, risk and Nifty comparison.'
              : 'Upload your Detailed CAS to unlock risk history and FIFO capital gains.'}
          </p>
        </button>
      )}
      {error && (
        <div className="gt-banner red">
          <b>Could not load NAV history</b>
          <p>{error}</p>
        </div>
      )}

      {/* Prototype: Portfolio vs Nifty 50 */}
      <div>
        <div className="flex items-center justify-between gap-2">
          <div className="gt-hero-label" style={{ marginBottom: 0 }}>Portfolio vs Nifty 50</div>
          <button
            type="button"
            onClick={() => void loadHistories()}
            disabled={loading}
            className="text-xs font-bold"
            style={{ color: 'var(--primary)', minHeight: 28 }}
          >
            {loading ? 'Loading…' : 'Refresh'}
          </button>
        </div>
        <div style={{ fontSize: 27, fontWeight: 800, letterSpacing: '-0.02em', marginTop: 4 }}>
          {rolling1y != null
            ? `1Y ${rolling1y >= 0 ? '+' : ''}${pct(rolling1y, 1)}`
            : valueSeries.length > 1
              ? inr(totalCurrent)
              : 'Portfolio history'}
        </div>
        <div className="gt-seg">
          {(['1M', '6M', '1Y', 'All'] as const).map((r) => (
            <button
              key={r}
              type="button"
              className={analysisRange === r ? 'on' : ''}
              onClick={() => setAnalysisRange(r)}
            >
              {r}
            </button>
          ))}
        </div>
        <div className="gt-chart">
          {(() => {
            const daysMap = { '1M': 30, '6M': 182, '1Y': 365, All: 3650 } as const
            const cutoff = new Date(Date.now() - daysMap[analysisRange] * 86_400_000).toISOString().slice(0, 10)
            const sliced = analysisRange === 'All' ? valueSeries : valueSeries.filter((p) => p.date >= cutoff)
            const pts = sliced.length >= 2 ? sliced : valueSeries
            if (pts.length < 2) {
              return (
                <p className="gt-sub py-6 text-center">
                  {loading ? 'Loading NAV history…' : 'Tap Refresh above to load live NAV & Nifty 50 comparison.'}
                </p>
              )
            }
            const firstVal = pts[0].value || 0
            let niftyVals: number[] | null = null
            if (nifty && nifty.length >= 2) {
              const nMap = new Map(nifty.map((n) => [n.date, n.nav]))
              const baseN = nifty.find((n) => n.date >= pts[0].date)?.nav ?? nifty[0].nav
              if (baseN > 0) {
                const txns = holdings
                  .flatMap((h) => h.transactions ?? [])
                  .filter((t) => t.date > pts[0].date && t.date <= pts[pts.length - 1].date)
                  .sort((a, b) => a.date.localeCompare(b.date))
                let txIdx = 0
                let lastN = baseN
                let niftyUnits = firstVal / baseN
                niftyVals = pts.map((p, idx) => {
                  const hit = nMap.get(p.date)
                  if (hit != null) lastN = hit
                  if (idx > 0 && lastN > 0) {
                    let netFlow = 0
                    while (txIdx < txns.length && txns[txIdx].date <= p.date) {
                      netFlow += txns[txIdx].amount
                      txIdx += 1
                    }
                    if (netFlow !== 0) {
                      niftyUnits = Math.max(0, niftyUnits + netFlow / lastN)
                    }
                  }
                  return niftyUnits * lastN
                })
              }
            }
            const sampleCount = Math.min(8, pts.length)
            const sampledIdx = Array.from({ length: sampleCount }, (_, k) =>
              k === sampleCount - 1 ? pts.length - 1 : Math.round((k * (pts.length - 1)) / (sampleCount - 1)),
            )
            const sVals = sampledIdx.map((i) => Math.round(pts[i].value))
            const sNifty = niftyVals ? sampledIdx.map((i) => Math.round(niftyVals![i])) : null
            const fmtShortDate = (iso: string) =>
              new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' })
            const sTips = sampledIdx.map((i) => fmtShortDate(pts[i].date))
            const sXLabels = sampledIdx.map((i, k) =>
              k === 0 || k === sampledIdx.length - 1 || k === Math.floor(sampledIdx.length / 2)
                ? new Date(`${pts[i].date}T00:00:00`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' })
                : '',
            )
            return (
              <PrototypeLineChart
                series={[
                  { name: 'Your portfolio', color: 'var(--primary)', width: 3, data: sVals },
                  ...(sNifty ? [{ name: 'Nifty 50 (same cashflows)', color: 'var(--blue)', data: sNifty }] : []),
                ]}
                rightLabel={analysisRange}
                xLabels={sXLabels}
                tipLabels={sTips}
                ariaLabel={`Portfolio versus Nifty 50, ${analysisRange}`}
              />
            )
          })()}
        </div>
        <div className="gt-sub-head">Rolling returns</div>
        <div className="gt-fifo" role="table" aria-label="Rolling returns">
          <div className="gt-fifo-row head" role="row">
            <span>Period</span>
            <span className="num">Portfolio</span>
            <span className="num">Status</span>
          </div>
          <div className="gt-fifo-row" role="row">
            <span>1Y</span>
            <span className="num">{rolling1y != null ? pct(rolling1y, 1) : '—'}</span>
            <span className="num" style={{ color: 'var(--muted)', fontWeight: 600 }}>{rolling1y != null ? 'Live' : 'Needs 1Y'}</span>
          </div>
          <div className="gt-fifo-row" role="row">
            <span>3Y</span>
            <span className="num">{rolling3y != null ? pct(rolling3y, 1) : '—'}</span>
            <span className="num" style={{ color: 'var(--muted)', fontWeight: 600 }}>{rolling3y != null ? 'Live' : 'Needs 3Y'}</span>
          </div>
          <div className="gt-fifo-row" role="row">
            <span>5Y</span>
            <span className="num">{rolling5y != null ? pct(rolling5y, 1) : '—'}</span>
            <span className="num" style={{ color: 'var(--muted)', fontWeight: 600 }}>{rolling5y != null ? 'Live' : 'Needs 5Y'}</span>
          </div>
        </div>
      </div>

      {/* Prototype: Allocation */}
      <div>
        <div className="gt-sec-head">
          <h3>Allocation</h3>
          <button
            type="button"
            className="link"
            onClick={() => setOpenGroup(openGroup === 'actions' ? null : 'actions')}
          >
            Glide &amp; rebalance
          </button>
        </div>
        <div>
          {(() => {
            const colors: Record<string, string> = {
              'auto-debt': 'var(--blue)',
              'auto-equity': 'var(--primary)',
              'auto-gold': 'var(--amber)',
            }
            const rawVals = autoBuckets.map((b) =>
              b.members.reduce((s, m) => {
                const h = holdings.find((x) => x.id === m.holdingId)
                return s + (h ? (h.currentValue * m.percent) / 100 : 0)
              }, 0),
            )
            const sumVals = rawVals.reduce((a, v) => a + v, 0)
            const rawPcts = rawVals.map((v) => (sumVals > 0 ? (v / sumVals) * 100 : 0))
            const floors = rawPcts.map((p) => Math.floor(p))
            const left = sumVals > 0 ? 100 - floors.reduce((a, v) => a + v, 0) : 0
            rawPcts
              .map((p, i) => ({ i, frac: p - Math.floor(p) }))
              .sort((a, b) => b.frac - a.frac)
              .slice(0, Math.max(0, left))
              .forEach((o) => {
                floors[o.i] += 1
              })
            return autoBuckets.map((b, idx) => {
              const p = floors[idx] ?? 0
              return (
                <div key={b.id} className="gt-bar-row">
                  <span className="bl">{b.name}</span>
                  <span className="bt"><i style={{ width: `${p}%`, background: colors[b.id] ?? 'var(--primary)' }} /></span>
                  <span className="bv">{p}%</span>
                </div>
              )
            })
          })()}
        </div>
      </div>

      {/* Prototype: Investments & withdrawals */}
      <div>
        <div className="gt-sec-head">
          <h3>Investments &amp; withdrawals</h3>
        </div>
        <div className="gt-seg">
          {([
            ['both', 'Both'],
            ['in', 'Invested'],
            ['out', 'Withdrawn'],
          ] as const).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              className={cashflowMode === mode ? 'on' : ''}
              onClick={() => setCashflowMode(mode)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="gt-chips" style={{ marginTop: 12 }}>
          {(['3M', '6M', '1Y', '3Y', '5Y', 'All'] as const).map((r) => (
            <button
              key={r}
              type="button"
              className={cashflowRange === r ? 'on' : ''}
              style={{ padding: '6px 12px', fontSize: 12 }}
              onClick={() => {
                setCashflowRange(r)
                setHoveredFlowMonth(null)
              }}
            >
              {r}
            </button>
          ))}
        </div>
        <div className="gt-chart">
          {(() => {
            type BarItem = { key: string; label: string; fullLabel: string; invested: number; withdrawn: number }
            const byMonth = new Map<string, BarItem>()
            const byYear = new Map<string, BarItem>()
            for (const h of holdings) {
              for (const t of h.transactions ?? []) {
                if (!t.date || t.amount === 0) continue
                const ym = t.date.slice(0, 7)
                const yr = t.date.slice(0, 4)
                let mEntry = byMonth.get(ym)
                if (!mEntry) {
                  const dt = new Date(`${ym}-01T00:00:00`)
                  const full = Number.isNaN(dt.getTime())
                    ? ym
                    : dt.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' })
                  mEntry = { key: ym, label: full, fullLabel: full, invested: 0, withdrawn: 0 }
                  byMonth.set(ym, mEntry)
                }
                let yEntry = byYear.get(yr)
                if (!yEntry) {
                  yEntry = { key: yr, label: yr, fullLabel: yr, invested: 0, withdrawn: 0 }
                  byYear.set(yr, yEntry)
                }
                if (t.amount > 0) {
                  mEntry.invested += t.amount
                  yEntry.invested += t.amount
                } else {
                  const abs = Math.abs(t.amount)
                  mEntry.withdrawn += abs
                  yEntry.withdrawn += abs
                }
              }
            }
            const sortedMonths = [...byMonth.keys()].sort()
            if (sortedMonths.length === 0) {
              return <p className="gt-sub py-6 text-center">Import a Detailed CAS to see monthly cashflows.</p>
            }
            const [startY, startM] = sortedMonths[0].split('-').map(Number)
            const [endY, endM] = sortedMonths[sortedMonths.length - 1].split('-').map(Number)
            let barsList: BarItem[] = []

            if (cashflowRange === '3M' || cashflowRange === '6M' || cashflowRange === '1Y') {
              const count = cashflowRange === '3M' ? 3 : cashflowRange === '6M' ? 6 : 12
              for (let i = count - 1; i >= 0; i--) {
                const d = new Date(endY, endM - 1 - i, 1)
                const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
                const existing = byMonth.get(ym)
                const shortMon = d.toLocaleDateString('en-IN', { month: 'short' })
                const fullLabel = d.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' })
                const label = count <= 6 ? shortMon : shortMon.slice(0, 1)
                barsList.push({
                  key: ym,
                  label,
                  fullLabel,
                  invested: existing?.invested ?? 0,
                  withdrawn: existing?.withdrawn ?? 0,
                })
              }
            } else if (cashflowRange === '3Y' || cashflowRange === '5Y') {
              const yearsCount = cashflowRange === '3Y' ? 3 : 5
              for (let i = yearsCount - 1; i >= 0; i--) {
                const yr = String(endY - i)
                const existing = byYear.get(yr)
                barsList.push(existing ?? { key: yr, label: yr, fullLabel: yr, invested: 0, withdrawn: 0 })
              }
            } else {
              // All: 1 candle per year across the full history (or months if everything is in 1 year)
              if (endY > startY) {
                for (let y = startY; y <= endY; y++) {
                  const yr = String(y)
                  const existing = byYear.get(yr)
                  barsList.push(existing ?? { key: yr, label: yr, fullLabel: yr, invested: 0, withdrawn: 0 })
                }
              } else {
                for (let m = startM; m <= endM; m++) {
                  const ym = `${endY}-${String(m).padStart(2, '0')}`
                  const existing = byMonth.get(ym)
                  const dt = new Date(`${ym}-01T00:00:00`)
                  const shortMon = dt.toLocaleDateString('en-IN', { month: 'short' })
                  const fullLabel = dt.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' })
                  barsList.push({
                    key: ym,
                    label: endM - startM + 1 > 6 ? shortMon.slice(0, 1) : shortMon,
                    fullLabel,
                    invested: existing?.invested ?? 0,
                    withdrawn: existing?.withdrawn ?? 0,
                  })
                }
              }
            }

            const max = Math.max(1, ...barsList.flatMap((m) => [m.invested, m.withdrawn]))
            const totalInv = barsList.reduce((s, m) => s + m.invested, 0)
            const totalOut = barsList.reduce((s, m) => s + m.withdrawn, 0)
            const net = totalInv - totalOut
            const activeItem = hoveredFlowMonth ? barsList.find((m) => m.key === hoveredFlowMonth) ?? null : null
            const dense = barsList.length > 6
            const barWidth = dense ? (cashflowMode === 'both' ? 7 : 10) : 12
            return (
              <>
                {activeItem && (
                  <p className="mb-2 text-xs font-semibold" style={{ color: 'var(--text)' }}>
                    {activeItem.fullLabel}:{' '}
                    <span style={{ color: 'var(--primary)' }}>+{inr(activeItem.invested)}</span>
                    {activeItem.withdrawn > 0 && (
                      <>
                        {' · '}
                        <span style={{ color: 'var(--red)' }}>−{inr(activeItem.withdrawn)}</span>
                      </>
                    )}
                  </p>
                )}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'flex-end',
                    gap: dense ? 4 : 10,
                    height: 120,
                  }}
                >
                  {barsList.map((m) => (
                    <button
                      key={m.key}
                      type="button"
                      onClick={() => setHoveredFlowMonth((cur) => (cur === m.key ? null : m.key))}
                      onMouseEnter={() => setHoveredFlowMonth(m.key)}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: 6,
                        height: '100%',
                        justifyContent: 'flex-end',
                        padding: 0,
                        minHeight: 0,
                      }}
                      aria-label={`${m.fullLabel}: invested ${inr(m.invested)}, withdrawn ${inr(m.withdrawn)}`}
                    >
                      <div style={{ display: 'flex', alignItems: 'flex-end', gap: dense ? 2 : 3, height: 92 }}>
                        {cashflowMode !== 'out' && (
                          <i
                            style={{
                              display: 'block',
                              width: barWidth,
                              borderRadius: 6,
                              background: 'var(--primary)',
                              opacity: hoveredFlowMonth && hoveredFlowMonth !== m.key ? 0.45 : 1,
                              height: Math.max(m.invested > 0 ? 4 : 0, Math.round((m.invested / max) * 92)),
                            }}
                          />
                        )}
                        {cashflowMode !== 'in' && (
                          <i
                            style={{
                              display: 'block',
                              width: barWidth,
                              borderRadius: 6,
                              background: 'var(--red)',
                              opacity: hoveredFlowMonth && hoveredFlowMonth !== m.key ? 0.45 : 1,
                              height: Math.max(m.withdrawn > 0 ? 4 : 0, Math.round((m.withdrawn / max) * 92)),
                            }}
                          />
                        )}
                      </div>
                      <span style={{ fontSize: 10.5, color: 'var(--muted)', fontWeight: 600, whiteSpace: 'nowrap' }}>
                        {m.label}
                      </span>
                    </button>
                  ))}
                </div>
                <div className="gt-legend">
                  <span><i style={{ background: 'var(--primary)' }} />Invested {inrShort(totalInv)}</span>
                  <span><i style={{ background: 'var(--red)' }} />Withdrawn {inrShort(totalOut)}</span>
                  <span style={{ marginLeft: 'auto' }}>Net {net >= 0 ? '+' : '−'}{inr(Math.abs(net))}</span>
                </div>
              </>
            )
          })()}
        </div>
      </div>

      {/* Prototype: Actions (glide & rebalance advice) */}
      <div>
        <div className="gt-sec-head">
          <h3 style={{ fontSize: 19 }}>Actions</h3>
          <button
            type="button"
            className="link"
            onClick={() => setOpenGroup(openGroup === 'actions' ? null : 'actions')}
          >
            Glide &amp; rebalance
          </button>
        </div>
        <p className="gt-sub" style={{ margin: '2px 0 0' }}>Glide and rebalance advice by goal.</p>
        <div className="gt-rows">
          {rebalance.map((r) => {
            const a = rebalanceAction(r)
            const onTarget = r.action === 'on-track'
            const noHoldings = r.action === 'no-holdings'
            const toDebt = r.action === 'equity-to-safe'
            return (
              <div key={r.goal.id} className="gt-row">
                <span className={`ic ${onTarget ? 'green' : noHoldings ? 'grey' : toDebt ? 'amber' : 'blue'}`} aria-hidden>
                  {onTarget ? (
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="m4.5 12.5 5 5 10-11" />
                    </svg>
                  ) : (
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 4v16m-6 0h12M6 7l-3 6a3.5 3.5 0 0 0 6 0L6 7Zm12 0-3 6a3.5 3.5 0 0 0 6 0l-3-6ZM6 7h12" />
                    </svg>
                  )}
                </span>
                <span className="main">
                  <b>{r.goal.name}</b>
                  <span>{onTarget ? `On target — ${driftText(r)}` : noHoldings ? 'No holdings linked' : a.label}</span>
                </span>
                {onTarget ? (
                  <span className="gt-pill green">On target</span>
                ) : noHoldings ? (
                  <span className="gt-pill grey">—</span>
                ) : (
                  <span className="amt">
                    <b>{inr(r.moveAmount)}</b>
                    <span>{toDebt ? 'equity → debt' : 'debt → equity'}</span>
                  </span>
                )}
              </div>
            )
          })}
        </div>
      </div>

      {/* Prototype: Tax */}
      <div id="taxSection" ref={taxSectionRef} className="scroll-mt-24">
        <div className="gt-sec-head">
          <h3 style={{ fontSize: 19 }}>Tax</h3>
          <span className="gt-pill gold">Before 31 Mar</span>
        </div>
        <div className="gt-sub-head">Tax harvest</div>
        <div className="gt-hero-label" style={{ marginTop: 8 }}>LTCG exemption used this FY</div>
        <div style={{ fontSize: 30, fontWeight: 800, letterSpacing: '-0.02em', color: 'var(--text)' }}>
          {anyTxns ? inr(exemptionUsed) : '₹0'}{' '}
          <span style={{ fontSize: 16, color: 'var(--muted)', fontWeight: 700 }}>/ {inr(LTCG_EXEMPTION)}</span>
        </div>
        <div className="gt-progress">
          <i style={{ width: `${Math.min(100, (exemptionUsed / LTCG_EXEMPTION) * 100)}%` }} />
        </div>
        <TaxHarvestSection holdings={holdings} />
      </div>

      {/* Prototype: Capital gains (FIFO) — unclamped STCG losses shown */}
      <div>
        <div className="gt-sub-head">Capital gains (FIFO)</div>
        <div className="gt-rows">
          <div className="gt-row">
            <span className="main"><b>Realised gains this FY · STCG</b><span>Short-term, realised so far</span></span>
            <span className="amt"><b>{anyTxns ? signedInr(ytd.stcg) : '—'}</b></span>
          </div>
          <div className="gt-row">
            <span className="main"><b>Realised gains this FY · LTCG</b><span>Long-term, realised so far</span></span>
            <span className="amt"><b>{anyTxns ? signedInr(ytd.ltcg) : '—'}</b></span>
          </div>
          <div className="gt-row">
            <span className="main"><b>Unrealised LTCG</b><span>Across all holdings</span></span>
            <span className="amt"><b>{anyTxns ? inr(totalLtcg) : '—'}</b></span>
          </div>
          <div className="gt-row">
            <span className="main"><b>Unrealised STCG / debt gains</b><span>Slab &amp; short-term lots</span></span>
            <span className="amt">
              <b style={{ color: totalStcg < 0 ? 'var(--red)' : 'var(--text)' }}>
                {anyTxns ? (totalStcg < 0 ? `−${inr(Math.abs(totalStcg))}` : inr(totalStcg)) : '—'}
              </b>
            </span>
          </div>
        </div>
        {anyTxns && (
          <>
            <div className="gt-fifo" role="table" aria-label="FIFO gains by fund">
              <div className="gt-fifo-row head" role="row">
                <span>Fund</span>
                <span className="num">LTCG</span>
                <span className="num">STCG</span>
              </div>
              <div className="gt-fifo-row total" role="row">
                <span>All funds</span>
                <span className="num">{inr(totalLtcg)}</span>
                <span className={`num ${totalStcg < 0 ? 'loss' : ''}`}>
                  {totalStcg < 0 ? `−${inr(Math.abs(totalStcg))}` : inr(totalStcg)}
                </span>
              </div>
              {gains
                .filter((x) => x.g.hasTransactions)
                .map((x) => (
                  <div key={x.holding.id} className="gt-fifo-row" role="row">
                    <span className="truncate">{x.holding.name.split(' — ')[0]}</span>
                    <span className={`num ${x.g.ltcg < 0 ? 'loss' : ''}`}>
                      {x.g.ltcg < 0 ? `−${inr(Math.abs(x.g.ltcg))}` : inr(x.g.ltcg)}
                    </span>
                    <span className={`num ${x.g.stcg < 0 ? 'loss' : ''}`}>
                      {x.g.stcg < 0 ? `−${inr(Math.abs(x.g.stcg))}` : inr(x.g.stcg)}
                    </span>
                  </div>
                ))}
            </div>
            <p className="gt-sub" style={{ margin: '8px 0 0' }}>
              Short-term losses offset gains — they are shown, not hidden.
            </p>
          </>
        )}
        <button
          id="redeemPreviewBtn"
          ref={redeemBtnRef}
          type="button"
          className="gt-btn scroll-mt-24"
          onClick={() => {
            haptics.tap()
            setRedeemMode('amount')
            setRedeemCapped(false)
            setRedeemSheetOpen(true)
          }}
        >
          Redeem preview calculator
        </button>
      </div>

      {/* Prototype: Buckets */}
      <div id="bucketsSection" ref={bucketsSectionRef} className="scroll-mt-24">
        <div className="gt-sec-head">
          <h3>Buckets</h3>
          <button
            type="button"
            className="gt-btn small"
            onClick={() => {
              haptics.tap()
              setBucketPickId('')
              setBucketDraft({
                id: null,
                name: '',
                goalId: goals[0]?.id ?? null,
                targetAmount: '',
                members: {},
              })
            }}
          >
            + New bucket
          </button>
        </div>
        <p className="gt-sub" style={{ margin: '2px 0 0' }}>
          Named groups of holdings, each linked to one goal. Tap a bucket for its holdings and splits.
        </p>
        {buckets.length === 0 ? (
          <div className="gt-empty">
            <b>No buckets yet</b>
            Tap &ldquo;+ New bucket&rdquo; above to group holdings toward a goal.
          </div>
        ) : (
          <div className="gt-rows">
            {buckets.map((b) => {
              const total = bucketValue(b, holdings).current
              const g = goals.find((x) => x.id === b.goalId)
              const members = (Array.isArray(b.members) ? b.members : []).filter((m) => m.percent > 0)
              const holdsSummary = members
                .map((m) => {
                  const h = holdings.find((x) => x.id === m.holdingId)
                  if (!h) return null
                  const amt = Math.round((h.currentValue * m.percent) / 100)
                  const shortH = h.name.split(' — ')[0].split('-')[0].trim()
                  const folioTag = h.folio ? ` …/${h.folio.slice(-2)}` : ''
                  return `${shortH}${folioTag} ${inr(amt)}`
                })
                .filter(Boolean)
                .join(' · ')
              return (
                <button
                  key={b.id}
                  type="button"
                  className="gt-row"
                  onClick={() => {
                    haptics.tap()
                    setDetailBucketId(b.id)
                  }}
                >
                  <span className="ic gold" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <polygon points="12 2 2 7 12 12 22 7 12 2" />
                      <polyline points="2 17 12 22 22 17" />
                      <polyline points="2 12 12 17 22 12" />
                    </svg>
                  </span>
                  <span className="main">
                    <b>{b.name}</b>
                    <span>{g ? `→ ${g.name}` : 'Unlinked'}</span>
                    {holdsSummary && <span>{holdsSummary}</span>}
                  </span>
                  <span className="amt">
                    <b>{inr(total)}</b>
                    <span>
                      {members.length} {members.length === 1 ? 'holding' : 'holdings'}
                    </span>
                  </span>
                  <span className="chev" aria-hidden="true">›</span>
                </button>
              )
            })}
          </div>
        )}
      </div>

      <div className="gt-sec-head">
        <h3>Detailed tools</h3>
        <span className="gt-sub">Buckets · Rebalance · Risk · Tax lots</span>
      </div>

      <div className="gt-rows">
        <div className="py-1">
          <Collapsible
            open={openGroup === 'buckets'}
            onToggle={() => toggleGroup('buckets')}
            ariaLabel="Buckets: custom buckets and auto views"
            headerClassName="px-1 py-3"
            bodyClassName="pb-4 pt-1"
            summary={
              <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <b className="text-base" style={{ color: 'var(--text-primary)' }}>Buckets</b>
                <span className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  {buckets.length} bucket{buckets.length === 1 ? '' : 's'}
                </span>
                {unassignedCount === 0 ? (
                  <Pill tone="mint">Fully assigned</Pill>
                ) : (
                  <Pill tone="grey">{unassignedCount} unassigned</Pill>
                )}
              </span>
            }
          >
            <div className="space-y-4 pt-2">
              <div className="divide-y" style={{ borderColor: 'var(--card-border)' }}>
                <Rowline

                  label="Auto views — Equity / Debt / Gold"

                  value={<Pill tone="grey">Read-only views, never summed</Pill>}

                  info={

                    <InfoTip label="Auto views explained">

                      Equity, Debt and Gold are three views of the <b>same money</b> grouped by fund type —

                      not extra money. Never add them to your bucket totals.

                    </InfoTip>

                  }

                />

                <Rowline

                  label="Custom buckets"

                  value={

                    buckets.length === 0

                      ? 'No buckets yet'

                      : buckets.map((b) => b.name).slice(0, 4).join(' · ') + (buckets.length > 4 ? ` · +${buckets.length - 4} more` : '')

                  }

                />

                <Rowline

                  label="Unassigned"

                  value={

                    unassignedCount === 0 ? (

                      <Pill tone="grey">Fully assigned</Pill>

                    ) : (

                      <Pill tone="grey">{unassignedCount} fund{unassignedCount === 1 ? '' : 's'} · {pct(unassignedPct)}</Pill>

                    )

                  }

                />
              </div>

              <Section

                title="Buckets"

                sub="Each bucket holds % slices of funds and links to one goal. Slices per fund must total 100% or less — the rest stays Unassigned."

              >

                {overCap.length > 0 && (

                  <div

                    className="mb-3 rounded-xl border px-4 py-3 text-sm"

                    style={{

                      background: 'var(--bg-surface)',

                      borderColor: 'var(--card-border)',

                      color: 'var(--text-primary)',

                    }}

                  >

                    <p className="font-semibold" style={{ color: 'var(--warning)' }}>Some funds are over-assigned — please fix:</p>

                    <ul className="mt-1 list-disc pl-5">

                      {overCap.map((o) => (

                        <li key={o.holdingId}>

                          {holdings.find((h) => h.id === o.holdingId)?.name ?? 'Unknown fund'} — {o.total}% across buckets (max 100%). Reduce a slice below.

                        </li>

                      ))}

                    </ul>

                  </div>

                )}



                <div className="gt-sub-head">Auto views — never summed</div>
                <div className="gt-rows">
                  {autoBuckets.map((b) => {
                    const v = bucketValue(b, holdings)
                    return (
                      <div key={b.id} className="gt-row">
                        <span className="main">
                          <b>
                            {b.name}{' '}
                            <span className="gt-pill" style={{ marginLeft: 4 }}>view</span>
                          </b>
                          <span>
                            {v.count} holdings · Invested {inr(v.invested)} · {v.live != null ? `XIRR ${pct(v.live * 100, 2)}` : `Gain ${pct(v.gainPct)}`}
                          </span>
                        </span>
                        <span className="amt">
                          <b>{inr(v.current)}</b>
                          <span style={{ color: v.day >= 0 ? 'var(--green)' : 'var(--red)' }}>
                            1-day: {v.dayKnown ? `${v.day >= 0 ? '+' : '−'}${inr(Math.abs(v.day))}` : '— (needs NAV)'}
                          </span>
                        </span>
                      </div>
                    )
                  })}
                </div>

                <div className="mt-4 scroll-mt-24">
                  <div className="gt-sec-head" style={{ marginTop: 0 }}>
                    <h3 style={{ fontSize: 16 }}>Your buckets</h3>
                    <button
                      type="button"
                      onClick={() => {
                        haptics.tap()
                        setBucketDraft({ id: null, name: '', goalId: null, targetAmount: '', members: {} })
                      }}
                      className="gt-btn small"
                    >
                      + New bucket
                    </button>
                  </div>

                  {buckets.length === 0 ? (

                    <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>

                      No custom buckets yet — create one to split funds across goals. A goal can have many buckets.

                    </p>

                  ) : (

                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">

                      <div className="flex flex-wrap items-center gap-1.5">

                        {([

                          ['all', 'All'],

                          ['linked', 'Linked to goal'],

                          ['unlinked', 'Unlinked'],

                        ] as const).map(([k, label]) => (

                          <button

                            key={k}

                            type="button"

                            onClick={() => setBucketListFilter(k)}

                            className="rounded-full border px-2.5 py-1 text-xs font-semibold transition"

                            style={

                              bucketListFilter === k

                                ? { borderColor: 'var(--primary)', background: 'var(--primary)', color: 'var(--on-primary)' }

                                : { borderColor: 'var(--card-border)', color: 'var(--text-secondary)' }

                            }

                          >

                            {label}

                          </button>

                        ))}

                      </div>

                      <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">

                        <input

                          type="search"

                          value={bucketListSearch}

                          onChange={(e) => setBucketListSearch(e.target.value)}

                          placeholder="Search buckets, goals, funds…"

                          className="min-w-0 flex-1 rounded-full border px-3 py-1 text-xs sm:w-52 sm:flex-none"

                          style={{ borderColor: 'var(--card-border)', background: 'var(--bg-surface)', color: 'var(--text-primary)' }}

                        />

                        <SegmentedSelect

                          value={bucketListSort}

                          options={[

                            { value: 'value', label: 'Value: High → Low' },

                            { value: 'name', label: 'Name: A → Z' },

                          ]}

                          onChange={(v) => setBucketListSort(v as typeof bucketListSort)}

                          ariaLabel="Sort buckets"

                        />

                      </div>

                    </div>

                  )}

                  <div className="mt-3 grid gap-3 sm:grid-cols-2">

                    {buckets

                      .filter((b) => {

                        if (bucketListFilter === 'linked' && !b.goalId) return false

                        if (bucketListFilter === 'unlinked' && b.goalId) return false

                        const q = bucketListSearch.trim().toLowerCase()

                        if (!q) return true

                        const goalName = goals.find((g) => g.id === b.goalId)?.name.toLowerCase() ?? ''

                        const memberNames = (b.members ?? [])

                          .map((m) => holdings.find((h) => h.id === m.holdingId)?.name.toLowerCase() ?? '')

                          .join(' ')

                        return b.name.toLowerCase().includes(q) || goalName.includes(q) || memberNames.includes(q)

                      })

                      .sort((a, b) =>

                        bucketListSort === 'name'

                          ? a.name.localeCompare(b.name)

                          : bucketValue(b, holdings).current - bucketValue(a, holdings).current,

                      )

                      .map((b) => {

                      const v = bucketValue(b, holdings)

                      const goal = goals.find((g) => g.id === b.goalId)

                      const target = b.targetAmount ?? goal?.targetAmount

                      const prog = target != null && target > 0 ? (v.current / target) * 100 : null

                      const isBucketOpen = Boolean(expandedBuckets[b.id])

                      const activeMembers = (b.members ?? []).filter((m) => m.percent > 0)

                      return (

                        <div

                          key={b.id}

                          id={`bucket-card-${b.id}`}

                          className="rounded-xl border p-4 min-w-0"

                          style={{

                            borderColor: highlightedBucketId === b.id || focusBucketId === b.id ? 'var(--primary)' : 'var(--card-border)',
                            boxShadow: highlightedBucketId === b.id ? '0 0 0 2px color-mix(in srgb, var(--primary) 35%, transparent)' : undefined,

                            background: 'var(--bg-surface)',

                          }}

                        >

                          <div className="flex items-center justify-between gap-2">

                            <button

                              type="button"

                              onClick={() => {

                                haptics.tap()

                                setExpandedBuckets((prev) => ({ ...prev, [b.id]: !prev[b.id] }))

                              }}

                              aria-expanded={isBucketOpen}

                              className="min-w-0 flex-1 text-left min-h-0"

                            >

                              <p className="font-semibold" style={{ color: 'var(--text-primary)' }}>

                                {b.name} <span aria-hidden className="text-xs font-normal" style={{ color: 'var(--text-secondary)' }}>{isBucketOpen ? '▴' : '▾'}</span>

                              </p>

                            </button>

                            <div className="flex shrink-0 items-center gap-3">

                              <button

                                type="button"

                                onClick={() =>

                                  setBucketDraft({

                                    id: b.id,

                                    name: b.name,

                                    goalId: b.goalId ?? null,

                                    targetAmount: b.targetAmount != null ? String(b.targetAmount) : '',

                                    members: Object.fromEntries((b.members ?? []).map((m) => [m.holdingId, m.percent])),

                                  })

                                }

                                className="min-h-0 text-xs font-medium"

                                style={{ color: 'var(--primary)' }}

                              >

                                Edit

                              </button>

                              <button

                                type="button"

                                onClick={() => setDeleteBucketId(b.id)}

                                className="min-h-0 text-xs font-medium"

                                style={{ color: 'var(--error)' }}

                              >

                                Delete

                              </button>

                            </div>

                          </div>

                          <button

                            type="button"

                            onClick={() => {

                              haptics.tap()

                              setExpandedBuckets((prev) => ({ ...prev, [b.id]: !prev[b.id] }))

                            }}

                            className="mt-1 block w-full min-h-0 text-left"

                          >

                            <p className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>

                              {inr(v.current)}

                              {prog != null && (

                                <span className="ml-1.5 text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>

                                  · {pct(prog)} of {inr(target as number)}

                                </span>

                              )}

                            </p>

                            <p className="mt-0.5 text-xs" style={{ color: 'var(--text-secondary)' }}>

                              {goal ? `Feeds ${goal.name}` : 'No goal — just a group'}

                              {` · ${activeMembers.length} fund${activeMembers.length === 1 ? '' : 's'}`}

                            </p>

                          </button>

                          {isBucketOpen && (

                            <>

                              <p className="mt-2 text-lg font-bold" style={{ color: 'var(--text-primary)' }}>{inr(v.current)}</p>

                              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>Invested {inr(v.invested)} · {v.live != null ? `XIRR ${pct(v.live * 100, 2)}` : `Gain ${pct(v.gainPct)}`}</p>

                              <p className="mt-1 text-xs font-medium" style={{ color: v.day >= 0 ? 'var(--success)' : 'var(--error)' }}>

                                1-day: {v.dayKnown ? `${v.day >= 0 ? '+' : ''}${inr(v.day)}` : '— (needs NAV)'}

                              </p>

                              {v.pendingInvested > 0 && (

                                <p className="mt-1 text-xs font-medium" style={{ color: 'var(--warning)' }}>

                                  {inr(v.pendingInvested)} pending NAV — not counted above yet.

                                </p>

                              )}

                              {prog != null && (

                                <div className="mt-2 h-1.5 overflow-hidden rounded-full" style={{ background: 'var(--bg-surface)' }}>

                                  <div className="h-full rounded-full" style={{ width: `${Math.min(100, Math.max(0, prog))}%`, background: 'var(--gradient-brand)' }} />

                                </div>

                              )}

                              <ul className="mt-2 space-y-1 text-xs">

                                {activeMembers.map((m) => {

                                  const h = holdings.find((x) => x.id === m.holdingId)

                                  const broker = h ? brokerDisplayName(h.broker) : ''

                                  const meta = [h?.folio ? `Folio ${h.folio}` : '', broker || '']

                                    .filter(Boolean)

                                    .join(' · ')

                                  return (

                                    <li key={m.holdingId} className="flex items-start justify-between gap-2">

                                      <span className="min-w-0 flex-1" style={{ color: 'var(--text-primary)' }}>

                                        <span className="block truncate">{h?.name ?? 'Removed fund'}</span>

                                        {meta && <span className="block text-[11px]" style={{ color: 'var(--text-secondary)' }}>{meta}</span>}

                                      </span>

                                      <span className="shrink-0 font-semibold" style={{ color: 'var(--text-primary)' }}>

                                        {m.percent}% · {h ? inr((h.currentValue * m.percent) / 100) : '—'}

                                      </span>

                                    </li>

                                  )

                                })}

                              </ul>

                            </>

                          )}

                        </div>

                      )

                    })}

                  </div>

                </div>



                <div className="mt-4 rounded-xl border p-4 min-w-0" style={{ borderColor: 'var(--card-border)', background: 'var(--bg-surface)' }}>

                  <p className="font-semibold" style={{ color: 'var(--text-primary)' }}>

                    Unassigned{' '}

                    <span className="text-xs font-normal" style={{ color: 'var(--text-secondary)' }}>· the remainder of every fund that isn&apos;t in a bucket yet</span>

                  </p>

                  <p className="mt-2 text-lg font-bold" style={{ color: 'var(--text-primary)' }}>{inr(unassigned.current)}</p>

                  <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>

                    Invested {inr(unassigned.invested)}

                    {unassigned.pendingInvested > 0 ? ` · ${inr(unassigned.pendingInvested)} pending NAV` : ''}

                  </p>

                </div>






                {deleteBucketId && (

                  <ConfirmSheet

                    open

                    title={`Delete bucket "${buckets.find((b) => b.id === deleteBucketId)?.name ?? ''}"?`}

                    body="Its funds return to Unassigned — no money is deleted, just the grouping."

                    confirmLabel="Delete bucket"

                    danger

                    onConfirm={() => {

                      onUpdateBuckets(buckets.filter((b) => b.id !== deleteBucketId))

                      setDeleteBucketId(null)

                    }}

                    onCancel={() => setDeleteBucketId(null)}

                  />

                )}

              </Section>
            </div>
          </Collapsible>
        </div>

        <div className="py-1" style={{ borderTop: '1px solid var(--border)' }}>
          <Collapsible
            open={openGroup === 'actions'}
            onToggle={() => toggleGroup('actions')}
            ariaLabel="Actions: rebalance and redeem preview"
            headerClassName="px-1 py-3"
            bodyClassName="pb-4 pt-1"
            summary={
              <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <b className="text-base" style={{ color: 'var(--text-primary)' }}>Actions</b>
                {movesNeeded.length > 0 ? (
                  <Pill tone="rose">{movesNeeded.length} suggestion{movesNeeded.length === 1 ? '' : 's'}</Pill>
                ) : (
                  <Pill tone="mint">All on track</Pill>
                )}
              </span>
            }
          >
            <div className="space-y-4 pt-2">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <b className="text-sm" style={{ color: 'var(--text-primary)' }}>Rebalance — per goal</b>
                  <InfoTip label="How rebalance works">
                    Each goal has a target mix of equity vs safe money that shifts as the goal gets closer.
                    When a goal drifts more than 5 points from its target, this suggests the rupee move to
                    fix it. <b>Safe goals are never suggested equity moves.</b>
                  </InfoTip>
                </div>
                {/* One rowline list on mobile and desktop — first 3 moves, the rest behind "+1 more move". */}
                <div className="mt-2 divide-y" style={{ borderColor: 'var(--card-border)' }}>
                  {(showAllMoves ? rebalance : rebalance.slice(0, 3)).map((r) => {
                    const a = rebalanceAction(r)
                    return (
                      <div key={r.goal.id} className="flex items-baseline justify-between gap-3 py-2 text-sm">
                        <span style={{ color: 'var(--text-secondary)' }}>
                          <b style={{ color: 'var(--text-primary)' }}>{r.goal.name}</b>
                          {' — '}
                          {driftText(r).toLowerCase()}
                        </span>
                        <Pill tone={a.tone}>{a.label}</Pill>
                      </div>
                    )
                  })}
                </div>
                {rebalance.length > 3 && (
                  <button
                    type="button"
                    onClick={() => setShowAllMoves((v) => !v)}
                    className="mt-1 text-sm font-semibold"
                    style={{ color: 'var(--primary)' }}
                  >
                    {showAllMoves ? 'Show less' : `+${rebalance.length - 3} more move${rebalance.length - 3 === 1 ? '' : 's'}`}
                  </button>
                )}
              </div>

              <div>
                <button
                  type="button"
                  onClick={() => {
                    haptics.tap()
                    setShowRedeem((v) => !v)
                  }}
                  aria-expanded={showRedeem}
                  className="flex w-full cursor-pointer flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-2xl border px-3.5 py-2.5 text-left text-sm transition hover:opacity-90"
                  style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-surface)' }}
                >
                  <span className="line-clamp-2 min-w-0 basis-full sm:basis-auto sm:flex-1" style={{ color: 'var(--text-secondary)' }}>
                    <b style={{ color: 'var(--text-primary)' }}>Redeem preview</b>
                    {defaultRedeemPreview
                      ? ` — sell ${inr(Math.round(defaultRedeemPreview.value))} from `
                      : ' — sell ₹50,000 from '}
                    {redeemHolding
                      ? `${shortFundName(redeemHolding.name)}${redeemHolding.folio ? ` (Folio …${redeemHolding.folio.replace(/\s+/g, '').slice(-4)})` : ''}`
                      : '—'}
                  </span>
                  <span className="shrink-0 font-semibold sm:text-right" style={{ color: 'var(--text-primary)' }}>
                    {!redeemHolding
                      ? 'No holdings yet'
                      : (redeemHolding.transactions ?? []).length === 0
                        ? 'Upload CAS to see exact tax'
                        : defaultRedeemPreview
                          ? (() => {
                              const tag =
                                defaultRedeemPreview.totalTax === 0
                                  ? (defaultRedeemPreview.type === 'equity' || defaultRedeemPreview.type === 'gold') && defaultRedeemPreview.ltcgGain > 0
                                    ? 'inside exemption'
                                    : 'no tax'
                                  : defaultRedeemPreview.type === 'debt'
                                    ? 'slab tax'
                                    : defaultRedeemPreview.stcgTax > 0 && defaultRedeemPreview.ltcgTax === 0
                                      ? 'STCG applies'
                                      : 'above ₹1.25L exemption'
                              return `Tax ≈ ${inr(defaultRedeemPreview.totalTax)} · ${tag}`
                            })()
                          : '—'}
                  </span>
                  <span
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold"
                    style={{ borderColor: 'var(--border-strong)', color: 'var(--primary)', background: 'var(--card-bg)' }}
                  >
                    {showRedeem ? 'Hide' : 'Preview'}
                    <span
                      aria-hidden
                      className="inline-block transition-transform duration-200"
                      style={{ transform: showRedeem ? 'rotate(180deg)' : 'rotate(0deg)' }}
                    >
                      ▾
                    </span>
                  </span>
                </button>
                {showRedeem && (
                  <div className="pt-2">
                    <Section
                      title={
                        <>
                          <span className="sm:hidden">Redeem preview</span>
                          <span className="hidden sm:inline">Redeem preview — what tax will be cut?</span>
                        </>
                      }
                      info={
                        <InfoTip label="About the redeem preview">
                          See the tax before you sell — preview only, nothing is ever redeemed here.
                          Oldest units are sold first (FIFO). This is an estimate for planning — your actual
                          tax depends on your full year&apos;s gains and your slab; consult a tax adviser for filing.
                        </InfoTip>
                      }
                    >
                      {holdings.length === 0 ? (
                        <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>No holdings yet — see the &ldquo;Needs your CAS&rdquo; note at the top.</p>
                      ) : (
                        <>
                          <div className="grid gap-3 sm:grid-cols-2">
                            <div className="min-w-0">
                              <FundPicker
                                value={redeemHolding?.id ?? ''}
                                options={holdings.map((h) => {
                                  const folioTag = h.folio ? `Folio …${h.folio.replace(/\s+/g, '').slice(-4)}` : null
                                  const unitsVal =
                                    h.units != null
                                      ? `${h.units.toLocaleString('en-IN', { maximumFractionDigits: 3 })} units · ${inr(h.currentValue)}`
                                      : inr(h.currentValue)
                                  return {
                                    value: h.id,
                                    label: shortFundName(h.name),
                                    sub: folioTag ? `${folioTag} · ${unitsVal}` : unitsVal,
                                  }
                                })}
                                onChange={(v) => setRedeemId(v)}
                                label="Fund"
                                ariaLabel="Fund to preview redeeming"
                              />
                            </div>
                            {redeemHolding && taxTypeOf(redeemHolding) !== 'equity' ? (
                              <div className="block min-w-0 text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                                <span className="mb-1 flex flex-wrap items-center gap-1.5">
                                  <span>Your tax slab</span>
                                  <InfoTip label="How the slab applies">
                                    Gains on debt/liquid funds and short-term gold/international/hybrid (&lt;24m) are added to your income and taxed at your slab rate.
                                  </InfoTip>
                                </span>
                                <SegmentedSelect
                                  value={String(slabRate)}
                                  options={[
                                    { value: '0', label: '0% slab' },
                                    { value: '0.05', label: '5% slab' },
                                    { value: '0.1', label: '10% slab' },
                                    { value: '0.2', label: '20% slab' },
                                    { value: '0.3', label: '30% slab' },
                                  ]}
                                  onChange={(v) => setSlabRate(Number(v))}
                                  ariaLabel="Your slab rate"
                                />
                              </div>
                            ) : (
                              <div className="flex flex-col justify-end text-xs" style={{ color: 'var(--text-secondary)' }}>
                                <span className="rounded-xl border px-3 py-2.5" style={{ borderColor: 'var(--card-border)', background: 'var(--bg-surface)' }}>
                                  <strong style={{ color: 'var(--text-primary)' }}>Equity tax rule:</strong> 20% STCG (≤12m) · 12.5% LTCG (&gt;12m, ₹1.25L/yr exempt). Income slab does not apply.
                                </span>
                              </div>
                            )}
                          </div>
                          {redeemHolding && (() => {
                            const lotSum = holdingLotSummary(redeemHolding)
                            return (
                              <div className="mt-3 grid grid-cols-2 gap-2.5 rounded-2xl border p-3" style={{ borderColor: 'var(--card-border)', background: 'var(--bg-surface)' }}>
                                <div>
                                  <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>Total units</p>
                                  <p className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                                    {redeemHolding.units != null ? redeemHolding.units.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '—'}
                                  </p>
                                </div>
                                <div>
                                  <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>Fund value</p>
                                  <p className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                                    {inr(redeemHolding.currentValue)}
                                  </p>
                                </div>
                                <div>
                                  <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>STCG units</p>
                                  <p className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                                    {lotSum ? `${lotSum.stcgUnits.toLocaleString('en-IN', { maximumFractionDigits: 2 })} (${inrShort(lotSum.stcgValue)})` : 'Needs CAS'}
                                  </p>
                                </div>
                                <div>
                                  <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>LTCG units</p>
                                  <p className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                                    {lotSum ? `${lotSum.ltcgUnits.toLocaleString('en-IN', { maximumFractionDigits: 2 })} (${inrShort(lotSum.ltcgValue)})` : 'Needs CAS'}
                                  </p>
                                </div>
                              </div>
                            )
                          })()}
                          <div className="mt-3 flex flex-wrap items-center gap-2">
                            <div className="flex rounded-full border p-1" role="group" aria-label="Redeem by amount or units" style={{ borderColor: 'var(--card-border)' }}>
                              {(['amount', 'units'] as const).map((m) => (
                                <button
                                  key={m}
                                  onClick={() => setRedeemMode(m)}
                                  aria-pressed={redeemMode === m}
                                  className="rounded-full px-3 py-1.5 text-xs font-semibold"
                                  style={redeemMode === m ? { background: 'var(--gradient-brand)', color: 'var(--on-primary)' } : { color: 'var(--text-secondary)' }}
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
                              className="w-32 min-w-0 flex-1 rounded-lg border px-3 py-2 text-sm sm:w-40 sm:flex-none"
                              style={{ borderColor: 'var(--card-border)', background: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                              aria-label={redeemMode === 'amount' ? 'Amount to redeem in rupees' : 'Units to redeem'}
                              placeholder={redeemMode === 'amount' ? '50000' : '100'}
                            />
                            {redeemHolding && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (redeemHolding.units != null && redeemHolding.units > 0) {
                                    setRedeemMode('units')
                                    setRedeemInput(String(redeemHolding.units))
                                  } else {
                                    setRedeemMode('amount')
                                    setRedeemInput(String(Math.round(redeemHolding.currentValue)))
                                  }
                                }}
                                className="w-full rounded-lg border px-3 py-2 text-center text-xs font-semibold transition hover:opacity-90 sm:w-auto"
                                style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-surface)', color: 'var(--primary)' }}
                              >
                                Full redeem
                              </button>
                            )}
                            {redeemHolding && redeemUnits > 0 && (
                              <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>
                                ≈ {redeemUnits.toLocaleString('en-IN', { maximumFractionDigits: 2 })} units at ₹{priceOf(redeemHolding).toFixed(2)} each
                              </span>
                            )}
                          </div>

                          {!redeemHolding || (redeemHolding.transactions ?? []).length === 0 ? (
                            <p className="mt-4 text-sm" style={{ color: 'var(--text-secondary)' }}>
                              Upload your CAS to see your exact tax for this fund — without purchase dates we can&rsquo;t
                              work out which units are short-term and which are long-term.
                            </p>
                          ) : preview == null || preview.units <= 0 ? (
                            <p className="mt-4 text-sm" style={{ color: 'var(--text-secondary)' }}>Enter an amount above ₹0 to see the preview.</p>
                          ) : (
                            <div className="mt-4 rounded-2xl border p-4" style={{ borderColor: 'var(--card-border)', background: 'var(--bg-surface)' }}>
                              <p className="text-base leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                                You are redeeming <strong style={{ color: 'var(--text-primary)' }}>{inr(preview.value)}</strong> of {shortFundName(redeemHolding.name)}:
                                bank payout is about <strong style={{ color: 'var(--text-primary)' }}>{inr(preview.bankPayout)}</strong>
                                {preview.exitLoad > 0 ? ` (after ${inr(preview.exitLoad)} exit load)` : ' (₹0 exit load)'},
                                and estimated ITR tax is <strong style={{ color: 'var(--text-primary)' }}>{inr(preview.totalTax)}</strong> —
                                net kept <strong style={{ color: 'var(--text-primary)' }}>{inr(preview.net)}</strong>.
                              </p>
                              <div className="mt-3 space-y-2 text-sm">
                                <p className="flex items-baseline justify-between gap-3"><span className="min-w-0" style={{ color: 'var(--text-secondary)' }}>Redemption value ({preview.units.toLocaleString('en-IN', { maximumFractionDigits: 3 })} units)</span><strong className="shrink-0 text-right" style={{ color: 'var(--text-primary)' }}>{inr(preview.value)}</strong></p>
                                <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                                  <span className="min-w-0" style={{ color: 'var(--text-secondary)' }}>
                                    Exit load
                                  </span>
                                  <InfoTip label="Exit load schedule">
                                    {exitLoadLoading ? 'Fetching fund exit load rule…' : `${preview.exitLoadLabel} — ${exitLoadScheduleText(exitLoadRule)}`}
                                  </InfoTip>
                                  <strong className="ml-auto shrink-0 text-right" style={{ color: preview.exitLoad > 0 ? 'var(--error)' : 'var(--text-primary)' }}>
                                    {preview.exitLoad > 0 ? `−${inr(preview.exitLoad)}` : '₹0'}
                                  </strong>
                                </div>
                                <p className="flex items-baseline justify-between gap-3 border-b pb-2" style={{ borderColor: 'var(--card-border)' }}>
                                  <span className="min-w-0 font-semibold" style={{ color: 'var(--text-primary)' }}>Estimated bank payout</span>
                                  <strong className="shrink-0 text-right" style={{ color: 'var(--text-primary)' }}>{inr(preview.bankPayout)}</strong>
                                </p>
                                <p className="flex items-baseline justify-between gap-3 pt-1"><span className="min-w-0" style={{ color: 'var(--text-secondary)' }}>Total capital gain on redeemed units</span><strong className="shrink-0 text-right" style={{ color: preview.totalGain >= 0 ? 'var(--success)' : 'var(--error)' }}>{preview.totalGain >= 0 ? '+' : ''}{inr(preview.totalGain)}</strong></p>
                                <p className="flex items-baseline justify-between gap-3"><span className="min-w-0" style={{ color: 'var(--text-secondary)' }}>STCG ({preview.stcgUnits.toLocaleString('en-IN', { maximumFractionDigits: 3 })} units) · {preview.stcgRateLabel}</span><strong className="shrink-0 text-right" style={{ color: 'var(--text-primary)' }}>{inr(preview.stcgGain)} → {inr(preview.stcgTax)} tax</strong></p>
                                <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                                  <span className="min-w-0 flex-1" style={{ color: 'var(--text-secondary)' }}>
                                    LTCG ({preview.ltcgUnits.toLocaleString('en-IN', { maximumFractionDigits: 3 })} units) · {preview.type === 'debt' && preview.ltcgUnits === 0 ? 'N/A' : preview.ltcgRateLabel}
                                  </span>
                                  <InfoTip label="Why LTCG is what it is">
                                    {preview.type === 'debt'
                                      ? 'Post-Apr 2023 debt is always STCG — there is no LTCG on this fund.'
                                      : 'LTCG applies to units held over 12 months — taxed at 12.5% after the ₹1.25L yearly exemption.'}
                                  </InfoTip>
                                  <strong className="shrink-0 text-right" style={{ color: 'var(--text-primary)' }}>{inr(preview.ltcgGain)} → {inr(preview.ltcgTax)} tax</strong>
                                </div>
                                {preview.ltcgGain > 0 && exemptionRemaining > 0 && (preview.type === 'equity' || preview.type === 'gold') && (
                                  <p className="flex items-baseline justify-between gap-3"><span className="min-w-0" style={{ color: 'var(--text-secondary)' }}>LTCG exemption used by this redemption</span><strong className="shrink-0 text-right" style={{ color: 'var(--text-primary)' }}>{inr(Math.min(preview.ltcgGain, exemptionRemaining))} of {inr(exemptionRemaining)} left</strong></p>
                                )}
                                <p className="flex items-baseline justify-between gap-3 border-t pt-2" style={{ borderColor: 'var(--card-border)' }}><span className="min-w-0 font-semibold" style={{ color: 'var(--text-primary)' }}>Net kept after exit load &amp; estimated ITR tax</span><strong className="shrink-0 text-right" style={{ color: 'var(--text-primary)' }}>{inr(preview.net)}</strong></p>
                              </div>
                              {splitPlan && (
                                <div className="mt-4">
                                  <button
                                    type="button"
                                    onClick={() => setShowSplit((v) => !v)}
                                    aria-expanded={showSplit}
                                    className="flex w-full items-baseline justify-between gap-3 py-1.5 text-left text-sm"
                                  >
                                    <span style={{ color: 'var(--text-secondary)' }}>
                                      <b style={{ color: 'var(--text-primary)' }}>Tax-saver split</b>
                                      {` (${splitPlan.currentFyLabel} vs ${splitPlan.nextFyLabel})`}
                                    </span>
                                    <span className="flex shrink-0 items-center gap-2">
                                      {splitPlan.totalSaved >= 1 && (
                                        <Pill tone="mint">Save {inr(splitPlan.totalSaved)}</Pill>
                                      )}
                                      <span
                                        aria-hidden
                                        className="transition-transform duration-200"
                                        style={{ color: 'var(--text-muted)', transform: showSplit ? 'rotate(180deg)' : 'rotate(0deg)' }}
                                      >
                                        ▾
                                      </span>
                                    </span>
                                  </button>
                                  {showSplit && (
                                    <>
                                      <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                                        Splitting the sale across two financial years uses the ₹1.25L LTCG exemption
                                        twice — that is where the saving comes from. For debt funds the gain is taxed
                                        at your slab in the year you sell, so splitting across years does not change
                                        the rate.
                                      </p>
                                      <div className="mt-2.5 rounded-xl border p-3.5" style={{ borderColor: 'var(--card-border)', background: 'var(--bg-surface)' }}>
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <p className="text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--primary)' }}>
                                      Tax-saver split ({splitPlan.currentFyLabel} vs {splitPlan.nextFyLabel})
                                    </p>
                                    {splitPlan.totalSaved >= 1 && (
                                      <Pill tone="mint">Save {inr(splitPlan.totalSaved)}</Pill>
                                    )}
                                  </div>
                                  <p className="mt-1 text-sm leading-relaxed" style={{ color: 'var(--text-primary)' }}>
                                    {splitPlan.reason}
                                  </p>
                                  {splitPlan.totalSaved >= 1 && (
                                    <div className="mt-2.5 grid gap-2 text-xs sm:grid-cols-2">
                                      <div className="rounded-lg border p-2.5" style={{ borderColor: 'var(--card-border)', background: 'var(--bg-base)' }}>
                                        <p className="font-semibold" style={{ color: 'var(--text-secondary)' }}>{splitPlan.currentFyLabel} (by 31 Mar)</p>
                                        <p className="mt-0.5 text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                                          {splitPlan.thisFyUnits.toLocaleString('en-IN', { maximumFractionDigits: 3 })} units · {inr(splitPlan.thisFyAmount)}
                                        </p>
                                      </div>
                                      <div className="rounded-lg border p-2.5" style={{ borderColor: 'var(--card-border)', background: 'var(--bg-base)' }}>
                                        <p className="font-semibold" style={{ color: 'var(--text-secondary)' }}>{splitPlan.nextFyLabel} (from 1 Apr)</p>
                                        <p className="mt-0.5 text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                                          {splitPlan.nextFyUnits.toLocaleString('en-IN', { maximumFractionDigits: 3 })} units · {inr(splitPlan.nextFyAmount)}
                                        </p>
                                      </div>
                                    </div>
                                  )}
                                      </div>
                                    </>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </>
                      )}
                    </Section>
                  </div>
                )}
              </div>
            </div>
          </Collapsible>
        </div>

        <div className="py-1" style={{ borderTop: '1px solid var(--border)' }}>
          <Collapsible
            open={openGroup === 'performance'}
            onToggle={() => toggleGroup('performance')}
            ariaLabel="Performance: risk, Nifty comparison and monthly SIP versus growth"
            headerClassName="px-1 py-3"
            bodyClassName="pb-4 pt-1"
            summary={
              <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <b className="text-base" style={{ color: 'var(--text-primary)' }}>Performance</b>
                <span className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>Risk · vs Nifty · SIP vs growth</span>
              </span>
            }
          >
            <div className="space-y-4 pt-2">
              <div className="divide-y" style={{ borderColor: 'var(--card-border)' }}>
                <Rowline
                  label="Risk — volatility / max drawdown"
                  value={portfolioVol != null && worstDrawdown != null ? `${pct(portfolioVol, 1)} / ${pct(worstDrawdown, 1)}` : '—'}
                  info={
                    <InfoTip label="What risk means">
                      Volatility is how much the value swings; max drawdown is the worst fall from a peak.
                      Both come from your funds&apos; NAV history.
                    </InfoTip>
                  }
                />
                <Rowline
                  label="Rolling returns — 1Y / 3Y / 5Y"
                  value={`${rolling1y != null ? pct(rolling1y, 1) : '—'} / ${rolling3y != null ? pct(rolling3y, 1) : '—'} / ${rolling5y != null ? pct(rolling5y, 1) : '—'}`}
                />
                <Rowline
                  label="Portfolio vs Nifty 50 (1 month)"
                  value={
                    vs1mPortfolio != null && vs1mNifty != null ? (
                      <>
                        Nifty {pct(vs1mNifty, 1)} · you{' '}
                        <span style={{ color: vs1mPortfolio - vs1mNifty >= 0 ? 'var(--success)' : 'var(--error)' }}>
                          {pct(vs1mPortfolio, 1)}
                        </span>
                      </>
                    ) : '—'
                  }
                />
                <Rowline
                  label="Monthly SIP vs growth"
                  value={
                    !anyTxns ? (
                      'Needs CAS'
                    ) : plannedSip <= 0 ? (
                      'No SIP set'
                    ) : (
                      <>
                        SIP{' '}
                        <span style={{ color: 'var(--primary)' }}>{inr(plannedSip)}</span>
                        {' planned · '}
                        {growth12m >= 0 ? 'growth on track' : 'growth behind'}
                      </>
                    )
                  }
                />
              </div>

              <Section
                title="Risk — from NAV history"
                sub="From daily NAV moves — volatility and worst fall, simplified."
              >
                <Explain label="What are volatility and drawdown?">
                  Volatility is how jumpy a fund&rsquo;s price is — a high number means bigger daily ups and downs.
                  Drawdown is the biggest fall from a peak: if a fund was ₹100, fell to ₹85, then recovered, its
                  worst drawdown was 15%. Both come from past NAVs; they don&rsquo;t predict the future.
                </Explain>
                {loading && <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>Loading NAV history…</p>}
                {!loading && (
                  <>
                    <div className="space-y-2 md:hidden">
                      {holdings.map((h) => {
                        const hist = h.schemeCode ? histories[h.schemeCode] : undefined
                        const r = hist ? riskFromNavHistory(hist) : null
                        return (
                          <div key={h.id} className="rounded-xl border p-3" style={{ borderColor: 'var(--card-border)', background: 'var(--bg-surface)' }}>
                            <p className="font-semibold" style={{ color: 'var(--text-primary)' }}>{h.name.split(' — ')[0]}</p>
                            <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
                              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>Volatility (ann.)</p><p className="text-right font-medium" style={{ color: 'var(--text-primary)' }}>{r?.volatilityPct != null ? pct(r.volatilityPct) : 'needs NAV history'}</p>
                              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>Worst drawdown</p><p className="text-right font-medium" style={{ color: 'var(--error)' }}>{r?.maxDrawdownPct != null ? pct(r.maxDrawdownPct) : 'needs NAV history'}</p>
                              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>1y return</p><p className="text-right font-medium" style={{ color: 'var(--text-primary)' }}>{r?.return1y != null ? pct(r.return1y) : 'needs NAV history'}</p>
                              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>3y return</p><p className="text-right font-medium" style={{ color: 'var(--text-primary)' }}>{r?.return3y != null ? pct(r.return3y) : 'needs NAV history'}</p>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                    <div className="hidden overflow-x-auto md:block">
                      <table className="w-full text-left text-sm">
                        <thead>
                          <tr className="border-b text-xs uppercase tracking-wide" style={{ borderColor: 'var(--card-border)', color: 'var(--text-secondary)' }}>
                            <th className="py-2 pr-3 font-semibold">Fund</th>
                            <th className="py-2 pr-3 font-semibold">Volatility (ann.)</th>
                            <th className="py-2 pr-3 font-semibold">Worst drawdown</th>
                            <th className="py-2 pr-3 font-semibold">1y return</th>
                            <th className="py-2 font-semibold">3y return</th>
                          </tr>
                        </thead>
                        <tbody>
                          {holdings.map((h) => {
                            const hist = h.schemeCode ? histories[h.schemeCode] : undefined
                            const r = hist ? riskFromNavHistory(hist) : null
                            return (
                              <tr key={h.id} className="border-b last:border-0" style={{ borderColor: 'var(--card-border)' }}>
                                <td className="py-2 pr-3 font-medium" style={{ color: 'var(--text-primary)' }}>{h.name.split(' — ')[0]}</td>
                                <td className="py-2 pr-3" style={{ color: 'var(--text-primary)' }}>{r?.volatilityPct != null ? pct(r.volatilityPct) : 'needs NAV history'}</td>
                                <td className="py-2 pr-3" style={{ color: 'var(--error)' }}>{r?.maxDrawdownPct != null ? pct(r.maxDrawdownPct) : 'needs NAV history'}</td>
                                <td className="py-2 pr-3" style={{ color: 'var(--text-primary)' }}>{r?.return1y != null ? pct(r.return1y) : 'needs NAV history'}</td>
                                <td className="py-2" style={{ color: 'var(--text-primary)' }}>{r?.return3y != null ? pct(r.return3y) : 'needs NAV history'}</td>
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
                  <p className="mt-4 text-sm" style={{ color: 'var(--text-secondary)' }}>
                    Rolling returns and drawdown charts need your CAS — they are drawn from your units × NAV
                    history, and there are no units yet.
                  </p>
                ) : valuePoints.length > 30 ? (
                  <div className="mt-5 space-y-5">
                    <div>
                      <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Rolling 1-year return</p>
                      <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>Your portfolio&rsquo;s return over each trailing 12-month window, from real NAVs.</p>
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
                      <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Worst drawdown</p>
                      <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>How far your portfolio fell from its peak at each point — the lowest point is your worst drawdown.</p>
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
                  <p className="mt-4 text-sm" style={{ color: 'var(--text-secondary)' }}>Not enough NAV history yet to draw rolling returns — try again after a NAV refresh.</p>
                )}
              </Section>

              <Section
                title="Portfolio vs Nifty 50"
                sub="Your value-weighted NAV return vs the UTI Nifty 50 fund over the same windows."
              >
                <Explain label="What is the Nifty 50?">
                  The Nifty 50 is India&rsquo;s 50 biggest companies, rolled into one index. The comparison fund
                  simply tracks it. If your line is above the Nifty line, your funds grew faster than the big-50
                  market over that period — and vice versa.
                </Explain>
                {!hasUnits ? (
                  <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
                    The comparison chart needs your CAS — it is drawn from your units × NAV history.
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
                              ? { background: 'var(--gradient-brand)', color: 'var(--on-primary)', boxShadow: 'var(--shadow-glow)' }
                              : { border: '1px solid var(--card-border)', color: 'var(--text-secondary)', background: 'var(--bg-surface)' }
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
                    <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>Both lines start at 100 — above 100 means growth since the start of the range.</p>
                  </div>
                ) : (
                  <p className="mb-5 text-sm" style={{ color: 'var(--text-secondary)' }}>Loading comparison chart… (needs NAV history for your funds and the Nifty 50 fund).</p>
                )}
                <div className="space-y-2 md:hidden">
                  {windows.map((w) => {
                    const p = portfolioWindowReturn(w.days)
                    const n = windowReturn(nifty ?? undefined, w.days)
                    return (
                      <div key={w.label} className="flex items-baseline justify-between gap-2 rounded-xl border p-3" style={{ borderColor: 'var(--card-border)', background: 'var(--bg-surface)' }}>
                        <p className="font-semibold" style={{ color: 'var(--text-primary)' }}>{w.label}</p>
                        <p className="text-sm" style={{ color: 'var(--text-primary)' }}>
                          You {p != null ? pct(p) : '—'} · Nifty {n != null ? pct(n) : '—'}{' '}
                          <span className="font-bold" style={{ color: p != null && n != null ? (p - n >= 0 ? 'var(--success)' : 'var(--error)') : 'var(--text-primary)' }}>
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
                      <tr className="border-b text-xs uppercase tracking-wide" style={{ borderColor: 'var(--card-border)', color: 'var(--text-secondary)' }}>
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
                        return (
                          <tr key={w.label} className="border-b last:border-0" style={{ borderColor: 'var(--card-border)' }}>
                            <td className="py-2 pr-3 font-medium" style={{ color: 'var(--text-primary)' }}>{w.label}</td>
                            <td className="py-2 pr-3" style={{ color: 'var(--text-primary)' }}>{p != null ? pct(p) : '—'}</td>
                            <td className="py-2 pr-3" style={{ color: 'var(--text-primary)' }}>{n != null ? pct(n) : '—'}</td>
                            <td className="py-2 font-medium" style={{ color: p != null && n != null ? (p - n >= 0 ? 'var(--success)' : 'var(--error)') : 'var(--text-primary)' }}>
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
                sub="What you put in each month vs growth from NAV moves."
              >
                {!anyTxns ? (
                  <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
                    Needs your CAS — monthly invested vs growth is built from your CAS transactions.
                  </p>
                ) : monthlyFlows.length === 0 ? (
                  <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>No monthly data to draw yet.</p>
                ) : (
                  <GroupedBars
                    height={220}
                    yFmt={(n) => inrShort(n)}
                    groups={monthlyFlows.map((m) => ({
                      label: new Date(m.month + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'short' }),
                      bars: [
                        { label: 'You put in', value: m.invested, color: '#9ca3af' },
                        { label: 'Growth', value: m.growth, color: '#22c55e' },
                      ],
                    }))}
                  />
                )}
              </Section>

              <Section
                title="Daily change — last 30 days"
                sub="How much your portfolio moved each day, from NAV changes. Green is up, red is down."
              >
                {dayChanges.length === 0 ? (
                  <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
                    {hasUnits
                      ? 'No daily moves to draw yet — tap Refresh NAV to fetch two days of NAVs.'
                      : 'Import your Detailed CAS (with units) and your daily moves will show up here.'}
                  </p>
                ) : (
                  <GroupedBars
                    height={180}
                    yFmt={(n) => inrShort(n)}
                    groups={dayChanges.map((d) => ({
                      label: new Date(toMs(d.date)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }),
                      bars: [{ label: 'Change', value: d.change, color: d.change >= 0 ? 'var(--success)' : 'var(--error)' }],
                    }))}
                  />
                )}
              </Section>
            </div>
          </Collapsible>
        </div>

        <div className="py-1" style={{ borderTop: '1px solid var(--border)' }}>
          <Collapsible
            open={openGroup === 'tax'}
            onToggle={() => toggleGroup('tax')}
            ariaLabel="Tax: capital gains and FIFO lots"
            headerClassName="px-1 py-3"
            bodyClassName="pb-4 pt-1"
            summary={
              <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <b className="text-base" style={{ color: 'var(--text-primary)' }}>Tax</b>
                <span className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                  FIFO gains · ₹1.25L exemption
                </span>
              </span>
            }
          >
            <div className="space-y-4 pt-2">
              <div className="divide-y" style={{ borderColor: 'var(--card-border)' }}>
                <Rowline
                  label="Capital gains (FIFO) — LTCG harvested"
                  value={!anyTxns ? 'Needs CAS' : `${inr(ytd.ltcg)} of ₹1.25L exemption`}
                />

              </div>

              <Section
                title="Tax harvest"
                sub="Use your ₹1.25L yearly LTCG exemption before 31 March."
              >
                <TaxHarvestSection holdings={holdings} />
              </Section>

              <Section
                title="Capital gains — FIFO lots"
                sub="Oldest units sold first (FIFO). Equity over 12 months is LTCG, under is STCG — ₹1.25L yearly LTCG exemption."
              >
                <Explain label="What do LTCG, STCG and FIFO mean?">
                  When you sell, your profit is a &ldquo;capital gain&rdquo;. Long-term (LTCG) means you held the
                  units over 12 months — taxed at 12.5% after a ₹1.25L yearly exemption. Short-term (STCG) means
                  under 12 months — taxed at 20% for equity funds. FIFO means the oldest units you bought are
                  counted as sold first.
                </Explain>
                {!anyTxns ? (
                  <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
                    No transactions yet — see the &ldquo;Needs your CAS&rdquo; note at the top. Unrealised gain on
                    the snapshot is {inr(holdings.reduce((s, h) => s + (h.currentValue - h.invested), 0))} in total,
                    but without purchase dates it cannot be split into LTCG / STCG.
                  </p>
                ) : (
                  <>
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                      <div className="rounded-xl p-3 min-w-0" style={{ background: 'var(--bg-surface)' }}><p className="text-xs" style={{ color: 'var(--text-secondary)' }}>Unrealised LTCG</p><p className="font-bold" style={{ color: 'var(--text-primary)' }}>{inr(totalLtcg)}</p></div>
                      <div className="rounded-xl p-3 min-w-0" style={{ background: 'var(--bg-surface)' }}><p className="text-xs" style={{ color: 'var(--text-secondary)' }}>Unrealised STCG</p><p className="font-bold" style={{ color: 'var(--text-primary)' }}>{inr(totalStcg)}</p></div>
                      <div className="rounded-xl p-3 min-w-0" style={{ background: 'var(--bg-surface)' }}><p className="text-xs" style={{ color: 'var(--text-secondary)' }}>LTCG exemption used</p><p className="font-bold" style={{ color: 'var(--text-primary)' }}>{inr(Math.min(totalLtcg, 125000))} / ₹1,25,000</p></div>
                      <div className="rounded-xl p-3 min-w-0" style={{ background: 'var(--bg-surface)' }}><p className="text-xs" style={{ color: 'var(--text-secondary)' }}>Taxable LTCG (above exemption)</p><p className="font-bold" style={{ color: 'var(--error)' }}>{inr(totalTaxableLtcg)}</p></div>
                    </div>

                    {/* LTCG vs STCG split + exemption progress + year-to-date realised */}
                    <div className="mt-4 rounded-xl border p-4 min-w-0" style={{ borderColor: 'var(--card-border)', background: 'var(--bg-surface)' }}>
                      <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>How your gain splits — and your exemption this year</p>
                      <div className="mt-3 space-y-2">
                        {[
                          { label: 'Long-term gain (held over 12 months)', value: totalLtcg, color: 'var(--success)' },
                          { label: 'Short-term gain (held under 12 months)', value: totalStcg, color: 'var(--warning)' },
                        ].map((row) => {
                          const max = Math.max(totalLtcg, totalStcg, 1)
                          return (
                            <div key={row.label}>
                              <p className="flex justify-between text-sm" style={{ color: 'var(--text-secondary)' }}>
                                <span>{row.label}</span>
                                <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>{inr(row.value)}</span>
                              </p>
                              <div className="mt-1 h-2.5 overflow-hidden rounded-full" style={{ background: 'var(--bg-base)' }}>
                                <div className="animate-bar h-full rounded-full" style={{ width: `${Math.max(2, (row.value / max) * 100)}%`, background: row.color }} />
                              </div>
                            </div>
                          )
                        })}
                      </div>
                      <p className="mt-3 flex justify-between text-sm" style={{ color: 'var(--text-secondary)' }}>
                        <span>₹1.25L LTCG exemption used this year (from redemptions so far)</span>
                        <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>{inr(exemptionUsed)} of ₹1,25,000</span>
                      </p>
                      <div className="mt-1 h-2.5 overflow-hidden rounded-full" style={{ background: 'var(--bg-base)' }}>
                        <div
                          className="animate-bar h-full rounded-full"
                          style={{ width: `${Math.min(100, (exemptionUsed / LTCG_EXEMPTION) * 100)}%`, background: 'var(--gradient-brand)' }}
                        />
                      </div>
                      <p className="mt-2 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                        Realised this financial year (from redemptions in your CAS): STCG {inr(ytd.stcg)} · LTCG {inr(ytd.ltcg)}.
                        {exemptionRemaining > 0
                          ? ` You still have ${inr(exemptionRemaining)} of the ₹1.25L exemption left — long-term gains up to that amount are tax-free.`
                          : ' Your ₹1.25L exemption is fully used this year — further long-term gains are taxed at 12.5%.'}
                      </p>
                    </div>
                    <div className="mt-4 space-y-2 md:hidden">
                      {gains.filter((x) => x.g.hasTransactions).map((x) => (
                        <div key={x.holding.id} className="rounded-xl border p-3" style={{ borderColor: 'var(--card-border)', background: 'var(--bg-surface)' }}>
                          <p className="font-semibold" style={{ color: 'var(--text-primary)' }}>{x.holding.name}</p>
                          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{x.g.lots.length} lots · {x.g.totalUnits.toLocaleString('en-IN', { maximumFractionDigits: 2 })} units</p>
                          <p className="mt-1 text-sm" style={{ color: 'var(--text-primary)' }}>
                            LTCG {x.g.ltcg < 0 ? `−${inr(Math.abs(x.g.ltcg))}` : inr(x.g.ltcg)} · STCG{' '}
                            <span style={{ color: x.g.stcg < 0 ? 'var(--red)' : 'var(--text-primary)' }}>
                              {x.g.stcg < 0 ? `−${inr(Math.abs(x.g.stcg))}` : inr(x.g.stcg)}
                            </span>
                          </p>
                        </div>
                      ))}
                    </div>
                    <div className="mt-4 hidden overflow-x-auto md:block">
                      <table className="w-full text-left text-sm">
                        <thead>
                          <tr className="border-b text-xs uppercase tracking-wide" style={{ borderColor: 'var(--card-border)', color: 'var(--text-secondary)' }}>
                            <th className="py-2 pr-3 font-semibold">Holding</th>
                            <th className="py-2 pr-3 font-semibold">Lots</th>
                            <th className="py-2 pr-3 font-semibold">LTCG</th>
                            <th className="py-2 font-semibold">STCG</th>
                          </tr>
                        </thead>
                        <tbody>
                          {gains.filter((x) => x.g.hasTransactions).map((x) => (
                            <tr key={x.holding.id} className="border-b last:border-0" style={{ borderColor: 'var(--card-border)' }}>
                              <td className="py-2 pr-3 font-medium" style={{ color: 'var(--text-primary)' }}>{x.holding.name}</td>
                              <td className="py-2 pr-3" style={{ color: 'var(--text-primary)' }}>{x.g.lots.length} lots · {x.g.totalUnits.toLocaleString('en-IN', { maximumFractionDigits: 2 })} units</td>
                              <td className="py-2 pr-3" style={{ color: x.g.ltcg < 0 ? 'var(--red)' : 'var(--text-primary)' }}>
                                {x.g.ltcg < 0 ? `−${inr(Math.abs(x.g.ltcg))}` : inr(x.g.ltcg)}
                              </td>
                              <td className="py-2" style={{ color: x.g.stcg < 0 ? 'var(--red)' : 'var(--text-primary)' }}>
                                {x.g.stcg < 0 ? `−${inr(Math.abs(x.g.stcg))}` : inr(x.g.stcg)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </Section>


            </div>
          </Collapsible>
        </div>
      </div>

      {/* Prototype: Bucket Detail bottom sheet */}
      {detailBucketId && (() => {
        const b = buckets.find((x) => x.id === detailBucketId)
        if (!b) return null
        const g = goals.find((x) => x.id === b.goalId)
        const total = bucketValue(b, holdings).current
        const members = (Array.isArray(b.members) ? b.members : []).filter((m) => m.percent > 0)
        return createPortal(
          <div
            className="fixed inset-0 z-[100] flex items-end justify-center sm:items-center"
            role="dialog"
            aria-modal="true"
            aria-label={b.name}
          >
            <div
              className="fixed inset-0"
              style={{ background: 'rgba(4, 8, 18, 0.55)' }}
              onClick={() => {
                haptics.tap()
                setDetailBucketId(null)
              }}
              aria-hidden
            />
            <div
              className="relative z-10 w-full max-w-md rounded-t-[32px] border-t px-5 pb-6 pt-3 sm:rounded-[32px] sm:border"
              style={{
                background: 'var(--surface)',
                borderColor: 'var(--border)',
                maxHeight: '85dvh',
                overflowY: 'auto',
              }}
            >
              <div
                className="mx-auto mb-4 h-[5px] w-11 rounded-full sm:hidden"
                style={{ background: 'var(--border)' }}
                aria-hidden
              />
              <h3 className="text-[19px] font-bold tracking-tight" style={{ color: 'var(--text)' }}>
                {b.name}
              </h3>
              <p className="gt-sub mt-1">Linked goal · {g ? g.name : 'Unlinked'}</p>
              <div
                style={{
                  fontSize: 30,
                  fontWeight: 800,
                  letterSpacing: '-0.02em',
                  marginTop: 14,
                  color: 'var(--text)',
                }}
              >
                {inr(total)}
              </div>
              <div className="gt-rows" style={{ marginTop: 8 }}>
                {members.map((m) => {
                  const h = holdings.find((x) => x.id === m.holdingId)
                  if (!h) return null
                  const amt = Math.round((h.currentValue * m.percent) / 100)
                  const sharePct = total > 0 ? (amt / total) * 100 : 0
                  return (
                    <div key={m.holdingId} className="gt-row">
                      <span className="ic gold" aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <polygon points="12 2 2 7 12 12 22 7 12 2" />
                          <polyline points="2 17 12 22 22 17" />
                          <polyline points="2 12 12 17 22 12" />
                        </svg>
                      </span>
                      <span className="main">
                        <b>
                          {h.name}
                          {h.folio ? ` · Folio ${h.folio}` : ''}
                        </b>
                        <span>
                          {sharePct.toFixed(1)}% of this bucket
                          {m.percent < 100 ? ` · ${m.percent}% of fund` : ''}
                        </span>
                      </span>
                      <span className="amt">
                        <b>{inr(amt)}</b>
                        <span className="gt-pill gold">{sharePct.toFixed(1)}%</span>
                      </span>
                    </div>
                  )
                })}
                <div className="gt-row">
                  <span className="main">
                    <b>Total</b>
                    <span>
                      {members.length} {members.length === 1 ? 'holding' : 'holdings'} · splits total 100%
                    </span>
                  </span>
                  <span className="amt">
                    <b>{inr(total)}</b>
                  </span>
                </div>
              </div>
              <div className="gt-btn-row">
                <button
                  type="button"
                  className="gt-btn"
                  onClick={() => {
                    haptics.tap()
                    setDetailBucketId(null)
                    setBucketPickId('')
                    setBucketDraft({
                      id: b.id,
                      name: b.name,
                      goalId: b.goalId ?? null,
                      targetAmount: b.targetAmount != null ? String(b.targetAmount) : '',
                      members: Object.fromEntries(members.map((m) => [m.holdingId, m.percent])),
                    })
                  }}
                >
                  Edit bucket
                </button>
                <button
                  type="button"
                  className="gt-btn ghost"
                  onClick={() => {
                    haptics.tap()
                    setDetailBucketId(null)
                  }}
                >
                  Close
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )
      })()}

      {/* Prototype: New / Edit Bucket bottom sheet */}
      {bucketDraft && (() => {
        const totals = bucketPercentTotals(buckets, bucketDraft.id ?? undefined)
        const selectedHoldings = holdings.filter((h) => (bucketDraft.members[h.id] ?? 0) > 0)
        const availableHoldings = holdings.filter(
          (h) =>
            h.currentValue > 0 &&
            (bucketDraft.members[h.id] ?? 0) <= 0 &&
            freePercentForHolding(buckets, h.id, bucketDraft.id ?? undefined) > 0,
        )
        const activePickId = availableHoldings.some((h) => h.id === bucketPickId)
          ? bucketPickId
          : availableHoldings[0]?.id ?? ''
        const errors: string[] = []
        for (const [hid, p] of Object.entries(bucketDraft.members)) {
          if (p <= 0) continue
          const usedElsewhere = totals[hid] ?? 0
          if (usedElsewhere + p > 100) {
            const h = holdings.find((x) => x.id === hid)
            errors.push(`${h?.name ?? 'A fund'} totals ${usedElsewhere + p}% across buckets — max 100%.`)
          }
        }
        const draftTotal = selectedHoldings.reduce(
          (s, h) => s + Math.round((h.currentValue * (bucketDraft.members[h.id] ?? 0)) / 100),
          0,
        )
        const canSave = bucketDraft.name.trim().length > 0 && selectedHoldings.length > 0 && errors.length === 0
        const saveDraft = () => {
          if (!canSave) return
          haptics.tap()
          const members = Object.entries(bucketDraft.members)
            .filter(([, p]) => p > 0)
            .map(([holdingId, percent]) => ({ holdingId, percent }))
          const b: Bucket = {
            id: bucketDraft.id ?? uid('bucket'),
            name: bucketDraft.name.trim(),
            goalId: bucketDraft.goalId,
            targetAmount: bucketDraft.targetAmount ? Number(bucketDraft.targetAmount) : undefined,
            members,
          }
          onUpdateBuckets(
            bucketDraft.id ? buckets.map((x) => (x.id === bucketDraft.id ? b : x)) : [...buckets, b],
          )
          setBucketDraft(null)
        }
        const hint =
          selectedHoldings.length === 0
            ? 'Add at least one holding.'
            : errors.length > 0
              ? errors[0]
              : !bucketDraft.name.trim()
                ? 'Give the bucket a name to finish.'
                : 'Ready to save.'

        return createPortal(
          <div
            className="fixed inset-x-0 z-[100] flex items-end justify-center sm:items-center"
            style={
              vvRect
                ? { top: `${vvRect.top}px`, height: `${vvRect.height}px` }
                : { top: 0, bottom: 0 }
            }
            role="dialog"
            aria-modal="true"
            aria-label={bucketDraft.id ? 'Edit bucket' : 'New bucket'}
          >
            <div
              className="fixed inset-0"
              style={{ background: 'rgba(4, 8, 18, 0.55)' }}
              onClick={() => {
                haptics.tap()
                setBucketDraft(null)
              }}
              aria-hidden
            />
            <div
              className="relative z-10 w-full max-w-md rounded-t-[32px] border-t px-5 pb-6 pt-3 sm:rounded-[32px] sm:border"
              style={{
                background: 'var(--surface)',
                borderColor: 'var(--border)',
                maxHeight: vvRect ? `${Math.max(260, vvRect.height - 20)}px` : '85dvh',
                overflowY: 'auto',
              }}
            >
              <div
                className="mx-auto mb-4 h-[5px] w-11 rounded-full sm:hidden"
                style={{ background: 'var(--border)' }}
                aria-hidden
              />
              <h3 className="text-[19px] font-bold tracking-tight" style={{ color: 'var(--text)' }}>
                {bucketDraft.id ? 'Edit bucket' : 'New bucket'}
              </h3>
              <p className="gt-sub mt-1">
                Name the bucket, link it to a goal, then add holdings and choose what % of each fund goes here.
              </p>

              <div className="gt-field">
                <label htmlFor="bucketName">Bucket name</label>
                <input
                  id="bucketName"
                  placeholder="e.g. Kanika"
                  value={bucketDraft.name}
                  onChange={(e) => setBucketDraft({ ...bucketDraft, name: e.target.value })}
                  autoComplete="off"
                />
              </div>

              <div className="gt-field">
                <label htmlFor="bucketGoal">Link to goal</label>
                <select
                  id="bucketGoal"
                  value={bucketDraft.goalId ?? ''}
                  onChange={(e) => setBucketDraft({ ...bucketDraft, goalId: e.target.value || null })}
                >
                  <option value="">Unlinked (no goal)</option>
                  {goals.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="gt-field">
                <label htmlFor="bucketHoldingSel">Holdings</label>
                {availableHoldings.length > 0 ? (
                  <div className="gt-bucket-pick">
                    <select
                      id="bucketHoldingSel"
                      aria-label="Holding to add"
                      value={activePickId}
                      onChange={(e) => setBucketPickId(e.target.value)}
                    >
                      {availableHoldings.map((h) => (
                        <option key={h.id} value={h.id}>
                          {h.name}
                          {h.folio ? ` ${h.folio}` : ''} · {inr(h.currentValue)}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="gt-btn small"
                      onClick={() => {
                        if (!activePickId) return
                        haptics.tap()
                        const free = freePercentForHolding(buckets, activePickId, bucketDraft.id ?? undefined)
                        setBucketDraft({
                          ...bucketDraft,
                          members: { ...bucketDraft.members, [activePickId]: free > 0 ? free : 100 },
                        })
                      }}
                    >
                      Add holding
                    </button>
                  </div>
                ) : (
                  <p className="gt-sub" style={{ margin: 0 }}>
                    Every holding is already allocated in this or other buckets.
                  </p>
                )}
              </div>

              {selectedHoldings.length > 0 ? (
                <div style={{ marginTop: 8 }}>
                  {selectedHoldings.map((h) => {
                    const pctVal = bucketDraft.members[h.id] ?? 0
                    const maxAllowed = freePercentForHolding(buckets, h.id, bucketDraft.id ?? undefined)
                    const inBucketAmt = Math.round((h.currentValue * pctVal) / 100)
                    return (
                      <div key={h.id} className="gt-bucket-hold">
                        <span className="main">
                          <b>
                            {h.name}
                            {h.folio ? ` ${h.folio}` : ''}
                          </b>
                          <span>
                            {inr(inBucketAmt)} in this bucket
                            {maxAllowed < 100 ? ` · max ${maxAllowed}% free` : ''}
                          </span>
                        </span>
                        <span className="gt-pct-wrap">
                          <input
                            className="gt-pct-input"
                            inputMode="decimal"
                            value={pctVal}
                            aria-label={`Percentage of ${h.name}`}
                            onChange={(e) => {
                              const raw = Number(e.target.value.replace(/[^0-9.]/g, ''))
                              const clamped = Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : 0
                              setBucketDraft({
                                ...bucketDraft,
                                members: { ...bucketDraft.members, [h.id]: clamped },
                              })
                            }}
                          />
                          %
                        </span>
                        <button
                          type="button"
                          className="gt-icon-btn"
                          aria-label={`Remove ${h.name}`}
                          onClick={() => {
                            haptics.tap()
                            const next = { ...bucketDraft.members }
                            delete next[h.id]
                            setBucketDraft({ ...bucketDraft, members: next })
                          }}
                        >
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M18 6 6 18M6 6l12 12" />
                          </svg>
                        </button>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <p className="gt-sub" style={{ marginTop: 14 }}>
                  No holdings yet — add one above, then set its percentage allocation.
                </p>
              )}

              <div className="gt-sec-head" style={{ marginTop: 20 }}>
                <h3>Bucket total</h3>
                <span className="gt-pill gold">
                  {inr(draftTotal)} · {selectedHoldings.length}{' '}
                  {selectedHoldings.length === 1 ? 'holding' : 'holdings'}
                </span>
              </div>
              <div className="gt-progress">
                <i
                  className={canSave ? 'green' : ''}
                  style={{ width: `${selectedHoldings.length > 0 ? 100 : 0}%` }}
                />
              </div>
              <p className="gt-sub" style={{ marginTop: 8 }}>
                {hint}
              </p>

              <button type="button" className="gt-btn" disabled={!canSave} onClick={saveDraft}>
                {bucketDraft.id ? 'Save changes' : 'Create bucket'}
              </button>
              <button
                type="button"
                className="gt-btn ghost"
                onClick={() => {
                  haptics.tap()
                  setBucketDraft(null)
                }}
              >
                Cancel
              </button>
              {bucketDraft.id && (
                <button
                  type="button"
                  className="gt-btn ghost"
                  style={{ color: 'var(--red)' }}
                  onClick={() => {
                    haptics.tap()
                    const id = bucketDraft.id!
                    setBucketDraft(null)
                    setDeleteBucketId(id)
                  }}
                >
                  Delete bucket
                </button>
              )}
            </div>
          </div>,
          document.body,
        )
      })()}

      {/* Prototype: Redeem preview + Tax-saver split bottom sheet */}
      {redeemSheetOpen && redeemHolding && (() => {
        const navPrice = priceOf(redeemHolding)
        const availUnits = redeemHolding.units != null && redeemHolding.units > 0
          ? redeemHolding.units
          : navPrice > 0
            ? redeemHolding.currentValue / navPrice
            : 0
        const maxVal = redeemHolding.currentValue
        const fmtU = (u: number) => u.toLocaleString('en-IN', { minimumFractionDigits: 3, maximumFractionDigits: 3 })
        const parsedNum = parseFloat(redeemInput) || 0
        const equivText = navPrice > 0
          ? redeemMode === 'units'
            ? `≈ ${inr(Math.min(parsedNum * navPrice, maxVal))} at NAV ₹${navPrice.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
            : `≈ ${fmtU(Math.min(parsedNum, maxVal) / navPrice)} units at NAV ₹${navPrice.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
          : ''

        return createPortal(
        <div
          className="fixed inset-0 z-[100] flex items-end justify-center sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-label="Redeem preview"
        >
          <div
            className="fixed inset-0"
            style={{ background: 'rgba(4, 8, 18, 0.55)' }}
            onClick={() => {
              haptics.tap()
              setRedeemSheetOpen(false)
            }}
            aria-hidden
          />
          <div
            className="relative z-10 w-full max-w-md rounded-t-[32px] border-t px-5 pb-6 pt-3 sm:rounded-[32px] sm:border"
            style={{
              background: 'var(--surface)',
              borderColor: 'var(--border)',
              maxHeight: '88dvh',
              overflowY: 'auto',
            }}
          >
            <div
              className="mx-auto mb-4 h-[5px] w-11 rounded-full sm:hidden"
              style={{ background: 'var(--border)' }}
              aria-hidden
            />
            <h3 className="text-[19px] font-bold tracking-tight" style={{ color: 'var(--text)' }}>
              Redeem preview
            </h3>
            <p className="gt-sub mt-1">
              Oldest units are sold first (FIFO). Pick a fund, then an amount or units, to see the tax before you redeem.
            </p>
            <div className="gt-field">
              <label htmlFor="redeemFundSel">Fund</label>
              <select
                id="redeemFundSel"
                value={redeemHolding.id}
                onChange={(e) => {
                  const next = holdings.find((h) => h.id === e.target.value)
                  setRedeemId(e.target.value)
                  setRedeemMode('amount')
                  setRedeemCapped(false)
                  if (next && (parseFloat(redeemInput) || 0) > next.currentValue) {
                    setRedeemInput(String(Math.round(next.currentValue)))
                    setRedeemCapped(true)
                  }
                }}
              >
                {holdings.filter((h) => (h.currentValue > 0 || h.id === redeemHolding.id) && (h.transactions ?? []).length > 0).map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name}{h.folio ? ` · ${h.folio}` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div className="gt-redeem-avail">
              <span className="main">
                <b>Available to redeem</b>
                <span>{redeemHolding.name}{redeemHolding.folio ? ` ${redeemHolding.folio}` : ''}</span>
              </span>
              <span className="amt">
                <b>{inr(maxVal)}</b>
                <span>
                  {availUnits > 0
                    ? `${fmtU(availUnits)} units${navPrice > 0 ? ` · NAV ₹${navPrice.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : ''}`
                    : 'Units not available'}
                </span>
              </span>
            </div>
            <div className="gt-seg" role="group" aria-label="Redeem by amount or units">
              <button
                type="button"
                className={redeemMode === 'amount' ? 'on' : ''}
                aria-pressed={redeemMode === 'amount'}
                onClick={() => {
                  haptics.tap()
                  if (redeemMode === 'units' && navPrice > 0) {
                    const amt = Math.min((parseFloat(redeemInput) || 0) * navPrice, maxVal)
                    setRedeemInput(String(Math.round(amt)))
                  }
                  setRedeemMode('amount')
                  setRedeemCapped(false)
                }}
              >
                Amount ₹
              </button>
              <button
                type="button"
                className={redeemMode === 'units' ? 'on' : ''}
                aria-pressed={redeemMode === 'units'}
                onClick={() => {
                  haptics.tap()
                  if (availUnits <= 0 || navPrice <= 0) return
                  if (redeemMode === 'amount') {
                    const u = Math.min((parseFloat(redeemInput) || 0) / navPrice, availUnits)
                    setRedeemInput(u.toFixed(3))
                  }
                  setRedeemMode('units')
                  setRedeemCapped(false)
                }}
              >
                Units
              </button>
            </div>
            <div className="gt-redeem-input-row">
              <div className="gt-amount-input">
                <span>{redeemMode === 'units' ? '' : '₹'}</span>
                <input
                  id="redeemAmt"
                  inputMode={redeemMode === 'units' ? 'decimal' : 'numeric'}
                  value={redeemInput}
                  onChange={(e) => {
                    const clean = e.target.value.replace(/[^0-9.]/g, '')
                    const n = parseFloat(clean) || 0
                    if (redeemMode === 'units' && availUnits > 0) {
                      if (n > availUnits) {
                        setRedeemInput(availUnits.toFixed(3))
                        setRedeemCapped(true)
                      } else {
                        setRedeemInput(clean)
                        setRedeemCapped(false)
                      }
                    } else if (n > maxVal) {
                      setRedeemInput(String(Math.round(maxVal)))
                      setRedeemCapped(true)
                    } else {
                      setRedeemInput(clean)
                      setRedeemCapped(false)
                    }
                  }}
                  aria-label={redeemMode === 'units' ? 'Redeem units' : 'Redeem amount'}
                />
              </div>
              <button
                type="button"
                className="gt-redeem-all"
                onClick={() => {
                  haptics.tap()
                  setRedeemCapped(false)
                  setRedeemInput(
                    redeemMode === 'units' && availUnits > 0
                      ? availUnits.toFixed(3)
                      : String(Math.round(maxVal)),
                  )
                }}
              >
                Redeem all
              </button>
            </div>
            {equivText && <p className="gt-redeem-equiv">{equivText}</p>}
            {redeemCapped && <p className="gt-redeem-cap">Capped at your available balance</p>}
            {preview ? (
              <div className="gt-rows" style={{ marginTop: 14 }}>
                <div className="gt-row">
                  <span className="main">
                    <b>You redeem</b>
                    <span>{redeemHolding.name}{redeemHolding.folio ? ` · ${redeemHolding.folio}` : ''}</span>
                  </span>
                  <span className="amt"><b>{inr(preview.value)}</b></span>
                </div>
                <div className="gt-row">
                  <span className="main">
                    <b>Gain booked (FIFO)</b>
                    <span>
                      {preview.type === 'debt'
                        ? `Debt — taxed at ${Math.round(slabRate * 100)}% slab`
                        : `Equity / Gold LTCG — ${inr(exemptionRemaining)} exemption left`}
                    </span>
                  </span>
                  <span className="amt"><b>{inr(preview.totalGain)}</b></span>
                </div>
                <div className="gt-row">
                  <span className="main"><b>Estimated tax</b></span>
                  <span className="amt"><b>{inr(preview.totalTax)}</b></span>
                </div>
                <div className="gt-row">
                  <span className="main">
                    <b>Net in bank</b>
                    <span>Settles in 1–3 working days</span>
                  </span>
                  <span className="amt"><b>{inr(preview.net)}</b></span>
                </div>
                {splitPlan && (
                  <>
                    <button
                      type="button"
                      className="gt-row"
                      aria-expanded={showSplit}
                      onClick={() => {
                        haptics.tap()
                        setShowSplit((v) => !v)
                      }}
                    >
                      <span className="main">
                        <b>Tax-saver split</b>
                        <span>Split across {splitPlan.currentFyLabel} vs {splitPlan.nextFyLabel}</span>
                      </span>
                      <span className="amt">
                        <b>Saves {inr(splitPlan.totalSaved)}</b>
                        <span>Tap to {showSplit ? 'hide' : 'see split'}</span>
                      </span>
                      <span className="chev" aria-hidden>
                        <svg
                          width="18"
                          height="18"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.9"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          style={{ transform: showSplit ? 'rotate(90deg)' : 'none', transition: 'transform .2s' }}
                        >
                          <path d="m9 5 7 7-7 7" />
                        </svg>
                      </span>
                    </button>
                    {showSplit && (
                      <>
                        <div className="gt-row">
                          <span className="main">
                            <b>This FY · {splitPlan.currentFyLabel}</b>
                            <span>Redeem before 31 March</span>
                          </span>
                          <span className="amt">
                            <b>{inr(splitPlan.thisFyAmount)}</b>
                            <span>{splitPlan.thisFyUnits.toLocaleString('en-IN', { maximumFractionDigits: 2 })} units</span>
                          </span>
                        </div>
                        <div className="gt-row">
                          <span className="main">
                            <b>Next FY · {splitPlan.nextFyLabel}</b>
                            <span>Redeem from 1 April</span>
                          </span>
                          <span className="amt">
                            <b>{inr(splitPlan.nextFyAmount)}</b>
                            <span>{splitPlan.nextFyUnits.toLocaleString('en-IN', { maximumFractionDigits: 2 })} units</span>
                          </span>
                        </div>
                        <div className="gt-row">
                          <span className="main">
                            <b>Amount saved by splitting</b>
                            <span>{splitPlan.reason}</span>
                          </span>
                          <span className="amt"><b>{inr(splitPlan.totalSaved)}</b></span>
                        </div>
                      </>
                    )}
                  </>
                )}
              </div>
            ) : (
              <p className="gt-sub mt-4">Enter a redemption amount above ₹0 to preview FIFO gains and tax.</p>
            )}
            <button
              type="button"
              className="gt-btn"
              onClick={() => {
                haptics.tap()
                setRedeemSheetOpen(false)
              }}
            >
              Looks good
            </button>
            <button
              type="button"
              className="gt-btn ghost"
              onClick={() => {
                haptics.tap()
                setRedeemSheetOpen(false)
              }}
            >
              Close
            </button>
          </div>
        </div>,
        document.body,
        )
      })()}
    </div>
  )
}
