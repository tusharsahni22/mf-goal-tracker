import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  HOLDINGS_ACCORDION_DEFAULT,
  mfSeeAllLabel,
  mfVisibleCount,
  parseHoldingsAccordionState,
  protectionAccordionSummary,
} from '../holdingsAccordion'
import type { InsurancePolicy } from '../types'

const policy = (patch: Partial<InsurancePolicy>): InsurancePolicy => ({
  id: 'p1',
  type: 'term',
  insurer: 'Sample Life',
  cover: 10000000,
  ...patch,
})

describe('holdings accordions', () => {
  it('Protection closed + MF top-4 preview by default — 20 funds cannot bury sections below', () => {
    expect(HOLDINGS_ACCORDION_DEFAULT).toEqual({ protection: false, mfSeeAll: false })
    expect(parseHoldingsAccordionState(null)).toEqual(HOLDINGS_ACCORDION_DEFAULT)
    expect(parseHoldingsAccordionState('not json')).toEqual(HOLDINGS_ACCORDION_DEFAULT)
  })

  it('remembers Protection + See-all choices, ignores junk and old mf/other keys', () => {
    expect(parseHoldingsAccordionState('{"protection":true,"mfSeeAll":true}')).toEqual({
      protection: true,
      mfSeeAll: true,
    })
    // Junk values fall back to defaults; old mf/other keys no longer fold anything.
    expect(parseHoldingsAccordionState('{"mf":false,"other":false,"mfSeeAll":"all"}')).toEqual(
      HOLDINGS_ACCORDION_DEFAULT,
    )
    expect(parseHoldingsAccordionState('{"mf":true,"other":false,"protection":false}').mfSeeAll).toBe(false)
  })


  it('See-all preview shows top 4 until expanded', () => {
    expect(mfVisibleCount(20, false)).toBe(4)
    expect(mfVisibleCount(20, true)).toBe(20)
    expect(mfVisibleCount(3, false)).toBe(3)
    expect(mfSeeAllLabel(20, false)).toBe('See all 20 funds')
    expect(mfSeeAllLabel(20, true)).toBe('Show less')
  })


  it('Protection closed summary: no policies', () => {
    expect(protectionAccordionSummary([], '2026-12-24')).toEqual({
      text: 'No policies added',
      warning: null,
    })
  })

  it('Protection closed summary: term cover + health renewal, warning pill data', () => {
    const s = protectionAccordionSummary(
      [
        policy({ id: 't', type: 'term', cover: 10000000, renewalDate: '2027-06-01' }),
        policy({ id: 'h', type: 'health', cover: 1000000, renewalDate: '2027-01-05' }),
      ],
      '2026-12-24',
    )
    expect(s.text).toContain('Term ₹1 Cr')
    expect(s.text).toContain('Health renewal in 12 days')
    expect(s.warning).toBe('Renewal due')
  })

  it('Protection expired warns even while closed', () => {
    const s = protectionAccordionSummary(
      [policy({ type: 'health', cover: 1000000, renewalDate: '2026-12-20' })],
      '2026-12-24',
    )
    expect(s.warning).toBe('Health expired')
    expect(s.text).toContain('Health expired')
  })
})

describe('protection read-only in Holdings, managed in Money Saver (source guards)', () => {
  const src = (rel: string) => readFileSync(join(process.cwd(), 'src', rel), 'utf8')

  it('Holdings renders Protection read-only and redirects taps to Money Saver', () => {
    const holdings = src('components/HoldingsTab.tsx')
    expect(holdings).toContain('mode="readonly"')
    expect(holdings).toContain('onManageInMoneySaver={onManageProtection}')
    expect(holdings).not.toContain('onUpdatePolicies')
  })

  it('section order is existing Other assets → Mutual funds → Protection last', () => {
    const holdings = src('components/HoldingsTab.tsx')
    const other = holdings.indexOf('aria-label="Other assets"')
    const mf = holdings.indexOf('aria-label="Mutual funds"')
    const protection = holdings.indexOf('id="protection"')
    expect(other).toBeGreaterThan(-1)
    expect(mf).toBeGreaterThan(other)
    expect(protection).toBeGreaterThan(mf)
  })

  it('v5: Other assets always open no accordion, See-all pill on MF heading, Protection accordion', () => {
    const holdings = src('components/HoldingsTab.tsx')
    const css = src('index.css')
    expect(holdings).toContain('gt-sec-head-btn') // Protection heading only
    expect(holdings).toContain('gt-asset-head')
    expect(holdings).toContain('Swipe left for more')
    // Other assets / MF never fold.
    expect(holdings).not.toContain("toggleAccordion('other')")
    expect(holdings).not.toContain("toggleAccordion('mf')")
    expect(holdings).toContain("toggleAccordion('protection')")
    // See all lives on the MF heading line, not as a row under the funds.
    expect(holdings).toContain('gt-see-all-head')
    expect(holdings).not.toContain('className="gt-see-all"')
    expect(holdings.indexOf('gt-see-all-head')).toBeLessThan(
      holdings.indexOf('mfSeeAll && holdings.length > 0'),
    )
    expect(holdings).toContain('mfSeeAll && holdings.length > 0')
    expect(holdings).toContain('mfSeeAll && activeHoldings.length > 0')
    // v3 separator redesign gone; live heading CSS untouched.
    expect(css).not.toContain('.gt-holdings-accordion')
    expect(css).toContain('.gt-sec-head h3::before')
    expect(css).toContain('.gt-sec-head-btn')
    expect(css).toContain('.gt-see-all-head')
    expect(css).not.toContain('.gt-see-all {')
  })

  it('Money Saver hosts manage mode and Safety net is always expandable', () => {
    const saver = src('components/MoneySaverTab.tsx')
    expect(saver).toContain('mode="manage"')
    expect(saver).toContain('alwaysExpandable')
    expect(saver).not.toContain('Add policy in Holdings')
  })

  it('App deep-links policy taps to Money Saver, never Holdings', () => {
    const app = src('App.tsx')
    expect(app).toContain("goTab('saver', 'primary')")
    expect(app).not.toContain('protectionAddNonce')
  })
})
