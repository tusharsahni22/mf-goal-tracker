import { useState } from 'react'
import type { Goal } from '../lib/types'
import { fmtDate, inr, inrShort, monthsUntil } from '../lib/format'
import { finishDateISO, glideEquityPct, monthsToReach, projectValue } from '../lib/analysis'
import { LineChart } from './charts'

function Card({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <section
      className="rounded-xl border p-3"
      style={{ borderColor: 'var(--card-border)', background: 'var(--input-bg)' }}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full min-h-0 items-center justify-between gap-2 text-left text-xs font-semibold uppercase tracking-wide"
        style={{ color: 'var(--text-secondary)' }}
      >
        <span>{title}</span>
        <span aria-hidden className="shrink-0">{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div className="mt-2.5">
          {sub && (
            <p className="mb-3 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              {sub}
            </p>
          )}
          {children}
        </div>
      )}
    </section>
  )
}

/**
 * Per-goal visuals for the selected goal: 8/11/14% projection vs target,
 * glide path (equity → liquid as the date nears), and what extra SIP does
 * to the finish date. All from the goal's own numbers — illustrative rates,
 * labelled as such.
 */
export default function GoalCharts({
  goal,
  current,
  effectiveSip,
  idPrefix = '',
}: {
  goal: Goal
  current: number
  /** Effective SIP (detected or planned) — projections must not read the
   *  planned field alone (fault 11). Falls back to planned for old callers. */
  effectiveSip?: number
  /** Suffix for element ids — GoalsTab mounts one GoalCharts per responsive
      home (mobile accordion / desktop pane), so ids must stay unique. */
  idPrefix?: string
}) {
  const sip = effectiveSip ?? goal.monthlySip ?? 0
  const gap = Math.max(0, goal.targetAmount - current)
  const [extraSip, setExtraSip] = useState(0)

  // One source of truth for remaining horizon (matches GoalsTab s.monthsLeft).
  const totalMonths = monthsUntil(goal.targetDate)
  const monthsAt8 = monthsToReach(current, goal.targetAmount, sip, 0.08)
  const monthsAt11 = monthsToReach(current, goal.targetAmount, sip, 0.11)
  const monthsAt14 = monthsToReach(current, goal.targetAmount, sip, 0.14)
  const horizon = totalMonths > 0 ? totalMonths : Math.max(12, Math.min(360, monthsAt8))
  const step = horizon > 36 ? Math.max(1, Math.round(horizon / 36)) : 1
  const months: number[] = []
  for (let m = 0; m < horizon; m += step) months.push(m)
  if (months[months.length - 1] !== horizon) months.push(horizon)
  const rateLine = (rate: number) => months.map((m) => ({ x: m, y: projectValue(current, sip, m, rate) }))

  // Glide path: left-to-right runs Now -> Target so equity visibly falls as target nears.
  const useMonthsGlide = totalMonths < 12
  const glideMax = useMonthsGlide ? Math.max(1, totalMonths) : Math.max(1, Math.ceil(totalMonths / 12))
  const glidePoints = Array.from({ length: glideMax + 1 }, (_, i) => i)
  const glideRemMonths = (i: number) => {
    const rem = glideMax - i
    return useMonthsGlide ? rem : rem * 12
  }
  const equityLine = glidePoints.map((i) => ({ x: i, y: glideEquityPct(glideRemMonths(i)) }))
  const liquidLine = glidePoints.map((i) => ({ x: i, y: 100 - glideEquityPct(glideRemMonths(i)) }))

  // Same 11% expected rate as the goal card's finish date — one source of truth.
  const baseFinishMonths = monthsToReach(current, goal.targetAmount, sip, 0.11)
  const newFinishMonths = monthsToReach(current, goal.targetAmount, sip + extraSip, 0.11)
  const monthsSaved = Math.max(0, baseFinishMonths - newFinishMonths)

  return (
    <div className="space-y-3">
      <Card
        title={`${goal.name} — projection`}
        sub="Three growth lines (8% / 11% / 14% a year, illustrative — not a promise) against your target. Tap the chart to read values."
      >
        {gap <= 0 ? (
          <p className="text-sm text-slate-500">Goal already reached — nothing left to project.</p>
        ) : (
          <>
            <LineChart
              height={220}
              yFmt={(n) => inrShort(n)}
              xFmt={(m) => {
                const r = Math.round(m)
                if (r === 0) return 'Now'
                return horizon > 24 ? `+${Math.round(r / 12)}y` : `+${r}m`
              }}
              target={goal.targetAmount}
              targetLabel={`Target ${inrShort(goal.targetAmount)}`}
              series={[
                { label: 'At 8%', color: 'var(--chart-low)', dashed: true, points: rateLine(0.08) },
                { label: 'At 11%', color: 'var(--chart-value)', points: rateLine(0.11) },
                { label: 'At 14%', color: 'var(--chart-high)', points: rateLine(0.14) },
              ]}
            />
            <p className="mt-2 text-sm leading-relaxed text-slate-500">
              {totalMonths > 0 && monthsAt11 > totalMonths ? (
                <>
                  At your current SIP of {inr(sip)}/month, this goal won&rsquo;t close by the target date ({totalMonths} months left) — at 11% it would take{' '}
                  <strong style={{ color: 'var(--text-primary)' }}>{monthsAt11} months</strong>.
                </>
              ) : (
                <>
                  At your current SIP of {inr(sip)}/month, this goal closes in about{' '}
                  <strong style={{ color: 'var(--text-primary)' }}>{monthsAt11} months (11%)</strong>
                  {monthsAt8 !== monthsAt11 && (
                    <> — {monthsAt8} months at 8%, {monthsAt14} months at 14%</>
                  )}
                  .
                </>
              )}
            </p>
          </>
        )}
      </Card>

      <Card
        title="Glide path"
        sub="As the goal date gets closer, money should move from equity (growth) to liquid (safety). This is the plan for this goal — equity % falls as the target date nears."
      >
        <LineChart
          height={200}
          yFmt={(n) => `${Math.round(n)}%`}
          xFmt={(v) => {
            const idx = Math.round(v)
            if (idx === 0) return 'Now'
            if (idx >= glideMax) return 'Target'
            const rem = glideMax - idx
            return useMonthsGlide ? `${rem}m left` : `${rem}y left`
          }}
          series={[
            { label: 'Equity', color: 'var(--chart-equity)', points: equityLine },
            { label: 'Liquid / safe', color: 'var(--chart-safe)', dashed: true, points: liquidLine },
          ]}
        />
        <p className="mt-2 text-sm leading-relaxed text-slate-500">
          Right now, with {totalMonths} month{totalMonths === 1 ? '' : 's'} left, about{' '}
          <strong style={{ color: 'var(--text-primary)' }}>{glideEquityPct(totalMonths)}% equity</strong> is the
          plan for this goal. Check the glide drift for this goal in the goal card above.
        </p>
      </Card>

      <Card
        title="What extra SIP does"
        sub="Slide to see how much sooner this goal finishes if you add a bit more every month."
      >
        {gap <= 0 ? (
          <p className="text-sm text-slate-500">Goal already reached — no extra SIP needed.</p>
        ) : (
          <>
            <label className="block text-sm font-semibold text-slate-900" htmlFor={`extra-sip${idPrefix}`}>
              Extra SIP: {inr(extraSip)}/month
            </label>
            <input
              id={`extra-sip${idPrefix}`}
              type="range"
              min={0}
              max={20000}
              step={500}
              value={extraSip}
              onChange={(e) => setExtraSip(Number(e.target.value))}
              className="mt-2 w-full"
              style={{ accentColor: 'var(--primary)' }}
            />
            <div className="mt-3 space-y-2">
              <div>
                <p className="flex justify-between text-sm text-slate-500">
                  <span>At {inr(sip)}/month</span>
                  <span style={{ color: 'var(--text-primary)' }}>{finishDateISO(baseFinishMonths) ? fmtDate(finishDateISO(baseFinishMonths) as string) : '—'} ({baseFinishMonths} months)</span>
                </p>
                <div className="mt-1 h-2.5 overflow-hidden rounded-full" style={{ background: 'var(--input-bg)' }}>
                  <div className="animate-bar h-full rounded-full" style={{ width: '100%', background: 'var(--highlight)' }} />
                </div>
              </div>
              {/* Comparison row only when extra SIP is actually added — at
                  ₹0 extra it is identical to the base row above. */}
              {extraSip > 0 && (
                <div>
                  <p className="flex justify-between text-sm text-slate-500">
                    <span>At {inr(sip + extraSip)}/month</span>
                    <span style={{ color: 'var(--text-primary)' }}>{finishDateISO(newFinishMonths) ? fmtDate(finishDateISO(newFinishMonths) as string) : '—'} ({newFinishMonths} months)</span>
                  </p>
                  <div className="mt-1 h-2.5 overflow-hidden rounded-full" style={{ background: 'var(--input-bg)' }}>
                    <div
                      className="animate-bar h-full rounded-full"
                      style={{ width: `${baseFinishMonths > 0 ? Math.max(4, (newFinishMonths / baseFinishMonths) * 100) : 100}%`, background: 'var(--gradient-brand)' }}
                    />
                  </div>
                </div>
              )}
            </div>
            <p className="mt-3 text-sm leading-relaxed text-slate-700">
              {extraSip === 0 ? (
                <>Move the slider to see how extra SIP pulls the finish date forward.</>
              ) : monthsSaved > 0 ? (
                <>
                  Adding {inr(extraSip)}/month brings {goal.name} forward by{' '}
                  <strong style={{ color: 'var(--text-primary)' }}>{monthsSaved} month{monthsSaved === 1 ? '' : 's'}</strong> —
                  from {finishDateISO(baseFinishMonths) ? fmtDate(finishDateISO(baseFinishMonths) as string) : '—'} to{' '}
                  {finishDateISO(newFinishMonths) ? fmtDate(finishDateISO(newFinishMonths) as string) : '—'}.
                </>
              ) : (
                <>That extra amount doesn&rsquo;t move the date much — the goal is nearly there or the SIP is already large.</>
              )}
            </p>
          </>
        )}
      </Card>
    </div>
  )
}
