import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { AppState, Bucket, Goal, Holding } from '../types'
import {
  applyLegacyMigration,
  clearUserLocalKeys,
  effectivePlanner,
  mergeMovedSettings,
  normalizePlanner,
  readLegacyPlanner,
} from '../plannerSettings'
import { retirementDraftFrom, validateRetirementDraft } from '../draftInputs'
import { pruneExcludedSipIds, routeCasMerge, routeGoalForCasHolding } from '../dataSafety'
import { findEmergencyGoal, withSafeGoalDefaults } from '../goals'
import { goalSelectLabel, holdingPickerLabel } from '../pickerLabels'
import { exportJson, importJson, normalizeAppState } from '../store'
import { historyActionFor, navEntryFromSearch, navEntryToSearch } from '../navHistory'
import type { KeyValueStorage } from '../plannerInputs'

const src = (rel: string) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8')

function fakeStorage(initial: Record<string, string> = {}) {
  const data = { ...initial }
  const storage: KeyValueStorage & { data: Record<string, string> } = {
    data,
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      data[k] = v
    },
    removeItem: (k) => {
      delete data[k]
    },
  }
  return storage
}

function baseState(patch: Partial<AppState> = {}): AppState {
  return {
    version: 1,
    holdings: [],
    goals: [],
    allocations: {},
    buckets: [],
    bucketsInitialized: true,
    snapshotXirr: 0,
    expenses: [],
    ...patch,
  }
}

function goal(patch: Partial<Goal> = {}): Goal {
  return {
    id: 'g1',
    name: 'Goal',
    targetAmount: 100000,
    targetDate: '2030-01-01',
    ...patch,
  }
}

function holding(patch: Partial<Holding> = {}): Holding {
  return {
    id: 'h1',
    name: 'HDFC Liquid Fund',
    invested: 100000,
    currentValue: 110000,
    snapshotDate: '2026-12-01',
    source: 'cas',
    broker: 'ARN-111569/Nextbillion Technology Private Ltd',
    ...patch,
  }
}

describe('fault 42 — planner inputs in AppState, legacy migration', () => {
  it('folds every legacy localStorage value into AppState', () => {
    const storage = fakeStorage({
      'mf-goal-tracker-take-home': '88000',
      'mf-goal-tracker-fixed-outflows': '22000',
      'mf-goal-tracker-monthly-expense': '45000',
      'mf-goal-tracker-retire-age': '55',
      'mf-goal-tracker-inflation-pct': '5.5',
      'mf-goal-tracker-dob': '1998-03-04',
      'mf-goal-tracker-mc-assumptions': JSON.stringify({
        equity: { returnPct: 12, volPct: 16 },
        debt: { returnPct: 6.5, volPct: 3 },
        gold: { returnPct: 8, volPct: 12 },
      }),
      'mf-goal-tracker-money-saver-term-cover': '10000000',
      'mf-goal-tracker-retirement-sip-override': '20000',
      'mf-goal-tracker-windfall-splits': JSON.stringify([
        { id: 'marriage', label: 'Marriage', note: 'nearest', percent: 50 },
      ]),
      'mf-goal-tracker-excluded-sips': JSON.stringify(['h9']),
      'mf-goal-tracker-invest-links': JSON.stringify({ '123': { groww: 'https://groww.in/x' } }),
      'mf-goal-tracker-preferred-broker': 'indmoney',
      'mf-goal-tracker-buylist-2026-12': JSON.stringify({ row1: true }),
      'mf-goal-tracker-cashout-g1': JSON.stringify({ h1: true }),
    })
    const migration = readLegacyPlanner(storage, Object.keys(storage.data))
    const next = applyLegacyMigration(baseState(), migration)
    expect(next.planner).toMatchObject({
      takeHome: 88000,
      fixedOutflows: 22000,
      monthlyExpense: 45000,
      retireAge: 55,
      inflationPct: 5.5,
      termCover: 10000000,
      retirementSipOverride: 20000,
    })
    expect(next.planner?.mcAssumptions?.equity.returnPct).toBe(12)
    expect(next.dateOfBirth).toBe('1998-03-04')
    expect(next.windfallSplits?.[0].percent).toBe(50)
    expect(next.excludedSipIds).toEqual(['h9'])
    expect(next.investLinks?.['123'].groww).toBe('https://groww.in/x')
    expect(next.preferredBroker).toBe('indmoney')
    expect(next.buyListDone?.['2026-12'].row1).toBe(true)
    expect(next.cashOutDone?.g1.h1).toBe(true)
  })

  it('state values win over stale legacy keys; explicit nulls win too', () => {
    const storage = fakeStorage({
      'mf-goal-tracker-take-home': '88000',
      'mf-goal-tracker-fixed-outflows': '22000',
    })
    const migration = readLegacyPlanner(storage, Object.keys(storage.data))
    const next = applyLegacyMigration(
      baseState({ planner: { takeHome: 99000, fixedOutflows: null } }),
      migration,
    )
    expect(next.planner?.takeHome).toBe(99000)
    expect(next.planner?.fixedOutflows).toBeNull()
  })

  it('old cloud doc without planner keeps migrated local values', () => {
    const cloud = baseState({ holdings: [holding()] })
    const local = baseState({
      planner: { takeHome: 88000, retireAge: 55 },
      dateOfBirth: '1998-03-04',
      excludedSipIds: ['h9'],
    })
    const merged = mergeMovedSettings(cloud, local)
    expect(merged.planner?.takeHome).toBe(88000)
    expect(merged.dateOfBirth).toBe('1998-03-04')
    expect(merged.excludedSipIds).toEqual(['h9'])
    // Cloud values win where the cloud carries them.
    const cloud2 = baseState({ planner: { takeHome: 77000 } })
    expect(mergeMovedSettings(cloud2, local).planner?.takeHome).toBe(77000)
    expect(mergeMovedSettings(cloud2, local).planner?.retireAge).toBe(55)
  })

  it('normalize sanitizes planner and old states load with defaults', () => {
    expect(normalizePlanner({ retireAge: 275, inflationPct: -3, takeHome: '88000' })).toEqual({
      takeHome: 88000,
    })
    const old = normalizeAppState(baseState())
    expect(old?.planner).toEqual({})
    const eff = effectivePlanner(old?.planner)
    expect(eff.takeHome).toBe(85000)
    expect(eff.takeHomeIsAssumed).toBe(true)
    expect(eff.monthlyExpense).toBe(50000)
    expect(eff.monthlyExpenseIsAssumed).toBe(true)
    expect(eff.planToAge).toBe(85)
    expect(eff.slabRate).toBe(0.3)
  })

  it('sign-out clears all user keys, keeps device prefs', () => {
    const storage = fakeStorage({
      'mf-goal-tracker-v2': '{}',
      'mf-goal-tracker-take-home': '88000',
      'mf-goal-tracker-dob': '1998-03-04',
      'mf-goal-tracker-nominees': '{}',
      'mf-goal-tracker-buylist-2026-12': '{}',
      'mf-goal-tracker-selected-goal': 'g1',
      'mf_notif_seen_sig': 'x',
      'mf-goal-tracker-theme': 'dark',
      'mf-goal-tracker-haptics': 'on',
      'unrelated-key': 'keep',
    })
    const removed = clearUserLocalKeys(storage, Object.keys(storage.data))
    expect(removed).toContain('mf-goal-tracker-take-home')
    expect(Object.keys(storage.data).sort()).toEqual([
      'mf-goal-tracker-haptics',
      'mf-goal-tracker-theme',
      'unrelated-key',
    ])
    const app = src('App.tsx')
    expect(app).toContain('clearUserLocalKeys(localStorage, allLocalKeys())')
  })

  it('netlify state function persists the new fields', () => {
    const fn = readFileSync(new URL('../../../netlify/functions/state.ts', import.meta.url), 'utf8')
    for (const field of ['planner', 'windfallSplits', 'excludedSipIds', 'investLinks', 'buyListDone', 'cashOutDone']) {
      expect(fn).toContain(field)
    }
  })

  it('Expenses screen enters rent and monthly expenses itself', () => {
    const expenses = src('components/ExpensesTab.tsx')
    expect(expenses).toContain('Rent + card bills')
    expect(expenses).toContain('Save monthly expenses')
    expect(expenses).not.toContain('loadTakeHome')
  })

  it('slab choice is one shared planner value', () => {
    for (const f of ['components/AnalysisTab.tsx', 'components/CashOutPlanSection.tsx', 'components/EmergencyPlan.tsx']) {
      const s = src(f)
      expect(s).toContain('onUpdateSlabRate')
      expect(s).not.toContain('useState(0.3)')
    }
  })
})

describe('fault 43 — draft-based retirement inputs', () => {
  const draft = () =>
    retirementDraftFrom({
      dateOfBirth: '2000-07-22',
      retireAge: 50,
      planToAge: 85,
      monthlyExpense: 50000,
      sipOverride: null,
      detectedOrPlannedSip: 2600,
      inflationPct: 6,
      mcAssumptions: {
        equity: { returnPct: 11, volPct: 15 },
        debt: { returnPct: 6, volPct: 3 },
        gold: { returnPct: 8, volPct: 12 },
      },
    })
  const opts = { currentAge: 26, detectedOrPlannedSip: 2600, todayIso: '2026-12-14' }

  it('detected SIP shows in the field and commits as no override', () => {
    expect(draft().monthlySip).toBe('2600')
    const r = validateRetirementDraft(draft(), opts)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.value.retirementSipOverride).toBeNull()
  })

  it('clearing a field never commits 0/50 — plain message instead', () => {
    const cleared = { ...draft(), inflationPct: '' }
    const r = validateRetirementDraft(cleared, opts)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('Inflation is empty')
    const clearedAge = { ...draft(), retireAge: '' }
    expect(validateRetirementDraft(clearedAge, opts).ok).toBe(false)
  })

  it('out-of-range ages are rejected, not clamped (275, plan ≤ retire)', () => {
    expect(validateRetirementDraft({ ...draft(), retireAge: '275' }, opts).ok).toBe(false)
    expect(validateRetirementDraft({ ...draft(), planToAge: '50' }, opts).ok).toBe(false)
    expect(validateRetirementDraft({ ...draft(), retireAge: '20' }, opts).ok).toBe(false)
  })

  it('edited SIP becomes an override; empty SIP means detected/planned', () => {
    const edited = validateRetirementDraft({ ...draft(), monthlySip: '10000' }, opts)
    expect(edited.ok && edited.value.retirementSipOverride).toBe(10000)
    const empty = validateRetirementDraft({ ...draft(), monthlySip: '' }, opts)
    expect(empty.ok && empty.value.retirementSipOverride).toBeNull()
  })

  it('RetirementTab commits only on Save, SIP field has no step', () => {
    const s = src('components/RetirementTab.tsx')
    expect(s).toContain('Save inputs')
    expect(s).toContain('Cancel changes')
    expect(s).not.toContain('step={500}')
    expect(s).not.toContain('mf-goal-tracker-retirement-sip-override')
  })
})

describe('fault 44 — CAS merge routing by flag/id, unrouted reported', () => {
  const goals: Goal[] = [
    goal({ id: 'new-retire', name: 'Retirement', isRetirement: true }),
    goal({ id: 'new-emerg', name: 'Safety net', isEmergency: true, safe: true }),
    goal({ id: 'new-gold', name: 'Gold Reserve', safe: true }),
  ]

  it('renamed/recreated goals still receive funds via flags', () => {
    expect(routeGoalForCasHolding(holding({ name: 'Parag Parikh Flexi Cap Fund' }), goals)?.id).toBe('new-retire')
    expect(routeGoalForCasHolding(holding(), goals)?.id).toBe('new-emerg')
    expect(routeGoalForCasHolding(holding({ name: 'SBI Gold Fund' }), goals)?.id).toBe('new-gold')
  })

  it('merge routes new funds and names the unrouted', () => {
    const before = [holding({ id: 'old' })]
    const after = [
      holding({ id: 'old' }),
      holding({ id: 'new1', name: 'Parag Parikh Flexi Cap Fund' }),
      holding({ id: 'new2', name: 'HDFC Liquid Fund' }),
    ]
    const routed = routeCasMerge({ before, after, buckets: [], goals: [goals[0]] })
    expect(routed.routedNames).toEqual(['Parag Parikh Flexi Cap Fund'])
    expect(routed.unroutedNames).toEqual(['HDFC Liquid Fund'])
    const app = src('App.tsx')
    expect(app).toContain('left unassigned')
    expect(app).toContain('routeCasMerge')
  })
})

describe('fault 45 — picker labels, emergency flag, duplicate goal names', () => {
  it('same-scheme folios are told apart by platform + goal + amount, no folio', () => {
    const goals = [goal({ id: 'em', name: 'Emergency' }), goal({ id: 'mar', name: 'Marriage' })]
    const buckets: Bucket[] = [
      { id: 'b1', name: 'Emergency bucket', goalId: 'em', members: [{ holdingId: 'h1', percent: 100 }] },
      { id: 'b2', name: 'Marriage bucket', goalId: 'mar', members: [{ holdingId: 'h2', percent: 100 }] },
    ]
    const a = holding({ id: 'h1', folio: '12345678', currentValue: 301234 })
    const b = holding({
      id: 'h2',
      folio: '87654321',
      currentValue: 50000,
      broker: 'INA100012190/Finzoom Investment Advisors',
    })
    const labelA = holdingPickerLabel(a, buckets, goals)
    const labelB = holdingPickerLabel(b, buckets, goals)
    expect(labelA).toContain('Groww')
    expect(labelA).toContain('Emergency')
    expect(labelA).toContain('₹3,01,234')
    expect(labelB).toContain('INDmoney')
    expect(labelB).toContain('Marriage')
    expect(labelA).not.toContain('12345678')
    expect(labelB).not.toContain('87654321')
    expect(labelA).not.toBe(labelB)
  })

  it('emergency goal resolves by flag, duplicates disambiguated in selects', () => {
    const goals = withSafeGoalDefaults([
      goal({ id: 'a', name: 'Emergency top-up' }),
      goal({ id: 'b', name: 'Emergency', targetAmount: 1000000 }),
    ])
    // First emergency-named goal gains the flag once; resolution is by flag.
    expect(findEmergencyGoal(goals)?.id).toBe('a')
    const flagged = [goal({ id: 'a', name: 'Emergency top-up' }), goal({ id: 'b', name: 'Safety', isEmergency: true })]
    expect(findEmergencyGoal(flagged)?.id).toBe('b')

    const dupes = [
      goal({ id: 'm1', name: 'Marriage', targetAmount: 1500000, targetDate: '2030-03-31' }),
      goal({ id: 'm2', name: 'Marriage', targetAmount: 500000, targetDate: '2028-01-01' }),
    ]
    expect(goalSelectLabel(dupes[0], dupes)).toContain('₹15,00,000')
    expect(goalSelectLabel(dupes[1], dupes)).toContain('₹5,00,000')
    expect(goalSelectLabel(goal({ name: 'Car' }), dupes)).toBe('Car')
  })
})

describe('fault 46 — backup restore consistency, exportedAt, duplicate ids', () => {
  it('export writes exportedAt and includes planner; restore reads it back', () => {
    const state = baseState({ planner: { takeHome: 88000 }, holdings: [holding()] })
    const text = exportJson(state, new Date('2026-12-14T10:00:00.000Z'))
    const raw = JSON.parse(text) as Record<string, unknown>
    expect(raw.exportedAt).toBe('2026-12-14T10:00:00.000Z')
    const restored = importJson(text)
    expect(restored.planner?.takeHome).toBe(88000)
    expect((restored as unknown as Record<string, unknown>).exportedAt).toBeUndefined()
  })

  it('old backups without planner/exportedAt still restore', () => {
    const old = JSON.stringify(baseState({ holdings: [holding()] }))
    expect(importJson(old).holdings).toHaveLength(1)
  })

  it('duplicate ids are rejected plainly, nothing restored', () => {
    const dup = JSON.stringify(
      baseState({ holdings: [holding({ id: 'x' }), holding({ id: 'x', name: 'Other' })] }),
    )
    expect(() => importJson(dup)).toThrow(/damaged/)
    const dupGoals = JSON.stringify(baseState({ goals: [goal({ id: 'g' }), goal({ id: 'g' })] }))
    expect(() => importJson(dupGoals)).toThrow(/goal id appears more than once/)
  })

  it('restore clears side keys in App (no hybrid)', () => {
    const app = src('App.tsx')
    const restoreAt = app.indexOf('Fault 46: restore is not a hybrid')
    expect(restoreAt).toBeGreaterThan(0)
    expect(app.slice(restoreAt, restoreAt + 600)).toContain('clearUserLocalKeys')
  })
})

describe('fault 47 — history state logic', () => {
  it('entries round-trip through the URL', () => {
    const entry = { tab: 'goals', goalId: 'g1' }
    expect(navEntryToSearch(entry)).toBe('?tab=goals&goal=g1')
    expect(navEntryFromSearch('?tab=goals&goal=g1', ['goals', 'dashboard'])).toEqual({
      tab: 'goals',
      goalId: 'g1',
      holdingId: null,
    })
    expect(navEntryFromSearch('?tab=nope', ['goals'])).toBeNull()
  })

  it('push on real moves, replace on first/same, none from popstate', () => {
    expect(historyActionFor(null, { tab: 'dashboard' })).toBe('replace')
    expect(historyActionFor({ tab: 'dashboard' }, { tab: 'goals' })).toBe('push')
    expect(historyActionFor({ tab: 'goals' }, { tab: 'goals', goalId: 'g1' })).toBe('push')
    expect(historyActionFor({ tab: 'goals', goalId: 'g1' }, { tab: 'goals', goalId: 'g1' })).toBe('replace')
    expect(historyActionFor({ tab: 'goals' }, { tab: 'dashboard' }, { fromPopState: true })).toBe('none')
  })

  it('App keeps visited tabs mounted and listens for popstate', () => {
    const app = src('App.tsx')
    expect(app).toContain('visitedTabs.has(')
    expect(app).toContain("window.addEventListener('popstate'")
    expect(app).not.toContain('<div key={tab} className="tab-panel">')
  })
})

describe('fault 48 — smaller persistence breaks', () => {
  it('plan-to age persists through planner settings', () => {
    const eff = effectivePlanner({ retireAge: 55, planToAge: 90 })
    expect(eff.planToAge).toBe(90)
    expect(src('components/RetirementTab.tsx')).toContain('planToAge')
    expect(src('components/RetirementTab.tsx')).not.toContain('useState(85)')
  })

  it('windfall intermediate edits save (no 100% gate)', () => {
    const s = src('components/BuyListTab.tsx')
    expect(s).toContain('intermediate edits save too')
    expect(s).not.toContain('mf-goal-tracker-windfall-splits')
  })

  it('take-home default semantics identical: assumed everywhere', () => {
    const eff = effectivePlanner({})
    expect(eff.takeHome).toBe(85000)
    expect(eff.takeHomeIsAssumed).toBe(true)
    expect(src('components/MoneySaverTab.tsx')).not.toContain("localStorage.getItem('mf-goal-tracker-take-home')")
    expect(src('components/Dashboard.tsx')).not.toContain("localStorage.getItem('mf-goal-tracker-take-home')")
  })

  it('excluded-SIP ids pruned to live holdings on CAS replace', () => {
    expect(pruneExcludedSipIds(['h1', 'gone'], [holding({ id: 'h1' })])).toEqual(['h1'])
    expect(src('App.tsx')).toContain('pruneExcludedSipIds(state.excludedSipIds, holdings)')
  })

  it('search matches goals, Manage buckets passes bucket id, Dashboard rows open the record', () => {
    expect(src('components/HoldingsTab.tsx')).toContain('goalNames.some')
    expect(src('components/GoalsTab.tsx')).toContain('onManageBuckets?.({ bucketId: b.id')
    const dash = src('components/Dashboard.tsx')
    expect(dash).toContain('onOpenHolding(h.id)')
    expect(dash).toContain('onOpenGoal(dueSoonGoal.id)')
    expect(dash).toContain('onOpenGoal(nearestDue.goal.id)')
  })

  it('selected goal consistent Home vs Goals after delete', () => {
    const app = src('App.tsx')
    expect(app).toContain('selectedGoalId={effectiveGoalId}')
    expect(app).not.toContain('selectedGoalId={selectedGoalId}')
    // Fault 62 supersedes the retirement fallback: null (All goals)
    // stays null so the Home filter can actually be cleared; a deleted
    // selection clears to All goals on both screens.
    expect(app).toContain('const effectiveGoalId = resolveHomeFilter(selectedGoalId, state.goals)')
  })
})
