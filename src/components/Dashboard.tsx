import type { Holding } from '../lib/types'
import { fmtDate, inr, pct } from '../lib/format'

function StatCard({
  label,
  value,
  sub,
  accent,
}: {
  label: string
  value: string
  sub: string
  accent?: 'green' | 'red' | 'indigo'
}) {
  const color =
    accent === 'green'
      ? 'text-emerald-600'
      : accent === 'red'
        ? 'text-rose-600'
        : 'text-indigo-600'
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <p className={`mt-2 text-2xl font-bold ${color}`}>{value}</p>
      <p className="mt-1 text-xs text-slate-500">{sub}</p>
    </div>
  )
}

export default function Dashboard({
  holdings,
  snapshotXirr,
  liveXirr,
}: {
  holdings: Holding[]
  snapshotXirr: number
  liveXirr: number | null
}) {
  const invested = holdings.reduce((s, h) => s + h.invested, 0)
  const current = holdings.reduce((s, h) => s + h.currentValue, 0)
  const gain = current - invested
  const gainPct = invested > 0 ? (gain / invested) * 100 : 0
  const withUnits = holdings.filter((h) => h.units != null).length

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Invested" value={inr(invested)} sub={`${holdings.length} holdings · snapshot 29 Nov 2026`} />
        <StatCard label="Current value" value={inr(current)} sub="Snapshot value until units + live NAV are known" />
        <StatCard
          label="Gain / loss"
          value={`${gain >= 0 ? '+' : ''}${inr(gain)}`}
          sub={`${pct(gainPct)} overall`}
          accent={gain >= 0 ? 'green' : 'red'}
        />
        <StatCard
          label="XIRR"
          value={liveXirr != null ? pct(liveXirr, 2) : `${pct(snapshotXirr, 2)}*`}
          sub={
            liveXirr != null
              ? 'Calculated from your CAS transactions'
              : '*29 Nov 2026 statement XIRR — upload a Detailed CAS for a live XIRR'
          }
          accent="indigo"
        />
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-900">Holdings</h2>
          <p className="text-xs text-slate-500">
            {withUnits} of {holdings.length} have units — NAV refresh can only revalue holdings with units.
          </p>
        </div>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                <th className="py-2 pr-3 font-semibold">Fund</th>
                <th className="py-2 pr-3 font-semibold">Units</th>
                <th className="py-2 pr-3 font-semibold">Invested</th>
                <th className="py-2 pr-3 font-semibold">Current</th>
                <th className="py-2 pr-3 font-semibold">Gain</th>
                <th className="py-2 font-semibold">Latest NAV</th>
              </tr>
            </thead>
            <tbody>
              {holdings.map((h) => {
                const g = h.currentValue - h.invested
                return (
                  <tr key={h.id} className="border-b border-slate-100 last:border-0">
                    <td className="py-3 pr-3">
                      <p className="font-medium text-slate-900">{h.name}</p>
                      <p className="text-xs text-slate-500">
                        {h.source === 'snapshot' ? `Snapshot · ${fmtDate(h.snapshotDate)}` : h.source === 'cas' ? 'From CAS' : 'Added manually'}
                        {h.schemeCode ? ` · AMFI ${h.schemeCode}` : ' · NAV not linked'}
                      </p>
                    </td>
                    <td className="py-3 pr-3 text-slate-700">
                      {h.units != null ? h.units.toLocaleString('en-IN', { maximumFractionDigits: 3 }) : '—'}
                    </td>
                    <td className="py-3 pr-3 text-slate-700">{inr(h.invested)}</td>
                    <td className="py-3 pr-3 font-medium text-slate-900">{inr(h.currentValue)}</td>
                    <td className={`py-3 pr-3 font-medium ${g >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                      {g >= 0 ? '+' : ''}
                      {inr(g)}
                    </td>
                    <td className="py-3 text-slate-700">
                      {h.nav != null ? (
                        <>
                          ₹{h.nav.toLocaleString('en-IN', { maximumFractionDigits: 4 })}
                          <span className="block text-xs text-slate-500">{h.navDate ? fmtDate(h.navDate) : ''}</span>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>

      <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-relaxed text-amber-800">
        Snapshot values are from 29 Nov 2026. Upload a Detailed CAS (Import tab) to get real units and
        transactions — then the NAV refresh revalues each holding every day and the XIRR becomes live.
        This is a tracking tool, not investment advice. Past returns do not guarantee future returns.
      </p>
    </div>
  )
}
