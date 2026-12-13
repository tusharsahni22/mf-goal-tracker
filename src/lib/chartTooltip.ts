/**
 * Chart tooltip placement (owner, 14 Dec 2026: "cant able to see the line
 * on graph" — the tooltip sat ON the touched point and hid both markers).
 *
 * Standing rule (12 Dec 2026): the tooltip must never cover the touched
 * point, its ringed markers, or the nearby line. Callers pass the vertical
 * span to avoid (`avoidTop`/`avoidBottom`): the marker extremes widened to
 * the highest/lowest line point near the touch, so a steep line segment
 * beside the point is not covered either. Placement prefers above that
 * span, then below it, then beside the point — whichever keeps the whole
 * tooltip inside the chart. Only when the chart is physically too small
 * for the tooltip on every side does it fall back to the roomiest side,
 * clamped inside the chart.
 */

export interface ChartTipInput {
  /** X of the touched point, px in chart coordinates. */
  pointX: number
  /** Topmost Y the tooltip must clear (markers + nearby line), px. */
  avoidTop: number
  /** Bottommost Y the tooltip must clear, px. */
  avoidBottom: number
  chartW: number
  chartH: number
  tipW: number
  tipH: number
  /** Clear space between tooltip and the avoided span. Default 14. */
  gap?: number
  /** Minimum distance from chart edges. Default 8. */
  margin?: number
  /** Ringed-marker radius the tooltip must also clear sideways. Default 9. */
  markerR?: number
}

export interface ChartTipPlacement {
  left: number
  top: number
  side: 'above' | 'below' | 'left' | 'right'
  /** False when no side fits inside the given bounds (chart too small for
   *  the tooltip around a mid-chart point). Callers then retry with bounds
   *  expanded into the card padding so the point still stays visible. */
  fits: boolean
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi))

export function placeChartTooltip(input: ChartTipInput): ChartTipPlacement {
  const { pointX, avoidTop, avoidBottom, chartW, chartH, tipW, tipH } = input
  const gap = input.gap ?? 14
  const margin = input.margin ?? 8
  const markerR = input.markerR ?? 9

  const centredLeft = clamp(pointX - tipW / 2, margin, chartW - margin - tipW)
  const centredTop = clamp(
    (avoidTop + avoidBottom) / 2 - tipH / 2,
    margin,
    chartH - margin - tipH,
  )

  const above: ChartTipPlacement = { left: centredLeft, top: avoidTop - gap - tipH, side: 'above', fits: false }
  const below: ChartTipPlacement = { left: centredLeft, top: avoidBottom + gap, side: 'below', fits: false }
  const right: ChartTipPlacement = {
    left: pointX + markerR + gap,
    top: centredTop,
    side: 'right',
    fits: false,
  }
  const left: ChartTipPlacement = {
    left: pointX - markerR - gap - tipW,
    top: centredTop,
    side: 'left',
    fits: false,
  }

  const fits = (p: ChartTipPlacement) =>
    p.left >= margin - 0.5 &&
    p.top >= margin - 0.5 &&
    p.left + tipW <= chartW - margin + 0.5 &&
    p.top + tipH <= chartH - margin + 0.5

  // Above first (reads naturally), then below, then the roomier side.
  const sides = pointX < chartW / 2 ? [right, left] : [left, right]
  for (const candidate of [above, below, ...sides]) {
    if (fits(candidate)) return { ...candidate, fits: true }
  }

  // Chart too small on every side: take the side with the most room and
  // clamp inside the chart, shifted as far from the point as possible.
  const room = {
    above: avoidTop - gap,
    below: chartH - avoidBottom - gap,
    right: chartW - pointX - markerR - gap,
    left: pointX - markerR - gap,
  }
  const best = (Object.keys(room) as ChartTipPlacement['side'][]).sort(
    (a, b) => room[b] - room[a],
  )[0]
  const base = { above, below, right, left }[best]
  return {
    side: best,
    fits: false,
    left: clamp(base.left, margin, chartW - margin - tipW),
    top: clamp(base.top, margin, chartH - margin - tipH),
  }
}

/**
 * Place inside the chart if possible; otherwise expand the bounds
 * vertically into the surrounding card (title/legend area) so a mid-chart
 * point with a tall tooltip still stays uncovered. The tooltip may then
 * overlap the legend while inspecting — never the point or markers.
 */
export function placeChartTooltipWithOverflow(
  input: ChartTipInput,
  overflowY = 64,
): ChartTipPlacement {
  const strict = placeChartTooltip(input)
  if (strict.fits) return strict
  const expanded = placeChartTooltip({
    ...input,
    chartH: input.chartH + overflowY * 2,
    avoidTop: input.avoidTop + overflowY,
    avoidBottom: input.avoidBottom + overflowY,
  })
  return { ...expanded, top: expanded.top - overflowY }
}
