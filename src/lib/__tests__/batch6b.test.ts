import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { fdRdTermsError } from '../assets'
import { countFolios, stripFolioFromTag } from '../folios'
import { MASKED_AMOUNT, MASKED_PCT, maskAmountsInText } from '../masking'
import type { Holding } from '../types'

const src = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

describe('fault 51: hide amounts masks ₹ and money-derived %', () => {
  it('masks amounts in composed strings, incl. signed and short forms', () => {
    expect(maskAmountsInText('Gap to target ₹1,23,456 (target − current value)')).toBe(
      `Gap to target ${MASKED_AMOUNT} (target − current value)`,
    )
    expect(maskAmountsInText('up +₹4,321 at the latest NAV')).not.toContain('4,321')
    expect(maskAmountsInText('needs ₹25,300/mo to reach ₹15.00 L')).not.toMatch(/₹\d/)
  })
  it('masks percentages too — a gain % would reveal the amount relationship', () => {
    const masked = maskAmountsInText('Gain +₹10,000 (+12.5% on invested) · XIRR 14.20%')
    expect(masked).not.toContain('12.5')
    expect(masked).not.toContain('14.20')
    expect(masked).toContain(MASKED_PCT)
  })
  it('keeps names, counts and dates (structure, not money)', () => {
    expect(maskAmountsInText('Marriage is due in February — 13 holdings · 10 folios')).toBe(
      'Marriage is due in February — 13 holdings · 10 folios',
    )
  })
  it('no blur masking remains on Home or Family (blur stays in the a11y tree)', () => {
    expect(src('../../components/Dashboard.tsx')).not.toContain('gt-blur-amt')
    expect(src('../../components/FamilyView.tsx')).not.toContain('gt-blur-amt')
  })
})

describe('fault 52: one folio-count rule', () => {
  const h = (folio: string | undefined, assetType?: Holding['assetType']): Holding =>
    ({ id: folio ?? 'x', name: 'F', folio, assetType, invested: 1, currentValue: 1, snapshotDate: '2026-12-14', source: 'cas' }) as Holding
  it('counts combined comma folios individually, dedupes shared folios', () => {
    expect(countFolios([h('111, 222'), h('222'), h('333')])).toBe(3)
  })
  it('ignores non-MF folio fields (bank account refs are not folios)', () => {
    expect(countFolios([h('111'), h('ACC123', 'bank'), h(undefined)])).toBe(1)
  })
  it('every screen uses countFolios, no inline Set rules remain', () => {
    for (const f of ['../../App.tsx', '../../components/Dashboard.tsx', '../../components/HoldingsTab.tsx']) {
      expect(src(f), f).toContain('countFolios(')
    }
    expect(src('../../App.tsx')).not.toContain('new Set(visibleHoldings')
  })
})

describe('fault 53: folio numbers only on the holding detail screen', () => {
  it('strips folio fragments from list tags', () => {
    expect(stripFolioFromTag('Marriage · flexi core · Folio …1234')).toBe('Marriage · flexi core')
    expect(stripFolioFromTag('Marriage · flexi core')).toBe('Marriage · flexi core')
  })
  it('CAS preview and Family view render no folio number, masked or full', () => {
    expect(src('../../components/CasTab.tsx')).not.toContain('maskedFolio')
    expect(src('../../components/FamilyView.tsx')).not.toContain('maskedFolio')
    expect(src('../../components/FamilyView.tsx')).not.toMatch(/Folio \{/)
  })
})

describe('fault 60: FD/RD terms are entered, never invented', () => {
  it('empty rate or tenure is a plain-words error, nothing saved', () => {
    expect(fdRdTermsError('fd', '', 12)).toMatch(/Enter the FD interest rate/)
    expect(fdRdTermsError('rd', '6.5', 0)).toMatch(/Enter the RD tenure/)
    expect(fdRdTermsError('fd', '0', 12)).toMatch(/interest rate/)
  })
  it('entered terms pass', () => {
    expect(fdRdTermsError('fd', '7.1', 12)).toBeNull()
    expect(fdRdTermsError('rd', '6.5', 24)).toBeNull()
  })
  it('no preset rate/tenure values remain in the forms', () => {
    const holdings = src('../../components/HoldingsTab.tsx')
    expect(holdings).not.toContain("useState('7.1')")
    expect(holdings).not.toContain("setAssetFormRate(asset.id === 'fd' ? '7.1'")
    expect(holdings).not.toContain("setAssetRate('7.0')")
    expect(holdings).toContain("placeholder={asset.id === 'fd' ? 'e.g. 7.1' : 'e.g. 6.5'}")
  })
})

describe('demo banner theme (6A flag)', () => {
  it('no component hardcodes the navy highlight with theme text', () => {
    for (const f of ['../../App.tsx', '../../components/AnalysisTab.tsx']) {
      expect(src(f), f).not.toContain("background: '#192840'")
      expect(src(f), f).toContain("background: 'var(--highlight)'")
    }
  })
  it('highlight token is dark navy in dark theme and pale in light, text flips', () => {
    const css = src('../../index.css')
    const dark = css.slice(css.indexOf(":root[data-theme='dark']"), css.indexOf(":root[data-theme='light']"))
    const light = css.slice(css.indexOf(":root[data-theme='light']"))
    expect(dark).toContain('--highlight: #192840')
    expect(dark).toContain('--text: #F2EFE6')
    expect(light).toMatch(/--highlight: #[0-9a-fA-F]{6}/)
    expect(light).not.toContain('--highlight: #192840')
  })
})
