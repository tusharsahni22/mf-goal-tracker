import { useEffect, useMemo, useRef, useState } from 'react'
import {
  DEFAULT_WINDFALL_SPLITS,
  isBuyListRowBoughtFromStatement,
  monthlyBuyList,
  splitWindfall,
  type BuyListRow,
  type WindfallSplitItem,
} from '../lib/buyList'
import { fmtDate, inr, localDateString } from '../lib/format'
import { getInvestLink, getPreferredBroker, saveInvestLink } from '../lib/investLinks'
import type { Holding, SipEntry } from '../lib/types'

interface BuyListTabProps {
  holdings: Holding[]
  sips: SipEntry[]
}

export default function BuyListTab({ holdings, sips }: BuyListTabProps) {
  const plan = useMemo(() => monthlyBuyList(holdings, sips), [holdings, sips])
  const doneKey = `mf-goal-tracker-buylist-${plan.monthKey}`
  const [doneMap, setDoneMap] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem(doneKey)
      return raw ? (JSON.parse(raw) as Record<string, boolean>) : {}
    } catch {
      return {}
    }
  })

  const [windfall, setWindfall] = useState(50000)
  const [splits, setSplits] = useState<WindfallSplitItem[]>(() => {
    try {
      const raw = localStorage.getItem('mf-goal-tracker-windfall-splits')
      return raw ? (JSON.parse(raw) as WindfallSplitItem[]) : DEFAULT_WINDFALL_SPLITS
    } catch {
      return DEFAULT_WINDFALL_SPLITS
    }
  })
  const [linkEditRow, setLinkEditRow] = useState<BuyListRow | null>(null)
  const [linkUrl, setLinkUrl] = useState('')
  const [linkError, setLinkError] = useState('')
  const [linkRev, setLinkRev] = useState(0)

  const preferredBroker = getPreferredBroker()

  // A tick saved under the old per-extraction row id still counts
  // (fault 37 migration); new ticks are written under the stable id.
  const isTicked = (r: BuyListRow) => Boolean(doneMap[r.id] || (r.legacyId && doneMap[r.legacyId]))

  // If the month rolls over while this tab stays mounted, load that
  // month's ticks instead of showing last month's.
  const loadedDoneKeyRef = useRef(doneKey)
  useEffect(() => {
    if (loadedDoneKeyRef.current === doneKey) return
    loadedDoneKeyRef.current = doneKey
    try {
      const raw = localStorage.getItem(doneKey)
      setDoneMap(raw ? (JSON.parse(raw) as Record<string, boolean>) : {})
    } catch {
      setDoneMap({})
    }
  }, [doneKey])

  const toggleDone = (row: BuyListRow) => {
    setDoneMap((prev) => {
      const next = { ...prev, [row.id]: !(prev[row.id] || (row.legacyId && prev[row.legacyId])) }
      if (row.legacyId) delete next[row.legacyId]
      try {
        localStorage.setItem(doneKey, JSON.stringify(next))
      } catch {
        // ignore
      }
      return next
    })
  }

  const resetMonth = () => {
    setDoneMap({})
    try {
      localStorage.removeItem(doneKey)
    } catch {
      // ignore
    }
  }

  const doneCount = plan.rows.filter(
    (r) => isTicked(r) || isBuyListRowBoughtFromStatement(r, holdings, sips).bought,
  ).length
  const doneAmt = plan.rows.reduce(
    (s, r) => s + (isTicked(r) || isBuyListRowBoughtFromStatement(r, holdings, sips).bought ? r.amount : 0),
    0,
  )
  const wf = useMemo(() => splitWindfall(windfall, splits), [windfall, splits])

  const saveSplits = (next: WindfallSplitItem[]) => {
    setSplits(next)
    if (Math.abs(next.reduce((s, x) => s + x.percent, 0) - 100) < 0.01) {
      try {
        localStorage.setItem('mf-goal-tracker-windfall-splits', JSON.stringify(next))
      } catch {
        // ignore
      }
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <div className="gt-hero-label">Invest this month · {plan.monthLabel}</div>
        <div className="gt-hero-num">{inr(plan.total)}</div>
        <p className="gt-sub mt-2">
          {plan.note} {doneCount} of {plan.rows.length} done — {inr(doneAmt)} invested.
        </p>
        <div className="gt-progress">
          <i style={{ width: `${plan.total > 0 ? Math.min(100, (doneAmt / plan.total) * 100) : 0}%`, background: 'var(--green)' }} />
        </div>
      </div>

      {plan.rows.length === 0 ? (
        <div className="gt-banner gold">
          <b>No active buys this month</b>
          <p>Add a planned SIP to a goal or import your CAS to populate this list.</p>
        </div>
      ) : (
        <div className="gt-rows">
          {plan.rows.map((r) => {
            const stmt = isBuyListRowBoughtFromStatement(r, holdings, sips)
            const isDone = isTicked(r) || stmt.bought
            const resolved = !r.isManualRd
              ? getInvestLink(r.schemeCode, r.fund, preferredBroker)
              : null
            void linkRev
            return (
              <div key={r.id} className="gt-row" style={{ opacity: isDone ? 0.65 : 1 }}>
                <button
                  type="button"
                  className={`gt-step-dot${isDone ? ' done' : ''}`}
                  onClick={() => toggleDone(r)}
                  aria-label={`Mark ${r.fund} ${isDone ? 'undone' : 'done'}`}
                >
                  {isDone ? '✓' : ''}
                </button>
                <span className="main">
                  <b>
                    {r.fund}
                    {r.isNew && <span className="gt-pill gt-pill-blue ml-1.5">New</span>}
                  </b>
                  <span>
                    {r.goalTag}
                    {r.nextDueDate && r.nextDueDate > localDateString()
                      ? ` · next due ${fmtDate(r.nextDueDate)}`
                      : ''}
                    {r.instalmentAmount != null && r.instalmentAmount !== r.amount
                      ? ` · ${inr(r.instalmentAmount)} per instalment`
                      : ''}
                    {stmt.bought && stmt.matchedDate ? ` · bought ${fmtDate(stmt.matchedDate)}` : ''}
                  </span>
                  {resolved && (
                    <span className="text-[11px]">
                      opens {resolved.host}{' '}
                      <button
                        type="button"
                        className="underline"
                        style={{ color: 'var(--primary)' }}
                        onClick={() => {
                          setLinkEditRow(r)
                          setLinkUrl(resolved.url)
                          setLinkError('')
                        }}
                      >
                        Edit link
                      </button>
                    </span>
                  )}
                </span>
                <span className="amt">
                  <b>{inr(r.amount)}</b>
                  <span>{isDone ? 'Bought' : 'per month'}</span>
                </span>
                {!r.isManualRd &&
                  (resolved ? (
                    <a
                      href={resolved.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="gt-btn small shrink-0"
                    >
                      {resolved.isFallback
                        ? `Invest (${resolved.broker === 'groww' ? 'Groww' : 'INDmoney'}) ↗`
                        : 'Invest ↗'}
                    </a>
                  ) : (
                    <button
                      type="button"
                      className="gt-btn small ghost shrink-0"
                      onClick={() => {
                        setLinkEditRow(r)
                        setLinkUrl('')
                        setLinkError('')
                      }}
                    >
                      Add link
                    </button>
                  ))}
              </div>
            )
          })}
        </div>
      )}

      {linkEditRow && (
        <div className="gt-banner gold">
          <b>Save {preferredBroker === 'groww' ? 'Groww' : 'INDmoney'} link for {linkEditRow.fund}</b>
          <div className="gt-amount-input mt-2" style={{ paddingLeft: 14 }}>
            <input
              type="url"
              value={linkUrl}
              onChange={(e) => setLinkUrl(e.target.value)}
              placeholder="https://groww.in/mutual-funds/..."
              style={{ fontSize: 14, fontWeight: 600 }}
              aria-label="Broker fund URL"
            />
          </div>
          {linkError && <p style={{ color: 'var(--red)' }}>{linkError}</p>}
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              className="gt-btn small"
              onClick={() => {
                const ok = saveInvestLink(linkEditRow.schemeCode, linkEditRow.fund, preferredBroker, linkUrl)
                if (!ok) {
                  setLinkError('Enter a valid https:// link first.')
                  return
                }
                setLinkEditRow(null)
                setLinkRev((v) => v + 1)
              }}
            >
              Save link
            </button>
            <button type="button" className="gt-btn small ghost" onClick={() => setLinkEditRow(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {doneCount > 0 && (
        <button type="button" className="gt-btn small ghost" onClick={resetMonth}>
          Reset {plan.monthLabel} checkmarks
        </button>
      )}

      <div className="gt-sec-head">
        <h3>Got a bonus? Split a windfall</h3>
      </div>
      <div className="gt-amount-input">
        <span>₹</span>
        <input
          type="number"
          inputMode="numeric"
          value={windfall || ''}
          onChange={(e) => setWindfall(Math.max(0, Number(e.target.value) || 0))}
          aria-label="Windfall amount"
        />
      </div>
      {!wf.valid && (
        <div className="gt-banner red">
          <b>Splits add up to {wf.totalPct}% — they need to add up to 100%.</b>
        </div>
      )}
      <div className="gt-rows">
        {wf.items.map((item, idx) => (
          <div key={item.id} className="gt-row">
            <span className="main">
              <b>{item.label}</b>
              <span>{item.note}</span>
            </span>
            <input
              type="number"
              min={0}
              max={100}
              value={item.percent}
              onChange={(e) => {
                const val = Math.max(0, Math.min(100, Number(e.target.value) || 0))
                saveSplits(splits.map((s, i) => (i === idx ? { ...s, percent: val } : s)))
              }}
              aria-label={`${item.label} split percent`}
              className="w-16 rounded-full border px-2 py-1 text-center text-xs font-bold"
              style={{ borderColor: 'var(--border)', background: 'var(--row)' }}
            />
            <span className="text-xs font-bold" style={{ color: 'var(--muted)' }}>%</span>
            <span className="amt" style={{ minWidth: 80 }}>
              <b>{inr(item.amount)}</b>
            </span>
          </div>
        ))}
      </div>

      <div className="gt-banner blue">
        <b>The app never touches money</b>
        <p>Invest opens the fund page in your broker. You confirm the amount and pay there, as today.</p>
      </div>
    </div>
  )
}
