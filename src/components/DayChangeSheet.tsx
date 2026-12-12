import { useEffect, useMemo, useState } from 'react'
import { HeaderDayChange, signedInr, signedPct } from '../lib/dayChange'
import { fmtDate, inr, inrPrecise } from '../lib/format'
import { haptics } from '../lib/haptics'

function shortName(name: string): string {
  return name.split(' — ')[0]
}

export default function DayChangeSheet({
  open,
  onClose,
  dayChange,
  lastNavRefresh,
  onImportCas,
  onSelectHolding,
}: {
  open: boolean
  onClose: () => void
  dayChange: HeaderDayChange | null
  lastNavRefresh: string | null
  onImportCas: () => void
  onSelectHolding?: (holdingId: string) => void
}) {
  const [dayFilter, setDayFilter] = useState<'All' | 'Gainers' | 'Losers'>('All')
  const [dayQuery, setDayQuery] = useState('')
  const [daySort, setDaySort] = useState<'amount' | 'pct' | 'name'>('amount')

  const filteredFunds = useMemo(() => {
    if (!dayChange) return []
    const q = dayQuery.trim().toLowerCase()
    const list = dayChange.funds.filter((f) => {
      if (dayFilter === 'Gainers' && f.change <= 0) return false
      if (dayFilter === 'Losers' && f.change >= 0) return false
      if (q && !f.holding.name.toLowerCase().includes(q)) return false
      return true
    })
    return [...list].sort((a, b) => {
      if (daySort === 'pct') return b.changePct - a.changePct
      if (daySort === 'name') return a.holding.name.localeCompare(b.holding.name)
      return b.change - a.change
    })
  }, [dayChange, dayFilter, dayQuery, daySort])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        haptics.tap()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  const refreshDate = lastNavRefresh
    ? new Date(lastNavRefresh).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
    : null
  const headlineChange = dayChange?.complete ? signedInr(dayChange.totalChange) : '—'
  const headlineColor = dayChange?.complete
    ? dayChange.totalChange > 0
      ? 'var(--green)'
      : dayChange.totalChange < 0
        ? 'var(--red)'
        : 'var(--text)'
    : 'var(--text)'

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center sm:items-center">
      <div
        className="fixed inset-0"
        style={{ background: 'rgba(4, 8, 18, 0.55)' }}
        onClick={() => {
          haptics.tap()
          onClose()
        }}
        aria-hidden
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Today's change"
        className="gt-sheet-panel relative z-10 w-full max-w-md rounded-t-[32px] border-t px-5 pb-6 pt-3 sm:rounded-[32px] sm:border"
        style={{
          background: 'var(--surface)',
          borderColor: 'var(--border)',
          maxHeight: '85dvh',
          overflowY: 'auto',
        }}
      >
        <div
          className="mx-auto mb-4 h-[5px] w-11 rounded-full sm:hidden"
          style={{ background: 'var(--border)' }}
          aria-hidden
        />
        <h3 className="text-[19px] font-bold tracking-tight" style={{ color: 'var(--text)' }}>
          Today&rsquo;s change
        </h3>
        <p className="gt-sub mt-1">
          Fund-wise move at the {refreshDate ? `${refreshDate} close` : 'latest NAV close'}.
        </p>

        <div style={{ fontSize: 30, fontWeight: 800, letterSpacing: '-0.02em', marginTop: 14, color: headlineColor }}>
          {headlineChange}{' '}
          {dayChange?.complete && (
            <span style={{ fontSize: 16 }}>{signedPct(dayChange.pct)}</span>
          )}
        </div>

        <div className="gt-search">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14Zm10 3-4.3-4.3" />
          </svg>
          <input
            value={dayQuery}
            onChange={(e) => setDayQuery(e.target.value)}
            placeholder="Search funds"
            aria-label="Search funds"
          />
        </div>

        <div className="gt-day-controls">
          <div className="gt-chips">
            {(['All', 'Gainers', 'Losers'] as const).map((f) => (
              <button
                key={f}
                type="button"
                className={dayFilter === f ? 'on' : ''}
                onClick={() => {
                  haptics.tap()
                  setDayFilter(f)
                }}
              >
                {f}
              </button>
            ))}
          </div>
          <select
            className="gt-day-sort"
            value={daySort}
            onChange={(e) => setDaySort(e.target.value as 'amount' | 'pct' | 'name')}
            aria-label="Sort funds"
          >
            <option value="amount">By amount</option>
            <option value="pct">By %</option>
            <option value="name">By name</option>
          </select>
        </div>

        {!dayChange?.complete && (
          <button
            type="button"
            className="gt-banner amber"
            onClick={() => {
              onClose()
              onImportCas()
            }}
          >
            <b>Some holdings need NAV history</b>
            <p>Import a Detailed CAS or refresh NAV to compute the complete 1-day change.</p>
          </button>
        )}

        {filteredFunds.length > 0 ? (
          <div className="gt-rows mt-2">
            {filteredFunds.map((f) => {
              const color =
                f.change > 0 ? 'var(--green)' : f.change < 0 ? 'var(--red)' : 'var(--muted)'
              return (
                <button
                  key={f.holding.id}
                  type="button"
                  className="gt-row"
                  onClick={() => {
                    haptics.tap()
                    onSelectHolding?.(f.holding.id)
                    onClose()
                  }}
                >
                  <span className="main">
                    <b>{shortName(f.holding.name).replace(/^quant\b/i, 'Quant').replace(/Nifty50Index/g, 'Nifty 50 Index')}</b>
                    <span>
                      {inr(f.holding.currentValue)} · NAV {inrPrecise(f.holding.nav ?? 0)}
                      {f.holding.navDate ? ` (${fmtDate(f.holding.navDate)})` : ''}
                    </span>
                  </span>
                  <span className="amt">
                    <b style={{ color }}>{signedInr(f.change)}</b>
                    <span style={{ color }}>{signedPct(f.changePct)}</span>
                  </span>
                </button>
              )
            })}
          </div>
        ) : (
          <div className="gt-empty">
            <b>No funds here</b>
            <p className="gt-sub">Nothing in this filter today.</p>
          </div>
        )}

        <button
          type="button"
          className="gt-btn"
          onClick={() => {
            haptics.tap()
            onClose()
          }}
        >
          Close
        </button>
      </div>
    </div>
  )
}
