import { useMemo } from 'react'
import type { Holding } from '../lib/types'
import { inrShort } from '../lib/format'
import { useNavHistories } from '../lib/useNavHistory'
import { toMs } from '../lib/charts'
import { LineChart } from './charts'
import { shortHoldingName } from '../lib/activity'

/** Per-holding NAV history line chart (1Y range). Tap the chart to read NAVs. */
export default function HoldingChart({ holding }: { holding: Holding }) {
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

  if (holding.schemeCode == null) {
    return (
      <p className="mt-2 text-sm leading-relaxed text-slate-500">
        Link this fund to a scheme (Holdings → Edit, or search by name) to see its NAV chart.
      </p>
    )
  }
  if (loading) return <p className="mt-2 text-sm text-slate-500">Loading NAV history…</p>
  if (year.length < 2) {
    return (
      <p className="mt-2 text-sm leading-relaxed text-slate-500">
        NAV history didn&rsquo;t load for this fund — check your connection and tap Refresh NAV.
      </p>
    )
  }
  return (
    <div className="mt-3">
      <p className="mb-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
        NAV, last 12 months
        {change1y != null && (
          <>
            {' — '}
            <strong style={{ color: change1y >= 0 ? 'var(--success)' : 'var(--error)' }}>
              {change1y >= 0 ? '+' : ''}{change1y.toFixed(1)}% in 1Y
            </strong>
          </>
        )}
      </p>
      <LineChart
        height={180}
        yFmt={(n) => `₹${n.toFixed(2)}`}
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
      <p className="mt-1 text-sm text-slate-500">
        Latest NAV ₹{hist[hist.length - 1]?.nav.toFixed(2) ?? '—'} as on{' '}
        {hist[hist.length - 1]?.date ?? '—'} · {inrShort(holding.currentValue)} current value.
      </p>
    </div>
  )
}
