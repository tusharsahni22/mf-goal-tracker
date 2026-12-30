import { useEffect, useState } from 'react'
import { extractSipsFromHoldings } from '../lib/sips'
import { detectMissedSips } from '../lib/sipMissed'
import { harvestOpportunity } from '../lib/harvest'
import { fmtDate, inr, localDateString, pct } from '../lib/format'
import { isHarvestReminderDue } from '../lib/harvestReminder'
import type { Holding } from '../lib/types'

export interface NotificationItem {
  id: string
  tone: 'amber' | 'gold' | 'blue' | 'green'
  icon: 'cal' | 'pct' | 'refresh' | 'file'
  title: string
  body: string
  when: string
}

export function buildNotifications(
  holdings: Holding[],
  lastNavRefresh: string | null | undefined,
  /** Nominal portfolio XIRR % (primary figure). */
  xirrPct: number | null,
  excludedSipIds: string[] = [],
  harvestReminderDate: string | null = null,
  todayISO: string = localDateString(),
  /** Real (after inflation) portfolio XIRR % (secondary figure). */
  xirrRealPct: number | null = null,
): NotificationItem[] {
  const items: NotificationItem[] = []
  const excluded = excludedSipIds
  const sips = extractSipsFromHoldings(holdings).filter(
    (s) => !s.holdingId || !excluded.includes(s.holdingId),
  )
  const missed = detectMissedSips(holdings, sips, { excludedHoldingIds: excluded })
  for (const m of missed.missed.slice(0, 2)) {
    items.push({
      id: `missed-${m.sip.id}`,
      tone: 'amber',
      icon: 'cal',
      title: `SIP missed — ${m.sip.name}`,
      body: `Due ${fmtDate(m.expectedDate)} (${inr(m.sip.amount)}), no matching transaction in your latest CAS.`,
      when: 'Today',
    })
  }

  const harvest = harvestOpportunity(holdings)
  if (isHarvestReminderDue(harvestReminderDate, todayISO)) {
    items.push({
      id: 'harvest-reminder',
      tone: 'gold',
      icon: 'pct',
      title: 'March harvest reminder — you asked to be reminded',
      body: harvest.hasWorthwhileHarvest
        ? `${inr(harvest.harvestableGain)} tax-free LTCG can still be booked before 31 March (saves ≈ ${inr(harvest.planTaxSaved)} at 13% incl. cess). Open Analysis → Tax lots for the plan.`
        : 'No worthwhile tax-free LTCG harvest is available right now, so there is nothing to book before 31 March.',
      when: 'March',
    })
  } else if (harvest.hasWorthwhileHarvest) {
    items.push({
      id: 'harvest',
      tone: 'gold',
      icon: 'pct',
      title: `${inr(harvest.harvestableGain)} tax-free LTCG can be booked`,
      body: `${inr(harvest.exemptionRemaining)} exemption left; harvestable long-term gain is ${inr(harvest.harvestableGain)} (saves ≈ ${inr(harvest.planTaxSaved)} at 13% incl. cess). Harvest before 31 March (${harvest.bestCandidate?.name ?? 'equity holdings'}) or it lapses.`,
      when: 'This FY',
    })
  }

  if (lastNavRefresh) {
    const dt = new Date(lastNavRefresh).toLocaleDateString('en-IN', {
      day: 'numeric',
      month: 'short',
    })
    items.push({
      id: 'nav',
      tone: 'blue',
      icon: 'refresh',
      title: 'NAV refreshed',
      body: xirrPct != null
        ? `Prices as of ${dt}. Portfolio XIRR ${pct(xirrPct, 2)} p.a.${xirrRealPct != null ? ` (real ${pct(xirrRealPct, 2)} after inflation)` : ''}.`
        : `Prices updated on ${dt}.`,
      when: dt,
    })
  }

  const txnCount = holdings.reduce((s, h) => s + (h.transactions?.length ?? 0), 0)
  if (txnCount > 0) {
    items.push({
      id: 'cas',
      tone: 'green',
      icon: 'file',
      title: 'CAS imported',
      body: `${txnCount} transactions loaded across ${holdings.length} holdings.`,
      when: 'On device',
    })
  }

  return items
}

function NotifSvg({ kind }: { kind: NotificationItem['icon'] }) {
  if (kind === 'cal') {
    return (
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
        <path d="M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Zm-1 5h16M8 3v4m8-4v4" />
      </svg>
    )
  }
  if (kind === 'pct') {
    return (
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
        <path d="M19 5 5 19M7.5 9a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5Zm9 11a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5Z" />
      </svg>
    )
  }
  if (kind === 'refresh') {
    return (
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
        <path d="M20 12a8 8 0 1 1-2.3-5.6M20 3v4h-4" />
      </svg>
    )
  }
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm7 0v5h5" />
    </svg>
  )
}

export default function NotificationsSheet({
  open,
  onClose,
  items,
}: {
  open: boolean
  onClose: () => void
  items: NotificationItem[]
}) {
  const [readIds, setReadIds] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem('gt-notif-read') ?? '[]') as string[] } catch { return [] }
  })
  const markRead = (ids: string[]) => {
    const next = [...new Set([...readIds, ...ids])]
    setReadIds(next)
    try { localStorage.setItem('gt-notif-read', JSON.stringify(next)) } catch { /* ignore */ }
  }
  const unread = items.filter((n) => !readIds.includes(n.id))
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      <div
        className="fixed inset-0"
        style={{ background: 'rgba(4, 8, 18, 0.55)' }}
        onClick={onClose}
        aria-hidden
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Notifications"
        className="gt-sheet-panel gt-notif-panel relative z-10 w-full max-w-md rounded-t-[32px] border-t px-5 pb-6 pt-3 sm:rounded-[32px] sm:border"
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
        />
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <span aria-hidden style={{ width: 44, height: 44, borderRadius: '50%', border: '1px solid var(--border)', display: 'grid', placeItems: 'center', flex: '0 0 auto' }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
          </span>
          <span>
            <h3 className="text-[22px] font-bold tracking-tight" style={{ color: 'var(--text)', lineHeight: 1.15 }}>Notifications</h3>
            <span className="gt-sub">Deadlines, debits, tax windows</span>
          </span>
        </div>
        <p className="gt-sub mt-1">{unread.length} unread · goal deadlines, SIP debits, tax windows and NAV refreshes.</p>
        {unread.length > 0 && (
          <button type="button" className="gt-btn ghost small" style={{ marginTop: 10 }} onClick={() => markRead(items.map((n) => n.id))}>Mark all read</button>
        )}

        {items.length === 0 ? (
          <div className="gt-empty">
            <b>All caught up</b>
            <p className="gt-sub">No pending SIPs, tax alerts, or NAV updates.</p>
          </div>
        ) : (
          <div className="gt-rows mt-2">
            {items.map((n) => (
              <div key={n.id} className="gt-row" style={{ opacity: readIds.includes(n.id) ? 0.55 : 1 }}>
                <span className={`ic gt-ic-${n.tone}`} aria-hidden>
                  <NotifSvg kind={n.icon} />
                </span>
                <span className="main">
                  <b>{n.title}{!readIds.includes(n.id) && <span className="gt-pill" style={{ marginLeft: 8, background: 'var(--red)', color: '#fff' }}>New</span>}</b>
                  <span>{n.body}</span>
                </span>
                <span className="amt">
                  <span>{n.when}</span>
                  {!readIds.includes(n.id) && (
                    <button type="button" className="gt-btn ghost small" style={{ marginTop: 6 }} onClick={() => markRead([n.id])}>Mark read</button>
                  )}
                </span>
              </div>
            ))}
          </div>
        )}

        <p className="gt-sub" style={{ marginTop: 14 }}>Notification preferences live in Backup &amp; Settings.</p>
        <div className="gt-sheet-actions">
        <button type="button" className="gt-btn" onClick={onClose}>
          Done
        </button>
        </div>
      </div>
    </div>
  )
}
