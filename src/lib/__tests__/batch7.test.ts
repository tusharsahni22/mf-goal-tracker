import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { resolveHomeFilter, toggleHomeFilter } from '../homeFilter'
import { isHarvestReminderDue, nextMarchFirst } from '../harvestReminder'
import { buildNotifications } from '../../components/NotificationsSheet'
import { overCapHoldings } from '../buckets'
import type { Bucket, Holding } from '../types'
import { normalizeAppState } from '../store'
import { backNavEntry, isRootNavEntry, tapTabRoot, type NavEntry } from '../navHistory'

const src = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const exists = (rel: string) => existsSync(new URL(rel, import.meta.url))

const goals = [{ id: 'retirement' }, { id: 'sister' }]

describe('fault 62 — Home goal filter can always be cleared', () => {
  it('null (All goals) stays null — no retirement fallback trap', () => {
    expect(resolveHomeFilter(null, goals)).toBeNull()
  })
  it('a live selection is kept; a deleted selection clears to All goals', () => {
    expect(resolveHomeFilter('sister', goals)).toBe('sister')
    expect(resolveHomeFilter('deleted-goal', goals)).toBeNull()
    expect(resolveHomeFilter('retirement', [])).toBeNull()
  })
  it('chip taps: select, switch, tap selected again clears, All goals clears', () => {
    expect(toggleHomeFilter(null, 'retirement')).toBe('retirement')
    expect(toggleHomeFilter('retirement', 'sister')).toBe('sister')
    expect(toggleHomeFilter('retirement', 'retirement')).toBeNull()
    expect(toggleHomeFilter('sister', null)).toBeNull()
    expect(toggleHomeFilter(null, null)).toBeNull()
  })
  it('clearing persists: stored selection removed, chips visible on Home', () => {
    const app = src('../../App.tsx')
    expect(app).toContain("localStorage.removeItem('mf-goal-tracker-selected-goal')")
    expect(app).toContain('resolveHomeFilter(selectedGoalId, state.goals)')
    const dash = src('../../components/Dashboard.tsx')
    expect(dash).toContain('Home shows:')
    expect(dash).toContain('showAll')
    // Insight/due-soon taps navigate; they never silently set the filter.
    expect(app).not.toContain('onOpenGoal={(id) => setSelectedGoalId(id)}')
  })
  it('no compute-without-render cards or NAV-history fetch left on Home', () => {
    const dash = src('../../components/Dashboard.tsx')
    expect(dash).not.toContain('useNavHistories')
    // buyDoneRev void is a re-render trigger, not a discarded computation.
    expect(dash).not.toMatch(/void (?!buyDoneRev)[a-zA-Z]/)
  })
})

describe('fault 62 — Monte Carlo assumptions editor reachable, shared', () => {
  it('Goals detail wires the editor toggle and panel (no void)', () => {
    const g = src('../../components/GoalsTab.tsx')
    expect(g).toContain('Edit Monte Carlo assumptions')
    expect(g).toContain('{showMcSettings && mcSettingsPanel}')
    expect(g).not.toContain('void mcSettingsPanel')
    expect(g).not.toContain('void GoalCharts')
  })
  it('finish date and goal XIRR are rendered, not voided', () => {
    const g = src('../../components/GoalsTab.tsx')
    expect(g).toContain('Finish date at current SIP')
    expect(g).toContain('Goal XIRR')
    expect(g).toContain('after inflation · goal slices only')
    expect(g).not.toContain('void finish')
    expect(g).not.toContain('void ahead')
  })
  it('dead chart components deleted', () => {
    expect(exists('../../components/GoalCharts.tsx')).toBe(false)
    expect(exists('../../components/PortfolioCharts.tsx')).toBe(false)
    expect(exists('../../components/ActivityFeed.tsx')).toBe(false)
  })
})

describe('fault 63 — honesty: Gmail, March reminder, over-100% buckets', () => {
  it('Connect Gmail no longer promises a connection that does not exist', () => {
    const card = src('../../components/CasAutoImportCard.tsx')
    expect(card).toContain('Not available yet')
    expect(card).not.toContain('Connect Gmail')
    expect(card).not.toContain('We watch for')
    expect(src('../../components/HelpModal.tsx')).toContain('Gmail auto-import is not available yet')
    expect(src('../../components/MoreTab.tsx')).not.toContain('Gmail auto-import + manual upload')
  })
  it('next March reminder date rolls correctly', () => {
    expect(nextMarchFirst('2026-12-14')).toBe('2027-03-01')
    expect(nextMarchFirst('2027-02-28')).toBe('2027-03-01')
    expect(nextMarchFirst('2027-03-01')).toBe('2028-03-01')
    expect(nextMarchFirst('2027-03-15')).toBe('2028-03-01')
  })
  it('reminder is due only through its March', () => {
    expect(isHarvestReminderDue('2027-03-01', '2027-02-28')).toBe(false)
    expect(isHarvestReminderDue('2027-03-01', '2027-03-01')).toBe(true)
    expect(isHarvestReminderDue('2027-03-01', '2027-03-31')).toBe(true)
    expect(isHarvestReminderDue('2027-03-01', '2027-04-01')).toBe(false)
    expect(isHarvestReminderDue(null, '2027-03-15')).toBe(false)
  })
  it('due reminder surfaces in notifications; not-due does not', () => {
    const due = buildNotifications([], null, null, [], '2027-03-01', '2027-03-10')
    expect(due.some((n) => n.id === 'harvest-reminder')).toBe(true)
    const early = buildNotifications([], null, null, [], '2027-03-01', '2027-02-10')
    expect(early.some((n) => n.id === 'harvest-reminder')).toBe(false)
    const none = buildNotifications([], null, null, [], null, '2027-03-10')
    expect(none.some((n) => n.id === 'harvest-reminder')).toBe(false)
  })
  it('over-100% bucket slices are detected and the warning is rendered', () => {
    const buckets: Bucket[] = [
      { id: 'b1', name: 'A', goalId: null, members: [{ holdingId: 'h1', percent: 80 }] },
      { id: 'b2', name: 'B', goalId: null, members: [{ holdingId: 'h1', percent: 60 }] },
    ]
    expect(overCapHoldings(buckets)).toEqual([{ holdingId: 'h1', total: 140 }])
    const a = src('../../components/AnalysisTab.tsx')
    expect(a).toContain('Bucket slices over 100% — money is double-counted')
    expect(a).not.toContain('{false &&')
  })
  it('redeem preview has an in-tab entry rowline', () => {
    const a = src('../../components/AnalysisTab.tsx')
    expect(a).toContain('id="redeemPreviewBtn"')
    expect(a).toContain('ref={redeemBtnRef}')
    expect(a).not.toContain('void defaultRedeemPreview')
  })
})

describe('fault 63 — dead modules, fields and menus deleted', () => {
  it('test-only lib modules are gone', () => {
    for (const m of ['groups', 'household', 'riskMetrics', 'withdrawal', 'useDismissedBanner']) {
      expect(exists(`../${m}.ts`), m).toBe(false)
    }
  })
  it('phantom AppState/Holding fields are gone', () => {
    const t = src('../types.ts')
    for (const f of ['fundGroups', 'expenseAccounts', 'householdMembers', 'sipAmount', 'usdPrice', 'isSgb']) {
      expect(t, f).not.toContain(f)
    }
    expect(src('../api.ts')).not.toContain('fetchCloudGoals')
  })
  it('PWA install prompt is wired to a visible Install row', () => {
    expect(src('../../App.tsx')).toContain('canInstall={installPrompt != null}')
    expect(src('../../components/MoreTab.tsx')).toContain('Install app')
  })
  it('one sign-out handler behind every sign-out button', () => {
    const app = src('../../App.tsx')
    expect(app).not.toContain('moreOpen')
    expect(app).not.toContain('desktopMoreOpen')
    const signOuts = app.match(/handleSignOut\(\)/g) ?? []
    expect(signOuts.length).toBeGreaterThanOrEqual(3)
  })
})

// Type guard: Bucket/Holding shapes used above stay valid.
const _holdingCheck: Holding = {
  id: 'h1', name: 'Fund', invested: 1, currentValue: 1, snapshotDate: '2026-12-14', source: 'manual',
}
void _holdingCheck

describe('Batch 7 remainders — dead menu, write-only fields, goal mirror', () => {
  it('dead user-menu dropdown is gone; avatar opens ProfileSheet', () => {
    const app = src('../../App.tsx')
    expect(app).not.toContain('userMenuOpen')
    expect(app).not.toContain('userMenuRef')
    expect(app).toContain('setProfileOpen(true)')
    // Every sign-out path routes through handleSignOut; logout() itself
    // is called only inside it.
    expect(app.match(/await logout\(\)/g)).toHaveLength(1)
    expect(app.match(/handleSignOut\(/g)?.length).toBeGreaterThanOrEqual(4)
  })
  it('expenseBudgets and write-only Holding fields are deleted everywhere', () => {
    for (const rel of ['../types.ts', '../seed.ts', '../dataSafety.ts', '../../../netlify/functions/state.ts']) {
      expect(src(rel), rel).not.toContain('expenseBudgets')
    }
    const t = src('../types.ts')
    for (const f of ['yearlyContribution', 'bankAccountType', 'metalPriceUpdatedAt']) {
      expect(t, f).not.toContain(f)
    }
    expect(src('../../components/HoldingsTab.tsx')).not.toContain('bankAccountType')
    expect(src('../../components/HoldingsTab.tsx')).not.toContain('metalPriceUpdatedAt')
    expect(src('../../App.tsx')).not.toContain('metalPriceUpdatedAt')
  })
  it('old saved data carrying the deleted fields still loads, stripped', () => {
    const legacy = {
      version: 1,
      holdings: [
        {
          id: 'h1', name: 'Gold', assetType: 'gold', invested: 100, currentValue: 110,
          snapshotDate: '2026-12-01', source: 'manual',
          yearlyContribution: 12000, bankAccountType: 'savings',
          metalPriceUpdatedAt: '2026-12-01T00:00:00Z',
        },
      ],
      goals: [],
      allocations: {},
      expenses: [],
      expenseBudgets: { Food: 5000 },
    }
    const loaded = normalizeAppState(legacy)
    expect(loaded).not.toBeNull()
    expect(loaded!.holdings).toHaveLength(1)
    expect(loaded!.holdings[0].currentValue).toBe(110)
    expect('expenseBudgets' in loaded!).toBe(false)
    expect('yearlyContribution' in loaded!.holdings[0]).toBe(false)
    expect('bankAccountType' in loaded!.holdings[0]).toBe(false)
    expect('metalPriceUpdatedAt' in loaded!.holdings[0]).toBe(false)
  })
  it('write-only individual-goal cloud mirror is deleted', () => {
    expect(exists('../../../netlify/functions/goals.ts')).toBe(false)
    expect(src('../api.ts')).not.toContain('saveIndividualGoal')
    expect(src('../api.ts')).not.toContain('deleteIndividualGoal')
    expect(src('../api.ts')).not.toContain('/api/goals')
    expect(src('../../App.tsx')).not.toContain('IndividualGoal')
    // Goals still sync inside AppState: the state function carries them.
    expect(src('../../../netlify/functions/state.ts')).toContain('goalsCol')
  })
})

describe('owner navigation rule — tab tap drops child history, Back remembers', () => {
  const BOTTOM = ['dashboard', 'goals', 'cas', 'analysis', 'more']
  const tabs = (stack: { tab: string }[]) => stack.map((e) => e.tab)

  it('tab tap from a child lands on the parent with history dropped', () => {
    // Home -> Goals -> goal detail, tap Goals: parent list, detail gone.
    const stack = [{ tab: 'dashboard' }, { tab: 'goals' }, { tab: 'goals', goalId: 'g1', parent: 'goals' }]
    const r = tapTabRoot(stack, 2, 'goals', BOTTOM)
    expect(tabs(r.stack)).toEqual(['dashboard', 'goals'])
    expect(r.stack[r.index]).toEqual({ tab: 'goals' })
    expect(r.action).toBe('replace')
    // Back afterwards goes to Home root, never back into the detail.
    expect(backNavEntry(r.stack, r.index)).toEqual({ tab: 'dashboard' })
  })
  it('Home button from a child screen drops history to the Home root', () => {
    const stack = [{ tab: 'dashboard' }, { tab: 'goals' }, { tab: 'goals', goalId: 'g1', parent: 'goals' }]
    const r = tapTabRoot(stack, 2, 'dashboard', BOTTOM)
    expect(r.stack).toEqual([{ tab: 'dashboard' }])
    expect(backNavEntry(r.stack, r.index)).toBeNull() // root Back exits
  })
  it('sub-screen child (buy list / holdings under More) drops on tab tap', () => {
    const home = tapTabRoot(
      [{ tab: 'dashboard' }, { tab: 'buylist', parent: 'dashboard' }],
      1, 'dashboard', BOTTOM,
    )
    expect(home.stack).toEqual([{ tab: 'dashboard' }])
    const more = tapTabRoot(
      [{ tab: 'dashboard' }, { tab: 'more' }, { tab: 'holdings', parent: 'more' }, { tab: 'holdings', holdingId: 'h1', parent: 'more' }],
      3, 'more', BOTTOM,
    )
    expect(tabs(more.stack)).toEqual(['dashboard', 'more'])
    expect(backNavEntry(more.stack, more.index)).toEqual({ tab: 'dashboard' })
  })
  it('Back from a child returns to its parent, step by step', () => {
    const stack = [
      { tab: 'dashboard' }, { tab: 'more' },
      { tab: 'holdings', parent: 'more' },
      { tab: 'holdings', holdingId: 'h1', parent: 'more' },
    ]
    expect(backNavEntry(stack, 3)).toEqual({ tab: 'holdings', parent: 'more' })
    expect(backNavEntry(stack, 2)).toEqual({ tab: 'more' })
    expect(backNavEntry(stack, 1)).toEqual({ tab: 'dashboard' })
    expect(backNavEntry(stack, 0)).toBeNull()
  })
  it('switching tabs then tapping a tab again resets that tab', () => {
    // Home -> Goals -> detail -> tap Analysis -> tap Goals: detail dropped.
    let stack: NavEntry[] = [
      { tab: 'dashboard' }, { tab: 'goals' }, { tab: 'goals', goalId: 'g1', parent: 'goals' },
    ]
    let r = tapTabRoot(stack, 2, 'analysis', BOTTOM)
    expect(tabs(r.stack)).toEqual(['dashboard', 'goals', 'analysis'])
    stack = r.stack
    r = tapTabRoot(stack, r.index, 'goals', BOTTOM)
    expect(tabs(r.stack)).toEqual(['dashboard', 'goals'])
    expect(r.stack.some((e) => e.goalId)).toBe(false)
    expect(backNavEntry(r.stack, r.index)).toEqual({ tab: 'dashboard' })
  })
  it('plain root-to-root tab switch pushes; re-tapping current root resets in place', () => {
    const sw = tapTabRoot([{ tab: 'dashboard' }], 0, 'goals', BOTTOM)
    expect(tabs(sw.stack)).toEqual(['dashboard', 'goals'])
    expect(sw.action).toBe('push')
    const again = tapTabRoot(sw.stack, sw.index, 'goals', BOTTOM)
    expect(tabs(again.stack)).toEqual(['dashboard', 'goals'])
    expect(again.action).toBe('replace')
  })
  it('root entry detection: detail and sub-screens are children', () => {
    expect(isRootNavEntry({ tab: 'goals' }, BOTTOM)).toBe(true)
    expect(isRootNavEntry({ tab: 'goals', goalId: 'g1' }, BOTTOM)).toBe(false)
    expect(isRootNavEntry({ tab: 'holdings', parent: 'more' }, BOTTOM)).toBe(false)
    expect(isRootNavEntry({ tab: 'analysis', parent: 'goals' }, BOTTOM)).toBe(false)
  })
  it('bottom-nav buttons use goTabRoot; dropped entries are skipped on popstate', () => {
    const app = src('../../App.tsx')
    expect(app).toContain("onClick={() => goTabRoot(t, 'tap')}")
    expect(app).toContain("onClick={() => goTabRoot('cas', 'primary')}")
    expect(app).toContain('tapTabRoot(')
    expect(app).toContain('gtSeq')
  })
})

describe('sheet footer hint — disabled reason only, no enabled filler', () => {
  it('bucket editor shows no "Ready to save." line when Save is enabled', () => {
    const analysis = src('../../components/AnalysisTab.tsx')
    expect(analysis).not.toContain("'Ready to save.'")
    expect(analysis).toContain('const hint = canSave')
    expect(analysis).toContain('{hint && <p className="gt-sub">{hint}</p>}')
  })
})
