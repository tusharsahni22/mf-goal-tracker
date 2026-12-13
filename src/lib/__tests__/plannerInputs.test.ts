import { describe, expect, it } from 'vitest'
import {
  DEFAULT_TAKE_HOME,
  FIXED_OUTFLOWS_KEY,
  TAKE_HOME_KEY,
  loadFixedOutflows,
  loadTakeHome,
  parseMoneyInput,
  saveFixedOutflows,
  saveTakeHome,
  type KeyValueStorage,
} from '../plannerInputs'

function fakeStorage(initial: Record<string, string> = {}): KeyValueStorage & {
  data: Record<string, string>
} {
  const data = { ...initial }
  return {
    data,
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      data[k] = v
    },
    removeItem: (k) => {
      delete data[k]
    },
  }
}

describe('parseMoneyInput', () => {
  it('accepts a plain number', () => {
    expect(parseMoneyInput('88000', 'take-home pay')).toEqual({ ok: true, value: 88000 })
  })

  it('accepts commas, rupee sign and spaces', () => {
    expect(parseMoneyInput('₹ 88,000', 'take-home pay')).toEqual({ ok: true, value: 88000 })
    expect(parseMoneyInput('8,500', 'rent + card bills')).toEqual({ ok: true, value: 8500 })
  })

  it('accepts zero (fixed outflows can be none)', () => {
    expect(parseMoneyInput('0', 'rent + card bills')).toEqual({ ok: true, value: 0 })
  })

  it('rejects empty input with a plain error', () => {
    const r = parseMoneyInput('   ', 'take-home pay')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('take-home pay')
  })

  it('rejects negative and non-numeric input', () => {
    expect(parseMoneyInput('-5000', 'take-home pay').ok).toBe(false)
    expect(parseMoneyInput('abc', 'take-home pay').ok).toBe(false)
    expect(parseMoneyInput('88k', 'take-home pay').ok).toBe(false)
  })
})

describe('planner input persistence (shared keys)', () => {
  it('take-home defaults until set, then round-trips through storage', () => {
    const storage = fakeStorage()
    expect(loadTakeHome(storage)).toBe(DEFAULT_TAKE_HOME)
    saveTakeHome(88000, storage)
    expect(storage.data[TAKE_HOME_KEY]).toBe('88000')
    // A fresh load (e.g. after reload, or Money saver / Home reading) sees it.
    expect(loadTakeHome(storage)).toBe(88000)
  })

  it('fixed outflows start unset, round-trip, and clear back to unset', () => {
    const storage = fakeStorage()
    expect(loadFixedOutflows(storage)).toBeNull()
    saveFixedOutflows(8500, storage)
    expect(storage.data[FIXED_OUTFLOWS_KEY]).toBe('8500')
    expect(loadFixedOutflows(storage)).toBe(8500)
    saveFixedOutflows(null, storage)
    expect(loadFixedOutflows(storage)).toBeNull()
  })

  it('ignores corrupt stored values', () => {
    const storage = fakeStorage({ [TAKE_HOME_KEY]: 'oops', [FIXED_OUTFLOWS_KEY]: '-1' })
    expect(loadTakeHome(storage)).toBe(DEFAULT_TAKE_HOME)
    expect(loadFixedOutflows(storage)).toBeNull()
  })
})
