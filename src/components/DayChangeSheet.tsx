/**
 * Today's-change sheet — opened by tapping the header chip.
 * Fund-wise detail: each fund's NAV, NAV date and its own 1-day change
 * (₹ and %), plus the last refresh time and how many funds updated.
 * The header chip only ever shows a COMPLETE total; when any priceable fund
 * is missing history the sheet says so plainly and withholds the total.
 */
import { useEffect, useMemo, useState } from 'react'
import { HeaderDayChange, signedInr, signedPct } from '../lib/dayChange'
import { brokerDisplayName } from '../lib/broker'
import { fmtDate, inr, inrPrecise, pct } from '../lib/format'
import { haptics } from '../lib/haptics'
import { SegmentedSelect } from './StyledSelect'

function shortName(name: string): string {
  return name.split(' — ')[0]
}

function direction(change: number): { symbol: string; color: string } {
  if (change > 0) return { symbol: '▲', color: 'var(--green)' }
  if (change < 0) return { symbol: '▼', color: 'var(--rose)' }
  return { symbol: '—', color: 'var(--muted)' }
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
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<'all' | 'gainers' | 'losers'>('all')
  const [sortBy, setSortBy] = useState<'amount' | 'pct' | 'name'>('amount')

  const filteredFunds = useMemo(() => {
    if (!dayChange) return []
    const q = search.trim().toLowerCase()
    const list = dayChange.funds.filter((f) => {
      if (filter === 'gainers' && f.change <= 0) return false
      if (filter === 'losers' && f.change >= 0) return false
      if (!q) return true
      return (
        f.holding.name.toLowerCase().includes(q) ||
        (f.holding.folio ?? '').toLowerCase().includes(q)
      )
    })
    return [...list].sort((a, b) => {
      if (sortBy === 'name') return a.holding.name.localeCompare(b.holding.name)
      if (sortBy === 'pct') return Math.abs(b.changePct) - Math.abs(a.changePct)
      return Math.abs(b.change) - Math.abs(a.change)
    })
  }, [dayChange, search, filter, sortBy])

  useEffect(() => {
    if (!open) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        haptics.tap()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = prevOverflow
      window.removeEventListener('keydown', onKey)
    }
  }, [open, onClose])

  if (!open) return null
  const d = direction(dayChange?.totalChange ?? 0)
  const refreshLabel = lastNavRefresh
    ? new Date(lastNavRefresh).toLocaleString('en-IN', {
        day: 'numeric',
        month: 'short',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
        timeZone: 'Asia/Kolkata',
      })
    : null
  return (
    <div className="fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-label="Today's change">
      <button
        className="sheet-backdrop absolute inset-0 h-full w-full bg-black/60"
        aria-label="Close today's change"
        onClick={() => {
          haptics.tap()
          onClose()
        }}
      />
      <div className="sheet-panel">
        <div className="shrink-0 border-b px-4 pt-2.5 pb-3 sm:px-5 sm:pt-4" style={{ borderColor: 'var(--border)' }}>
          <div className="mx-auto mb-2.5 h-1 w-10 rounded-full sm:hidden" style={{ background: 'var(--border-strong)' }} aria-hidden />
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-sm font-bold sm:text-base" style={{ color: 'var(--text)' }}>
                Today&rsquo;s change
              </h2>
              <p className="mt-0.5 text-[11px] leading-snug sm:text-xs" style={{ color: 'var(--muted)' }}>
                vs previous published NAV (~11pm IST, not intraday live).
              </p>
            </div>
            <button
              onClick={() => {
                haptics.tap()
                onClose()
              }}
              className="flex h-8 w-8 min-h-0 shrink-0 items-center justify-center rounded-full border text-sm sm:h-9 sm:w-9"
              style={{ borderColor: 'var(--border-strong)', color: 'var(--text-2)' }}
              aria-label="Close"
            >
              ✕
            </button>
          </div>
        </div>
        <div className="sheet-body px-4 py-3 pb-8 sm:px-5 sm:pb-5">

        {dayChange == null ? (
          <div className="rounded-2xl border px-4 py-4" style={{ borderColor: 'var(--border)', background: 'var(--card)' }}>
            <p className="text-sm" style={{ color: 'var(--text-2)' }}>
              No holdings with units yet — import your Detailed CAS or add a fund with units to see
              today&rsquo;s change.
            </p>
            <button
              onClick={() => {
                haptics.primary()
                onClose()
                onImportCas()
              }}
              className="btn-primary mt-3 w-full"
            >
              Import CAS
            </button>
          </div>
        ) : (
          <>
            {dayChange.complete ? (
              <div className="rounded-2xl border px-3.5 py-2.5" style={{ borderColor: 'var(--border)', background: 'var(--card)' }}>
                <p className="text-xs" style={{ color: 'var(--muted)' }}>
                  Your funds are worth
                </p>
                <p className="mt-0.5 text-lg font-bold sm:text-xl" style={{ color: d.color }}>
                  {d.symbol} {signedInr(dayChange.totalChange)} · {signedPct(dayChange.pct)} today
                </p>
                <p className="mt-0.5 text-xs" style={{ color: 'var(--muted)' }}>
                  vs yesterday&rsquo;s value of {inr(dayChange.yesterdayValue)}.
                </p>
              </div>
            ) : (
              <div className="rounded-2xl border px-3.5 py-2.5" style={{ borderColor: 'var(--border)', background: 'var(--card)' }}>
                <p className="text-xs" style={{ color: 'var(--text-2)' }}>
                  Today&rsquo;s total is not shown — {dayChange.missing.length} fund
                  {dayChange.missing.length === 1 ? '' : 's'} below {dayChange.missing.length === 1 ? 'is' : 'are'} missing
                  NAV history, so a total would be incomplete. The funds that did update are listed below.
                </p>
              </div>
            )}

            {dayChange.funds.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1">
                  {([
                    ['all', 'All'],
                    ['gainers', '▲ Gainers'],
                    ['losers', '▼ Losers'],
                  ] as const).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setFilter(k)}
                      className="rounded-full border px-2.5 py-1 text-[11px] font-semibold transition"
                      style={
                        filter === k
                          ? { borderColor: 'var(--primary)', background: 'var(--primary)', color: 'var(--on-primary)' }
                          : { borderColor: 'var(--border)', color: 'var(--muted)' }
                      }
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center sm:gap-1.5">
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search fund or folio…"
                    className="w-full min-w-0 rounded-full border px-3 py-1.5 text-xs sm:w-44 sm:py-1 sm:text-[11px]"
                    style={{ borderColor: 'var(--border-strong)', background: 'var(--input-bg)', color: 'var(--text)' }}
                  />
                  {/* 3 options — a short list, so segmented pills, not a sheet. */}
                  <SegmentedSelect
                    value={sortBy}
                    options={[
                      { value: 'amount', label: '₹ Move ↓' },
                      { value: 'pct', label: '% Move ↓' },
                      { value: 'name', label: 'A → Z' },
                    ]}
                    onChange={(v) => setSortBy(v as typeof sortBy)}
                    ariaLabel="Sort funds"
                  />
                </div>
              </div>
            )}

            <ul className="mt-2.5 space-y-1.5">
              {filteredFunds.map((f) => {
                const fd = direction(f.change)
                const broker = brokerDisplayName(f.holding.broker)
                return (
                  <li key={f.holding.id}>
                    <button
                      type="button"
                      onClick={() => {
                        haptics.tap()
                        onClose()
                        onSelectHolding?.(f.holding.id)
                      }}
                      className="flex w-full items-start justify-between gap-2 rounded-2xl border px-2.5 py-2 text-left transition hover:opacity-85 sm:gap-2.5 sm:px-3 sm:py-2.5"
                      style={{ borderColor: 'var(--border)', background: 'var(--card)' }}
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold leading-snug sm:text-[13px]" style={{ color: 'var(--text)' }}>
                          {shortName(f.holding.name)}
                        </p>
                        <p className="mt-0.5 text-[10px] leading-snug sm:text-[11px]" style={{ color: 'var(--muted)' }}>
                          NAV {inrPrecise(f.nav)} · {f.navDate ? fmtDate(f.navDate) : '—'}
                          {broker ? ` · via ${broker}` : ''}
                          {f.holding.folio ? ` · Folio ${f.holding.folio}` : ''}
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="text-xs font-bold sm:text-[13px]" style={{ color: fd.color }}>
                          {fd.symbol} {signedInr(f.change)}
                        </p>
                        <p className="mt-0.5 text-[10px] font-semibold sm:text-[11px]" style={{ color: fd.color }}>
                          {signedPct(f.changePct)}
                        </p>
                      </div>
                    </button>
                  </li>
                )
              })}
              {dayChange.missing.map((h) => (
                <li key={h.id}>
                  <button
                    type="button"
                    onClick={() => {
                      haptics.tap()
                      onClose()
                      onSelectHolding?.(h.id)
                    }}
                    className="flex w-full items-start justify-between gap-2 rounded-2xl border px-2.5 py-2 text-left transition hover:opacity-85 sm:gap-2.5 sm:px-3 sm:py-2.5"
                    style={{ borderColor: 'var(--border)', background: 'var(--card)' }}
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold leading-snug sm:text-[13px]" style={{ color: 'var(--text)' }}>
                        {shortName(h.name)}
                      </p>
                      <p className="mt-0.5 text-[10px] sm:text-[11px]" style={{ color: 'var(--muted)' }}>
                        NAV history unavailable — tap to view fund in Holdings.
                      </p>
                    </div>
                    <p className="shrink-0 text-xs font-bold sm:text-[13px]" style={{ color: 'var(--muted)' }}>
                      —
                    </p>
                  </button>
                </li>
              ))}
              {dayChange.excludedNoCode.map((h) => (
                <li key={h.id}>
                  <button
                    type="button"
                    onClick={() => {
                      haptics.tap()
                      onClose()
                      onSelectHolding?.(h.id)
                    }}
                    className="flex w-full items-start justify-between gap-2 rounded-2xl border px-2.5 py-2 text-left transition hover:opacity-85 sm:gap-2.5 sm:px-3 sm:py-2.5"
                    style={{ borderColor: 'var(--border)', background: 'var(--card)' }}
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold leading-snug sm:text-[13px]" style={{ color: 'var(--text)' }}>
                        {shortName(h.name)}
                      </p>
                      <p className="mt-0.5 text-[10px] sm:text-[11px]" style={{ color: 'var(--muted)' }}>
                        No scheme code linked — tap to link or view in Holdings.
                      </p>
                    </div>
                    <p className="shrink-0 text-xs font-bold sm:text-[13px]" style={{ color: 'var(--muted)' }}>
                      —
                    </p>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}

        <p className="mt-3 text-[11px] leading-relaxed sm:text-xs" style={{ color: 'var(--muted)' }}>
          {refreshLabel
            ? `Refreshed ${refreshLabel} · ${
                dayChange ? `${dayChange.updatedCount}/${dayChange.pricedCount} funds updated` : 'no funds to update'
              }.`
            : 'NAV not refreshed yet — tap Refresh NAV on the Dashboard.'}
          {dayChange && dayChange.excludedNoCode.length > 0
            ? ` ${dayChange.excludedNoCode.length} fund${dayChange.excludedNoCode.length === 1 ? '' : 's'} without a scheme code ${dayChange.excludedNoCode.length === 1 ? 'is' : 'are'} excluded from the total.`
            : ''}
        </p>
        {dayChange && dayChange.funds.length > 0 && (
          <p className="mt-1 text-[11px] sm:text-xs" style={{ color: 'var(--muted)' }}>
            Cross-check: the fund changes above add up to{' '}
            {signedInr(dayChange.funds.reduce((s, f) => s + f.change, 0))} ({pct(dayChange.pct, 2)}).
          </p>
        )}
        </div>
      </div>
    </div>
  )
}
