import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { holdingDetailMirrorAction, type NavEntry } from '../navHistory'

const src = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

// 23 Dec 2026 owner report: first tap on a fund in the Latest NAV
// change sheet landed back on Home; second tap opened the fund.
// Sequence: sheet tap navigates to { holdings, holdingId } before
// HoldingsTab ever mounted; its mount mirror report (null) was read
// as a detail close and history.back() returned to Home.
describe('first-tap fund navigation (23 Dec 2026)', () => {
  const detailEntry: NavEntry = { tab: 'holdings', holdingId: 'h1' }

  it('mount mirror report (null, nothing mirrored open) never goes back', () => {
    expect(holdingDetailMirrorAction(detailEntry, null, null)).toBe('none')
  })

  it('focus-open mirror report for the navigated fund needs no new entry', () => {
    expect(holdingDetailMirrorAction(detailEntry, null, 'h1')).toBe('none')
  })

  it('genuine close after a mirrored-open detail goes back one entry', () => {
    expect(holdingDetailMirrorAction(detailEntry, 'h1', null)).toBe('back')
  })

  it('opening a different fund from the list pushes its detail entry', () => {
    expect(holdingDetailMirrorAction({ tab: 'holdings' }, null, 'h2')).toBe('navigate')
    expect(holdingDetailMirrorAction(detailEntry, 'h1', 'h2')).toBe('navigate')
  })

  it('mirror reports on other tabs never move history', () => {
    expect(holdingDetailMirrorAction({ tab: 'dashboard' }, null, null)).toBe('none')
    expect(holdingDetailMirrorAction({ tab: 'dashboard' }, 'h1', null)).toBe('none')
  })

  it('full first-tap sequence: sheet -> detail -> Back -> Home, no bounce', () => {
    // Tap in sheet: entry pushed, tab mounts, mount report null.
    let mirrored: string | null = null
    expect(holdingDetailMirrorAction(detailEntry, mirrored, null)).toBe('none')
    // Focus effect opens the fund; mirror reports it.
    expect(holdingDetailMirrorAction(detailEntry, mirrored, 'h1')).toBe('none')
    mirrored = 'h1'
    // User closes detail / Back: genuine close pops to previous entry.
    expect(holdingDetailMirrorAction(detailEntry, mirrored, null)).toBe('back')
  })

  it('HoldingsTab skips the mount mirror report; App uses the predicate', () => {
    const holdings = src('../../components/HoldingsTab.tsx')
    expect(holdings).toContain('detailMirrorMountedRef')
    const app = src('../../App.tsx')
    expect(app).toContain('holdingDetailMirrorAction(cur, mirroredOpenId, holdingId)')
  })
})
