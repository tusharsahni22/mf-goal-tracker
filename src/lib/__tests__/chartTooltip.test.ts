import { describe, expect, it } from 'vitest'
import { placeChartTooltip, placeChartTooltipWithOverflow } from '../chartTooltip'

// Fund-detail Growth & P/L chart at 390px: ~350px wide, 200px tall,
// tooltip with date + Value + Invested + Profit ≈ 190×96.
const base = { chartW: 350, chartH: 200, tipW: 190, tipH: 96 }

describe('placeChartTooltip', () => {
  it('point near the top → tooltip below the markers', () => {
    const p = placeChartTooltip({ ...base, pointX: 175, avoidTop: 30, avoidBottom: 55 })
    expect(p.side).toBe('below')
    expect(p.top).toBeGreaterThanOrEqual(55 + 14)
  })

  it('point near the bottom → tooltip above the markers', () => {
    const p = placeChartTooltip({ ...base, pointX: 175, avoidTop: 150, avoidBottom: 175 })
    expect(p.side).toBe('above')
    expect(p.top + base.tipH).toBeLessThanOrEqual(150 - 14)
  })

  it('mid-chart point with room above → above, clear of both markers', () => {
    // The 14 Dec screenshot case: Value marker high, Invested lower.
    const p = placeChartTooltip({ ...base, pointX: 175, avoidTop: 118, avoidBottom: 140 })
    expect(p.side).toBe('above')
    expect(p.top + base.tipH).toBeLessThanOrEqual(118 - 14)
  })

  it('point at the left edge → tooltip clamped inside, not off-chart', () => {
    const p = placeChartTooltip({ ...base, pointX: 52, avoidTop: 130, avoidBottom: 150 })
    expect(p.left).toBeGreaterThanOrEqual(8)
    expect(p.left + base.tipW).toBeLessThanOrEqual(base.chartW - 8)
  })

  it('point at the right edge → tooltip flips/clamps inside', () => {
    const p = placeChartTooltip({ ...base, pointX: 330, avoidTop: 130, avoidBottom: 150 })
    expect(p.left + base.tipW).toBeLessThanOrEqual(base.chartW - 8)
    expect(p.left).toBeGreaterThanOrEqual(8)
  })

  it('markers spanning most of the height → tooltip goes beside the point', () => {
    const p = placeChartTooltip({
      chartW: 350,
      chartH: 200,
      tipW: 150,
      tipH: 80,
      pointX: 90,
      avoidTop: 40,
      avoidBottom: 165,
    })
    expect(p.side).toBe('right')
    expect(p.left).toBeGreaterThanOrEqual(90 + 9 + 14)
  })

  it('dead-centre point with a tall tooltip reports fits=false in-chart', () => {
    const p = placeChartTooltip({ ...base, pointX: 175, avoidTop: 88, avoidBottom: 114 })
    expect(p.fits).toBe(false)
    const q = placeChartTooltipWithOverflow({ ...base, pointX: 175, avoidTop: 88, avoidBottom: 114 })
    expect(q.fits).toBe(true)
    // Clear of the markers: fully above or fully below the avoided span.
    expect(q.top + base.tipH <= 88 - 14 || q.top >= 114 + 14).toBe(true)
  })

  it('tooltip rect never intersects the point + marker ring, across the chart', () => {
    const markerR = 9
    for (let pointX = 46; pointX <= 338; pointX += 24) {
      for (let top = 16; top <= 170; top += 18) {
        const avoidBottom = Math.min(184, top + 26)
        const p = placeChartTooltipWithOverflow({ ...base, pointX, avoidTop: top, avoidBottom })
        const intersects =
          p.left < pointX + markerR &&
          p.left + base.tipW > pointX - markerR &&
          p.top < avoidBottom + markerR &&
          p.top + base.tipH > top - markerR
        expect(intersects, `pointX=${pointX} top=${top} -> ${JSON.stringify(p)}`).toBe(false)
        expect(p.left).toBeGreaterThanOrEqual(8)
        expect(p.left + base.tipW).toBeLessThanOrEqual(base.chartW - 8)
        // Vertically inside the chart, or overflowing into the card only.
        expect(p.top).toBeGreaterThanOrEqual(-64)
        expect(p.top + base.tipH).toBeLessThanOrEqual(base.chartH + 64)
      }
    }
  })

  it('small NAV chart (180px tall, 2-line tooltip) still clears the point', () => {
    const p = placeChartTooltip({
      chartW: 350,
      chartH: 180,
      tipW: 170,
      tipH: 64,
      pointX: 175,
      avoidTop: 60,
      avoidBottom: 60,
    })
    expect(p.side).toBe('below')
    expect(p.top).toBeGreaterThanOrEqual(60 + 14)
  })
})
