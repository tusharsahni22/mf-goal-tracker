import { describe, expect, it } from 'vitest'
import { parseEpfPassbookText, parseIndianNumber } from '../epfPassbook'

const SAMPLE = `
Employees' Provident Fund Organisation
Member Passbook
UAN : 100123456789
Member ID : BG/BNG/12345/678
Establishment Name : ACME TECHNOLOGIES PVT LTD
Financial Year : 2025-2026
Opening Balance as on 01/04/2025 Employee Share 2,00,000.00 Employer Share 1,30,000.00 Pension Contribution 60,000.00
Wage Month Transaction Date Particulars Employee Share Employer Share Pension Contribution
Apr-2025 15/05/2025 Contribution for Apr-2025 3,600.00 1,101.00 1,249.00
May-2025 15/06/2025 Contribution for May-2025 3,600.00 1,101.00 1,249.00
Mar-2026 31/03/2026 Interest credited for 2025-2026 7,000.00 4,500.00 0.00
Closing Balance as on 31/03/2026 Employee Share 2,14,200.00 Employer Share 1,36,702.00 Pension Contribution 62,498.00
`

describe('parseEpfPassbookText', () => {
  it('parses balances, pension separate, interest, FY, transactions', () => {
    const r = parseEpfPassbookText(SAMPLE)
    expect(r.ok).toBe(true)
    expect(r.meta?.employeeShare).toBe(214200)
    expect(r.meta?.employerShare).toBe(136702)
    expect(r.meta?.pension).toBe(62498)
    expect(r.meta?.closingBalance).toBe(214200 + 136702) // pension excluded
    expect(r.meta?.interestCredited).toBe(11500)
    expect(r.meta?.fy).toBe('2025-26')
    expect(r.meta?.employer).toContain('ACME')
    expect(r.meta?.uanMasked).toBe('••••6789')
    expect(r.meta?.transactions.length).toBe(3)
    expect(r.meta?.transactions[0]).toMatchObject({ wageMonth: 'Apr-2025', employeeShare: 3600, pension: 1249 })
  })

  it('derives closing from opening + transactions when unlabelled', () => {
    const r = parseEpfPassbookText(SAMPLE.replace(/Closing Balance[\s\S]*$/, ''))
    expect(r.ok).toBe(true)
    expect(r.meta?.employeeShare).toBe(200000 + 3600 + 3600 + 7000)
  })

  it('rejects non-passbook text without throwing', () => {
    expect(parseEpfPassbookText('hello world').ok).toBe(false)
    expect(parseEpfPassbookText('').ok).toBe(false)
  })

  it('parses Indian numbers', () => {
    expect(parseIndianNumber('1,23,456.78')).toBe(123456.78)
    expect(parseIndianNumber('(1,000.00)')).toBe(-1000)
  })
})

import { mergeEpfPassbookMeta } from '../epfPassbook'
import type { EpfPassbookMeta } from '../types'

const OLDER = `
Employees' Provident Fund Organisation
Member Passbook
UAN : 100123456789
Member ID : BG/BNG/12345/678
Establishment Name : ACME TECHNOLOGIES PVT LTD
Financial Year : 2024-2025
Opening Balance as on 01/04/2024 Employee Share 1,80,000.00 Employer Share 1,20,000.00 Pension Contribution 55,000.00
Apr-2024 15/05/2024 Contribution for Apr-2024 3,600.00 1,101.00 1,249.00
Mar-2025 31/03/2025 Interest credited for 2024-2025 6,000.00 4,000.00 0.00
Closing Balance as on 31/03/2025 Employee Share 1,89,600.00 Employer Share 1,25,101.00 Pension Contribution 56,249.00
`

function metaOf(text: string, lastUpdated: string): EpfPassbookMeta {
  const r = parseEpfPassbookText(text)
  if (!r.meta) throw new Error('fixture did not parse')
  return { ...r.meta, warnings: r.warnings, lastUpdated }
}

describe('mergeEpfPassbookMeta (multi-FY)', () => {
  const older = metaOf(OLDER, '2026-12-19')
  const newer = metaOf(SAMPLE, '2026-12-19')

  it('merges two FY PDFs: union transactions, balance from later FY, interest summed', () => {
    const m = mergeEpfPassbookMeta(older, newer)
    expect(m.closingBalance).toBe(newer.closingBalance)
    expect(m.fy).toBe('2025-26')
    expect(m.importedFys).toEqual(['2024-25', '2025-26'])
    expect(m.transactions.length).toBe(older.transactions.length + newer.transactions.length)
    expect(m.transactions[0].wageMonth).toBe('Apr-2024') // chronological
    expect(m.interestByFy).toEqual({ '2024-25': 10000, '2025-26': 11500 })
    expect(m.interestCredited).toBe(21500)
  })

  it('older PDF uploaded after newer does not regress balance, still adds transactions', () => {
    const m = mergeEpfPassbookMeta(newer, older)
    expect(m.closingBalance).toBe(newer.closingBalance)
    expect(m.employeeShare).toBe(newer.employeeShare)
    expect(m.fy).toBe('2025-26')
    expect(m.transactions.length).toBe(older.transactions.length + newer.transactions.length)
    expect(m.importedFys).toEqual(['2024-25', '2025-26'])
  })

  it('dedupes an overlapping month present in both PDFs', () => {
    const overlap: EpfPassbookMeta = {
      ...older,
      transactions: [...older.transactions, newer.transactions[0]],
    }
    const m = mergeEpfPassbookMeta(overlap, newer)
    expect(m.transactions.length).toBe(older.transactions.length + newer.transactions.length)
    expect(m.transactions.filter((t) => t.wageMonth === 'Apr-2025').length).toBe(1)
  })

  it('same-FY re-upload does not double count interest or transactions', () => {
    const m = mergeEpfPassbookMeta(newer, { ...newer, lastUpdated: '2026-12-20' })
    expect(m.interestCredited).toBe(11500)
    expect(m.interestByFy).toEqual({ '2025-26': 11500 })
    expect(m.transactions.length).toBe(newer.transactions.length)
    expect(m.closingBalance).toBe(newer.closingBalance)
    expect(m.lastUpdated).toBe('2026-12-20')
  })

  it('seeds per-FY interest from a pre-merge save without interestByFy', () => {
    const legacy: EpfPassbookMeta = { ...older, interestByFy: undefined, importedFys: undefined }
    const m = mergeEpfPassbookMeta(legacy, newer)
    expect(m.interestByFy).toEqual({ '2024-25': 10000, '2025-26': 11500 })
    expect(m.importedFys).toEqual(['2024-25', '2025-26'])
  })

  it('different Member IDs: both accounts kept, balances summed, warning shown', () => {
    const otherEmployer = metaOf(
      SAMPLE.replace('BG/BNG/12345/678', 'DL/CPM/99999/111'), '2026-12-19')
    const m = mergeEpfPassbookMeta(older, otherEmployer)
    expect(m.accounts?.length).toBe(2)
    expect(m.closingBalance).toBe(older.closingBalance + otherEmployer.closingBalance)
    expect(m.employeeShare).toBe(older.employeeShare + otherEmployer.employeeShare)
    expect(m.employerShare).toBe(older.employerShare + otherEmployer.employerShare)
    expect(m.pension).toBe(older.pension + otherEmployer.pension)
    expect(m.warnings?.some((w) => /Different Member IDs/.test(w))).toBe(true)
    // Same Member ID across FYs: one account, no such warning.
    const same = mergeEpfPassbookMeta(older, newer)
    expect(same.accounts?.length).toBe(1)
    expect(same.warnings?.some((w) => /Different Member IDs/.test(w)) ?? false).toBe(false)
  })

  it('sums a ₹3,14,373 account with a second employer account instead of replacing', () => {
    const first: EpfPassbookMeta = {
      ...newer, memberIdMasked: '••••1422', employeeShare: 200000, employerShare: 114373,
      closingBalance: 314373, accounts: undefined, transactions: newer.transactions,
    }
    const second: EpfPassbookMeta = {
      ...older, memberIdMasked: '••••9876', employeeShare: 60000, employerShare: 40000,
      closingBalance: 100000, accounts: undefined,
    }
    const m = mergeEpfPassbookMeta(first, second)
    expect(m.closingBalance).toBe(414373)
    expect(m.accounts?.map((a) => a.closingBalance).sort((x, y) => x - y)).toEqual([100000, 314373])
  })

  it('same Member ID newer FY replaces only that account, other employer untouched', () => {
    const otherEmployer = metaOf(
      SAMPLE.replace('BG/BNG/12345/678', 'DL/CPM/99999/111'), '2026-12-19')
    const both = mergeEpfPassbookMeta(older, otherEmployer)
    const refreshed = mergeEpfPassbookMeta(both, newer) // newer FY, older's Member ID
    expect(refreshed.accounts?.length).toBe(2)
    expect(refreshed.closingBalance).toBe(newer.closingBalance + otherEmployer.closingBalance)
    // Older FY of that member uploaded again must not regress its account.
    const regressed = mergeEpfPassbookMeta(refreshed, older)
    expect(regressed.closingBalance).toBe(refreshed.closingBalance)
  })

  it('re-uploading the same PDFs does not double count balance, interest or transactions', () => {
    const otherEmployer = metaOf(
      SAMPLE.replace('BG/BNG/12345/678', 'DL/CPM/99999/111'), '2026-12-19')
    const both = mergeEpfPassbookMeta(older, otherEmployer)
    const again = mergeEpfPassbookMeta(mergeEpfPassbookMeta(both, older), otherEmployer)
    expect(again.closingBalance).toBe(both.closingBalance)
    expect(again.interestCredited).toBe(both.interestCredited)
    expect(again.transactions.length).toBe(both.transactions.length)
    expect(again.accounts?.length).toBe(2)
  })

  it('keeps transactions from both Member IDs, tagged per account', () => {
    const otherEmployer = metaOf(
      SAMPLE.replace('BG/BNG/12345/678', 'DL/CPM/99999/111'), '2026-12-19')
    const m = mergeEpfPassbookMeta(older, otherEmployer)
    expect(m.transactions.length).toBe(older.transactions.length + otherEmployer.transactions.length)
    const members = new Set(m.transactions.map((t) => t.memberIdMasked))
    expect(members.size).toBe(2)
  })

  it('legacy save (old replace-merge) + re-upload of older employer sums, no interest double count', () => {
    const otherEmployer = metaOf(
      SAMPLE.replace('BG/BNG/12345/678', 'DL/CPM/99999/111'), '2026-12-19')
    // What the old code stored after uploading older then otherEmployer:
    // top level = later account only, interest merged across both FYs.
    const legacy: EpfPassbookMeta = {
      ...otherEmployer, accounts: undefined,
      transactions: [...older.transactions, ...otherEmployer.transactions]
        .map((t) => ({ ...t, memberIdMasked: undefined })),
      interestByFy: { '2024-25': 10000, '2025-26': 11500 },
      interestCredited: 21500, importedFys: ['2024-25', '2025-26'],
      warnings: ['Different Member IDs (••••0678 and ••••0111) — balance shown is only the later employer\'s account.'],
    }
    const m = mergeEpfPassbookMeta(legacy, older)
    expect(m.accounts?.length).toBe(2)
    expect(m.closingBalance).toBe(older.closingBalance + otherEmployer.closingBalance)
    expect(m.interestCredited).toBe(21500)
    expect(m.transactions.length).toBe(older.transactions.length + otherEmployer.transactions.length)
    expect(m.warnings?.some((w) => /only the later employer/.test(w)) ?? false).toBe(false)
  })

  it('no existing passbook returns incoming normalised', () => {
    const m = mergeEpfPassbookMeta(undefined, newer)
    expect(m.closingBalance).toBe(newer.closingBalance)
    expect(m.importedFys).toEqual(['2025-26'])
    expect(m.interestCredited).toBe(11500)
  })
})

import { epfDetailDisplay, selectPrimaryEpfHolding } from '../epfPassbook'

describe('EPF primary selection + detail display (₹0 screen fix)', () => {
  const pb = (closing: number, interest: number): EpfPassbookMeta => ({
    employeeShare: closing * 0.6, employerShare: closing * 0.4, pension: 13304,
    interestCredited: interest, closingBalance: closing, fy: '2026-27',
    lastUpdated: '2026-12-19', transactions: [],
  })
  it('passbook holding wins over empty manual entry listed first', () => {
    const empty = { assetType: 'epf', currentValue: 0, invested: 0 }
    const imported = { assetType: 'epf', currentValue: 314373, invested: 300000, epfPassbook: pb(314373, 14373) }
    expect(selectPrimaryEpfHolding([empty, imported])).toBe(imported)
  })
  it('falls back to largest current value without passbook', () => {
    const a = { assetType: 'epf', currentValue: 0, invested: 0 }
    const b = { assetType: 'epf', currentValue: 50000, invested: 45000 }
    expect(selectPrimaryEpfHolding([a, b])).toBe(b)
    expect(selectPrimaryEpfHolding([{ assetType: 'mf', currentValue: 9, invested: 9 }])).toBeUndefined()
  })
  it('hero never ₹0 when passbook exists but aggregate excluded it', () => {
    const imported = { assetType: 'epf', currentValue: 314373, invested: 300000, hidden: true, epfPassbook: pb(314373, 14373) }
    expect(epfDetailDisplay(imported, 0, 0)).toEqual({ balance: 314373, invested: 300000, interest: 14373 })
  })
  it('keeps aggregate figures when they already include the passbook', () => {
    const imported = { assetType: 'epf', currentValue: 314373, invested: 300000, epfPassbook: pb(314373, 14373) }
    expect(epfDetailDisplay(imported, 314373, 300000)).toEqual({ balance: 314373, invested: 300000, interest: 14373 })
    expect(epfDetailDisplay(undefined, 0, 0)).toEqual({ balance: 0, invested: 0, interest: 0 })
  })
})
