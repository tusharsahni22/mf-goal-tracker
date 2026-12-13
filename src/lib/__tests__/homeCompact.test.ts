import { describe, expect, it } from 'vitest'
import { capHomeRows, combineHomeRows, shortFundName, splitBought, type HomeListRow } from '../homeCompact'

describe('shortFundName (Home lists only)', () => {
  it('strips Direct Plan-Growth Option suffixes', () => {
    expect(shortFundName('HDFC Liquid Fund-Direct Plan-Growth Option')).toBe('HDFC Liquid Fund')
    expect(shortFundName('Parag Parikh Flexi Cap Fund-Direct Plan Growth')).toBe('Parag Parikh Flexi Cap Fund')
    expect(shortFundName('ICICI Prudential Technology Fund-Direct Plan-Growth')).toBe('ICICI Prudential Technology Fund')
    expect(shortFundName('UTI Nifty 50 Index Fund - Direct Plan - Growth Option')).toBe('UTI Nifty 50 Index Fund')
  })

  it('keeps names without plan suffixes intact', () => {
    expect(shortFundName('SBI Gold Fund')).toBe('SBI Gold Fund')
    expect(shortFundName('Recurring Deposit')).toBe('Recurring Deposit')
  })
})

const row = (id: string, name: string, platform: string, amount: number, done: boolean): HomeListRow =>
  ({ id, name, platform, amount, done })

describe('combineHomeRows', () => {
  it('combines same scheme + platform with summed exact amount', () => {
    const combined = combineHomeRows([
      row('a', 'HDFC Liquid Fund-Direct Plan-Growth Option', 'Groww', 4000, true),
      row('b', 'HDFC Liquid Fund-Direct Plan-Growth Option', 'Groww', 2000, true),
      row('c', 'Parag Parikh Flexi Cap Fund-Direct Plan Growth', 'Groww', 1000, true),
      row('d', 'Parag Parikh Flexi Cap Fund-Direct Plan Growth', 'Groww', 1000, true),
    ])
    expect(combined).toHaveLength(2)
    expect(combined[0].shortName).toBe('HDFC Liquid Fund')
    expect(combined[0].amount).toBe(6000)
    expect(combined[0].members).toHaveLength(2)
    expect(combined[1].amount).toBe(2000)
  })

  it('does not combine across platforms', () => {
    const combined = combineHomeRows([
      row('a', 'HDFC Liquid Fund-Direct Plan-Growth Option', 'Groww', 4000, true),
      row('b', 'HDFC Liquid Fund-Direct Plan-Growth Option', 'INDmoney', 2000, true),
    ])
    expect(combined).toHaveLength(2)
  })

  it('group is done only when every member is done', () => {
    const combined = combineHomeRows([
      row('a', 'HDFC Liquid Fund-Direct Plan-Growth Option', 'Groww', 4000, true),
      row('b', 'HDFC Liquid Fund-Direct Plan-Growth Option', 'Groww', 2000, false),
    ])
    expect(combined[0].done).toBe(false)
  })
})

describe('splitBought', () => {
  it('all bought collapses to one summary', () => {
    const combined = combineHomeRows([
      row('a', 'HDFC Liquid Fund-Direct Plan-Growth Option', 'Groww', 4000, true),
      row('b', 'Parag Parikh Flexi Cap Fund-Direct Plan Growth', 'Groww', 1000, true),
    ])
    const split = splitBought(combined)
    expect(split.allBought).toBe(true)
    expect(split.remaining).toHaveLength(0)
    expect(split.boughtAmount).toBe(5000)
  })

  it('partially bought keeps remaining visible, bought collapsed', () => {
    const combined = combineHomeRows([
      row('a', 'HDFC Liquid Fund-Direct Plan-Growth Option', 'Groww', 4000, true),
      row('b', 'Parag Parikh Flexi Cap Fund-Direct Plan Growth', 'Groww', 1000, false),
    ])
    const split = splitBought(combined)
    expect(split.allBought).toBe(false)
    expect(split.remaining.map((r) => r.shortName)).toEqual(['Parag Parikh Flexi Cap Fund'])
    expect(split.boughtAmount).toBe(4000)
  })

  it('empty list is not all-bought', () => {
    expect(splitBought([]).allBought).toBe(false)
  })
})

describe('capHomeRows (Home payday/SIP cap)', () => {
  it('shows at most 3 combined rows; hidden count/amount cover members', () => {
    const combined = combineHomeRows([
      row('a', 'HDFC Liquid Fund-Direct Plan-Growth Option', 'Groww', 4000, false),
      row('b', 'HDFC Liquid Fund-Direct Plan-Growth Option', 'Groww', 3000, false),
      row('c', 'Parag Parikh Flexi Cap Fund-Direct Plan Growth', 'Groww', 1000, false),
      row('d', 'UTI Nifty 50 Index Fund - Direct Plan - Growth Option', 'Groww', 2000, false),
      row('e', 'SBI Gold Fund', 'Groww', 500, false),
      row('f', 'SBI Gold Fund', 'Groww', 700, false),
    ])
    const capped = capHomeRows(combined, 3)
    expect(capped.shown).toHaveLength(3)
    expect(capped.hiddenCount).toBe(2)
    expect(capped.hiddenAmount).toBe(1200)
    // Shown + hidden still adds up to the full list total.
    const shownTotal = capped.shown.reduce((s, g) => s + g.amount, 0)
    expect(shownTotal + capped.hiddenAmount).toBe(11200)
  })

  it('no hidden line when the list fits', () => {
    const combined = combineHomeRows([
      row('a', 'SBI Gold Fund', 'Groww', 500, false),
      row('b', 'Parag Parikh Flexi Cap Fund-Direct Plan Growth', 'Groww', 1000, false),
    ])
    const capped = capHomeRows(combined, 3)
    expect(capped.shown).toHaveLength(2)
    expect(capped.hiddenCount).toBe(0)
    expect(capped.hiddenAmount).toBe(0)
  })
})
