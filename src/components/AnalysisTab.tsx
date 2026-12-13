import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Allocations, Bucket, Goal, Holding } from '../lib/types'
import { classifyHolding, fifoGains, knownCurrentValue, rebalanceRecommendation, riskFromNavHistory, rollingReturnRows, vsNiftyHeadline, windowReturnPct, type RebalanceAction } from '../lib/analysis'
import { riskVerdict } from '../lib/riskVerdict'
import { brokerDisplayName } from '../lib/broker'
import { haptics } from '../lib/haptics'
import { menuShouldFlipUp } from '../lib/uiGuards'
import { fetchNavHistoryCached, type NavPoint } from '../lib/nav'
import { computeGoalStats, isSafeGoal } from '../lib/goals'
import { inr, inrShort, pct, uid } from '../lib/format'
import { buildLots, exemptionUsedFromRealised, holdingLotSummary, LTCG_EXEMPTION, priceOf, realisedGainsYTD, redeemPreview, redeemTaxSplitPlan, taxTypeOf } from '../lib/tax'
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
import SlabSelector, { TaxBasisNote } from './SlabSelector'
import { computeDayChange, dayChangeScopeLabel, signedInr } from '../lib/dayChange'
import { countedHoldings } from '../lib/holdingsSet'
import { capRedeemAmount, capRedeemUnits, defaultRedeemAmount, redeemOptionLabel } from '../lib/redeemUi'
import ConfirmSheet from './ConfirmSheet'
import { deleteBucketCascade } from '../lib/dataSafety'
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
import { goalEmoji } from '../lib/goalIcons'
import { resolveBucketFocus, type BucketFocus } from '../lib/bucketFocus'
import { goalSelectLabel, holdingPickerLabel, holdingPickerSub } from '../lib/pickerLabels'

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
    case 'due-soon':
      return { label: 'Due soon — keep in safe', tone: 'mint' }
    case 'equity-to-safe':
      return {
        label: `Move ${inr(r.moveAmount)} from equity to safe (liquid / debt)`,
        tone: 'amber',
      }
    case 'safe-to-equity':
      return {
        label: `Move ${inr(r.moveAmount)} from safe to equity`,
        tone: 'amber',
      }
  }
}

function driftText(r: { action: RebalanceAction; drift: number }): string {
  if (r.action === 'no-holdings') return 'No holdings'
  if (r.action === 'on-track') return 'On target'
  if (r.action === 'due-soon') return 'Due soon — keep in safe'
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
  isActive = true,
  holdings,
  goals,
  allocations,
  buckets,
  onUpdateBuckets,
  redeemHoldingId,
  bucketFocus,
  onBucketFocusConsumed,
  focusTaxNonce,
  onTaxFocusConsumed,
  focusRedeemNonce,
  onRedeemFocusConsumed,
  slabRate,
  onUpdateSlabRate,
  returnLabel,
  onReturnToSource,
  onImportCas,
}: {
  isActive?: boolean
  holdings: Holding[]
  goals: Goal[]
  allocations: Allocations
  buckets: Bucket[]
  onUpdateBuckets: (b: Bucket[]) => void
  redeemHoldingId?: string | null
  /** Scoped bucket-editor deep link (fault 35); consumed after use. */
  bucketFocus?: { focus: BucketFocus; nonce: number } | null
  onBucketFocusConsumed?: () => void
  focusTaxNonce?: number
  onTaxFocusConsumed?: () => void
  focusRedeemNonce?: number
  onRedeemFocusConsumed?: () => void
  /** Shared tax-slab assumption from planner settings (fault 42). */
  slabRate: number
  onUpdateSlabRate: (r: number) => void
  /** "Back to <goal/holding>" for the scoped-editor banner. */
  returnLabel?: string
  onReturnToSource?: () => void
  /** Jump to the Upload CAS tab (the "Needs your CAS" banner's button). */
  onImportCas?: () => void
}) {
  // Keep-alive tabs (fault 47): portaled sheets hide while their tab is
  // inactive instead of floating over the tab the user moved to; the
  // draft/sheet state itself survives for the return.
  const portalIfActive = (...args: Parameters<typeof createPortal>) =>
    isActive ? createPortal(...args) : null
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
  const [showUnassignedDetail, setShowUnassignedDetail] = useState(false)
  const [bucketPickId, setBucketPickId] = useState<string>('')
  const [bucketSearch, setBucketSearch] = useState('')
  const [bucketFilter, setBucketFilter] = useState<'all' | 'selected'>('all')
  const [bucketListSearch, setBucketListSearch] = useState('')
  const [bucketListFilter, setBucketListFilter] = useState<'all' | 'linked' | 'unlinked'>('all')
  const [bucketListSort, setBucketListSort] = useState<'value' | 'name'>('value')
  const [protoBucketFilter, setProtoBucketFilter] = useState<'all' | 'custom' | 'auto' | 'unassigned'>('all')
  const [protoBucketSort, setProtoBucketSort] = useState<'value' | 'valueAsc' | 'name' | 'goal'>('value')
  const [hoveredDrawdownId, setHoveredDrawdownId] = useState<string | null>(null)
  const [deleteBucketId, setDeleteBucketId] = useState<string | null>(null)
  // Hide-and-see groups: one open at a time; Actions open by default (or Tax & buckets when jumped from Goals/Funds).
  const [openGroup, setOpenGroup] = useState<'buckets' | 'actions' | 'performance' | 'tax' | null>(
    bucketFocus ? 'buckets' : 'actions',
  )
  const [expandedBuckets, setExpandedBuckets] = useState<Record<string, boolean>>({})
  const [highlightedBucketId, setHighlightedBucketId] = useState<string | null>(null)
  // Active scoped-editor context (fault 35): banner + filtered bucket
  // list until the user taps "Show all buckets" or leaves the tab.
  const [bucketScope, setBucketScope] = useState<{
    focus: BucketFocus
    label: string
    scopedIds: string[]
  } | null>(null)
  const bucketsSectionRef = useRef<HTMLDivElement>(null)
  const rebalanceSectionRef = useRef<HTMLElement>(null)
  const riskSectionRef = useRef<HTMLElement>(null)
  const taxSectionRef = useRef<HTMLDivElement>(null)
  const redeemBtnRef = useRef<HTMLButtonElement>(null)
  // Deep-link nonces are consumed after use (fault 39): the parent
  // clears them, and a per-nonce ref stops a re-render re-firing the
  // effect within this mount — so sheets never reopen on later visits.
  const consumedBucketNonceRef = useRef(0)
  useEffect(() => {
    if (!bucketFocus || consumedBucketNonceRef.current === bucketFocus.nonce) return
    consumedBucketNonceRef.current = bucketFocus.nonce
    const resolved = resolveBucketFocus(bucketFocus.focus, buckets, goals, holdings)
    setOpenGroup('buckets')
    const hasScope = Boolean(
      bucketFocus.focus.goalId || bucketFocus.focus.holdingId || bucketFocus.focus.bucketId,
    )
    setBucketScope(
      hasScope
        ? {
            focus: bucketFocus.focus,
            label: resolved.scopeLabel,
            scopedIds: resolved.scopedBuckets.map((b) => b.id),
          }
        : null,
    )
    if (resolved.scopedBuckets[0]) {
      setExpandedBuckets({ [resolved.scopedBuckets[0].id]: true })
      setHighlightedBucketId(resolved.scopedBuckets[0].id)
    }
    if (resolved.draft) {
      // Open the promised editor, scoped to the source goal/holding.
      setBucketPickId('')
      setBucketDraft(resolved.draft)
    }
    const scrollTimer = window.setTimeout(() => {
      const target = bucketsSectionRef.current ?? document.getElementById('bucketsSection')
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 180)
    const clearTimer = window.setTimeout(() => setHighlightedBucketId(null), 3000)
    void scrollTimer
    void clearTimer
    onBucketFocusConsumed?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bucketFocus])
  const consumedTaxNonceRef = useRef(0)
  useEffect(() => {
    if (!focusTaxNonce || consumedTaxNonceRef.current === focusTaxNonce) return
    consumedTaxNonceRef.current = focusTaxNonce
    setOpenGroup('tax')
    const scrollTimer = window.setTimeout(() => {
      const target = taxSectionRef.current ?? document.getElementById('taxSection')
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 180)
    void scrollTimer
    onTaxFocusConsumed?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusTaxNonce])
  const consumedRedeemNonceRef = useRef(0)
  useEffect(() => {
    if (!focusRedeemNonce || consumedRedeemNonceRef.current === focusRedeemNonce) return
    consumedRedeemNonceRef.current = focusRedeemNonce
    setOpenGroup('tax')
    setRedeemMode('amount')
    setRedeemCapped(false)
    const scrollTimer = window.setTimeout(() => {
      const target = redeemBtnRef.current ?? document.getElementById('redeemPreviewBtn')
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      setRedeemSheetOpen(true)
    }, 180)
    void scrollTimer
    onRedeemFocusConsumed?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
  const [redeemCapMessage, setRedeemCapMessage] = useState<string | null>(null)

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

  const [openBucketMenuId, setOpenBucketMenuId] = useState<string | null>(null)
  const [bucketMenuUp, setBucketMenuUp] = useState(false)
  useEffect(() => {
    if (!openBucketMenuId) return
    const onDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement)?.closest('.gt-kebab-wrap')) setOpenBucketMenuId(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenBucketMenuId(null)
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [openBucketMenuId])

  // --- Redeem preview state ---
  const [redeemId, setRedeemId] = useState<string | null>(null)
  const [redeemMode, setRedeemMode] = useState<'amount' | 'units'>('amount')
  const [redeemInput, setRedeemInput] = useState('50000')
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
  const exemptionUsed = exemptionUsedFromRealised(ytd) // equity LTCG only, net of ST losses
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
  // The summary rowline always shows the default preview: sell up to ₹50,000
  // — never more than the holding is worth (fault 34) — at the selected slab.
  const defaultRedeemPreview = useMemo(() => {
    if (!redeemHolding) return null
    const price = priceOf(redeemHolding)
    if (price <= 0) return null
    return redeemPreview(redeemHolding, defaultRedeemAmount(redeemHolding.currentValue) / price, {
      slabRate,
      exemptionRemaining,
    })
  }, [redeemHolding, slabRate, exemptionRemaining])
  void defaultRedeemPreview

  // Fault 34: whenever the sheet opens or the fund changes (including the
  // deep-link path), the field must never read more than the holding is
  // worth — cap it visibly, with the message, instead of silently capping
  // only the units. The ₹50,000 default against a ₹10,111 holding now opens
  // reading 10111 with the capped message showing.
  useEffect(() => {
    if (!redeemSheetOpen || !redeemHolding) return
    const n = parseFloat(redeemInput) || 0
    if (redeemMode === 'units') {
      const price = priceOf(redeemHolding)
      const avail =
        redeemHolding.units != null && redeemHolding.units > 0
          ? redeemHolding.units
          : price > 0
            ? redeemHolding.currentValue / price
            : 0
      const capped = capRedeemUnits(n, avail)
      if (capped.capped) {
        setRedeemInput(capped.amount.toFixed(3))
        setRedeemCapped(true)
        setRedeemCapMessage(capped.message)
      }
    } else {
      const capped = capRedeemAmount(n, redeemHolding.currentValue)
      if (capped.capped) {
        setRedeemInput(String(capped.amount))
        setRedeemCapped(true)
        setRedeemCapMessage(capped.message)
      }
    }
    // Only on open / fund change — typing is capped in the input handler.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [redeemSheetOpen, redeemHolding?.id])

  // Fault 34: the redeem dialog must not survive navigation. It portals to
  // <body>, so close it when the bottom nav is tapped and on unmount.
  useEffect(() => {
    if (!redeemSheetOpen) return
    const onNavTap = (e: Event) => {
      if ((e.target as HTMLElement)?.closest('.gt-app-nav')) setRedeemSheetOpen(false)
    }
    document.addEventListener('click', onNavTap, true)
    return () => document.removeEventListener('click', onNavTap, true)
  }, [redeemSheetOpen])
  useEffect(() => () => setRedeemSheetOpen(false), [])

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
  const rolling = useMemo(() => rollingReturns(twrPoints), [twrPoints])
  const drawdown = useMemo(() => drawdownSeries(twrPoints), [twrPoints])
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
      const v = (knownCurrentValue(h) * p) / 100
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
      safe: isSafeGoal(s.goal),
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
  // NAV-pending placeholder never enters totals (fault 17); holdings here is
  // already the one counted set from App (fault 18).
  const totalCurrent = holdings.reduce((s, h) => s + knownCurrentValue(h), 0)
  const pendingInvestedTotal = holdings
    .filter((h) => h.valuePending)
    .reduce((s, h) => s + h.invested, 0)
  const unassignedPct = totalCurrent > 0 ? (unassigned.current / totalCurrent) * 100 : 0

  // --- Capital gains (FIFO, mutual funds only) ---
  const mfOnlyForTax = holdings.filter((h) => !h.hidden && (h.assetType ?? 'mf') === 'mf')
  const gains = mfOnlyForTax.map((h) => ({ holding: h, g: fifoGains(h) }))
  const anyTxns = gains.some((x) => x.g.hasTransactions)
  const totalLtcg = gains.reduce((s, x) => s + x.g.ltcg, 0)
  const totalStcg = gains.reduce((s, x) => s + x.g.stcg, 0)
  const totalTaxableLtcg = Math.max(0, totalLtcg - 125000)

  // --- Risk + vs Nifty, from NAV history ---
  // Portfolio volatility is a value-weighted average of holding volatilities —
  // simplified, labelled as such in the UI; computed per holding in the table below.
  // Cleaned-series window return (fault 29) — see windowReturnPct.
  const windowReturn = (hist: NavPoint[] | undefined, tradingDays: number): number | null =>
    windowReturnPct(hist, tradingDays)
  const portfolioWindowReturn = (tradingDays: number): number | null => {
    const total = totalCurrent
    if (total <= 0) return null
    let sum = 0
    let covered = 0
    for (const h of holdings) {
      if (h.schemeCode == null || h.valuePending) continue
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
      if (h.schemeCode == null || h.valuePending) continue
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
  // Fault 32: rolling rows come from the user's own TWR index, gated on
  // recorded history (earliest transaction) — 3Y/5Y are unavailable, with
  // the actual span labelled, until that much history exists. They are
  // no longer fund-NAV returns from before the user invested.
  const earliestTxnDate = holdings
    .flatMap((h) => (h.transactions ?? []).map((t) => t.date))
    .filter(Boolean)
    .sort()[0]
  const rollingRows = rollingReturnRows(twrPoints, { historyStart: earliestTxnDate ?? null })
  const rolling1y = rollingRows[0].returnPct
  const vs1yNifty = windowReturn(nifty ?? undefined, 252)
  const vs1mPortfolio = portfolioWindowReturn(21)
  const vs1mNifty = windowReturn(nifty ?? undefined, 21)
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

  const deleteBucketSheet = deleteBucketId ? (
    <ConfirmSheet
      open
      title="Delete this bucket?"
      body={`${buckets.find((b) => b.id === deleteBucketId)?.name ?? 'This bucket'} will be removed. Your holdings and goals stay untouched; money linked through this bucket becomes unassigned.`}
      confirmLabel="Delete bucket"
      danger
      onConfirm={() => {
        onUpdateBuckets(deleteBucketCascade({ buckets, holdings, goals, bucketId: deleteBucketId }).buckets)
        setDeleteBucketId(null)
      }}
      onCancel={() => setDeleteBucketId(null)}
    />
  ) : null

  return (
    <div className="w-full space-y-4">
      {deleteBucketSheet}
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

      {/* Prototype: 4-section jump bar */}
      <div className="gt-analysis-nav" aria-label="Analysis sections">
        <button type="button" onClick={() => { haptics.tap(); bucketsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }}>Buckets</button>
        <button type="button" onClick={() => { haptics.tap(); riskSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }}>Risk</button>
        <button type="button" onClick={() => { haptics.tap(); rebalanceSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }}>Rebalance</button>
        <button type="button" onClick={() => { haptics.tap(); taxSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }}>Tax lots</button>
      </div>

      {/* 1 · Buckets: is every rupee assigned to a goal? */}
      <section className="gt-analysis-section scroll-mt-24" id="bucketsSection" ref={bucketsSectionRef} aria-label="Buckets">
        <div className="gt-sec-head" style={{ marginTop: 18 }}>
          <h3 style={{ fontSize: 19 }}>Buckets</h3>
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
          Is every rupee assigned to a goal? Each bucket holds % slices of holdings and links to one goal.
          Slices per fund must total 100% or less — the rest stays Unassigned.
        </p>
        {bucketScope && (
          <div
            className="mt-3 rounded-2xl border px-4 py-3 text-sm"
            style={{ borderColor: 'var(--accent-border)', background: 'var(--highlight)', color: 'var(--text)' }}
            role="status"
          >
            <p style={{ margin: 0 }}>
              <b>{bucketScope.label}</b>
              <span className="block" style={{ color: 'var(--text-secondary)' }}>
                {bucketScope.scopedIds.length === 0
                  ? 'No bucket yet — the editor is open with a new one started for you.'
                  : bucketScope.scopedIds.length === 1
                    ? 'Showing the 1 bucket in scope. Its editor opens from the bucket row.'
                    : `Showing only the ${bucketScope.scopedIds.length} buckets in scope — tap a bucket, then Edit, to change its splits.`}
              </span>
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {onReturnToSource && returnLabel && (
                <button
                  type="button"
                  className="rounded-full px-4 py-2 text-xs font-bold"
                  style={{ minHeight: 44, maxWidth: '100%', whiteSpace: 'normal', textAlign: 'left', background: 'var(--gradient-brand)', color: 'var(--on-primary)' }}
                  onClick={onReturnToSource}
                >
                  {returnLabel}
                </button>
              )}
              <button
                type="button"
                className="rounded-full border px-4 py-2 text-xs font-bold"
                style={{ minHeight: 44, borderColor: 'var(--accent-border)' }}
                onClick={() => setBucketScope(null)}
              >
                Show all buckets
              </button>
            </div>
          </div>
        )}
        <div className="gt-bucket-controls">
          <div className="gt-search" style={{ marginTop: 0 }}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14Zm10 3-4.3-4.3" />
            </svg>
            <input
              type="search"
              value={bucketListSearch}
              onChange={(e) => setBucketListSearch(e.target.value)}
              placeholder="Search bucket, goal or fund…"
              aria-label="Search buckets"
            />
          </div>
          <select
            className="gt-day-sort"
            value={protoBucketSort}
            onChange={(e) => setProtoBucketSort(e.target.value as typeof protoBucketSort)}
            aria-label="Sort buckets"
          >
            <option value="value">Value ↓</option>
            <option value="valueAsc">Value ↑</option>
            <option value="name">Name A–Z</option>
            <option value="goal">Goal A–Z</option>
          </select>
        </div>
        <div className="gt-chips" style={{ marginTop: 12 }}>
          {([
            ['all', 'All'],
            ['custom', 'Custom'],
            ['auto', 'Auto views'],
            ['unassigned', 'Unassigned'],
          ] as const).map(([k, label]) => (
            <button
              key={k}
              type="button"
              className={protoBucketFilter === k ? 'on' : ''}
              onClick={() => {
                haptics.tap()
                setProtoBucketFilter(k)
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {(() => {
          const q = bucketListSearch.trim().toLowerCase()
          const matches = (txt: string) => !q || txt.toLowerCase().includes(q)
          const showCustom = protoBucketFilter === 'all' || protoBucketFilter === 'custom'
          // Scoped editor (fault 35): only the source goal/holding's
          // buckets are listed; auto views / unassigned are hidden.
          const showAuto = !bucketScope && (protoBucketFilter === 'all' || protoBucketFilter === 'auto')
          const showUnassigned = !bucketScope && (protoBucketFilter === 'all' || protoBucketFilter === 'unassigned')

          const customList = [...buckets]
            .map((b) => {
              const total = bucketValue(b, holdings).current
              const g = goals.find((x) => x.id === b.goalId)
              const members = (Array.isArray(b.members) ? b.members : []).filter((m) => m.percent > 0)
              const holdsSummary = members
                .map((m) => {
                  const h = holdings.find((x) => x.id === m.holdingId)
                  if (!h) return null
                  const amt = Math.round((knownCurrentValue(h) * m.percent) / 100)
                  const shortH = h.name
                    .split(' — ')[0]
                    .split('-')[0]
                    .trim()
                    .replace(/^quant\b/i, 'Quant')
                    .replace(/Nifty50Index/g, 'Nifty 50 Index')
                  return `${shortH} ${inr(amt)}`
                })
                .filter(Boolean)
                .join(' · ')
              return { b, total, goalName: g?.name ?? 'Unlinked', members, holdsSummary }
            })
            .filter(
              (item) =>
                (!bucketScope || bucketScope.scopedIds.includes(item.b.id)) &&
                matches(`${item.b.name} ${item.goalName} ${item.holdsSummary}`),
            )
            .sort((a, b) => {
              if (protoBucketSort === 'valueAsc') return a.total - b.total
              if (protoBucketSort === 'name') return a.b.name.localeCompare(b.b.name)
              if (protoBucketSort === 'goal') return a.goalName.localeCompare(b.goalName) || b.total - a.total
              return b.total - a.total
            })

          const autoList = autoBuckets
            .map((ab) => {
              const val = bucketValue(ab, holdings).current
              const pctVal = totalCurrent > 0 ? (val / totalCurrent) * 100 : 0
              const tone = ab.id === 'auto-equity' ? 'gold' : ab.id === 'auto-debt' ? 'blue' : 'amber'
              const sub =
                ab.id === 'auto-equity'
                  ? 'Equity funds across all goals'
                  : ab.id === 'auto-debt'
                    ? 'Liquid / debt funds across all goals'
                    : 'Gold funds across all goals'
              return { ab, val, pctVal, tone, sub }
            })
            .filter((item) => matches(`${item.ab.name} ${item.sub}`))
            .sort((a, b) => {
              if (protoBucketSort === 'valueAsc') return a.val - b.val
              if (protoBucketSort === 'name') return a.ab.name.localeCompare(b.ab.name)
              return b.val - a.val
            })

          const unassignedMatches = matches('Unassigned not linked to a goal')
          const nothingShown =
            (!showCustom || customList.length === 0) &&
            (!showAuto || autoList.length === 0) &&
            (!showUnassigned || !unassignedMatches)

          return (
            <div>
              {showCustom && (
                <>
                  <div className="gt-sub-head">Custom buckets</div>
                  {customList.length === 0 ? (
                    <p className="gt-sub" style={{ margin: '10px 0 0' }}>
                      {buckets.length === 0 ? 'No buckets yet — tap + New bucket above.' : 'No custom buckets match your search.'}
                    </p>
                  ) : (
                    customList.map(({ b, total, goalName, members, holdsSummary }) => (
                      <div
                        key={b.id}
                        id={`bucket-card-${b.id}`}
                        className="gt-bucket-item"
                        style={
                          highlightedBucketId === b.id
                            ? { outline: '2px solid var(--primary)', outlineOffset: 4, borderRadius: 18 }
                            : undefined
                        }
                      >
                        <div className="gt-goal-row-wrap">
                          <button
                            type="button"
                            className="gt-bucket-main"
                            onClick={() => {
                              haptics.tap()
                              setOpenBucketMenuId(null)
                              setDetailBucketId(b.id)
                            }}
                            aria-label={`Open ${b.name} bucket`}
                          >
                            <span className="ic gt-ic-gold" aria-hidden="true">
                              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                                <path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5" />
                              </svg>
                            </span>
                            <span className="main">
                              <b>{b.name}</b>
                              <span>→ {goalName} · {members.length} fund{members.length === 1 ? '' : 's'} · tap to see names</span>
                            </span>
                            <span className="amt">
                              <span className="gt-amt-label">Current value</span>
                              <b>{inr(total)}</b>
                            </span>
                          </button>
                          <div className="gt-kebab-wrap">
                            <button
                              type="button"
                              className="gt-kebab-btn"
                              aria-label={`More actions for ${b.name}`}
                              aria-haspopup="menu"
                              aria-expanded={openBucketMenuId === b.id}
                              onClick={(e) => {
                                haptics.tap()
                                const rect = e.currentTarget.getBoundingClientRect()
                                const scroller = document.getElementById('gt-app-body')
                                const bottomLimit = scroller ? scroller.getBoundingClientRect().bottom - 8 : window.innerHeight - 80
                                setBucketMenuUp(menuShouldFlipUp(rect.bottom, bottomLimit, 110))
                                setOpenBucketMenuId((cur) => (cur === b.id ? null : b.id))
                              }}
                            >
                              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <circle cx="12" cy="5" r="1.9" />
                                <circle cx="12" cy="12" r="1.9" />
                                <circle cx="12" cy="19" r="1.9" />
                              </svg>
                            </button>
                            {openBucketMenuId === b.id && (
                              <div className={`gt-goal-menu${bucketMenuUp ? ' up' : ''}`} role="menu" aria-label={`${b.name} actions`}>
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    haptics.tap()
                                    setOpenBucketMenuId(null)
                                    const memberMap: Record<string, number> = {}
                                    for (const m of b.members) memberMap[m.holdingId] = m.percent
                                    setBucketPickId('')
                                    setBucketDraft({
                                      id: b.id,
                                      name: b.name,
                                      goalId: b.goalId ?? null,
                                      targetAmount: b.targetAmount ? String(b.targetAmount) : '',
                                      members: memberMap,
                                    })
                                  }}
                                  aria-label={`Edit ${b.name}`}
                                >
                                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <path d="M21.2 6.8a1 1 0 0 0-4-4L3.8 16.2a2 2 0 0 0-.5.8L2 21.4a.5.5 0 0 0 .6.6l4.4-1.3a2 2 0 0 0 .8-.5L21.2 6.8Zm-6.2-1.8 4 4" />
                                  </svg>
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="danger"
                                  onClick={() => {
                                    haptics.tap()
                                    setOpenBucketMenuId(null)
                                    setDeleteBucketId(b.id)
                                  }}
                                  aria-label={`Delete ${b.name}`}
                                >
                                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m3 0-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6m5 5v6m4-6v6" />
                                  </svg>
                                  Delete
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </>
              )}

              {showAuto && (
                <>
                  <div className="gt-sub-head">Auto views — Equity / Debt / Gold</div>
                  <p className="gt-sub" style={{ margin: '6px 0 0' }}>
                    Equity, Debt and Gold are three views of your mutual funds only (excluding Bank FD, RD, PPF, EPF &amp; physical gold) — not extra money.
                  </p>
                  <div className="gt-rows">
                    {autoList.length === 0 ? (
                      <p className="gt-sub" style={{ margin: '10px 0 0' }}>No auto views match your search.</p>
                    ) : (
                      autoList.map(({ ab, val, pctVal, tone, sub }) => (
                        <div key={ab.id} className="gt-row">
                          <span className={`ic gt-ic-${tone}`} aria-hidden="true">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                              <path d={
                                ab.id === 'auto-equity'
                                  ? 'm3 17 6-6 4 4 8-8m0 0h-5m5 0v5'
                                  : ab.id === 'auto-debt'
                                    ? 'M12 3 5 5.5V11c0 4.5 3 8.4 7 10 4-1.6 7-5.5 7-10V5.5L12 3Z'
                                    : 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18Zm0-13v8m2-6.5c-.6-.8-3.4-.8-3.4.7 0 2.1 4 1.2 4 3.1 0 1.6-3 1.6-3.8.6'
                              } />
                            </svg>
                          </span>
                          <span className="main">
                            <b>{ab.name}</b>
                            <span>{sub}</span>
                          </span>
                          <span className="amt">
                            <b>{inr(val)}</b>
                            <span>{pctVal.toFixed(1).replace(/\.0$/, '')}% of mutual funds · read-only</span>
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </>
              )}

              {showUnassigned && unassignedMatches && (
                <>
                  <div className="gt-sub-head">Unassigned</div>
                  <div className="gt-rows">
                    <button type="button" className="gt-row" style={{ width: '100%', textAlign: 'left' }} onClick={() => setShowUnassignedDetail(true)}>
                      <span className="ic gt-ic-grey" aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M3 7a2 2 0 0 1 2-2h13a1 1 0 0 1 1 1v2H6a3 3 0 0 0-3 3v6a2 2 0 0 0 2 2h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1H6a1 1 0 0 1-1-1V7Zm13 8h.01" />
                        </svg>
                      </span>
                      <span className="main">
                        <b>Unassigned</b>
                        <span>
                          {unassignedCount === 0
                            ? 'Every holding is 100% assigned to buckets'
                            : (() => {
                                const unHoldings = holdings.filter((h) => (bucketTotals[h.id] ?? 0) < 100)
                                const mfU = unHoldings.filter((h) => !h.assetType || h.assetType === 'mf').length
                                const otherU = unHoldings.length - mfU
                                const parts = [
                                  mfU > 0 ? `${mfU} mutual fund${mfU === 1 ? '' : 's'}` : '',
                                  otherU > 0 ? `${otherU} other asset${otherU === 1 ? '' : 's'}` : '',
                                ].filter(Boolean)
                                return `${parts.join(' + ')} · ${unassignedPct.toFixed(1).replace(/\.0$/, '')}% of ${inr(totalCurrent)} total`
                              })()}
                        </span>
                      </span>
                      <span className="amt">
                        <span className="gt-amt-label">Current value</span>
                        <b>{inr(unassigned.current)}</b>
                        <span>{unassignedCount} {unassignedCount === 1 ? 'holding' : 'holdings'} · tap to see which</span>
                      </span>
                    </button>
                  </div>
                </>
              )}

              {nothingShown && (
                <div className="gt-empty">
                  <b>Nothing matches</b>
                  Try a different search or filter.
                  <div>
                    <button
                      type="button"
                      className="gt-btn small ghost"
                      style={{ marginTop: 14 }}
                      onClick={() => {
                        setBucketListSearch('')
                        setProtoBucketFilter('all')
                      }}
                    >
                      Clear search &amp; filter
                    </button>
                  </div>
                </div>
              )}
            </div>
          )
        })()}
      </section>

{/* 3 · Risk: performance once, plus volatility & drawdown */}
      <section className="gt-analysis-section scroll-mt-24" id="riskSection" ref={riskSectionRef} aria-label="Risk">
        <div className="gt-sec-head">
          <h3 style={{ fontSize: 19 }}>Risk</h3>
          <span className="gt-pill gold">
            {rolling1y != null ? `Your portfolio 1Y ${rolling1y >= 0 ? '+' : ''}${pct(rolling1y, 1)}` : 'Risk & return'}
          </span>
        </div>
        <p className="gt-sub" style={{ margin: '2px 0 0' }}>
          How bumpy the ride is — volatility and worst drawdown per fund, not just returns.
        </p>

        <div className="gt-sub-head">Investments &amp; withdrawals</div>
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
                const ym = t.date.slice(0, 7)
                if (!/^\d{4}-\d{2}$/.test(ym)) continue
                const dt = new Date(`${ym}-01T00:00:00`)
                const shortMon = dt.toLocaleDateString('en-IN', { month: 'short' })
                const fullLabel = dt.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' })
                const prevM = byMonth.get(ym) ?? { key: ym, label: shortMon, fullLabel, invested: 0, withdrawn: 0 }
                if (t.amount > 0) prevM.invested += t.amount
                else if (t.amount < 0) prevM.withdrawn += Math.abs(t.amount)
                byMonth.set(ym, prevM)
                const yr = ym.slice(0, 4)
                const prevY = byYear.get(yr) ?? { key: yr, label: yr, fullLabel: yr, invested: 0, withdrawn: 0 }
                if (t.amount > 0) prevY.invested += t.amount
                else if (t.amount < 0) prevY.withdrawn += Math.abs(t.amount)
                byYear.set(yr, prevY)
              }
            }
            const sortedMonths = [...byMonth.keys()].sort()
            let barsList: BarItem[] = []
            if (sortedMonths.length > 0) {
              const lastYm = sortedMonths[sortedMonths.length - 1]
              const [endY, endM] = lastYm.split('-').map(Number)
              let startM = endM - 11
              let startY = endY
              if (cashflowRange === '3M') startM = endM - 2
              else if (cashflowRange === '6M') startM = endM - 5
              else if (cashflowRange === '1Y') startM = endM - 11
              while (startM <= 0) {
                startM += 12
                startY -= 1
              }
              if (cashflowRange === '3Y' || cashflowRange === '5Y') {
                const nYrs = cashflowRange === '3Y' ? 3 : 5
                for (let y = endY - nYrs + 1; y <= endY; y++) {
                  const yr = String(y)
                  const existing = byYear.get(yr)
                  barsList.push(existing ?? { key: yr, label: yr, fullLabel: yr, invested: 0, withdrawn: 0 })
                }
              } else if (cashflowRange === 'All') {
                const firstY = Number(sortedMonths[0].slice(0, 4))
                for (let y = firstY; y <= endY; y++) {
                  const yr = String(y)
                  const existing = byYear.get(yr)
                  barsList.push(existing ?? { key: yr, label: yr, fullLabel: yr, invested: 0, withdrawn: 0 })
                }
              } else {
                const count = cashflowRange === '3M' ? 3 : cashflowRange === '6M' ? 6 : 12
                for (let k = 0; k < count; k++) {
                  let mm = startM + k
                  let yy = startY
                  while (mm > 12) {
                    mm -= 12
                    yy += 1
                  }
                  const ym = `${yy}-${String(mm).padStart(2, '0')}`
                  const existing = byMonth.get(ym)
                  const dt = new Date(`${ym}-01T00:00:00`)
                  const shortMon = dt.toLocaleDateString('en-IN', { month: 'short' })
                  const fullLabel = dt.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' })
                  barsList.push({
                    key: ym,
                    label: count > 6 ? shortMon.slice(0, 1) : shortMon,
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
                    <span style={{ color: 'var(--chart-invested)' }}>+{inr(activeItem.invested)}</span>
                    {activeItem.withdrawn > 0 && (
                      <>
                        {' · '}
                        <span style={{ color: 'var(--chart-withdrawn)' }}>−{inr(activeItem.withdrawn)}</span>
                      </>
                    )}
                  </p>
                )}
                <div style={{ display: 'flex', alignItems: 'flex-end', gap: dense ? 4 : 10, height: 120 }}>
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
                              background: 'var(--chart-invested)',
                              opacity: hoveredFlowMonth && hoveredFlowMonth !== m.key ? 0.45 : 1,
                              height: Math.max(m.invested > 0 ? 4 : 0, Math.round((m.invested / max) * 92)),
                            }}
                          />
                        )}
                        {cashflowMode !== 'in' && (
                          <i
                            className="gt-bar-withdrawn"
                            style={{
                              display: 'block',
                              width: barWidth,
                              borderRadius: 6,
                              background: 'var(--chart-withdrawn)',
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
                  <span><i style={{ background: 'var(--chart-invested)' }} />Invested {inrShort(totalInv)}</span>
                  <span><i className="gt-bar-withdrawn" style={{ background: 'var(--chart-withdrawn)' }} />Withdrawn {inrShort(totalOut)}</span>
                  <span style={{ marginLeft: 'auto' }}>Net {net >= 0 ? '+' : '−'}{inr(Math.abs(net))}</span>
                </div>
                <p className="gt-sub" style={{ marginTop: 6 }}>
                  {barsList[0]?.fullLabel}–{barsList[barsList.length - 1]?.fullLabel} · includes all recorded holding transactions (mutual funds + other assets).
                </p>
              </>
            )
          })()}
        </div>

        <div className="flex items-center justify-between gap-2" style={{ marginTop: 14 }}>
          <div className="gt-hero-label" style={{ marginBottom: 0 }}>Portfolio vs Nifty 50</div>
          <button
            type="button"
            onClick={() => void loadHistories()}
            disabled={loading}
            className="text-xs font-bold"
            style={{ color: 'var(--primary)', minHeight: 44, padding: '0 8px' }}
          >
            {loading ? 'Loading…' : 'Refresh'}
          </button>
        </div>
        <div style={{ fontSize: 27, fontWeight: 800, letterSpacing: '-0.02em', marginTop: 4 }}>
          {rolling1y != null || vs1yNifty != null
            ? vsNiftyHeadline(rolling1y, vs1yNifty)
            : valueSeries.length > 1
              ? `${inr(totalCurrent)} · 1Y return unavailable (short history)`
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
                  { name: 'Your portfolio', color: 'var(--chart-value)', width: 3, data: sVals },
                  ...(sNifty ? [{ name: 'Nifty 50 (same cashflows)', color: 'var(--chart-benchmark)', dash: true, data: sNifty }] : []),
                ]}
                rightLabel={analysisRange}
                xLabels={sXLabels}
                tipLabels={sTips}
                ariaLabel={`Portfolio versus Nifty 50, ${analysisRange}`}
              />
            )
          })()}
        </div>
        <p className="gt-sub" style={{ margin: '8px 0 0' }}>
          Tap or hover any point for the portfolio and Nifty 50 values on that date.
        </p>

        {(() => {
          const mfHoldings = holdings.filter((h) => !h.assetType || h.assetType === 'mf')
          const otherHoldings = holdings.filter((h) => h.assetType && h.assetType !== 'mf')
          // Gain excludes NAV-pending holdings entirely (fault 17): their
          // invested is labelled separately, never counted as a loss.
          const gainOf = (list: typeof holdings) =>
            list.filter((h) => !h.valuePending).reduce((s, h) => s + (h.currentValue - h.invested), 0)
          const mfGain = gainOf(mfHoldings)
          const otherGain = gainOf(otherHoldings)
          const totalInvestedAll = holdings.filter((h) => !h.valuePending).reduce((s, h) => s + h.invested, 0)
          const totalGainAll = totalCurrent - totalInvestedAll
          const totalGainPctAll = totalInvestedAll > 0 ? (totalGainAll / totalInvestedAll) * 100 : 0
          return (
            <div className="gt-rows" style={{ marginTop: 8 }}>
              <div className="gt-row">
                <span className="main">
                  <b>Total gain</b>
                  <span>
                    On {inr(totalInvestedAll)} invested{pendingInvestedTotal > 0 ? ` · plus ${inr(pendingInvestedTotal)} NAV pending, not counted` : ''} · Mutual funds {mfGain >= 0 ? '+' : '−'}{inr(Math.abs(mfGain))}
                    {otherHoldings.length > 0 ? ` · Other assets ${otherGain >= 0 ? '+' : '−'}${inr(Math.abs(otherGain))}` : ''}
                  </span>
                </span>
                <span className="amt">
                  <b>{totalGainAll >= 0 ? '+' : '−'}{inr(Math.abs(totalGainAll))}</b>
                  <span>{totalGainPctAll >= 0 ? '+' : ''}{pct(totalGainPctAll, 1)}</span>
                </span>
              </div>
            </div>
          )
        })()}

        <div className="gt-sub-head">Rolling returns</div>
        <div className="gt-fifo" role="table" aria-label="Rolling returns">
          <div className="gt-fifo-row head" role="row">
            <span>Period</span>
            <span className="num">Portfolio</span>
            <span className="num">Reading</span>
          </div>
          {rollingRows.map((row) => (
            <div className="gt-fifo-row" role="row" key={row.period}>
              <span>{row.period}</span>
              <span className="num">{row.returnPct != null ? pct(row.returnPct, 1) : '—'}</span>
              <span className="num" style={{ color: 'var(--muted)', fontWeight: 600 }}>{row.reading}</span>
            </div>
          ))}
        </div>
        <p className="gt-sub" style={{ margin: '8px 0 0' }}>
          Rolling returns are your portfolio’s cumulative return over each window (1Y, 3Y, 5Y) from your recorded history — not annualised, and exclude other assets. A window shows only when your recorded history actually covers it.
        </p>

        <div className="gt-sub-head">Per-fund volatility &amp; drawdown</div>
        {(() => {
          const seenSchemes = new Set<number>()
          const mfHoldings = holdings.filter((h) => {
            if ((h.assetType ?? 'mf') !== 'mf' || h.schemeCode == null) return false
            if (seenSchemes.has(h.schemeCode)) return false
            seenSchemes.add(h.schemeCode)
            return true
          })
          const riskRows = mfHoldings.map((h) => {
            const hist = h.schemeCode != null ? histories[h.schemeCode] : undefined
            const r = hist && hist.length >= 2 ? riskFromNavHistory(hist) : null
            return { h, r }
          })
          if (loading && riskRows.every((x) => !x.r)) {
            return (
              <div className="gt-skeleton-wrap" role="status" aria-label="Loading risk figures">
                <div className="gt-skeleton" style={{ height: 22, width: '46%' }} />
                <div className="gt-skeleton" style={{ height: 140, marginTop: 14 }} />
                <div className="gt-skeleton" style={{ height: 16, width: '72%', marginTop: 16 }} />
              </div>
            )
          }
          const ddRows = riskRows.filter((x) => x.r?.maxDrawdownPct != null)
          const maxDdAbs = Math.max(1, ...ddRows.map((x) => Math.abs(x.r?.maxDrawdownPct ?? 0)))
          // One day-change definition (fault 26): counted holdings only
          // (never raw/hidden), fresh NAV pairs only, same total and labels
          // as Home and the day-change sheet.
          const dayChange = computeDayChange(countedHoldings(holdings))
          const todayRows = (dayChange?.funds ?? []).map((f) => ({
            h: f.holding,
            dc: { amount: f.change, pct: f.changePct },
          }))
          const todaySum = dayChange?.displayChange ?? 0
          const todaySumPct = dayChange?.pct ?? 0

          return (
            <>
              {riskRows.length === 0 ? (
                <p className="gt-sub" style={{ marginTop: 8 }}>No linked MF schemes with NAV history yet.</p>
              ) : (
                <>
                  <p className="gt-sub" style={{ margin: '2px 0 0' }}>
                    Sorted by volatility, highest first. Worst drawdown = biggest fall from a peak. 1Y and 3Y are cumulative returns over the whole period — not per year.
                  </p>
                  <div className="gt-rows" style={{ marginTop: 8 }}>
                    {riskRows
                      .slice()
                      .sort((a, b) => (b.r?.volatilityPct ?? -1) - (a.r?.volatilityPct ?? -1))
                      .map(({ h, r }) => {
                        const dd = r?.maxDrawdownPct
                        const verdict = riskVerdict(r?.volatilityPct, dd)
                        const cleanName = h.name.split(' — ')[0].replace(/^quant\b/i, 'Quant').replace(/Nifty50Index/g, 'Nifty 50 Index')
                        const w = dd != null ? Math.round((Math.abs(dd) / maxDdAbs) * 100) : 0
                        return (
                          <div key={h.id} className="gt-row" style={{ alignItems: 'flex-start' }}>
                            <span className="main">
                              <b>{cleanName}</b>
                              <span>
                                Volatility {r?.volatilityPct != null ? `${r.volatilityPct.toFixed(1)}%` : '—'} · 1Y return {r?.return1y != null ? `${r.return1y.toFixed(1)}%` : '—'} · 3Y return {r?.return3y != null ? `${r.return3y.toFixed(1)}%` : '—'} (cumulative)
                              </span>
                              <span style={{ display: 'block', height: 6, borderRadius: 99, background: 'var(--highlight)', marginTop: 8, overflow: 'hidden' }}>
                                <i style={{ display: 'block', height: '100%', width: `${w}%`, background: 'var(--red)', borderRadius: 99 }} />
                              </span>
                              {verdict && (
                                <span style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6 }}>
                                  <i
                                    aria-hidden="true"
                                    style={{
                                      flexShrink: 0,
                                      width: 8,
                                      height: 8,
                                      borderRadius: 99,
                                      background:
                                        verdict.tone === 'red'
                                          ? 'var(--red)'
                                          : verdict.tone === 'amber'
                                            ? 'var(--amber)'
                                            : verdict.tone === 'green'
                                              ? 'var(--green)'
                                              : 'var(--muted)',
                                    }}
                                  />
                                  {verdict.label}
                                </span>
                              )}
                            </span>
                            <span className="amt">
                              <span className="gt-amt-label">Worst drawdown</span>
                              <b style={{ color: dd != null && dd <= -0.05 ? 'var(--red)' : 'var(--text)' }}>
                                {dd != null ? (Math.abs(dd) < 0.05 ? '0.0%' : `−${Math.abs(dd).toFixed(1)}%`) : '—'}
                              </b>
                            </span>
                          </div>
                        )
                      })}
                  </div>
                </>
              )}

              {todayRows.length > 0 && dayChange && (
                <>
                  <div className="gt-sub-head">
                    Latest NAV change by fund · {dayChangeScopeLabel(dayChange)}
                  </div>
                  <div className="gt-rows">
                    {todayRows.map(({ h, dc }) => {
                      const pos = (dc?.amount ?? 0) >= 0
                      return (
                        <div key={h.id} className="gt-row">
                          <span className="main">
                            <b>{h.name.split(' — ')[0].replace(/^quant\b/i, 'Quant').replace(/Nifty50Index/g, 'Nifty 50 Index')}</b>
                            <span>{inr(h.currentValue)} · Mutual fund</span>
                          </span>
                          <span className="amt">
                            <b className={pos ? 'gt-gain-pos' : 'gt-gain-neg'}>
                              {pos ? '+' : '−'}{inr(Math.abs(dc?.amount ?? 0))}
                            </b>
                            <span className={pos ? 'gt-gain-pos' : 'gt-gain-neg'}>
                              {pos ? '+' : '−'}{Math.abs(dc?.pct ?? 0).toFixed(2)}%
                            </span>
                          </span>
                        </div>
                      )
                    })}
                    <div className="gt-row">
                      <span className="main">
                        <b>Mutual funds at latest NAV (FD/Gold do not move daily)</b>
                        <span>{dayChangeScopeLabel(dayChange)}{dayChange.isPartial ? ' — partial total, same as Home' : ''}</span>
                      </span>
                      <span className="amt">
                        <b className={todaySum >= 0 ? 'gt-gain-pos' : 'gt-gain-neg'}>
                          {todaySum >= 0 ? '+' : '−'}{inr(Math.abs(todaySum))}
                        </b>
                        <span className={todaySum >= 0 ? 'gt-gain-pos' : 'gt-gain-neg'}>
                          {todaySum >= 0 ? '+' : '−'}{Math.abs(todaySumPct).toFixed(2)}%
                        </span>
                      </span>
                    </div>
                  </div>
                </>
              )}
            </>
          )
        })()}

      </section>

      {/* 2 · Rebalance: the actual moves, per goal */}
      <section className="gt-analysis-section scroll-mt-24" id="rebalanceSection" ref={rebalanceSectionRef} aria-label="Rebalance">
        {(() => {
          const suggestionCount = rebalance.filter((r) => r.action === 'equity-to-safe' || r.action === 'safe-to-equity').length
          return (
            <>
              <div className="gt-sec-head">
                <h3 style={{ fontSize: 19 }}>Rebalance</h3>
                <span className="gt-pill gold">{suggestionCount} suggestion{suggestionCount === 1 ? '' : 's'}</span>
              </div>
              <p className="gt-sub" style={{ margin: '2px 0 0' }}>
                The actual moves by goal — glide and rebalance advice in one place. &ldquo;Safe&rdquo;
                means liquid/debt holdings; each row shows the actual safe % now and at target.
              </p>
              <div className="gt-rows">
                {rebalance.map((r) => {
                  const a = rebalanceAction(r)
                  const onTarget = r.action === 'on-track' || r.action === 'due-soon'
                  const noHoldings = r.action === 'no-holdings'
                  const toDebt = r.action === 'equity-to-safe'
                  return (
                    <div key={r.goal.id} className="gt-row">
                      <span className={`ic ${onTarget ? 'gt-ic-green' : noHoldings ? 'gt-ic-grey' : toDebt ? 'gt-ic-amber' : 'gt-ic-blue'}`} aria-hidden="true">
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
                        <span>
                          {r.action === 'due-soon'
                            ? 'Due soon — keep in safe'
                            : onTarget
                              ? 'On target — allocation within band'
                              : noHoldings
                                ? 'No holdings linked'
                                : a.label}
                          {!noHoldings && (
                            <span style={{ display: 'block' }}>
                              Now equity {Math.round(r.currentEquityPct)}% / safe {100 - Math.round(r.currentEquityPct)}% ·{' '}
                              {r.action === 'due-soon'
                                ? 'No move — due soon, keep safe 100%'
                                : `Target equity ${r.targetEquityPct}% / safe ${100 - r.targetEquityPct}%`}{' '}
                              · {r.monthsLeft} months left
                            </span>
                          )}
                        </span>
                      </span>
                      {onTarget ? (
                        <span className="gt-pill green">Keep</span>
                      ) : noHoldings ? (
                        <span className="gt-pill grey">Unfunded</span>
                      ) : (
                        <span className="amt">
                          <b>{inr(r.moveAmount)}</b>
                          <span>{toDebt ? 'to safe' : 'to equity'}</span>
                        </span>
                      )}
                    </div>
                  )
                })}
              </div>
            </>
          )
        })()}
      </section>
{/* 4 · Tax lots: lot-level FIFO detail & harvest */}
      <section className="gt-analysis-section scroll-mt-24" id="taxSection" ref={taxSectionRef} aria-label="Tax lots">
        <div className="gt-sec-head">
          <h3 style={{ fontSize: 19 }}>Tax lots</h3>
          <span className="gt-pill gold">Before 31 Mar</span>
        </div>
        <p className="gt-sub" style={{ margin: '2px 0 0' }}>
          Lot-level FIFO detail (mutual funds only — the LTCG exemption does not apply to FD/Gold) — which gains are long-term, and how much exemption is still free.
        </p>
        <TaxBasisNote />
        <div className="gt-rows" style={{ marginTop: 8 }}>
          <div className="gt-row">
            <span className="main">
              <b>Exemption used {anyTxns ? inr(exemptionUsed) : '₹0'} of {inr(LTCG_EXEMPTION)}</b>
              <span>Realised gains only — {exemptionUsed === 0 ? 'nothing booked yet this FY' : 'booked this financial year'}</span>
            </span>
            <span className="amt">
              <b>{anyTxns ? inr(exemptionUsed) : '₹0'}</b>
              <span>used</span>
            </span>
          </div>
          <div className="gt-row">
            <span className="main">
              <b>Unrealised LTCG {anyTxns ? inr(totalLtcg) : '—'}</b>
              <span>Still invested — not exemption used</span>
            </span>
            <span className="amt">
              <b>{anyTxns ? inr(totalLtcg) : '—'}</b>
              <span>unrealised</span>
            </span>
          </div>
          <div className="gt-row">
            <span className="main">
              <b>Realised this FY</b>
              <span>STCG {anyTxns ? signedInr(ytd.stcg) : '—'} · LTCG {anyTxns ? signedInr(ytd.ltcg) : '—'}</span>
            </span>
            <span className="amt"><b>{anyTxns ? signedInr(ytd.stcg + ytd.ltcg) : '—'}</b></span>
          </div>
        </div>
        <div className="gt-progress">
          <i style={{ width: `${Math.min(100, (exemptionUsed / LTCG_EXEMPTION) * 100)}%` }} />
        </div>
        <TaxHarvestSection holdings={holdings} />

        {anyTxns && (
          <>
            <div className="gt-sub-head">FIFO lots by holding</div>
            <p className="gt-sub" style={{ margin: '2px 0 0' }}>
              Oldest lots sell first. LTCG = gain on units held over 1 year, STCG = under 1 year.
            </p>
            <div className="gt-rows" style={{ marginTop: 8 }}>
              {gains
                .filter((x) => x.g.hasTransactions)
                .map(({ holding, g }) => {
                  const lotsCount = buildLots(holding.transactions ?? []).length
                  const isDebt = taxTypeOf(holding) === 'debt'
                  const fmt = (v: number) => (isDebt ? '—' : v < 0 ? `−${inr(Math.abs(v))}` : inr(v))
                  return (
                    <div key={holding.id} className="gt-row" style={{ alignItems: 'flex-start' }}>
                      <span className="main">
                        <b>{holding.name.split(' — ')[0].replace(/^quant\b/i, 'Quant').replace(/Nifty50Index/g, 'Nifty 50 Index')}</b>
                        <span>
                          {lotsCount} lots · {holding.units != null ? holding.units.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '—'} units
                        </span>
                        <span>LTCG {fmt(g.ltcg)} · STCG {fmt(g.stcg)}</span>
                      </span>
                      <span className="amt">
                        <span className="gt-amt-label">LTCG</span>
                        <b style={{ color: !isDebt && g.ltcg < 0 ? 'var(--red)' : 'var(--text)' }}>{fmt(g.ltcg)}</b>
                      </span>
                    </div>
                  )
                })}
            </div>
            <p className="gt-sub" style={{ margin: '8px 0 0' }}>
              Mutual-funds-only: {(() => {
                const excluded = holdings.filter((h) => (h.assetType && h.assetType !== 'mf') || !(h.transactions && h.transactions.length > 0))
                return excluded.length > 0
                  ? `excludes ${excluded.map((h) => h.name.split(' — ')[0]).join(', ')}. `
                  : ''
              })()}Debt/liquid lots are taxed at slab rate, so they carry no LTCG/STCG split.
              Short-term losses offset gains — they are shown, not hidden.
            </p>
          </>
        )}
      </section>

      {showUnassignedDetail && portalIfActive(
        <div className="fixed inset-0 z-[100] flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-label="Unassigned holdings">
          <div className="fixed inset-0" style={{ background: 'rgba(4, 8, 18, 0.55)' }} onClick={() => setShowUnassignedDetail(false)} aria-hidden />
          <div className="gt-sheet-panel relative z-10 w-full max-w-md rounded-t-[32px] border-t px-5 pb-6 pt-3 sm:rounded-[32px] sm:border" style={{ background: 'var(--surface)', borderColor: 'var(--border)', maxHeight: '85dvh', overflowY: 'auto' }}>
            <h3 style={{ fontSize: 19, margin: '8px 0 0' }}>Unassigned</h3>
            <p className="gt-sub" style={{ margin: '4px 0 0' }}>
              The part of each fund or asset not sliced into a bucket/goal. Assign it from Analysis → Buckets.
            </p>
            <div className="gt-rows" style={{ marginTop: 10 }}>
              {holdings
                .filter((h) => (bucketTotals[h.id] ?? 0) < 100)
                .map((h) => ({ h, un: Math.round(knownCurrentValue(h) * (100 - (bucketTotals[h.id] ?? 0)) / 100) }))
                .filter((x) => x.un > 0)
                .sort((a, b) => b.un - a.un)
                .map(({ h, un }) => (
                  <div key={h.id} className="gt-row">
                    <span className="main">
                      <b>{h.name.split(' — ')[0].replace(/^quant\b/i, 'Quant').replace(/Nifty50Index/g, 'Nifty 50 Index')}</b>
                      <span>{(!h.assetType || h.assetType === 'mf') ? 'Mutual fund' : 'Other asset'} · of {inr(h.currentValue)} current value</span>
                    </span>
                    <span className="amt">
                      <span className="gt-amt-label">Unassigned</span>
                      <b>{inr(un)}</b>
                    </span>
                  </div>
                ))}
            </div>
            <button type="button" className="gt-btn" style={{ marginTop: 14 }} onClick={() => setShowUnassignedDetail(false)}>Close</button>
          </div>
        </div>,
        document.body,
      )}

      {/* Prototype: Bucket Detail bottom sheet */}
      {detailBucketId && (() => {
        const b = buckets.find((x) => x.id === detailBucketId)
        if (!b) return null
        const g = goals.find((x) => x.id === b.goalId)
        const total = bucketValue(b, holdings).current
        const members = (Array.isArray(b.members) ? b.members : []).filter((m) => m.percent > 0)
        return portalIfActive(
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
              className="gt-sheet-panel relative z-10 w-full max-w-md rounded-t-[32px] border-t px-5 pb-6 pt-3 sm:rounded-[32px] sm:border"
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
                  const amt = Math.round((knownCurrentValue(h) * m.percent) / 100)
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
          (s, h) => s + Math.round((knownCurrentValue(h) * (bucketDraft.members[h.id] ?? 0)) / 100),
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
          // A bucket created from the scoped editor joins the scope, so
          // the filtered list behind the sheet shows it straight away.
          setBucketScope((prev) => {
            if (!prev || prev.scopedIds.includes(b.id)) return prev
            const inScope =
              (prev.focus.goalId && b.goalId === prev.focus.goalId) ||
              (prev.focus.holdingId &&
                members.some((m) => m.holdingId === prev.focus.holdingId))
            return inScope ? { ...prev, scopedIds: [...prev.scopedIds, b.id] } : prev
          })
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

        return portalIfActive(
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
              className="gt-sheet-panel relative z-10 w-full max-w-md rounded-t-[32px] border-t px-5 pb-6 pt-3 sm:rounded-[32px] sm:border"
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
              {bucketScope && (
                <p className="gt-sub mt-1" style={{ color: 'var(--primary)', fontWeight: 700 }}>
                  {bucketScope.label}
                  {bucketScope.focus.holdingId
                    ? ' — the highlighted holding below is the one you came from.'
                    : ''}
                </p>
              )}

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
                      {goalEmoji(g)} {goalSelectLabel(g, goals)}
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
                          {holdingPickerLabel(h, buckets, goals)}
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
                    const inBucketAmt = Math.round((knownCurrentValue(h) * pctVal) / 100)
                    const isScopeHolding = bucketScope?.focus.holdingId === h.id
                    return (
                      <div
                        key={h.id}
                        className="gt-bucket-hold"
                        style={
                          isScopeHolding
                            ? { outline: '2px solid var(--primary)', outlineOffset: 2, borderRadius: 18 }
                            : undefined
                        }
                      >
                        <span className="main">
                          <b>
                            {h.name}
                            {isScopeHolding && <span className="gt-pill gold" style={{ marginLeft: 8 }}>This holding</span>}
                          </b>
                          <span>
                            {holdingPickerSub(h, buckets, goals)} · {inr(inBucketAmt)} in this bucket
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

        return portalIfActive(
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
            className="gt-sheet-panel relative z-10 w-full max-w-md rounded-t-[32px] border-t px-5 pb-6 pt-3 sm:rounded-[32px] sm:border"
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
            <SlabSelector slabRate={slabRate} onChange={onUpdateSlabRate} />
            <div className="gt-field">
              <label htmlFor="redeemFundSel">Fund</label>
              <select
                id="redeemFundSel"
                value={redeemHolding.id}
                onChange={(e) => {
                  const next = holdings.find((h) => h.id === e.target.value)
                  setRedeemId(e.target.value)
                  setRedeemMode('amount')
                  // Cap visibly against the newly picked holding (fault 34).
                  const capped = next
                    ? capRedeemAmount(parseFloat(redeemInput) || 0, next.currentValue)
                    : null
                  if (capped?.capped) {
                    setRedeemInput(String(capped.amount))
                    setRedeemCapped(true)
                    setRedeemCapMessage(capped.message)
                  } else {
                    setRedeemCapped(false)
                    setRedeemCapMessage(null)
                  }
                }}
              >
                {holdings.filter((h) => (h.currentValue > 0 || h.id === redeemHolding.id) && (h.transactions ?? []).length > 0).map((h) => (
                  <option key={h.id} value={h.id}>
                    {redeemOptionLabel(h, allocations, goals)}
                  </option>
                ))}
              </select>
            </div>
            <div className="gt-redeem-avail">
              <span className="main">
                <b>Available to redeem</b>
                <span>{redeemHolding.name}</span>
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
                  setRedeemCapMessage(null)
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
                  setRedeemCapMessage(null)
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
                      const capped = capRedeemUnits(n, availUnits)
                      if (capped.capped) {
                        setRedeemInput(capped.amount.toFixed(3))
                        setRedeemCapped(true)
                        setRedeemCapMessage(capped.message)
                      } else {
                        setRedeemInput(clean)
                        setRedeemCapped(false)
                        setRedeemCapMessage(null)
                      }
                    } else {
                      const capped = capRedeemAmount(n, maxVal)
                      if (capped.capped) {
                        setRedeemInput(String(capped.amount))
                        setRedeemCapped(true)
                        setRedeemCapMessage(capped.message)
                      } else {
                        setRedeemInput(clean)
                        setRedeemCapped(false)
                        setRedeemCapMessage(null)
                      }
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
                  setRedeemCapMessage(null)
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
            {redeemCapped && (
              <p className="gt-redeem-cap" role="status">
                {redeemCapMessage ?? `Capped at your available balance of ${inr(maxVal)}`}
              </p>
            )}
            {preview ? (
              <div className="gt-rows" style={{ marginTop: 14 }}>
                <div className="gt-row">
                  <span className="main">
                    <b>You redeem</b>
                    <span>{redeemHolding.name}</span>
                  </span>
                  <span className="amt"><b>{inr(preview.value)}</b></span>
                </div>
                <div
                  aria-hidden
                  style={{ display: 'flex', height: 14, borderRadius: 999, overflow: 'hidden', background: 'var(--highlight)', margin: '14px 0 8px' }}
                >
                  <i style={{ display: 'block', height: '100%', background: 'var(--chart-safe)', width: `${preview.units > 0 ? (preview.ltcgUnits / preview.units) * 100 : 0}%` }} />
                  <i style={{ display: 'block', height: '100%', background: 'var(--chart-withdrawn)', width: `${preview.units > 0 ? (preview.stcgUnits / preview.units) * 100 : 0}%` }} />
                </div>
                <div className="gt-row">
                  <span className="main">
                    <b style={{ color: 'var(--chart-safe)' }}>LTCG · held over 1 year</b>
                    <span>
                      {preview.ltcgUnits.toFixed(2)} units · {inr(preview.ltcgUnits * navPrice)}
                      {preview.type === 'equity' ? ` · under ${inr(exemptionRemaining)} exemption` : ` · ${preview.ltcgRateLabel}`}
                    </span>
                  </span>
                  <span className="amt">
                    <b>{inr(preview.ltcgGain)}</b>
                    <span>gain · tax {inr(preview.ltcgTax)}</span>
                  </span>
                </div>
                <div className="gt-row">
                  <span className="main">
                    <b style={{ color: 'var(--chart-withdrawn)' }}>STCG · held under 1 year</b>
                    <span>
                      {preview.stcgUnits > 0
                        ? `${preview.stcgUnits.toFixed(2)} units · ${inr(preview.stcgUnits * navPrice)} · ${preview.stcgRateLabel}, no exemption`
                        : 'No short-term units in this redeem'}
                    </span>
                  </span>
                  <span className="amt">
                    <b>{inr(preview.stcgGain)}</b>
                    <span>gain · tax {inr(preview.stcgTax)}</span>
                  </span>
                </div>
                <div className="gt-row">
                  <span className="main">
                    <b>Exit load</b>
                    <span>Fund charge, not tax{exitLoadLoading ? ' · checking…' : preview.exitLoadLabel ? ` · ${preview.exitLoadLabel}` : ''}</span>
                  </span>
                  <span className="amt"><b>−{inr(preview.exitLoad)}</b></span>
                </div>
                {preview.type === 'equity' && (
                  <div className="gt-row">
                    <span className="main"><b>Exemption left after this</b></span>
                    <span className="amt">
                      <b>{inr(Math.max(0, exemptionRemaining - Math.min(Math.max(preview.ltcgGain, 0), exemptionRemaining)))} of {inr(LTCG_EXEMPTION)}</b>
                    </span>
                  </div>
                )}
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
