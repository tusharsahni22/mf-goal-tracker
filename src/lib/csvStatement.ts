import { uid } from './format'
import type { Expense } from './types'

function splitCsvLine(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') {
      inQuotes = !inQuotes
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim())
      cur = ''
    } else {
      cur += ch
    }
  }
  out.push(cur.trim())
  return out
}

function normalizeDate(raw: string): string | null {
  const s = raw.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  const dmy = /^(\d{1,2})[/\-](\d{1,2})[/\-](\d{2,4})$/.exec(s)
  if (dmy) {
    const d = dmy[1].padStart(2, '0')
    const m = dmy[2].padStart(2, '0')
    const y = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3]
    return `${y}-${m}-${d}`
  }
  return null
}

function inferCategory(desc: string): string {
  const d = desc.toLowerCase()
  if (/swiggy|zomato|restaurant|cafe|food|dining/.test(d)) return 'Food & Dining'
  if (/bigbasket|blinkit|zepto|dmart|grocery|supermarket/.test(d)) return 'Groceries'
  if (/uber|ola|metro|fuel|petrol|irctc|rapido/.test(d)) return 'Transport'
  if (/rent|landlord/.test(d)) return 'Rent'
  if (/electricity|water|broadband|jio|airtel|gas|bill/.test(d)) return 'Utilities'
  if (/amazon|flipkart|myntra|shopping/.test(d)) return 'Shopping'
  if (/netflix|spotify|hotstar|prime|subscription/.test(d)) return 'Subscriptions'
  if (/pharmacy|apollo|hospital|clinic|med/.test(d)) return 'Health'
  if (/sip|mutual|zerodha|groww|kuvera/.test(d)) return 'SIPs & Investments'
  return 'Other'
}

/**
 * Pure in-browser CSV bank/card statement parser.
 * Never makes any network calls.
 */
export function parseStatementCsv(csvText: string): Expense[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  if (lines.length < 2) return []

  const headers = splitCsvLine(lines[0]).map((h) => h.toLowerCase())
  const dateIdx = headers.findIndex((h) => /date/.test(h))
  const descIdx = headers.findIndex((h) => /desc|narration|particular|merchant|remark/.test(h))
  const debitIdx = headers.findIndex((h) => /debit|withdrawal|dr\b/.test(h))
  const amtIdx = headers.findIndex((h) => /^amount$|txn.?amount/.test(h))

  if (dateIdx === -1 || (debitIdx === -1 && amtIdx === -1)) return []

  const expenses: Expense[] = []
  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i])
    const date = normalizeDate(cols[dateIdx] ?? '')
    if (!date) continue
    const rawAmt = (debitIdx >= 0 ? cols[debitIdx] : cols[amtIdx]) ?? ''
    const amount = parseFloat(rawAmt.replace(/[₹,\s]/g, ''))
    if (!Number.isFinite(amount) || amount <= 0) continue
    const note = descIdx >= 0 ? cols[descIdx] : ''
    expenses.push({
      id: uid('exp'),
      date,
      category: inferCategory(note),
      amount,
      note,
    })
  }
  return expenses
}
