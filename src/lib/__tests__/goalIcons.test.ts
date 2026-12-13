import { describe, expect, it } from 'vitest'
import { GOAL_ICONS, defaultGoalIconId, goalEmoji, goalIconFor } from '../goalIcons'

describe('goalIcons (prototype set)', () => {
  it('prototype picker set comes first, in prototype order', () => {
    expect(GOAL_ICONS.slice(0, 8).map((i) => i.emoji)).toEqual([
      '🎯', '💍', '🌴', '🛟', '🏠', '🚗', '🧒', '🪙',
    ])
  })

  it('prototype defaults by goal name', () => {
    expect(goalEmoji({ name: 'Sister Marriage' })).toBe('💍')
    expect(goalEmoji({ name: 'Marriage' })).toBe('💍')
    expect(goalEmoji({ name: 'Retirement Fund' })).toBe('🌴')
    expect(goalEmoji({ name: 'Emergency' })).toBe('🛟')
    expect(goalEmoji({ name: 'Short-Term Goal' })).toBe('🎯')
    expect(goalEmoji({ name: 'Child 1' })).toBe('🧒')
    expect(goalEmoji({ name: 'Child 1 — Marriage' })).toBe('🧒')
    expect(goalEmoji({ name: 'Gold Reserve' })).toBe('🪙')
    expect(goalEmoji({ name: 'Home down payment' })).toBe('🏠')
    expect(goalEmoji({ name: 'Car' })).toBe('🚗')
  })

  it('unknown goal falls back to target', () => {
    expect(goalEmoji({ name: 'Something else' })).toBe('🎯')
    expect(defaultGoalIconId('Something else')).toBe('target')
  })

  it('custom chosen icon wins over name default', () => {
    expect(goalEmoji({ name: 'Marriage', icon: 'car' })).toBe('🚗')
    expect(goalIconFor({ name: 'Emergency', icon: 'home' }).id).toBe('home')
  })

  it('existing stored icon ids still resolve (no format change)', () => {
    const oldIds = ['target', 'heart', 'shield', 'briefcase', 'coin', 'family', 'home', 'car', 'plane', 'book', 'gift', 'wallet']
    for (const id of oldIds) {
      expect(goalIconFor({ name: 'X', icon: id }).id).toBe(id)
    }
    expect(goalEmoji({ name: 'X', icon: 'heart' })).toBe('💍')
    expect(goalEmoji({ name: 'X', icon: 'briefcase' })).toBe('🌴')
  })

  it('unknown stored id falls back to name default', () => {
    expect(goalEmoji({ name: 'Marriage', icon: 'nope' })).toBe('💍')
  })
})
