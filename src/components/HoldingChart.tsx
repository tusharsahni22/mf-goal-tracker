import { useMemo, useState } from 'react'
import type { Holding } from '../lib/types'
import { inr, inrShort, pct } from '../lib/format'
import { useNavHistories } from '../lib/useNavHistory'
import { portfolioValueSeries, toMs } from '../lib/charts'
import { LineChart } from './charts'
import { shortHoldingName } from '../lib/activity'

/** Per-holding Growth / P&L (Value vs Invested) and 12M NAV chart. */
export default function HoldingChart({ holding }: { holding: Holding }) {
  const [mode, setMode] = useState<'growth' | 'nav'>('growth')
  const { data, loading } = useNavHistories(holding.schemeCode != null ? [holding.schemeCode] : [])
  const hist = holding.schemeCode != null ? data[holding.schemeCode] ?? [] : []

  const year = useMemo(() => {
    const cutoff = Date.now() - 365 * 24 * 3600 * 1000
    return hist.filter((p) => toMs(p.date) >= cutoff)
  }, [hist])

  const change1y = useMemo(() => {
    if (year.length < 2) return null
    const first = year[0].nav
    const last = year[year.length - 1].nav
    return first > 0 ? ((last - first) / first) * 100 : null
  }, [year])

  const growthSeries = useMemo(() => {
    if (holding.schemeCode == null || hist.length === 0) return []
    const pts = portfolioValueSeries([holding], { [holding.schemeCode]: hist })
    if (pts.length === 0) return []
    const firstTxnDate = (holding.transactions ?? [])
      .map((t) => t.date)
      .sort()[0]
    if (!firstTxnDate) return pts.slice(-260)
    return pts.filter((p) => p.date >= firstTxnDate)
  }, [holding, hist])

  const gain = holding.currentValue - holding.invested
  const gainPct = holding.invested > 0 ? (gain / holding.invested) * 100 : 0

  if (holding.schemeCode == null) {
    return (
      <p className="mt-2 text-sm leading-relaxed text-[var(--muted)]">
        Link this fund to a scheme (Holdings → Link NAV scheme) to see its Growth, Profit/Loss, and NAV chart.
      </p>
    )
  }
  if (loading) return <p className="mt-2 text-sm text-[var(--muted)]">Loading NAV &amp; growth history…</p>
  if (hist.length < 2) {
    return (
      <p className="mt-2 text-sm leading-relaxed text-[var(--muted)]">
        NAV history didn&rsquo;t load for this fund — check your connection and tap Refresh NAV.
      </p>
    )
  }

  return (
    <div className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--input-bg)] p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm" style={{ color: 'var(--text-secondary)' }}>
          {mode === 'growth' ? (
            <>
              Growth &amp; Profit/Loss —{' '}
              <strong style={{ color: gain >= 0 ? 'var(--success)' : 'var(--error)' }}>
                {gain >= 0 ? '+' : ''}{inr(gain)} ({pct(gainPct, 1)})
              </strong>
            </>
          ) : (
            <>
              NAV, last 12 months
              {change1y != null && (
                <>
                  {' — '}
                  <strong style={{ color: change1y >= 0 ? 'var(--success)' : 'var(--error)' }}>
                    {change1y >= 0 ? '+' : ''}{change1y.toFixed(1)}% in 1Y
                  </strong>
                </>
              )}
            </>
          )}
        </div>
        <div className="flex gap-1.5">
          <button
            type="button"
            onClick={() => setMode('growth')}
            className={`rounded-full px-3 py-1 text-xs font-semibold ${
              mode === 'growth' ? '' : 'border border-[var(--border-strong)] bg-[var(--card-bg)] text-[var(--text-secondary)]'
            }`}
            style={
              mode === 'growth'
                ? { minHeight: 0, background: 'var(--primary)', color: 'var(--on-primary)' }
                : { minHeight: 0 }
            }
          >
            Growth &amp; P/L
          </button>
          <button
            type="button"
            onClick={() => setMode('nav')}
            className={`rounded-full px-3 py-1 text-xs font-semibold ${
              mode === 'nav' ? '' : 'border border-[var(--border-strong)] bg-[var(--card-bg)] text-[var(--text-secondary)]'
            }`}
            style={
              mode === 'nav'
                ? { minHeight: 0, background: 'var(--primary)', color: 'var(--on-primary)' }
                : { minHeight: 0 }
            }
          >
            NAV (12M)
          </button>
        </div>
      </div>

      {mode === 'growth' && growthSeries.length >= 2 ? (
        <LineChart
          height={200}
          yFmt={(n) => inrShort(n)}
          tooltipYFmt={(n) => inr(n)}
          xFmt={(ms) => new Date(ms).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' })}
          showDiff={growthSeries.some((p) => p.invested != null)}
          series={[
            {
              label: 'Value',
              color: 'var(--primary)',
              area: true,
              points: growthSeries.map((p) => ({ x: toMs(p.date), y: p.value })),
            },
            ...(growthSeries.some((p) => p.invested != null)
              ? [
                  {
                    label: 'Invested',
                    color: 'var(--muted)',
                    dashed: true,
                    points: growthSeries
                      .filter((p) => p.invested != null)
                      .map((p) => ({ x: toMs(p.date), y: p.invested as number })),
                  },
                ]
              : []),
          ]}
        />
      ) : (
        <LineChart
          height={180}
          yFmt={(n) => `₹${n.toFixed(2)}`}
          tooltipYFmt={(n) => `₹${n.toFixed(2)}`}
          xFmt={(ms) => new Date(ms).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
          series={[
            {
              label: shortHoldingName(holding.name),
              color: 'var(--primary)',
              area: true,
              points: year.map((p) => ({ x: toMs(p.date), y: p.nav })),
            },
          ]}
        />
      )}

      <p className="mt-1 text-xs text-[var(--muted)]">
        Latest NAV ₹{hist[hist.length - 1]?.nav.toFixed(2) ?? '—'} as on{' '}
        {hist[hist.length - 1]?.date ?? '—'} · Invested {inr(holding.invested)} · Value {inrShort(holding.currentValue)}.
      </p>
    </div>
  )
}
