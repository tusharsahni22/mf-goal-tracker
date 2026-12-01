import { useState } from 'react'
import type { Allocations, Goal, GoalEvent, Holding } from '../lib/types'
import { fmtDate, inr, inrPrecise, pct } from '../lib/format'
import { dayChangeForHolding } from '../lib/analysis'
import { goalMoves, hasCasTransactions, recentActivity, shortHoldingName } from '../lib/activity'
import { brokerDisplayName } from '../lib/broker'

function fmtTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
}

/**
 * "What's happening" — plain-language activity feed on the Dashboard.
 * Status line (always), invested-vs-worth in words, today's NAV-driven change
 * per holding, the last 10 CAS transactions, and what moved each goal.
 * Nothing is invented: every section says plainly when its data is missing
 * and what to do about it.
 */
export default function ActivityFeed({
  holdings,
  goals,
  allocations,
  goalEvents,
  lastNavRefresh,
  navFailedFunds,
  liveXirr,
  onImportCas,
  onRefreshNav,
  refreshing,
}: {
  holdings: Holding[]
  goals: Goal[]
  allocations: Allocations
  goalEvents: GoalEvent[]
  lastNavRefresh?: string | null
  navFailedFunds?: string[]
  liveXirr: number | null
  onImportCas: () => void
  onRefreshNav: () => void
  refreshing: boolean
}) {
  const invested = holdings.reduce((s, h) => s + h.invested, 0)
  const current = holdings.filter((h) => !h.valuePending).reduce((s, h) => s + h.currentValue, 0)
  const gain = current - invested
  const gainPct = invested > 0 ? (gain / invested) * 100 : 0
  const hasHoldings = holdings.length > 0
  const hasTxns = hasCasTransactions(holdings)
  const failed = navFailedFunds ?? []
  const withNav = holdings.filter((h) => h.schemeCode != null)
  const dayRows = holdings
    .map((h) => ({ h, dc: dayChangeForHolding(h) }))
    .filter((r): r is { h: Holding; dc: { amount: number; pct: number } } => r.dc != null)
  const totalDay = dayRows.reduce((s, r) => s + r.dc.amount, 0)
  const activity = recentActivity(holdings, 10)
  const [showAllActivity, setShowAllActivity] = useState(false)
  const visibleActivity = showAllActivity ? activity : activity.slice(0, 3)
  const moves = goalMoves(goals, holdings, allocations)
  const snapshotDate = holdings.length > 0 ? holdings.map((h) => h.snapshotDate).sort().pop() : null

  return (
    <section className="rounded-3xl border border-[var(--border)] bg-[var(--card-bg)] p-5 shadow-sm" aria-label="What's happening">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-[var(--text)]">What&rsquo;s happening</h2>
          <p className="mt-0.5 text-xs leading-relaxed text-[var(--muted)]">
            Your money, in plain words — what you put in, what it&rsquo;s worth, and what changed it.
          </p>
        </div>
        {hasHoldings && (
          <button
            onClick={onRefreshNav}
            disabled={refreshing}
            className="shrink-0 rounded-full border border-[var(--border-strong)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] disabled:opacity-50"
          >
            {refreshing ? 'Refreshing…' : '↻ Refresh NAV'}
          </button>
        )}
      </div>

      {refreshing && <div className="shimmer mt-4 h-12 rounded-2xl" aria-label="Refreshing NAV…" />}

      {/* Status line — always visible */}
      <div
        className="mt-4 rounded-2xl border px-4 py-3 text-sm leading-relaxed"
        style={
          !hasHoldings
            ? { borderColor: 'var(--border)', background: 'var(--bg-2)', color: 'var(--text-2)' }
            : failed.length > 0
              ? { borderColor: 'color-mix(in srgb, var(--warning) 40%, transparent)', background: 'var(--amber-soft)', color: 'var(--text)' }
              : { borderColor: 'color-mix(in srgb, var(--success) 40%, transparent)', background: 'var(--green-soft)', color: 'var(--text)' }
        }
      >
        {!hasHoldings ? (
          <>
            <span className="font-semibold">No CAS uploaded yet.</span> Your holdings, daily moves and
            activity will appear here once you import — nothing is guessed. Values below are empty until then.
          </>
        ) : lastNavRefresh ? (
          failed.length > 0 ? (
            <>
              <span className="font-semibold">NAV refresh failed for {failed.length} fund{failed.length === 1 ? '' : 's'}:</span>{' '}
              {failed.join(', ')}. The other {withNav.length - failed.length} updated fine. Tap Refresh NAV to
              retry. Last try: {fmtTime(lastNavRefresh)}.
            </>
          ) : (
            <>
              <span className="font-semibold">NAV refreshed {fmtTime(lastNavRefresh)}</span> — all{' '}
              {withNav.length} fund{withNav.length === 1 ? '' : 's'} updated. NAV is published once a day by
              ~11pm IST, not intraday.
            </>
          )
        ) : (
          <>
            <span className="font-semibold">NAV not refreshed yet.</span> Values are from your last import
            {snapshotDate ? ` (snapshot ${fmtDate(snapshotDate)})` : ''} — tap Refresh NAV to fetch today&rsquo;s
            prices.
          </>
        )}
      </div>

      {/* Invested vs worth, in plain words */}
      {hasHoldings && (
        <p className="mt-4 text-sm leading-relaxed text-[var(--text-secondary)]">
          You put in <strong className="text-[var(--text)]">{inr(invested)}</strong>, it is worth{' '}
          <strong className="text-[var(--text)]">{inr(current)}</strong> today, so you are{' '}
          {gain >= 0 ? 'up' : 'down'}{' '}
          <strong style={{ color: gain >= 0 ? 'var(--green)' : 'var(--rose)' }}>
            {inr(Math.abs(gain))} ({pct(Math.abs(gainPct))})
          </strong>
          .{' '}
          {liveXirr != null ? (
            <>
              That works out to about <strong className="text-[var(--text)]">{pct(liveXirr * 100)} a year (XIRR)</strong>,
              worked out from your actual investment dates.
            </>
          ) : (
            <>Your yearly return (XIRR) needs your CAS transactions — import your CAS to see it.</>
          )}
        </p>
      )}

      {/* Today's change, per holding, with the NAV move that caused it */}
      {hasHoldings && (
        <div className="mt-5">
          <h3 className="text-sm font-bold text-[var(--text)]">Today&rsquo;s change</h3>
          {dayRows.length === 0 ? (
            <p className="mt-1 text-sm leading-relaxed text-[var(--muted)]">
              No 1-day change to show yet — tap Refresh NAV to fetch today&rsquo;s NAVs. (Needs units + two
              days of NAV per fund.)
            </p>
          ) : (
            <>
              <p className="mt-1 text-sm text-[var(--text-secondary)]">
                Altogether {totalDay >= 0 ? '▲ up' : '▼ down'}{' '}
                <strong style={{ color: totalDay >= 0 ? 'var(--green)' : 'var(--rose)' }}>{inr(Math.abs(totalDay))}</strong>{' '}
                today.
              </p>
              <ul className="mt-2 space-y-2">
                {dayRows.map(({ h, dc }) => (
                  <li key={h.id} className="rounded-xl border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm leading-relaxed text-[var(--text-secondary)]">
                    <span className="font-semibold text-[var(--text)]">{shortHoldingName(h.name)}</span> — NAV{' '}
                    {inrPrecise(h.prevNav ?? 0)} → {inrPrecise(h.nav ?? 0)} ({dc.pct >= 0 ? '+' : ''}
                    {pct(dc.pct)}), so {dc.amount >= 0 ? '▲ +' : '▼ −'}
                    {inr(Math.abs(dc.amount))} today on your {h.units?.toLocaleString('en-IN')} units.
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {/* Recent activity from CAS transactions */}
      <div className="mt-5">
        <h3 className="text-sm font-bold text-[var(--text)]">Recent activity</h3>
        {!hasTxns ? (
          <div className="mt-1">
            <p className="text-sm leading-relaxed text-[var(--muted)]">
              No activity from a CAS yet — import your Detailed CAS and your SIPs, redemptions and switches
              will show up here, newest first.
            </p>
            <button onClick={onImportCas} className="mt-2 rounded-lg px-4 py-2 text-sm font-semibold" style={{ background: 'var(--gradient-brand)', color: 'var(--on-primary)' }}>
              Import CAS
            </button>
          </div>
        ) : (
          <>
          <ul className="mt-2 space-y-2">
            {visibleActivity.map((a, i) => {
              const via = brokerDisplayName(a.broker)
              return (
              <li key={`${a.date}-${i}`} className="flex items-start justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm leading-relaxed">
                <span className="text-[var(--text-secondary)]">
                  <span className="font-semibold text-[var(--text)]">{fmtDate(a.date)}</span> — {a.text}
                  {via && <span className="text-[var(--muted)]"> · via {via}</span>}
                </span>
                <span
                  className="shrink-0 font-semibold"
                  style={{ color: a.amount >= 0 ? 'var(--green)' : 'var(--rose)' }}
                >
                  {a.amount >= 0 ? '+' : '−'}{inr(Math.abs(a.amount))}
                </span>
              </li>
              )
            })}
          </ul>
          {activity.length > 3 && (
            <button
              type="button"
              onClick={() => setShowAllActivity((v) => !v)}
              aria-expanded={showAllActivity}
              className="mt-2 text-xs font-semibold underline"
              style={{ color: 'var(--primary)' }}
            >
              {showAllActivity ? 'Show less' : `See all (${activity.length})`}
            </button>
          )}
          </>
        )}
      </div>

      {/* What moved your goals */}
      <div className="mt-5">
        <h3 className="text-sm font-bold text-[var(--text)]">What moved your goals</h3>
        {goals.length === 0 ? (
          <p className="mt-1 text-sm leading-relaxed text-[var(--muted)]">
            No goals yet — create a goal and its progress will be explained here.
          </p>
        ) : (
          <ul className="mt-2 space-y-2">
            {goalEvents.slice(0, 4).map((e) => (
              <li key={e.id} className="rounded-xl border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm leading-relaxed text-[var(--text-secondary)]">
                <span className="font-semibold text-[var(--text)]">{fmtDate(e.date)}</span> — {e.text}
              </li>
            ))}
            {moves.map(({ goal, dayChange, inflow30d }) => (
              <li key={goal.id} className="rounded-xl border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm leading-relaxed text-[var(--text-secondary)]">
                <span className="font-semibold text-[var(--text)]">{goal.name}</span> —{' '}
                {dayChange != null ? (
                  <>
                    {dayChange >= 0 ? 'up' : 'down'} {inr(Math.abs(dayChange))} today from NAV moves
                  </>
                ) : (
                  <>no NAV move recorded today</>
                )}
                {inflow30d > 0 && (
                  <>
                    ; {inr(inflow30d)} came in as SIPs or investments in the last 30 days
                  </>
                )}
                .
              </li>
            ))}
            {goalEvents.length === 0 && moves.every((m) => m.dayChange == null && m.inflow30d === 0) && (
              <li className="rounded-xl border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm leading-relaxed text-[var(--muted)]">
                Nothing to explain yet — import a CAS and refresh NAV and each goal&rsquo;s moves will show up
                here.
              </li>
            )}
          </ul>
        )}
      </div>
    </section>
  )
}
