import { useMemo, useState } from 'react'

const HELP_ENTRIES = [
  {
    term: 'XIRR & Real XIRR',
    section: 'Dashboard / Goals',
    text: 'XIRR is your annualised return accounting for exact investment dates (365.25-day year). Real XIRR adjusts every cash flow for India CPI-C inflation so you see purchasing-power growth.',
  },
  {
    term: 'NAV (Net Asset Value)',
    section: 'Header / Holdings',
    text: 'Price of 1 mutual fund unit published once daily (~11pm IST) by AMFI via mfapi.in. Refresh NAV uses the lightweight /latest endpoint.',
  },
  {
    term: 'Monte Carlo Goal Probability',
    section: 'Goals / Retirement',
    text: 'Simulates 10,000 random market paths using editable return and volatility (swings) assumptions to estimate your odds of reaching a goal or surviving retirement.',
  },
  {
    term: 'Glide Path',
    section: 'Goals / Analysis',
    text: 'Gradually shifts money from equity into debt/liquid funds as a goal approaches its target date so a late market drop does not derail the goal.',
  },
  {
    term: 'LTCG & FIFO Tax',
    section: 'Analysis',
    text: 'First-In First-Out lot matching for redemptions, applying the ₹1.25L annual LTCG exemption on equity gains held > 12 months.',
  },
  {
    term: 'Sharpe & Sortino Ratios',
    section: 'Analysis (Risk)',
    text: 'Sharpe measures excess return over the 91-day T-bill yield per unit of total volatility. Sortino only penalises downside swings below your minimum acceptable return.',
  },
  {
    term: '3-Bucket & 5-Bucket Withdrawal',
    section: 'Retirement',
    text: 'Splits your retirement pot into Safety, Income, and Growth buckets (or 5 time-segmented buckets) with separate healthcare inflation, tax drag, and EPF/NPS unlock age.',
  },
  {
    term: 'Non-MF Assets (EPF, PPF, NPS, FD, RD, Stocks, SGB)',
    section: 'Holdings',
    text: 'Track all assets in one portfolio and link them to goals. EPF (8.25%) and PPF (7.1%) defaults are configurable; SGB pays 2.5% p.a. half-yearly on issue price.',
  },
  {
    term: 'CAS Import & CSV Statement Import',
    section: 'Import CAS / Expenses',
    text: 'Both Detailed CAS PDFs and bank/card CSV statements are parsed 100% in your browser. Nothing is uploaded unless you sign in to sync with MongoDB.',
  },
]

export default function HelpModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [q, setQ] = useState('')
  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase()
    if (!s) return HELP_ENTRIES
    return HELP_ENTRIES.filter(
      (e) =>
        e.term.toLowerCase().includes(s) ||
        e.section.toLowerCase().includes(s) ||
        e.text.toLowerCase().includes(s),
    )
  }, [q])

  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Help Guide">
      <button type="button" onClick={onClose} className="absolute inset-0 bg-black/65 backdrop-blur-sm" aria-label="Close help" />
      <div
        className="relative z-10 flex max-h-[85vh] w-full max-w-2xl flex-col rounded-2xl border p-5 shadow-2xl"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-bold">Help &amp; Financial Glossary</h2>
          <button onClick={onClose} className="rounded-lg px-2 py-1 text-sm font-bold" style={{ color: 'var(--muted)' }}>
            ✕
          </button>
        </div>
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search terms, tabs, or formulas (e.g. XIRR, Monte Carlo, Sharpe, PPF)…"
          className="mt-3 w-full rounded-xl border px-3 py-2 text-sm outline-none"
          style={{ borderColor: 'var(--border-strong)', background: 'var(--input-bg)', color: 'var(--text)' }}
        />
        <div className="mt-4 space-y-3 overflow-y-auto pr-1">
          {filtered.map((item) => (
            <div key={item.term} className="rounded-xl border p-3" style={{ borderColor: 'var(--border)' }}>
              <div className="flex items-center justify-between gap-2">
                <strong className="text-sm">{item.term}</strong>
                <span className="text-[11px]" style={{ color: 'var(--muted)' }}>{item.section}</span>
              </div>
              <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--text-2)' }}>
                {item.text}
              </p>
            </div>
          ))}
          {filtered.length === 0 && (
            <p className="text-center text-xs" style={{ color: 'var(--muted)' }}>
              No matching help topics.
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
