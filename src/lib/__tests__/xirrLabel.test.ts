import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { xirrLabel, xirrPctLabel } from '../xirrLabel'

describe('XIRR labelling — nominal primary, real secondary, scope stated', () => {
  it('liquid-fund case: 6.8% nominal headlines, 2.3% real follows', () => {
    expect(xirrLabel({ nominal: 0.068, real: 0.023, scope: 'this holding' })).toBe(
      'XIRR 6.8% p.a. (real 2.3% after inflation) · this holding',
    )
  })
  it('never real-only: missing nominal shows a dash, not the real figure', () => {
    expect(xirrLabel({ nominal: null, real: 0.023, scope: 'this holding' })).toBe(
      'XIRR — · this holding',
    )
  })
  it('nominal-only (CAS snapshot) still labels p.a. and scope', () => {
    expect(xirrPctLabel({ nominalPct: 8.43, scope: 'portfolio', decimals: 2 })).toBe(
      'XIRR 8.43% p.a. · portfolio',
    )
  })
  it('no surface renders the old real-only labels', () => {
    const files = [
      'src/components/HoldingsTab.tsx',
      'src/components/GoalsTab.tsx',
      'src/components/MoreTab.tsx',
      'src/components/MoneySaverTab.tsx',
      'src/components/NotificationsSheet.tsx',
      'src/App.tsx',
    ]
    for (const f of files) {
      const s = readFileSync(f, 'utf8')
      expect(s, f).not.toContain('· this holding · real')
      expect(s, f).not.toContain('Goal XIRR (real, after inflation)')
      expect(s, f).not.toContain('(real, after inflation)')
      expect(s, f).not.toContain('Return after inflation')
    }
  })
})
