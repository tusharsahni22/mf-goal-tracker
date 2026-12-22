import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { SeriesPoint } from '../lib/charts'
import { placeChartTooltipWithOverflow } from '../lib/chartTooltip'
import { pickAxisTickIndices } from '../lib/chartAxis'

/**
 * Hand-rolled SVG charts (no chart library — keeps the bundle small and fast on
 * mobile). All charts render from real data only; parents show honest empty
 * states when there is nothing to draw. Colours come from the PDFTool tokens
 * (var(--primary) etc.) so both themes stay consistent.
 */

function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setW(el.clientWidth))
    ro.observe(el)
    setW(el.clientWidth)
    return () => ro.disconnect()
  }, [])
  return { ref, w: Math.max(w, 280) }
}

/**
 * Measured tooltip size for placement. First render uses an estimate;
 * the layout effect corrects it before paint once the box is in the DOM.
 */
function useTipSize(estimate: { w: number; h: number }) {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState(estimate)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const r = el.getBoundingClientRect()
    if (r.width > 0 && (Math.abs(r.width - size.w) > 1 || Math.abs(r.height - size.h) > 1)) {
      setSize({ w: r.width, h: r.height })
    }
  })
  return { ref, size }
}

/** Touch tooltip stays until a click outside the chart (12 Dec rule). */
function useOutsideClear(
  ref: React.RefObject<HTMLElement>,
  active: boolean,
  clear: () => void,
) {
  useEffect(() => {
    if (!active) return
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) clear()
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [ref, active, clear])
}

function niceTicks(min: number, max: number, count = 4): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max) || min === max) return [min]
  const span = max - min
  const step = Math.pow(10, Math.floor(Math.log10(span / count)))
  const nice = [1, 2, 2.5, 5, 10].find((m) => span / (step * m) <= count) ?? 10
  const s = step * nice
  const ticks: number[] = []
  for (let v = Math.ceil(min / s) * s; v <= max + 1e-9; v += s) {
    // Round to the step's precision so float error (34.666666666666664)
    // never reaches a label, and normalise -0 to 0.
    const rounded = Math.round((Math.round(v / s) * s) * 1e10) / 1e10
    ticks.push(rounded === 0 ? 0 : rounded)
  }
  return ticks.length > 0 ? ticks : [min === 0 ? 0 : min, max === 0 ? 0 : max]
}

export interface ChartSeries {
  label: string
  color: string
  points: SeriesPoint[]
  dashed?: boolean
  area?: boolean
  /**
   * Profit/loss style: line and area are green above zero, red below zero,
   * split exactly at zero crossings; area fills to the zero line, not the
   * chart floor. `color` is then only the legend/tooltip dot fallback.
   */
  signSplit?: boolean
  /**
   * Daily bars from the zero line instead of a line — one bar per point,
   * green above zero / red below with signSplit. For per-day values
   * (daily profit) where connecting days with a line would imply a
   * running total that does not exist.
   */
  bars?: boolean
  /** Tooltip/legend words for signSplit series (defaults Profit/Loss). */
  positiveLabel?: string
  negativeLabel?: string
  /**
   * Legend strip content for each signSplit side, overriding the
   * default "Profit (> ₹0)" / "Loss (< ₹0)". The Profit chart passes
   * the selected period's day count + total per side, rendered as two
   * balanced halves with the numbers bold.
   */
  positiveLegend?: ChartLegendSide
  negativeLegend?: ChartLegendSide
}

export interface ChartLegendSide {
  words: string
  count: number
  /** Pre-formatted signed amount, e.g. "+₹1,050" / "−₹2,080" / "₹0". */
  amount: string
}

function pointAtX(points: { x: number; y: number }[], targetX: number): { x: number; y: number } | null {
  if (points.length === 0) return null
  let lo = 0
  let hi = points.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (points[mid].x < targetX) lo = mid + 1
    else hi = mid
  }
  if (lo > 0 && Math.abs(points[lo - 1].x - targetX) <= Math.abs(points[lo].x - targetX)) {
    return points[lo - 1]
  }
  return points[lo]
}

export function LineChart({
  series,
  height = 220,
  yFmt,
  tooltipYFmt,
  xFmt,
  target,
  targetLabel,
  yZero = false,
  showDiff = false,
  zeroBaseline = false,
  tooltipNote,
  xTickFmt,
  xTickCount,
  cleanDateAxis = false,
}: {
  series: ChartSeries[]
  height?: number
  yFmt: (n: number) => string
  tooltipYFmt?: (n: number) => string
  xFmt: (x: number) => string
  target?: number
  targetLabel?: string
  yZero?: boolean
  showDiff?: boolean
  /** Draw a clear zero line and keep zero inside the y-domain both ways. */
  zeroBaseline?: boolean
  /** Extra plain-words line(s) under the tooltip values, for the touched x. */
  tooltipNote?: (x: number) => ReactNode
  /** Shorter axis-tick format (tooltip keeps xFmt). Keeps date labels from
   *  overlapping at phone width, e.g. "15 Dec" on the axis. */
  xTickFmt?: (x: number) => string
  /** Exact number of x-axis ticks, picked evenly from the first series'
   *  actual data points (start … end). Profit chart: 3 for 1W, 4 spaced
   *  dates for 1M/3M. Omit for the default interpolated ticks. */
  xTickCount?: number
  /** Clean horizontal date axis (Profit chart): short readable labels,
   *  ends anchored inside the card so nothing clips or overlaps. */
  cleanDateAxis?: boolean
}) {
  const { ref, w } = useWidth()
  const gid = useId()
  const [sel, setSel] = useState<number | null>(null)
  // The selected INDEX must not survive a data change (range switch, fund
  // switch): index 4 of 1W is a different day in 1M, so a kept selection
  // showed stale day profit/loss values. Reset when the series signature
  // (label + length + first/last x) changes.
  const seriesSig = series
    .map((s) => `${s.label}:${s.points.length}:${s.points[0]?.x ?? ''}:${s.points[s.points.length - 1]?.x ?? ''}`)
    .join('|')
  const prevSig = useRef(seriesSig)
  useEffect(() => {
    if (prevSig.current !== seriesSig) {
      prevSig.current = seriesSig
      setSel(null)
    }
  }, [seriesSig])
  const tip = useTipSize({ w: 190, h: 96 })
  useOutsideClear(ref, sel != null, () => setSel(null))
  const padL = 52
  const padR = 12
  const padT = 12
  const padB = cleanDateAxis ? 28 : 26
  const all = series.flatMap((s) => s.points)
  if (all.length === 0) return null
  const xs = all.map((p) => p.x)
  const ys = all.map((p) => p.y)
  let yMin = Math.min(...ys)
  let yMax = Math.max(...ys)
  if (target != null) {
    yMin = Math.min(yMin, target)
    yMax = Math.max(yMax, target)
  }
  if (yZero) yMin = Math.min(0, yMin)
  if (zeroBaseline) {
    yMin = Math.min(0, yMin)
    yMax = Math.max(0, yMax)
  }
  if (yMin === yMax) {
    yMin -= 1
    yMax += 1
  }
  const pad = (yMax - yMin) * 0.06
  // With a zero baseline, never pad past zero on the empty side: all-profit
  // bars must sit exactly on the ₹0 axis, not float above it.
  if (!(zeroBaseline && yMin === 0)) yMin -= pad
  if (!(zeroBaseline && yMax === 0)) yMax += pad
  const xMin = Math.min(...xs)
  const xMax = Math.max(...xs)
  // Bars are centred on their day, so inset the plot by half a bar slot —
  // otherwise the first/last bar spills into the y-axis labels (₹0 sat
  // under the first bar on the owner's phone).
  const barCount = Math.max(0, ...series.filter((s) => s.bars).map((s) => s.points.length))
  const xInset = barCount > 0 ? Math.min(26, (w - padL - padR) / (barCount * 2) + 4) : 0
  const X = (x: number) =>
    padL + xInset + ((x - xMin) / Math.max(1, xMax - xMin)) * (w - padL - padR - xInset * 2)
  const Y = (y: number) => padT + (1 - (y - yMin) / (yMax - yMin)) * (height - padT - padB)
  const ticks = niceTicks(yMin, yMax)
  // X-axis ticks: round to whole numbers when the domain is integer-valued
  // (months, years, timestamps) so labels never read "+34.666666666666664m".
  // nz() normalises -0 to 0 for float domains.
  const maxTickSteps = w < 420 ? 2 : 3
  const tickSteps = Math.min(maxTickSteps, Math.max(1, Number.isInteger(xMin) && Number.isInteger(xMax) ? xMax - xMin : maxTickSteps))
  // With xTickCount, ticks sit on actual data points (real NAV dates,
  // never interpolated weekend dates), evenly spaced first→last.
  const xTicks =
    xTickCount != null && series[0].points.length > 0
      ? pickAxisTickIndices(series[0].points.length, xTickCount).map(
          (i) => series[0].points[i].x,
        )
      : Array.from(
          new Set(
            Array.from({ length: tickSteps + 1 }, (_, i) => {
              const v = xMin + ((xMax - xMin) * i) / tickSteps
              if (Number.isInteger(xMin) && Number.isInteger(xMax)) return Math.round(v)
              return v === 0 ? 0 : v
            }),
          ),
        )

  const selectAtClientX = (svg: SVGSVGElement, clientX: number) => {
    const rect = svg.getBoundingClientRect()
    const mx = ((clientX - rect.left) / Math.max(1, rect.width)) * w
    const base = series[0].points
    if (base.length === 0) return
    let best = 0
    let bestD = Infinity
    base.forEach((p, i) => {
      const d = Math.abs(X(p.x) - mx)
      if (d < bestD) {
        bestD = d
        best = i
      }
    })
    setSel(best)
  }

  const onTap = (e: React.MouseEvent<SVGSVGElement>) => {
    selectAtClientX(e.currentTarget, e.clientX)
  }

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    selectAtClientX(e.currentTarget, e.clientX)
  }

  const onTouch = (e: React.TouchEvent<SVGSVGElement>) => {
    const touch = e.touches[0]
    if (touch) selectAtClientX(e.currentTarget, touch.clientX)
  }

  const selX = sel != null ? series[0].points[sel]?.x : null
  const selPoints = selX != null ? series.map((s) => pointAtX(s.points, selX)) : []
  const valFmt = tooltipYFmt ?? yFmt
  const selLeftPx = selX != null ? X(selX) : null
  // Tooltip never covers the touched point/markers/nearby line: avoid the
  // marker span widened to the highest/lowest line point beside the touch.
  const tipPos =
    selLeftPx != null
      ? (() => {
          const reach = 48 // line immediately beside the point, not the whole tooltip width
          const nearYs = series.flatMap((s) =>
            s.points.filter((p) => Math.abs(X(p.x) - selLeftPx) <= reach).map((p) => Y(p.y)),
          )
          const markerYs = selPoints.filter(Boolean).map((p) => Y(p!.y))
          const ys = nearYs.length > 0 ? nearYs : markerYs
          return placeChartTooltipWithOverflow({
            pointX: selLeftPx,
            avoidTop: Math.min(...ys),
            avoidBottom: Math.max(...ys),
            chartW: w,
            chartH: height,
            tipW: tip.size.w,
            tipH: tip.size.h,
          })
        })()
      : null
  return (
    <div>
      <div ref={ref} className="relative w-full">
        <svg
          width={w}
          height={height}
          onClick={onTap}
          onMouseMove={onMove}
          onMouseLeave={() => setSel(null)}
          onTouchStart={onTouch}
          onTouchMove={onTouch}
          role="img"
          aria-label="Line chart — hover or click a point to see values"
          style={{ display: 'block', touchAction: 'pan-y', cursor: 'crosshair' }}
        >
          <defs>
            <linearGradient id={`${gid}-area`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={series[0]?.color ?? 'var(--chart-value)'} stopOpacity="0.25" />
              <stop offset="100%" stopColor={series[0]?.color ?? 'var(--chart-value)'} stopOpacity="0" />
            </linearGradient>
          </defs>
          {ticks.filter((t) => !(zeroBaseline && t === 0)).map((t) => (
            <g key={t}>
              <line x1={padL} x2={w - padR} y1={Y(t)} y2={Y(t)} stroke="var(--card-border)" strokeWidth="1" />
              <text x={padL - 7} y={Y(t)} textAnchor="end" dominantBaseline="middle" fontSize="10.5" fill="var(--text-muted)">
                {yFmt(t)}
              </text>
            </g>
          ))}
          {zeroBaseline && yMin < 0 && yMax > 0 && (
            <g>
              <line x1={padL} x2={w - padR} y1={Y(0)} y2={Y(0)} stroke="var(--text-muted)" strokeWidth="1.5" />
              <text x={padL - 7} y={Y(0)} textAnchor="end" dominantBaseline="middle" fontSize="10.5" fontWeight="700" fill="var(--text-muted)">
                {yFmt(0)}
              </text>
            </g>
          )}
          {xTicks.map((t, i) => {
            // The highlighted touched date replaces the nearest axis tick
            // instead of drawing over it (they overlapped at phone width).
            if (selX != null && Math.abs(X(t) - X(selX)) < 44) return null
            if (cleanDateAxis) {
              // Clean horizontal: short labels, readable size, ends
              // anchored inside the card so nothing clips.
              const anchor = i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'
              const cx = anchor === 'start' ? padL : anchor === 'end' ? w - padR : Math.min(Math.max(X(t), padL + 24), w - padR - 24)
              return (
                <text key={i} x={cx} y={height - 9} textAnchor={anchor} fontSize="11.5" fill="var(--text-muted)">
                  {(xTickFmt ?? xFmt)(t)}
                </text>
              )
            }
            return (
              <text
                key={i}
                x={Math.min(Math.max(X(t), padL), w - padR)}
                y={height - 8}
                textAnchor={i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'}
                fontSize="10.5"
                fill="var(--text-muted)"
              >
                {(xTickFmt ?? xFmt)(t)}
              </text>
            )
          })}
          {target != null && (
            <g>
              <line x1={padL} x2={w - padR} y1={Y(target)} y2={Y(target)} stroke="var(--chart-benchmark)" strokeWidth="1.5" strokeDasharray="6 4" />
              {targetLabel && (
                <text x={w - padR} y={Y(target) - 5} textAnchor="end" fontSize="10" fontWeight="700" fill="var(--chart-benchmark)">
                  {targetLabel}
                </text>
              )}
            </g>
          )}
          {series.map((s) => {
            if (s.points.length === 0) return null
            if (s.bars) {
              // One bar per day from the zero line. Width follows point
              // spacing: wide readable bars for 1W/1M, thin daily spikes
              // for 1Y+ — same chart, honest density.
              let spacing = w - padL - padR
              for (let i = 1; i < s.points.length; i++) {
                spacing = Math.min(spacing, X(s.points[i].x) - X(s.points[i - 1].x))
              }
              const barW = Math.max(1, Math.min(30, spacing * 0.62))
              return (
                <g key={s.label}>
                  {s.points.map((p) => {
                    const col = s.signSplit
                      ? p.y >= 0
                        ? 'var(--success)'
                        : 'var(--error)'
                      : s.color
                    const top = Math.min(Y(p.y), Y(0))
                    const hgt = Math.max(1, Math.abs(Y(p.y) - Y(0)))
                    return (
                      <rect
                        key={p.x}
                        x={X(p.x) - barW / 2}
                        y={top}
                        width={barW}
                        height={hgt}
                        rx={Math.min(3, barW / 2)}
                        fill={col}
                        opacity={selX == null || selX === p.x ? 1 : 0.72}
                      />
                    )
                  })}
                </g>
              )
            }
            if (s.signSplit) {
              // Split the polyline at zero crossings: green above zero, red
              // below, area filled to the zero line in the matching soft tint.
              const pos = 'var(--success)'
              const neg = 'var(--error)'
              type Seg = { sign: 1 | -1; pts: { x: number; y: number }[] }
              const segs: Seg[] = []
              const push = (sign: 1 | -1, p: { x: number; y: number }) => {
                const last = segs[segs.length - 1]
                if (last && last.sign === sign) last.pts.push(p)
                else segs.push({ sign, pts: [p] })
              }
              for (let i = 0; i < s.points.length; i++) {
                const p = s.points[i]
                if (i > 0) {
                  const q = s.points[i - 1]
                  if ((q.y < 0 && p.y > 0) || (q.y > 0 && p.y < 0)) {
                    const t = Math.abs(q.y) / (Math.abs(q.y) + Math.abs(p.y))
                    const cross = { x: q.x + (p.x - q.x) * t, y: 0 }
                    push(q.y >= 0 ? 1 : -1, cross)
                    push(p.y >= 0 ? 1 : -1, cross)
                  }
                }
                push(p.y >= 0 ? 1 : -1, p)
              }
              return (
                <g key={s.label}>
                  {segs.map((seg, i) => {
                    if (seg.pts.length < 2) return null
                    const line = seg.pts
                      .map((p, j) => `${j === 0 ? 'M' : 'L'}${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`)
                      .join(' ')
                    const area = `${line} L${X(seg.pts[seg.pts.length - 1].x).toFixed(1)},${Y(0)} L${X(seg.pts[0].x).toFixed(1)},${Y(0)} Z`
                    const col = seg.sign >= 0 ? pos : neg
                    return (
                      <g key={i}>
                        {s.area && (
                          <path d={area} fill={seg.sign >= 0 ? 'var(--green-soft)' : 'var(--rose-soft)'} />
                        )}
                        <path
                          d={line}
                          fill="none"
                          stroke={col}
                          strokeWidth="2.5"
                          strokeLinejoin="round"
                          strokeLinecap="round"
                        />
                      </g>
                    )
                  })}
                </g>
              )
            }
            const line = s.points.map((p, i) => `${i === 0 ? 'M' : 'L'}${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join(' ')
            const area = `${line} L${X(s.points[s.points.length - 1].x).toFixed(1)},${Y(yMin)} L${X(s.points[0].x).toFixed(1)},${Y(yMin)} Z`
            return (
              <g key={s.label}>
                {s.area && <path d={area} fill={`url(#${gid}-area)`} />}
                <path
                  d={line}
                  fill="none"
                  stroke={s.color}
                  strokeWidth="2.5"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  strokeDasharray={s.dashed ? '6 4' : undefined}
                />
              </g>
            )
          })}
          {sel != null && selX != null && (
            <g>
              <line x1={X(selX)} x2={X(selX)} y1={padT} y2={height - padB} stroke="var(--text-muted)" strokeWidth="1" strokeDasharray="3 3" />
              {series.map((s, idx) => {
                const p = selPoints[idx]
                if (!p) return null
                const col = s.signSplit ? (p.y >= 0 ? 'var(--success)' : 'var(--error)') : s.color
                return (
                  <g key={s.label}>
                    <circle cx={X(p.x)} cy={Y(p.y)} r="8.5" fill="none" stroke={col} strokeWidth="1.8" />
                    <circle cx={X(p.x)} cy={Y(p.y)} r="4.5" fill={col} stroke="var(--bg-base)" strokeWidth="2" />
                  </g>
                )
              })}
              {cleanDateAxis ? (
                <text
                  x={Math.min(Math.max(X(selX), padL + 26), w - padR - 26)}
                  y={height - 9}
                  textAnchor="middle"
                  fontSize="11.5"
                  fontWeight="800"
                  fill="var(--primary)"
                  stroke="var(--bg-base)"
                  strokeWidth="3.5"
                  paintOrder="stroke"
                >
                  {(xTickFmt ?? xFmt)(selX)}
                </text>
              ) : (
                <text
                  x={Math.min(Math.max(X(selX), padL + 28), w - padR - 28)}
                  y={height - 8}
                  textAnchor="middle"
                  fontSize="10.5"
                  fontWeight="800"
                  fill="var(--primary)"
                  stroke="var(--bg-base)"
                  strokeWidth="3.5"
                  paintOrder="stroke"
                >
                  {(xTickFmt ?? xFmt)(selX)}
                </text>
              )}
            </g>
          )}
        </svg>
        {sel != null && selX != null && selLeftPx != null && tipPos != null && (
          <div
            ref={tip.ref}
            data-chart-tip={tipPos.side}
            className="pointer-events-none absolute z-10 rounded-xl border px-3 py-2 text-xs shadow-lg backdrop-blur-md"
            style={{
              left: tipPos.left,
              top: tipPos.top,
              maxWidth: 240,
              background: 'var(--bg-surface)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text)',
            }}
          >
            <div className="mb-1 font-bold" style={{ color: 'var(--text-primary)' }}>
              {xFmt(selX)}
            </div>
            {series.map((s, idx) => {
              const pt = selPoints[idx]
              if (!pt) return null
              const col = s.signSplit ? (pt.y >= 0 ? 'var(--success)' : 'var(--error)') : s.color
              return (
                <div key={s.label} className="flex items-center justify-between gap-3">
                  <span className="flex min-w-0 items-center gap-1.5" style={{ color: 'var(--text-secondary)' }}>
                    <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: col }} />
                    <span className="truncate">
                      {s.signSplit
                        ? pt.y >= 0
                          ? s.positiveLabel ?? 'Profit'
                          : s.negativeLabel ?? 'Loss'
                        : s.label}
                    </span>
                  </span>
                  <span
                    className="font-semibold tabular-nums"
                    style={{ color: s.signSplit ? col : 'var(--text-primary)' }}
                  >
                    {valFmt(pt.y)}
                  </span>
                </div>
              )
            })}
            {tooltipNote && tooltipNote(selX) && (
              <div className="mt-1 border-t pt-1" style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}>
                {tooltipNote(selX)}
              </div>
            )}
            {showDiff && series.length >= 2 && selPoints[0] && selPoints[1] && (() => {
              const v = selPoints[0].y
              const inv = selPoints[1].y
              const diff = v - inv
              const pctDiff = inv > 0 ? (diff / inv) * 100 : 0
              return (
                <div className="mt-1 flex items-center justify-between gap-3 border-t pt-1" style={{ borderColor: 'var(--border)' }}>
                  <span style={{ color: 'var(--text-secondary)' }}>{diff >= 0 ? 'Profit' : 'Loss'}</span>
                  <span className="font-bold tabular-nums" style={{ color: diff >= 0 ? 'var(--green)' : 'var(--rose)' }}>
                    {diff >= 0 ? '+' : ''}{valFmt(diff)} ({pctDiff >= 0 ? '+' : ''}{pctDiff.toFixed(1)}%)
                  </span>
                </div>
              )
            })()}
          </div>
        )}
      </div>
      <div className="mt-2 flex items-center gap-x-2">
        {series.flatMap((s) =>
          s.signSplit
            ? [
                <span key={`${s.label}-pos`} className="flex min-w-0 flex-1 items-center justify-center gap-1 text-[11px] whitespace-nowrap" style={{ color: 'var(--text-secondary)' }}>
                  <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: 'var(--success)' }} />
                  {s.positiveLegend ? (
                    <>
                      {s.positiveLegend.words}{' '}
                      <strong className="tabular-nums" style={{ color: 'var(--text-primary)' }}>{s.positiveLegend.count}</strong>
                      <span aria-hidden="true">·</span>
                      <strong className="tabular-nums" style={{ color: 'var(--success)' }}>{s.positiveLegend.amount}</strong>
                    </>
                  ) : (
                    `${s.positiveLabel ?? 'Profit'} (> ₹0)`
                  )}
                </span>,
                <span key={`${s.label}-neg`} className="flex min-w-0 flex-1 items-center justify-center gap-1 text-[11px] whitespace-nowrap" style={{ color: 'var(--text-secondary)' }}>
                  <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: 'var(--error)' }} />
                  {s.negativeLegend ? (
                    <>
                      {s.negativeLegend.words}{' '}
                      <strong className="tabular-nums" style={{ color: 'var(--text-primary)' }}>{s.negativeLegend.count}</strong>
                      <span aria-hidden="true">·</span>
                      <strong className="tabular-nums" style={{ color: 'var(--error)' }}>{s.negativeLegend.amount}</strong>
                    </>
                  ) : (
                    `${s.negativeLabel ?? 'Loss'} (< ₹0)`
                  )}
                </span>,
              ]
            : [
                <span key={s.label} className="flex flex-1 items-center justify-center gap-1.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
                  <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: s.color }} />
                  {s.label}
                </span>,
              ],
        )}
      </div>
    </div>
  )
}

export interface DonutSegment {
  label: string
  value: number
  color: string
}

export function DonutChart({
  segments,
  centreLabel,
  centreValue,
  valueFmt,
}: {
  segments: DonutSegment[]
  centreLabel: string
  centreValue: string
  valueFmt: (n: number) => string
}) {
  const [sel, setSel] = useState<number | null>(null)
  useEffect(() => {
    setSel(null)
  }, [segments.length])
  const total = segments.reduce((s, x) => s + x.value, 0)
  const R = 80
  const C = 2 * Math.PI * R
  let offset = 0
  const picked = sel != null ? segments[sel] : null
  return (
    <div className="flex flex-col items-center gap-3 sm:flex-row sm:gap-5">
      <div className="relative shrink-0" style={{ width: 200, height: 200 }}>
        <svg width="200" height="200" viewBox="0 0 200 200" role="img" aria-label="Allocation donut — click a slice to highlight it">
          <circle cx="100" cy="100" r={R} fill="none" stroke="var(--input-bg)" strokeWidth="26" />
          {segments.map((s, i) => {
            const frac = total > 0 ? s.value / total : 0
            const len = Math.max(0, frac * C - (frac > 0 ? 2 : 0))
            const el = (
              <circle
                key={s.label}
                cx="100"
                cy="100"
                r={R}
                fill="none"
                stroke={s.color}
                strokeWidth={sel === null || sel === i ? 26 : 18}
                strokeDasharray={`${len} ${C - len}`}
                strokeDashoffset={-offset}
                transform="rotate(-90 100 100)"
                opacity={sel === null || sel === i ? 1 : 0.3}
                style={{ cursor: 'pointer', transition: 'opacity .2s var(--ease), stroke-width .2s var(--ease)' }}
                onClick={() => setSel(sel === i ? null : i)}
              />
            )
            offset += frac * C
            return el
          })}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-8 text-center">
          <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {picked ? picked.label : centreLabel}
          </span>
          <span className="text-lg font-bold leading-tight" style={{ color: 'var(--text-primary)' }}>
            {picked ? valueFmt(picked.value) : centreValue}
          </span>
          {picked && total > 0 && (
            <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              {((picked.value / total) * 100).toFixed(1)}% of total
            </span>
          )}
        </div>
      </div>
      <ul className="w-full flex-1 space-y-1.5">
        {segments.map((s, i) => (
          <li key={s.label}>
            <button
              onClick={() => setSel(sel === i ? null : i)}
              className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-sm"
              style={{
                background: sel === i ? 'var(--accent-soft)' : 'transparent',
                color: 'var(--text-secondary)',
              }}
            >
              <span className="flex min-w-0 items-center gap-2">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: s.color }} />
                <span className="truncate" style={{ color: 'var(--text-primary)' }}>{s.label}</span>
              </span>
              <span className="shrink-0 font-semibold" style={{ color: 'var(--text-primary)' }}>
                {valueFmt(s.value)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function ProgressRing({
  pct,
  size = 120,
  label,
  sub,
  color = 'var(--chart-value)',
}: {
  pct: number
  size?: number
  label: string
  sub?: string
  color?: string
}) {
  const stroke = 10
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const clamped = Math.max(0, Math.min(100, pct))
  // Animate the ring from 0 to its value on mount (.6s ease-out).
  const [mounted, setMounted] = useState(false)
  useEffect(() => {
    const raf = requestAnimationFrame(() => setMounted(true))
    return () => cancelAnimationFrame(raf)
  }, [])
  const shown = mounted ? clamped : 0
  return (
    <div className="flex flex-col items-center text-center" style={{ width: size }}>
      <div className="relative" style={{ width: size, height: size }}>
        <svg width={size} height={size} role="img" aria-label={`${label}: ${clamped.toFixed(0)} percent complete`}>
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--input-bg)" strokeWidth={stroke} />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={color}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${(shown / 100) * c} ${c}`}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
            style={{ transition: 'stroke-dasharray .6s var(--ease)' }}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center px-2">
          <span className="text-xl font-bold leading-none" style={{ color: 'var(--text-primary)' }}>
            {clamped.toFixed(0)}%
          </span>
          {sub && (
            <span className="mt-1 text-xs leading-tight" style={{ color: 'var(--text-muted)' }}>
              {sub}
            </span>
          )}
        </div>
      </div>
      <span className="mt-2 text-sm font-semibold leading-tight" style={{ color: 'var(--text-primary)' }}>
        {label}
      </span>
    </div>
  )
}

export interface BarGroup {
  label: string
  bars: { label: string; value: number; color: string; pattern?: 'stripes' }[]
}

/** Grouped vertical bars, with a zero line so negative values read clearly. */
export function GroupedBars({
  groups,
  height = 200,
  yFmt,
  tooltipYFmt,
  hideLegend = false,
}: {
  groups: BarGroup[]
  height?: number
  yFmt: (n: number) => string
  tooltipYFmt?: (n: number) => string
  hideLegend?: boolean
}) {
  const { ref, w } = useWidth()
  const patternId = useId().replace(/[^a-zA-Z0-9]/g, '')
  const [sel, setSel] = useState<number | null>(null)
  const tip = useTipSize({ w: 180, h: 80 })
  useOutsideClear(ref, sel != null, () => setSel(null))
  const padL = 46
  const padR = 12
  const padT = 10
  const padB = 26
  const vals = groups.flatMap((g) => g.bars.map((b) => b.value))
  if (groups.length === 0 || vals.length === 0) return null
  let yMax = Math.max(0, ...vals)
  let yMin = Math.min(0, ...vals)
  if (yMax === yMin) {
    yMax += 1
    yMin -= 1
  }
  const Y = (v: number) => padT + (1 - (v - yMin) / (yMax - yMin)) * (height - padT - padB)
  const zeroY = Y(0)
  const slot = (w - padL - padR) / groups.length
  const barCount = Math.max(1, groups[0]?.bars.length ?? 1)
  const single = barCount === 1
  const barGap = slot >= 12 ? 3 : 1
  const barW = single
    ? Math.max(2, Math.min(20, slot - 2))
    : Math.max(2, Math.min(22, (slot - Math.min(8, slot * 0.25) - barGap * (barCount - 1)) / barCount))
  const ticks = niceTicks(yMin, yMax, 3)
  const maxLabels = w < 420 ? 4 : 6
  const labelStep = Math.max(1, Math.ceil(groups.length / maxLabels))
  const selCx = sel != null ? padL + slot * sel + slot / 2 : null
  const tipPos =
    sel != null && groups[sel] && selCx != null
      ? placeChartTooltipWithOverflow({
          pointX: selCx,
          avoidTop: Math.min(...groups[sel].bars.map((b) => Math.min(Y(b.value), zeroY))),
          avoidBottom: Math.max(...groups[sel].bars.map((b) => Math.max(Y(b.value), zeroY))),
          chartW: w,
          chartH: height,
          tipW: tip.size.w,
          tipH: tip.size.h,
        })
      : null
  return (
    <div>
      <div ref={ref} className="relative w-full">
        <svg
          width={w}
          height={height}
          onMouseLeave={() => setSel(null)}
          onPointerMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect()
            const mx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * w
            const idx = Math.floor((mx - padL) / Math.max(1, slot))
            if (idx >= 0 && idx < groups.length) setSel(idx)
          }}
          role="img"
          aria-label="Bar chart — hover or click a month to see values"
          style={{ display: 'block', touchAction: 'pan-y' }}
        >
          <defs>
            <pattern id={patternId} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="6" height="6" fill="transparent" />
              <rect width="3" height="6" fill="var(--surface)" opacity="0.45" />
            </pattern>
          </defs>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={padL} x2={w - padR} y1={Y(t)} y2={Y(t)} stroke="var(--card-border)" strokeWidth="1" />
              <text x={padL - 6} y={Y(t) + 4} textAnchor="end" fontSize="10" fill="var(--text-muted)">
                {yFmt(t)}
              </text>
            </g>
          ))}
          <line x1={padL} x2={w - padR} y1={zeroY} y2={zeroY} stroke="var(--text-muted)" strokeWidth="1.5" />
          {groups.map((g, gi) => {
            const cx = padL + slot * gi + slot / 2
            return (
              <g
                key={g.label}
                onClick={() => setSel(sel === gi ? null : gi)}
                onPointerEnter={(e) => {
                  if (e.pointerType !== 'touch') setSel(gi)
                }}
                style={{ cursor: 'pointer' }}
              >
                {/* Invisible full-height hit target so hovering anywhere in the month column works */}
                <rect x={padL + slot * gi} y={padT} width={slot} height={height - padT - padB} fill="transparent" />
                {g.bars.map((b, bi) => {
                  const totalGroupW = barCount * barW + (barCount - 1) * barGap
                  const x = cx - totalGroupW / 2 + bi * (barW + barGap)
                  const y = b.value >= 0 ? Y(b.value) : zeroY
                  const h = Math.abs(Y(b.value) - zeroY)
                  return (
                    <g key={b.label}>
                      <rect
                        x={x}
                        y={y}
                        width={barW}
                        height={Math.max(h, 1.5)}
                        rx="3"
                        fill={b.color}
                        opacity={sel === null || sel === gi ? 1 : 0.35}
                      />
                      {b.pattern === 'stripes' && (
                        <rect
                          x={x}
                          y={y}
                          width={barW}
                          height={Math.max(h, 1.5)}
                          rx="3"
                          fill={`url(#${patternId})`}
                          opacity={sel === null || sel === gi ? 1 : 0.35}
                        />
                      )}
                    </g>
                  )
                })}
                {(groups.length <= maxLabels || gi % labelStep === 0) && (
                  <text
                    x={cx}
                    y={height - 8}
                    textAnchor={gi === 0 ? 'start' : gi >= groups.length - labelStep ? 'end' : 'middle'}
                    fontSize="10"
                    fill="var(--text-muted)"
                  >
                    {g.label}
                  </text>
                )}
              </g>
            )
          })}
        </svg>
        {sel != null && groups[sel] && selCx != null && tipPos != null && (
          <div
            ref={tip.ref}
            data-chart-tip={tipPos.side}
            className="pointer-events-none absolute z-10 rounded-xl border px-3 py-2 text-xs shadow-lg backdrop-blur-md"
            style={{
              left: tipPos.left,
              top: tipPos.top,
              maxWidth: 240,
              background: 'var(--bg-surface)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            <p className="font-bold">{groups[sel].label}</p>
            {groups[sel].bars.map((b) => (
              <p key={b.label} className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-1.5" style={{ color: 'var(--text-secondary)' }}>
                  <span className="inline-block h-2 w-2 rounded-full" style={{ background: b.color }} />
                  {b.label}
                </span>
                <span className="font-semibold tabular-nums">{(tooltipYFmt ?? yFmt)(b.value)}</span>
              </p>
            ))}
          </div>
        )}
      </div>
      {!hideLegend && (
        <div className="mt-2 flex flex-wrap justify-center gap-x-4 gap-y-1">
          {groups[0]?.bars.map((b) => (
            <span key={b.label} className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
              <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: b.color }} />
              {b.label}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

export interface ProtoLineSeries {
  name: string
  legend?: string
  color: string
  data: number[]
  width?: number
  dash?: boolean
}

export function PrototypeLineChart({
  series,
  rightLabel,
  yMin: optYMin,
  yMax: optYMax,
  yFormat = 'inr',
  xLabels = [],
  tipLabels,
  targetValue,
  targetText,
  endText,
  ariaLabel = 'Line chart',
}: {
  series: ProtoLineSeries[]
  rightLabel?: string
  yMin?: number
  yMax?: number
  yFormat?: 'inr' | 'pct'
  xLabels?: string[]
  tipLabels?: string[]
  targetValue?: number
  targetText?: string
  endText?: string
  ariaLabel?: string
}) {
  const [activeIdx, setActiveIdx] = useState<number | null>(null)
  const wrap = useWidth()
  const tip = useTipSize({ w: 200, h: 78 })
  useOutsideClear(wrap.ref, activeIdx != null, () => setActiveIdx(null))
  const w = Math.max(340, Math.min(wrap.w, 1500))
  const h = w > 700 ? 320 : 196
  const padL = 58
  const padR = 14
  const padT = 20
  const padB = 30
  const all = series.flatMap((s) => s.data)
  if (all.length === 0) return null
  const rawMin = Math.min(...all)
  const rawMax = Math.max(...all)
  const rawSpan = rawMax - rawMin || 1
  const yMin = optYMin !== undefined ? optYMin : rawMin - rawSpan * 0.15
  let yMax = optYMax !== undefined ? optYMax : rawMax + rawSpan * 0.15
  if (yMax <= yMin) yMax = yMin + 1
  const n = Math.max(1, ...series.map((s) => s.data.length))
  const X = (i: number) => padL + (n === 1 ? 0 : (i * (w - padL - padR)) / (n - 1))
  const Y = (v: number) => padT + (1 - (v - yMin) / (yMax - yMin)) * (h - padT - padB)
  const fmtAxis = (v: number) => {
    if (yFormat === 'pct') return `${Math.round(v)}%`
    if (Math.abs(v) >= 1e7) return `₹${(v / 1e7).toFixed(2)} Cr`
    if (Math.abs(v) >= 1e5) return `₹${(v / 1e5).toFixed(2)} L`
    if (Math.abs(v) >= 1000) return `₹${(v / 1000).toFixed(1)}k`
    return `₹${Math.round(v).toLocaleString('en-IN')}`
  }
  const fmtTip = (v: number) =>
    yFormat === 'pct' ? `${Math.round(v)}%` : `₹${Math.round(v).toLocaleString('en-IN')}`
  const tips = tipLabels ?? xLabels
  const segW = (w - padL - padR) / Math.max(1, n - 1)
  const scale = wrap.w / w
  const tipPos =
    activeIdx !== null
      ? (() => {
          const reach = 48 // line immediately beside the point, not the whole tooltip width
          const nearYs = series.flatMap((sr) =>
            sr.data
              .map((v, i) => ({ x: X(i) * scale, y: Y(v) * scale }))
              .filter((p) => Math.abs(p.x - X(activeIdx) * scale) <= reach)
              .map((p) => p.y),
          )
          return placeChartTooltipWithOverflow({
            pointX: X(activeIdx) * scale,
            avoidTop: Math.min(...nearYs),
            avoidBottom: Math.max(...nearYs),
            chartW: wrap.w,
            chartH: h * scale,
            tipW: tip.size.w,
            tipH: tip.size.h,
          })
        })()
      : null
  const scrubTo = (clientX: number) => {
    const el = wrap.ref.current
    if (!el || n === 0) return
    const rect = el.getBoundingClientRect()
    const vx = ((clientX - rect.left) / Math.max(1, rect.width)) * w
    let best = 0
    let bestD = Infinity
    for (let i = 0; i < n; i++) {
      const d = Math.abs(X(i) - vx)
      if (d < bestD) {
        bestD = d
        best = i
      }
    }
    setActiveIdx(best)
  }

  return (
    <>
      <div
        ref={wrap.ref}
        className="gt-chart-wrap"
        style={{ touchAction: 'pan-y' }}
        onMouseLeave={() => setActiveIdx(null)}
        onPointerDown={(e) => scrubTo(e.clientX)}
        onPointerMove={(e) => {
          if (e.pointerType !== 'touch' || e.buttons > 0) scrubTo(e.clientX)
        }}
      >
        <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label={ariaLabel}>
          {[yMin, (yMin + yMax) / 2, yMax].map((v, idx) => {
            const yy = Y(v)
            return (
              <g key={idx}>
                <line x1={padL} y1={yy} x2={w - padR} y2={yy} stroke="var(--border)" strokeWidth="1" />
                <text
                  x={padL - 7}
                  y={yy + 3.5}
                  textAnchor="end"
                  fill="var(--muted)"
                  fontSize="10.5"
                  fontWeight="600"
                >
                  {fmtAxis(v)}
                </text>
              </g>
            )
          })}
          <line x1={padL} y1={padT} x2={padL} y2={h - padB} stroke="var(--border)" strokeWidth="1.2" />
          <line x1={padL} y1={h - padB} x2={w - padR} y2={h - padB} stroke="var(--border)" strokeWidth="1.2" />
          {targetText && targetValue !== undefined && (
            <text
              x={w - padR}
              y={Y(targetValue) - 7}
              textAnchor="end"
              fill="var(--chart-benchmark)"
              fontSize="11"
              fontWeight="800"
            >
              {targetText}
            </text>
          )}
          {series.map((sr, sIdx) => {
            const pts = sr.data.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(' ')
            return (
              <g key={sIdx}>
                <polyline
                  points={pts}
                  fill="none"
                  stroke={sr.color}
                  strokeWidth={sr.width ?? 2.8}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeDasharray={sr.dash ? '6 5' : undefined}
                />
                {sr.data.map((v, i) => (
                  <circle
                    key={i}
                    cx={X(i)}
                    cy={Y(v)}
                    r={activeIdx === i ? 4.6 : 3.4}
                    fill={sr.color}
                    stroke="var(--surface)"
                    strokeWidth="1.4"
                  />
                ))}
              </g>
            )
          })}
          {endText && series[0] && (
            <text
              x={w - padR}
              y={Y(series[0].data[series[0].data.length - 1]) - 9}
              textAnchor="end"
              fill="var(--chart-value)"
              fontSize="11.5"
              fontWeight="800"
            >
              {endText}
            </text>
          )}
          {Array.from({ length: n }).map((_, i) =>
            xLabels[i] ? (
              <text
                key={i}
                x={X(i)}
                y={h - 9}
                textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}
                fill="var(--muted)"
                fontSize="10.5"
                fontWeight="600"
              >
                {xLabels[i]}
              </text>
            ) : null,
          )}
          {activeIdx !== null && (
            <g pointerEvents="none">
              <line
                x1={X(activeIdx)}
                x2={X(activeIdx)}
                y1={padT}
                y2={h - padB}
                stroke="var(--muted)"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
              {series.map((sr, sIdx) => (
                <circle
                  key={sIdx}
                  cx={X(activeIdx)}
                  cy={Y(sr.data[Math.min(activeIdx, sr.data.length - 1)])}
                  r="8.5"
                  fill="none"
                  stroke={sr.color}
                  strokeWidth="1.8"
                />
              ))}
              <text
                x={Math.min(Math.max(X(activeIdx), padL + 30), w - padR - 30)}
                y={h - 9}
                textAnchor="middle"
                fill="var(--primary)"
                fontSize="10.5"
                fontWeight="800"
                stroke="var(--surface)"
                strokeWidth="3.5"
                paintOrder="stroke"
              >
                {tips[activeIdx] ?? ''}
              </text>
            </g>
          )}
          {Array.from({ length: n }).map((_, j) => {
            const rx = Math.max(padL, X(j) - segW / 2)
            const rw = Math.min(w - padR, X(j) + segW / 2) - rx
            const tipLabel = tips[j] ?? `Point ${j + 1}`
            return (
              <rect
                key={j}
                className="gt-chart-hit"
                x={rx}
                y={padT}
                width={rw}
                height={h - padT - padB}
                tabIndex={0}
                role="button"
                aria-label={`${tipLabel}: ${series.map((sr) => `${sr.name} ${fmtTip(sr.data[Math.min(j, sr.data.length - 1)])}`).join(', ')}`}
                onPointerEnter={(e) => {
                  if (e.pointerType !== 'touch') setActiveIdx(j)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    setActiveIdx((cur) => (cur === j ? null : j))
                  }
                }}
              />
            )
          })}
        </svg>
        {activeIdx !== null && tipPos !== null && (
          <div
            ref={tip.ref}
            data-chart-tip={tipPos.side}
            className="gt-chart-tip show"
            style={{ left: tipPos.left, top: tipPos.top, transform: 'none' }}
            role="status"
          >
            <div style={{ fontWeight: 800 }}>{tips[activeIdx] ?? `Point ${activeIdx + 1}`}</div>
            {series.map((sr) => (
              <div key={sr.name}>
                {sr.name}: {fmtTip(sr.data[Math.min(activeIdx, sr.data.length - 1)])}
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="gt-legend">
        {series.map((sr, idx) => (
          <span key={idx}>
            <i style={{ background: sr.color }} />
            {sr.legend ?? sr.name}
          </span>
        ))}
        {rightLabel && <span style={{ marginLeft: 'auto' }}>{rightLabel}</span>}
      </div>
    </>
  )
}
