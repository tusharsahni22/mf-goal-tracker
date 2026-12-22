import { describe, expect, it } from 'vitest'
import { pickAxisTickIndices, profitAxisTickCount } from '../chartAxis'

describe('pickAxisTickIndices (profit chart date axis)', () => {
  it('1W: exactly 3 dates — start, middle, end', () => {
    // A week of NAV days is typically 5-6 points.
    expect(pickAxisTickIndices(6, 3)).toEqual([0, 3, 5])
    expect(pickAxisTickIndices(5, 3)).toEqual([0, 2, 4])
    expect(pickAxisTickIndices(7, 3)).toEqual([0, 3, 6])
  })

  it('1M: 4 evenly spaced dates with gaps between them', () => {
    const idx = pickAxisTickIndices(22, 4)
    expect(idx).toEqual([0, 7, 14, 21])
    // Every gap covers several days — labels are spaced, never crowded.
    for (let i = 1; i < idx.length; i++) {
      expect(idx[i] - idx[i - 1]).toBeGreaterThanOrEqual(7)
    }
  })

  it('3M: 4 evenly spaced dates across the quarter', () => {
    const idx = pickAxisTickIndices(62, 4)
    expect(idx).toEqual([0, 20, 41, 61])
  })

  it('fewer points than ticks: every point, no duplicates', () => {
    expect(pickAxisTickIndices(2, 3)).toEqual([0, 1])
    expect(pickAxisTickIndices(1, 3)).toEqual([0])
    expect(pickAxisTickIndices(0, 3)).toEqual([])
  })

  it('ticks always include first and last point and stay in order', () => {
    for (const n of [3, 4, 9, 15, 30, 90]) {
      for (const k of [3, 4]) {
        const idx = pickAxisTickIndices(n, k)
        expect(idx[0]).toBe(0)
        expect(idx[idx.length - 1]).toBe(n - 1)
        expect([...idx].sort((a, b) => a - b)).toEqual(idx)
        expect(new Set(idx).size).toBe(idx.length)
      }
    }
  })
})


describe('profitAxisTickCount (clean horizontal date axis)', () => {
  it('3 labels in 1W, 4 in 1M/3M', () => {
    expect(profitAxisTickCount('1W')).toBe(3)
    expect(profitAxisTickCount('1M')).toBe(4)
    expect(profitAxisTickCount('3M')).toBe(4)
  })
})
