/**
 * X-axis tick selection for date charts.
 *
 * Ticks are picked from the actual data points (never interpolated dates
 * that may not exist in the series, e.g. weekends), evenly spaced from
 * first to last point inclusive. The owner chose clean horizontal dates:
 * exactly 3 in the 1W profit view (start / middle / end) and 4 spaced-out
 * dates for 1M / 3M, so they never crowd each other.
 */
export function pickAxisTickIndices(pointCount: number, tickCount: number): number[] {
  if (pointCount <= 0 || tickCount <= 0) return []
  if (tickCount === 1 || pointCount === 1) return [0]
  if (pointCount <= tickCount) {
    return Array.from({ length: pointCount }, (_, i) => i)
  }
  const indices: number[] = []
  for (let i = 0; i < tickCount; i++) {
    const idx = Math.round((i * (pointCount - 1)) / (tickCount - 1))
    if (indices[indices.length - 1] !== idx) indices.push(idx)
  }
  return indices
}

/** Clean horizontal date labels for the Profit chart: 3 in 1W, 4 in 1M/3M. */
export function profitAxisTickCount(range: string): number {
  return range === '1W' ? 3 : 4
}
