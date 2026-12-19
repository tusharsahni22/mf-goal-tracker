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
