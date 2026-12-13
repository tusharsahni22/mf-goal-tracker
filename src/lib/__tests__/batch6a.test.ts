import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CHART_COLORS } from '../charts'
import { menuShouldFlipUp, nearestCardIndex } from '../uiGuards'

const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8')

function themeBlock(theme: 'dark' | 'light'): string {
  const start = css.indexOf(`:root[data-theme='${theme}']`)
  expect(start).toBeGreaterThan(-1)
  return css.slice(start, css.indexOf('\n}', start))
}

function token(block: string, name: string): string {
  const m = block.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`))
  expect(m, name).toBeTruthy()
  return m![1]
}

function luminance(hex: string): number {
  const rgb = [0, 2, 4].map((i) => parseInt(hex.slice(1 + i, 3 + i), 16) / 255)
  const lin = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

describe('Batch 6A chart colours', () => {
  const surfaces = { dark: '#101F38', light: '#ffffff' } as const
  const series = [
    '--chart-invested',
    '--chart-withdrawn',
    '--chart-value',
    '--chart-benchmark',
    '--chart-equity',
    '--chart-safe',
    '--chart-gold',
    '--chart-low',
    '--chart-high',
    '--chart-muted-line',
  ]

  for (const theme of ['dark', 'light'] as const) {
    it(`${theme}: every series colour is >=4.5:1 on the card surface`, () => {
      const block = themeBlock(theme)
      for (const name of series) {
        expect(contrast(token(block, name), surfaces[theme]), name).toBeGreaterThanOrEqual(4.5)
      }
    })

    it(`${theme}: categorical palette is >=4.5:1 and all distinct`, () => {
      const block = themeBlock(theme)
      const cats = Array.from({ length: 10 }, (_, i) => token(block, `--chart-cat-${i + 1}`))
      for (const c of cats) expect(contrast(c, surfaces[theme])).toBeGreaterThanOrEqual(4.5)
      expect(new Set(cats.map((c) => c.toLowerCase())).size).toBe(10)
    })

    it(`${theme}: Invested and Withdrawn are clearly different colours`, () => {
      const block = themeBlock(theme)
      const inv = token(block, '--chart-invested')
      const wd = token(block, '--chart-withdrawn')
      expect(inv.toLowerCase()).not.toBe(wd.toLowerCase())
      // Not two near-identical reds (the light-theme bug: #d52b1e vs
      // #dc2626, RGB distance ~12). Teal vs amber is >150 in both themes.
      const rgb = (h: string) => [0, 2, 4].map((i) => parseInt(h.slice(1 + i, 3 + i), 16))
      const [a, b] = [rgb(inv), rgb(wd)]
      const dist = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
      expect(dist).toBeGreaterThan(150)
    })
  }

  it('CHART_COLORS uses theme tokens, not fixed hexes', () => {
    expect(CHART_COLORS).toHaveLength(10)
    for (const c of CHART_COLORS) expect(c).toMatch(/^var\(--chart-cat-\d+\)$/)
  })

  it('toggle ON is navy #1D3358 in both themes; OFF knob is muted, not white', () => {
    for (const theme of ['dark', 'light'] as const) {
      const block = themeBlock(theme)
      expect(token(block, '--toggle-on').toLowerCase()).toBe('#1d3358')
      expect(token(block, '--toggle-off-knob').toLowerCase()).not.toBe('#ffffff')
    }
  })

  it('disabled tokens differ from the primary action colour in both themes', () => {
    for (const theme of ['dark', 'light'] as const) {
      const block = themeBlock(theme)
      expect(token(block, '--disabled-bg').toLowerCase()).not.toBe(token(block, '--primary').toLowerCase())
      expect(contrast(token(block, '--disabled-text'), token(block, '--disabled-bg'))).toBeGreaterThanOrEqual(4.5)
    }
  })
})

describe('Batch 6A menu flip + carousel dots (fault 56/57)', () => {
  it('flips up only when the menu would pass the bottom limit', () => {
    expect(menuShouldFlipUp(700, 800, 150)).toBe(true)
    expect(menuShouldFlipUp(600, 800, 150)).toBe(false)
    expect(menuShouldFlipUp(650, 800, 150)).toBe(false)
  })

  it('nearest card wins, including the last card at max scroll', () => {
    const offsets = [20, 333, 646, 959, 1272, 1585]
    expect(nearestCardIndex(offsets, 0, 20)).toBe(0)
    expect(nearestCardIndex(offsets, 313, 20)).toBe(1)
    expect(nearestCardIndex(offsets, 900, 20)).toBe(3)
    // Max scroll is short of the last snap point; last dot must still light.
    expect(nearestCardIndex(offsets, 1516, 20)).toBe(5)
    expect(nearestCardIndex([], 0, 20)).toBe(0)
  })
})
