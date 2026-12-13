import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { bucketsForFocus, resolveBucketFocus } from '../bucketFocus'
import { buyListRowId, monthlyBuyList } from '../buyList'
import { applyHoldingEdit, holdingEditDraft } from '../holdingEdit'
import { nomineeCheck } from '../moneySaver'
import { groupFoliosForFamily, nomineeForHolding } from '../nominees'
import { extractSipsFromHoldings } from '../sips'
import type { Bucket, Goal, Holding, SipEntry } from '../types'

const src = (rel: string) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8')

function holding(over: Partial<Holding> = {}): Holding {
  return {
    id: 'h1',
    name: 'Parag Parikh Flexi Cap Fund',
    invested: 100000,
    currentValue: 120000,
    units: 100,
    snapshotDate: '2026-12-01',
    source: 'cas',
    transactions: [],
    ...over,
  }
}
const goal: Goal = {
  id: 'g1',
  name: 'Marriage',
  targetAmount: 1500000,
  targetDate: '2029-12-31',
  monthlySip: 0,
}
const bucket = (over: Partial<Bucket> = {}): Bucket => ({
  id: 'b1',
  name: 'Marriage core',
  goalId: 'g1',
  members: [{ holdingId: 'h1', percent: 60 }],
  ...over,
})

describe('owner request A — sync conflict wording', () => {
  it('Keep-this-device button names the cloud sync and explains both choices', () => {
    const app = src('App.tsx')
    expect(app).toContain('Keep this device &amp; sync to cloud')
    expect(app).toContain(
      "Uploads this device's data, replacing the cloud copy. Sync then continues automatically.",
    )
    expect(app).toContain("Downloads the cloud data, discarding this device's changes.")
  })
})

describe('owner request B — Holdings first in More → Money tools', () => {
  it('Holdings row precedes Money saver in the Money tools group', () => {
    const more = src('components/MoreTab.tsx')
    const tools = more.slice(more.indexOf('Money tools'))
    expect(tools.indexOf("'Holdings'")).toBeGreaterThan(-1)
    expect(tools.indexOf("'Holdings'")).toBeLessThan(tools.indexOf("'Money saver'"))
  })
})

describe('fault 35 — scoped bucket editor', () => {
  it('goal with one bucket opens that bucket editor, scoped and labelled', () => {
    const r = resolveBucketFocus({ goalId: 'g1' }, [bucket()], [goal], [holding()])
    expect(r.scopeLabel).toBe('Editing splits for Marriage')
    expect(r.scopedBuckets.map((b) => b.id)).toEqual(['b1'])
    expect(r.draft).toMatchObject({ id: 'b1', goalId: 'g1', members: { h1: 60 } })
  })

  it('goal with several buckets never guesses — filtered list, no draft', () => {
    const buckets = [bucket(), bucket({ id: 'b2', name: 'Marriage safe' })]
    const r = resolveBucketFocus({ goalId: 'g1' }, buckets, [goal], [holding()])
    expect(r.scopedBuckets).toHaveLength(2)
    expect(r.draft).toBeNull()
  })

  it('goal with no buckets starts a new bucket already linked to the goal', () => {
    const r = resolveBucketFocus({ goalId: 'g1' }, [], [goal], [holding()])
    expect(r.draft).toMatchObject({ id: null, goalId: 'g1', members: {} })
  })

  it('transfer of an unassigned holding starts a bucket with its free %', () => {
    const buckets = [bucket({ members: [{ holdingId: 'h1', percent: 60 }] })]
    // h2 is in no bucket: 100% free.
    const r = resolveBucketFocus(
      { holdingId: 'h2' },
      buckets,
      [goal],
      [holding(), holding({ id: 'h2', name: 'HDFC Liquid Fund' })],
    )
    expect(r.scopeLabel).toBe('Transfer HDFC Liquid Fund to a goal')
    expect(r.draft).toMatchObject({ id: null, goalId: null, members: { h2: 100 } })
  })

  it('holding in one bucket opens that bucket; bucketId focus is exact', () => {
    const buckets = [bucket(), bucket({ id: 'b2', goalId: null, members: [] })]
    expect(bucketsForFocus(buckets, { holdingId: 'h1' }).map((b) => b.id)).toEqual(['b1'])
    const r = resolveBucketFocus({ bucketId: 'b2' }, buckets, [goal], [holding()])
    expect(r.draft?.id).toBe('b2')
  })

  it('call sites pass the source and Back restores the detail', () => {
    const goals = src('components/GoalsTab.tsx')
    expect(goals).toContain('onManageBuckets({ goalId: g.id, returnToDetail: true })')
    // Fault 47 superseded restoreGoalId: detail is App-controlled and
    // Back (history) reopens it — same guarantee, stronger mechanism.
    expect(goals).toContain('openGoalId')
    expect(goals).toContain('onOpenGoalChange')
    const holdings = src('components/HoldingsTab.tsx')
    expect(holdings).toContain("folioAction(\n                      'transfer'")
    const app = src('App.tsx')
    expect(app).toContain('applyPendingReturn')
    expect(app).toContain('openBucketEditor')
  })
})

describe('fault 36 — one goal form, example placeholders, muted disabled Create', () => {
  it('placeholders are examples and Create is disabled-muted until valid', () => {
    const goals = src('components/GoalsTab.tsx')
    expect(goals).toContain('placeholder="e.g. Home down payment"')
    expect(goals).toContain('placeholder="e.g. 10,00,000"')
    expect(goals).toContain('placeholder="e.g. 5,000"')
    expect(goals).not.toContain('placeholder="10,000"')
    expect(goals).toContain(
      'disabled={!draft.name.trim() || draft.targetAmount <= 0 || !draft.targetDate}',
    )
    // Batch 6A (fault 50): muted disabled is the global button:disabled
    // style now — the inline #192840 (wrong in light theme) is gone.
    expect(goals).not.toContain("background: '#192840'")
    // Only one form sheet renders (the Batch 1 inline form stays gone).
    expect(goals.match(/aria-label=\{creating \? 'Add goal' : 'Edit goal'\}/g)).toHaveLength(1)
  })
})

describe('fault 37 — buy-list done ticks stick', () => {
  const sip: SipEntry = {
    id: 'sip-h1-5000-monthly-5',
    holdingId: 'h1',
    name: 'Parag Parikh Flexi Cap Fund',
    amount: 5000,
    instalmentAmount: 5000,
    dayOfMonth: 5,
    active: true,
    source: 'cas',
  }

  it('row id is deterministic holding+amount+day, legacy id carried for old ticks', () => {
    expect(buyListRowId(sip)).toBe('buy-h1-5000-5')
    const plan = monthlyBuyList([holding()], [sip], { asOf: '2026-12-14' })
    expect(plan.rows[0].id).toBe('buy-h1-5000-5')
    expect(plan.rows[0].legacyId).toBe('sip-h1-5000-monthly-5')
    // Re-extraction mints the identical row id.
    const again = monthlyBuyList([holding()], [{ ...sip }], { asOf: '2026-12-14' })
    expect(again.rows[0].id).toBe(plan.rows[0].id)
  })

  it('a weekend-shifted instalment does not change the SIP anchor day or id', () => {
    const mk = (dates: string[]) =>
      holding({
        transactions: dates.map((date) => ({ date, amount: 5000, description: 'SIP' })),
      })
    const before = extractSipsFromHoldings(
      [mk(['2026-09-05', '2026-10-05', '2026-11-05'])],
      new Date('2026-11-20T12:00:00'),
    )
    // December instalment lands on the 7th (weekend shift).
    const after = extractSipsFromHoldings(
      [mk(['2026-09-05', '2026-10-05', '2026-11-05', '2026-12-07'])],
      new Date('2026-12-14T12:00:00'),
    )
    expect(before).toHaveLength(1)
    expect(after).toHaveLength(1)
    expect(after[0].dayOfMonth).toBe(5)
    expect(after[0].id).toBe(before[0].id)
    expect(buyListRowId(after[0])).toBe(buyListRowId(before[0]))
  })
})

describe('fault 38 — combined-row actions pick a folio', () => {
  it('Edit/Redeem/Transfer/Broker route through the folio picker when combined', () => {
    const holdings = src('components/HoldingsTab.tsx')
    expect(holdings).toContain("folioAction('edit', h, sourceIds, fullSchemeName)")
    expect(holdings).toContain("folioAction('redeem', h, sourceIds, fullSchemeName)")
    expect(holdings).toContain("folioAction('transfer', h, sourceIds, fullSchemeName)")
    expect(holdings).toContain("folioAction('broker', h, sourceIds, fullSchemeName)")
    // Broker tag no longer writes every source folio.
    expect(holdings).not.toContain('setBrokerTagTarget({ ids: sourceIds')
    expect(holdings).toContain('setBrokerTagTarget({ ids: [row.id], name })')
    expect(holdings).toContain('Values below are per folio, not the combined total.')
  })
})

describe('fault 39 — deep-link sheets do not reopen', () => {
  it('Analysis consumes bucket/tax/redeem nonces and App clears them', () => {
    const analysis = src('components/AnalysisTab.tsx')
    expect(analysis).toContain('onBucketFocusConsumed?.()')
    expect(analysis).toContain('onTaxFocusConsumed?.()')
    expect(analysis).toContain('onRedeemFocusConsumed?.()')
    expect(analysis).toContain('consumedRedeemNonceRef')
    const app = src('App.tsx')
    expect(app).toContain('onBucketFocusConsumed={() => setBucketFocus(null)}')
    expect(app).toContain('onTaxFocusConsumed={() => setFocusTaxNonce(0)}')
    expect(app).toContain('setFocusRedeemNonce(0)')
  })
})

describe('fault 40 — PPF/EPF fields bound to saved values', () => {
  it('inputs initialise from saved values; placeholders are examples only', () => {
    const holdings = src('components/HoldingsTab.tsx')
    expect(holdings).toContain('setPpfPlannedInput(saved > 0 ? saved.toLocaleString')
    expect(holdings).toContain('setEpfServiceInput(saved > 0 ? String(saved) : \'\')')
    expect(holdings).toContain('placeholder="e.g. 60,000"')
    expect(holdings).toContain('placeholder="e.g. 10"')
    expect(holdings).not.toContain('placeholder={ppfInfo.plannedYearly')
    expect(holdings).not.toContain('placeholder={epfInfo.serviceYears')
  })
})

describe('fault 41 — nominee displays; Edit clearing clears', () => {
  it('typed nominee is the fallback everywhere; CAS map wins when present', () => {
    const h = holding({ folio: '12345/67', nominee: 'Mother' })
    expect(nomineeForHolding(h, {})).toBe('Mother')
    expect(nomineeForHolding(h, { '12345/67': 'Father' })).toBe('Father')
    expect(nomineeForHolding(holding({ nominee: '  ' }), {})).toBeNull()
    // Money Saver agrees: typed nominee counts as recorded.
    const check = nomineeCheck({
      holdings: [h],
      goals: [],
      allocations: {},
      buckets: [],
      nominees: {},
    } as Parameters<typeof nomineeCheck>[0])
    expect(check.missing).toHaveLength(0)
    expect(check.mfFolioDone).toBe(1)
    // Family grouping agrees too.
    expect(groupFoliosForFamily([h], {})[0].nominee).toBe('Mother')
  })

  it('clearing account/ticker/purity/maturity/nominee actually clears', () => {
    const h = holding({
      assetType: 'fd',
      accountNumber: 'ACC123',
      ticker: 'ABC',
      metalPurity: '24K',
      maturityDate: '2027-01-01',
      nominee: 'Mother',
    })
    const draft = { ...holdingEditDraft(h), account: '', ticker: ' ', purity: '', maturity: '', nominee: '' }
    const next = applyHoldingEdit(h, draft)
    expect(next.accountNumber).toBeNull()
    expect(next.ticker).toBeUndefined()
    expect(next.metalPurity).toBeUndefined()
    expect(next.maturityDate).toBeUndefined()
    expect(next.nominee).toBeUndefined()
  })

  it('untouched edit round-trips; blank numerics/name keep old values', () => {
    const h = holding({ nominee: 'Mother', accountNumber: 'ACC123' })
    expect(applyHoldingEdit(h, holdingEditDraft(h))).toMatchObject({
      name: h.name,
      invested: h.invested,
      nominee: 'Mother',
      accountNumber: 'ACC123',
    })
    const blanked = applyHoldingEdit(h, { ...holdingEditDraft(h), name: '', invested: '' })
    expect(blanked.name).toBe(h.name)
    expect(blanked.invested).toBe(h.invested)
  })
})
