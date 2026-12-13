import { describe, expect, it } from 'vitest'
import { riskVerdict } from '../riskVerdict'

describe('riskVerdict', () => {
  it('labels Tushar’s current funds from their live figures', () => {
    // SBI Gold, Quant Small Cap, ICICI Technology, UTI Nifty 50 (13 Dec 2026)
    expect(riskVerdict(18.6, -31.6)?.band).toBe('very-jumpy')
    expect(riskVerdict(18.6, -25.2)?.band).toBe('very-jumpy')
    expect(riskVerdict(17.4, -29.1)?.band).toBe('very-jumpy')
    expect(riskVerdict(13.9, -15.9)?.band).toBe('jumpy')
  })

  it('treats band boundaries as belonging to the jumpier band', () => {
    expect(riskVerdict(17, -10)?.band).toBe('very-jumpy') // exactly 17% vol
    expect(riskVerdict(10, -25)?.band).toBe('very-jumpy') // exactly −25% drawdown
    expect(riskVerdict(13, -10)?.band).toBe('jumpy') // exactly 13% vol
    expect(riskVerdict(10, -15)?.band).toBe('jumpy') // exactly −15% drawdown
    expect(riskVerdict(5, -2)?.band).toBe('moderate') // exactly 5% vol
  })

  it('keeps just-below-boundary funds in the calmer band', () => {
    expect(riskVerdict(16.9, -24.9)?.band).toBe('jumpy')
    expect(riskVerdict(12.9, -14.9)?.band).toBe('moderate')
    expect(riskVerdict(4.9, -1)?.band).toBe('calm')
  })

  it('lets either figure push a fund into a jumpier band', () => {
    expect(riskVerdict(8, -30)?.band).toBe('very-jumpy') // calm vol, deep fall
    expect(riskVerdict(20, -5)?.band).toBe('very-jumpy') // jumpy vol, shallow fall
    expect(riskVerdict(6, -16)?.band).toBe('jumpy')
  })

  it('calls a liquid fund calm', () => {
    const v = riskVerdict(0.5, -0.1)
    expect(v?.band).toBe('calm')
    expect(v?.label).toBe('Calm — safe for near goals')
    expect(v?.tone).toBe('green')
  })

  it('returns the exact approved labels and tones', () => {
    expect(riskVerdict(18, -30)).toEqual({
      band: 'very-jumpy',
      label: 'Very jumpy — long goals only (3+ years)',
      tone: 'red',
    })
    expect(riskVerdict(14, -16)).toEqual({
      band: 'jumpy',
      label: 'Jumpy — goals 2+ years away',
      tone: 'amber',
    })
    expect(riskVerdict(9, -8)).toEqual({
      band: 'moderate',
      label: 'Moderate — goals 1+ year away',
      tone: 'neutral',
    })
  })

  it('returns null when there is not enough data to judge', () => {
    expect(riskVerdict(null, null)).toBeNull()
    expect(riskVerdict(undefined, undefined)).toBeNull()
    expect(riskVerdict(null, -3)).toBeNull() // shallow fall alone ≠ calm
    expect(riskVerdict(Number.NaN, Number.NaN)).toBeNull()
  })

  it('still judges from drawdown alone when volatility is missing', () => {
    expect(riskVerdict(null, -31.6)?.band).toBe('very-jumpy')
    expect(riskVerdict(null, -15.9)?.band).toBe('jumpy')
  })
})
