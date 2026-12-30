import type { User } from 'firebase/auth'
import type { InterestRatesConfig } from '../lib/types'
import { inr } from '../lib/format'
import { resolveInterestRates } from '../lib/rates'

export type MoreTarget =
  | 'saver'
  | 'retirement'
  | 'expenses'
  | 'goals'
  | 'emergency'
  | 'family'
  | 'holdings'
  | 'year'
  | 'cas'
  | 'backup'
  | 'rates'

interface MoreTabProps {
  user: User | null
  totalValue: number
  holdingsCount: number
  folioCount: number
  /** Nominal portfolio XIRR % (primary). */
  xirrPct: number | null
  /** Real (after inflation) portfolio XIRR % (secondary). */
  xirrRealPct?: number | null
  interestRates?: InterestRatesConfig
  onNavigate: (tab: MoreTarget) => void
  onOpenRedeem: () => void
  onOpenProfile: () => void
  onOpenAuth: () => void
  onSignOut: () => void
  /** PWA install prompt captured by App; row shows only when installable. */
  canInstall?: boolean
  onInstall?: () => void
}

function MoreIcon({ name }: { name: string }) {
  const p = {
    width: 19,
    height: 19,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.9,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  }
  switch (name) {
    case 'brief':
      return <svg {...p}><path d="M4 8h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Zm5 0V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2" /></svg>
    case 'wallet':
      return <svg {...p}><path d="M3 7a2 2 0 0 1 2-2h13a1 1 0 0 1 1 1v2H6a3 3 0 0 0-3 3v6a2 2 0 0 0 2 2h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1H6a1 1 0 0 1-1-1V7Zm13 8h.01" /></svg>
    case 'target':
      return <svg {...p}><path d="M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18Zm0-4.5a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9Zm0-3a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Z" /></svg>
    case 'shield':
      return <svg {...p}><path d="M12 3 5 5.5V11c0 4.5 3 8.4 7 10 4-1.6 7-5.5 7-10V5.5L12 3Z" /></svg>
    case 'users':
      return <svg {...p}><path d="M16 19a4 4 0 0 0-8 0m4-6a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Zm7 6a4 4 0 0 0-3-3.9M17.5 6.1a3.5 3.5 0 0 1 0 6.8" /></svg>
    case 'layers':
      return <svg {...p}><path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5" /></svg>
    case 'spark':
      return <svg {...p}><path d="M12 3v4m0 10v4M3 12h4m10 0h4M6 6l2.5 2.5m7 7L18 18m0-12-2.5 2.5m-7 7L6 18" /></svg>
    case 'upload':
      return <svg {...p}><path d="M12 16V4m0 0 4 4m-4-4L8 8M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" /></svg>
    case 'pct':
      return <svg {...p}><path d="M19 5 5 19M7.5 9a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5Zm9 11a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5Z" /></svg>
    default:
      return <svg {...p}><path d="M12 4v12m0 0 4-4m-4 4-4-4M4 19h16" /></svg>
  }
}

function Chevron() {
  return (
    <span className="chev" aria-hidden>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
        <path d="m9 5 7 7-7 7" />
      </svg>
    </span>
  )
}

export default function MoreTab({
  user,
  totalValue,
  holdingsCount,
  folioCount,
  xirrPct,
  xirrRealPct,
  interestRates,
  onNavigate,
  onOpenRedeem,
  onOpenProfile,
  onOpenAuth,
  onSignOut,
  canInstall = false,
  onInstall,
}: MoreTabProps) {
  const rates = resolveInterestRates(interestRates)
  const displayName = user?.displayName?.trim() || user?.email?.split('@')[0] || 'Local Tracker'
  const initial = displayName.slice(0, 1).toUpperCase()

  const row = (
    target: MoreTarget,
    ic: string,
    tone: 'blue' | 'green' | 'gold' | 'red' | 'grey',
    title: string,
    sub: string,
    badge?: string,
  ) => (
    <button key={target} type="button" className="gt-row" onClick={() => onNavigate(target)}>
      <span className={`ic gt-ic-${tone}`} aria-hidden>
        <MoreIcon name={ic} />
      </span>
      <span className="main">
        <b>{title}</b>
        <span>{sub}</span>
      </span>
      {badge && <span className="gt-pill gt-pill-gold">{badge}</span>}
      <Chevron />
    </button>
  )

  return (
    <div>
      <div className="gt-rows">
        <div className="gt-row">
          <span className="gt-avatar" style={{ width: 48, height: 48, fontSize: 18 }}>
            {initial}
          </span>
          <span className="main">
            <b style={{ fontSize: 16 }}>{displayName}</b>
            <span>
              Current value {inr(totalValue)} · {holdingsCount} holding{holdingsCount === 1 ? '' : 's'}
              {xirrPct != null ? ` · Portfolio XIRR ${xirrPct.toFixed(2)}% p.a.${xirrRealPct != null ? ` (real ${xirrRealPct.toFixed(2)}% after inflation)` : ''}` : ''}
            </span>
          </span>
          <button
            type="button"
            className="gt-btn small ghost"
            onClick={onOpenProfile}
          >
            Profile
          </button>
        </div>
      </div>

      <div className="gt-menu-group">Planning</div>
      <div className="gt-rows">
        {row('retirement', 'brief', 'blue', 'Retirement', 'Corpus, chance money lasts to your plan age, and SIP needed')}
        {row('expenses', 'wallet', 'green', 'Expenses', 'Safe-to-spend inputs: pay, rent, cards')}
        {row('goals', 'target', 'gold', 'All goals', 'Goals, splits and glide paths')}
      </div>

      <div className="gt-menu-group">Money tools</div>
      <div className="gt-rows">
        {row('holdings', 'layers', 'gold', 'Holdings', `${holdingsCount} holdings · ${folioCount} folios · broker tags`)}
        {row('saver', 'spark', 'green', 'Money saver', 'Save tax, cut costs, protect family — 8 checks', 'New')}
        {row('emergency', 'shield', 'red', 'Emergency cash', 'Break-glass redemption order', 'New')}
        {row('family', 'users', 'blue', 'Family view', 'Read-only page for family', 'New')}
        <button type="button" className="gt-row" onClick={onOpenRedeem}>
          <span className="ic gt-ic-gold" aria-hidden>
            <MoreIcon name="wallet" />
          </span>
          <span className="main">
            <b>Redeem preview</b>
            <span>STCG / LTCG split, tax and net in bank before you redeem</span>
          </span>
          <Chevron />
        </button>
        {row('year', 'spark', 'green', 'Year in review', 'Your annual money summary')}
      </div>

      <div className="gt-menu-group">Settings</div>
      <div className="gt-rows">
        {row('rates', 'pct', 'green', 'Interest rates', `PPF ${rates.ppf.rate}% · EPF ${rates.epf.rate}% · editable, never hard-coded`)}
        {row('backup', 'download', 'grey', 'Backup & Settings', 'Export, restore, theme, alerts')}
        {canInstall && onInstall && (
          <button type="button" className="gt-row" onClick={onInstall}>
            <span className="ic gt-ic-blue" aria-hidden>
              <MoreIcon name="download" />
            </span>
            <span className="main">
              <b>Install app</b>
              <span>Add MF Goal Tracker to your home screen</span>
            </span>
            <Chevron />
          </button>
        )}
      </div>

      <div className="gt-menu-group">Data</div>
      <div className="gt-rows">
        {row('cas', 'upload', 'gold', 'Import CAS', 'Upload CAMS / KFintech CAS PDF')}
      </div>

      {user ? (
        <button type="button" className="gt-btn ghost" onClick={onSignOut}>
          Sign out
        </button>
      ) : (
        <button type="button" className="gt-btn ghost" onClick={onOpenAuth}>
          Sign in for cloud sync
        </button>
      )}
    </div>
  )
}
