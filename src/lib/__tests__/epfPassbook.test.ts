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

const REAL_FY2627 = `
Employees' Provident Fund Organisation
Member Passbook
UAN : 100123456789
Member ID : GNGGN19505400000041422
Establishment Name : EXAMPLE EMPLOYER PVT LTD
विवरण / Particulars कर्मचारी शेयर / Employee Balance नियोक्ता शेयर / Employer Balance पेंशन शेयर / Pension Balance
OB Int. Updated upto 31/03/2026 1,54,959 57,190 10,000
वेतन माह / Wage Month ट्रांसेक्शन / Transaction विवरण / Particulars वेतन / Wages अंशदान / Contribution
Mar-2026 01-04-2026 CR Cont. for the Due-Month 202604 40,000 15,000 7,800 3,550 1,250
Apr-2026 01-05-2026 CR Cont. for the Due-Month 202605 40,000 15,000 7,800 3,550 1,250
May-2026 01-06-2026 CR Cont. for the Due-Month 202606 41,107 15,000 7,933 3,683 1,250
Jun-2026 27-10-2026 CR Cont. for the Due-Month 202607 1,107 0 133 133 0
Jun-2026 26-07-2026 CR Cont. for the Due-Month 202607 41,107 15,000 7,933 3,683 1,250
Jul-2026 18-08-2026 CR Cont. for the Due-Month 202608 41,107 15,000 7,933 3,683 1,250
Aug-2026 20-09-2026 CR Cont. for the Due-Month 202609 41,107 15,000 7,933 3,683 1,250
Sep-2026 30-10-2026 CR Cont. for the Due-Month 202610 41,107 19,667 7,933 3,295 1,638
Oct-2026 19-11-2026 CR Cont. for the Due-Month 202611 41,107 25,000 7,933 2,850 2,083
Nov-2026 17-12-2026 CR Cont. for the Due-Month 202612 41,107 25,000 7,933 2,850 2,083
Total Contributions for the year [ 2026 ] 71,264 30,960 13,304
Total Transfer-Ins/VDRs for the year [ 2026 ] 0 0 0
Total Withdrawals for the year [ 2026 ] 0 0 0
Int. Updated upto 31/03/2027 0 0 0
Closing Balance as on 31/03/2027 2,26,223 88,150 23,304
`

describe('real bilingual passbook FY2026-27 (user screenshot)', () => {
  it('closing row authoritative, FY from closing date, member ID no-slash, 10 txns', () => {
    const r = parseEpfPassbookText(REAL_FY2627)
    expect(r.ok).toBe(true)
    expect(r.meta?.employeeShare).toBe(226223)
    expect(r.meta?.employerShare).toBe(88150)
    expect(r.meta?.pension).toBe(23304)
    expect(r.meta?.closingBalance).toBe(314373)
    expect(r.meta?.interestCredited).toBe(0)
    expect(r.meta?.fy).toBe('2026-27')
    expect(r.meta?.memberIdMasked).toBe('••••1422')
    // Full IDs stored for EPF-detail eye toggle only.
    expect(r.meta?.memberId).toBe('GNGGN19505400000041422')
    expect(r.meta?.uan).toBe('100123456789')
    expect(r.meta?.accounts?.[0].memberId).toBe('GNGGN19505400000041422')
    expect(r.meta?.transactions.length).toBe(10)
    expect(r.meta?.transactions.reduce((s, t) => s + t.employeeShare, 0)).toBe(71264)
    expect(r.meta?.transactions.reduce((s, t) => s + t.employerShare, 0)).toBe(30960)
    expect(r.meta?.transactions.reduce((s, t) => s + t.pension, 0)).toBe(13304)
    expect(r.meta?.transactions.find((t) => t.date === '2026-10-27')).toMatchObject({ employeeShare: 133, employerShare: 133, pension: 0 })
  })

  it('re-upload same PDF merges to same totals, one account, no double txns', () => {
    const m1 = metaOf(REAL_FY2627, '2026-12-19')
    const m = mergeEpfPassbookMeta(m1, metaOf(REAL_FY2627, '2026-12-20'))
    expect(m.accounts?.length).toBe(1)
    expect(m.closingBalance).toBe(314373)
    expect(m.employeeShare).toBe(226223)
    expect(m.transactions.length).toBe(10)
    expect(m.interestCredited).toBe(0)
  })

  it('legacy stored copy (member not read, FY 2025-26, untagged txns) + re-upload = one account', () => {
    const fresh = metaOf(REAL_FY2627, '2026-12-20')
    const legacy: EpfPassbookMeta = {
      ...fresh, memberIdMasked: undefined, fy: '2025-26', lastUpdated: '2026-12-19',
      employeeShare: 223464, employerShare: 86639, closingBalance: 310103,
      transactions: fresh.transactions.map((t) => ({ ...t, memberIdMasked: undefined, particulars: 'Contribution' })),
      accounts: [{ fy: '2025-26', employeeShare: 223464, employerShare: 86639, pension: 23304, interestCredited: 0, closingBalance: 310103 }],
      importedFys: ['2025-26'],
    }
    const m = mergeEpfPassbookMeta(legacy, fresh)
    expect(m.accounts?.length).toBe(1)
    expect(m.closingBalance).toBe(314373)
    expect(m.employeeShare).toBe(226223)
    expect(m.employerShare).toBe(88150)
    expect(m.fy).toBe('2026-27')
    expect(m.transactions.length).toBe(10)
  })

  it('older FY same member keeps FY2026-27 closing 314373', () => {
    const olderFy = REAL_FY2627
      .replace('OB Int. Updated upto 31/03/2026 1,54,959 57,190 10,000', 'OB Int. Updated upto 31/03/2025 1,00,000 40,000 5,000')
      .replace(/Closing Balance as on 31\/03\/2027.*/, 'Closing Balance as on 31/03/2026 1,54,959 57,190 10,000')
    const m = mergeEpfPassbookMeta(metaOf(REAL_FY2627, '2026-12-19'), metaOf(olderFy, '2026-12-20'))
    expect(m.accounts?.length).toBe(1)
    expect(m.closingBalance).toBe(314373)
    expect(m.fy).toBe('2026-27')
  })
})

const FY25 = `EPF Passbook [ Financial Year - 2025-2026 ]
Member ID
GNGGN19505400000041422
OB Int. Updated upto 31/03/2025 0 0 0
Jul-2025 01-08-2025 CR Cont. for the Due-Month 202508 32,258 15,000 3,871 2,621 1,250
Aug-2025 01-09-2025 CR Cont. for the Due-Month 202509 40,000 15,000 7,800 3,550 1,250
Sep-2025 01-10-2025 CR Cont. for the Due-Month 202510 40,000 15,000 7,800 3,550 1,250
Oct-2025 01-11-2025 CR Cont. for the Due-Month 202511 40,000 15,000 7,800 3,550 1,250
Oct-2025 01-12-2025 CR TRANSFER IN (Old Member Id-:DSNHP003369100E0044034) 0 0 88,037 26,899 0
Nov-2025 01-12-2025 CR Cont. for the Due-Month 202512 40,000 15,000 7,800 3,550 1,250
Dec-2025 01-01-2026 CR Cont. for the Due-Month 202601 40,000 15,000 7,800 3,550 1,250
Jan-2026 01-02-2026 CR Cont. for the Due-Month 202602 40,000 15,000 7,800 3,550 1,250
Feb-2026 01-12-2025 CR TRANSFER IN (Old Member Id-:DSNHP003369100E0044034) 0 0 4,718 1,442 0
Feb-2026 01-03-2026 CR Cont. for the Due-Month 202603 40,000 15,000 7,800 3,550 1,250
Total Contributions for the year [ 2025 ] 58,471 27,471 10,000
Total Transfer-Ins/VDRs for the year [ 2025 ] 92,755 28,341 0
Total Withdrawals for the year [ 2025 ] 0 0 0
Int. Updated upto 31/03/2026 3,733 1,378 0
Closing Balance as on 31/03/2026 1,54,959 57,190 10,000`

const FY26 = `EPF Passbook [ Financial Year - 2026-2027 ]
Member ID
GNGGN19505400000041422
OB Int. Updated upto 31/03/2026 1,54,959 57,190 10,000
Mar-2026 01-04-2026 CR Cont. for the Due-Month 202604 40,000 15,000 7,800 3,550 1,250
Apr-2026 01-05-2026 CR Cont. for the Due-Month 202605 40,000 15,000 7,800 3,550 1,250
May-2026 01-06-2026 CR Cont. for the Due-Month 202606 41,107 15,000 7,933 3,683 1,250
Jun-2026 27-10-2026 CR Cont. for the Due-Month 202607 1,107 0 133 133 0
Jun-2026 26-07-2026 CR Cont. for the Due-Month 202607 41,107 15,000 7,933 3,683 1,250
Jul-2026 18-08-2026 CR Cont. for the Due-Month 202608 41,107 15,000 7,933 3,683 1,250
Aug-2026 20-09-2026 CR Cont. for the Due-Month 202609 41,107 15,000 7,933 3,683 1,250
Sep-2026 30-10-2026 CR Cont. for the Due-Month 202610 41,107 19,667 7,933 3,295 1,638
Oct-2026 19-11-2026 CR Cont. for the Due-Month 202611 41,107 25,000 7,933 2,850 2,083
Nov-2026 17-12-2026 CR Cont. for the Due-Month 202612 41,107 25,000 7,933 2,850 2,083
Total Contributions for the year [ 2026 ] 71,264 30,960 13,304
Total Transfer-Ins/VDRs for the year [ 2026 ] 0 0 0
Total Withdrawals for the year [ 2026 ] 0 0 0
Int. Updated upto 31/03/2027 0 0 0
Closing Balance as on 31/03/2027 2,26,223 88,150 23,304`

// Split-line variant: pdfjs column grouping may put amounts on next line
const split = (s: string) => s
  .replace(/Closing Balance as on (\S+) /, 'Closing Balance as on $1\n')
  .replace(/Int\. Updated upto (\S+) /, 'Int. Updated upto $1\n')
  .replace(/OB Int\. Updated upto (\S+) /, 'OB Int. Updated upto $1\n')


describe('real two-FY passbooks, same Member ID (user screenshots 19 Dec)', () => {
  const checkMerged = (m: EpfPassbookMeta) => {
    expect(m.accounts?.length).toBe(1) // transfer-in Old Member Id is not an account
    expect(m.employeeShare).toBe(226223)
    expect(m.employerShare).toBe(88150)
    expect(m.pension).toBe(23304)
    expect(m.closingBalance).toBe(314373)
    expect(m.interestCredited).toBe(5111)
    expect(m.interestByFy).toEqual({ '2025-26': 5111 })
    expect(m.closingBalance - m.interestCredited).toBe(309262) // invested
    expect(m.transactions.length).toBe(20) // incl. 2 transfer-in rows
    expect(m.fy).toBe('2026-27')
  }
  it('FY2025-26 alone: closing 212149, interest 5111, invested 207038', () => {
    const m = metaOf(FY25, '2026-12-19')
    expect(m.closingBalance).toBe(212149)
    expect(m.employeeShare).toBe(154959)
    expect(m.employerShare).toBe(57190)
    expect(m.pension).toBe(10000)
    expect(m.interestCredited).toBe(5111)
    expect(m.transactions.length).toBe(10)
    expect(m.memberIdMasked).toBe('••••1422') // not Old Member Id ••••4034
  })
  it('both orders merge to 314373 / invested 309262 / interest 5111 / 1 account', () => {
    checkMerged(mergeEpfPassbookMeta(metaOf(FY25, '2026-12-19'), metaOf(FY26, '2026-12-19')))
    checkMerged(mergeEpfPassbookMeta(metaOf(FY26, '2026-12-19'), metaOf(FY25, '2026-12-19')))
  })
  it('split-line pdfjs layout (amounts on next line) parses identically', () => {
    checkMerged(mergeEpfPassbookMeta(metaOf(split(FY25), '2026-12-19'), metaOf(split(FY26), '2026-12-19')))
    checkMerged(mergeEpfPassbookMeta(metaOf(split(FY26), '2026-12-19'), metaOf(split(FY25), '2026-12-19')))
  })
  it('legacy phantom 2-account save heals to 1 account on re-upload', () => {
    const legacy: EpfPassbookMeta = {
      ...metaOf(FY26, '2026-12-19'), closingBalance: 310103, interestCredited: 0, interestByFy: undefined,
      accounts: [
        { fy: '2025-26', employeeShare: 151226, employerShare: 55812, pension: 10000, interestCredited: 0, closingBalance: 207038 },
        { memberIdMasked: '••••1422', fy: '2026-27', employeeShare: 72238, employerShare: 30827, pension: 13304, interestCredited: 0, closingBalance: 103065 },
      ],
    }
    const healed = mergeEpfPassbookMeta(
      mergeEpfPassbookMeta(legacy, metaOf(FY26, '2026-12-20')),
      metaOf(FY25, '2026-12-20'),
    )
    checkMerged(healed)
  })
  it('detail display: passbook closing authoritative over stale aggregate 310103', () => {
    const m = mergeEpfPassbookMeta(metaOf(FY25, '2026-12-19'), metaOf(FY26, '2026-12-19'))
    const holding = { assetType: 'epf', currentValue: 310103, invested: 310103, epfPassbook: m }
    expect(epfDetailDisplay(holding, 310103, 310103))
      .toEqual({ balance: 314373, invested: 309262, interest: 5111 })
  })
})
