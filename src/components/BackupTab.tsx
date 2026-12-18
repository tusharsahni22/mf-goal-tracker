import { useRef, useState } from 'react'
import type { User } from 'firebase/auth'
import type { AppState } from '../lib/types'
import { exportJson, importJson } from '../lib/store'
import { fmtDate, localDateString } from '../lib/format'
import { haptics, isHapticsEnabled, setHapticsEnabled } from '../lib/haptics'
import type { InvestBroker } from '../lib/investLinks'
import ConfirmSheet from './ConfirmSheet'

const THEME_STORAGE_KEY = 'mf-goal-tracker-theme'

function loadThemeSetting(): 'light' | 'dark' {
  if (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light') return 'light'
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark'
  } catch {
    return 'dark'
  }
}

function RowIcon({ name }: { name: 'mail' | 'out' | 'download' | 'upload' | 'spark' | 'trash' }) {
  const path =
    name === 'mail'
      ? 'M4 6h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Zm0 1 8 6 8-6'
      : name === 'out'
        ? 'M7 17 17 7m0 0H9m8 0v8'
        : name === 'download'
          ? 'M12 4v12m0 0 4-4m-4 4-4-4M4 19h16'
          : name === 'upload'
            ? 'M12 16V4m0 0 4 4m-4-4L8 8M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3'
            : name === 'spark'
              ? 'M12 3v4m0 10v4M3 12h4m10 0h4M6 6l2.5 2.5m7 7L18 18m0-12-2.5 2.5m-7 7L6 18'
              : 'M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14'
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={path} />
    </svg>
  )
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

export default function BackupTab({
  state,
  excludedSipIds,
  onUpdateExcludedSipIds,
  preferredBroker: broker,
  onUpdatePreferredBroker,
  user,
  syncStatus,
  onImport,
  onReset,
  onLoadDemo,
  onDeleteGoalsOnly,
  onDeleteHoldingsOnly,
  onDeleteBucketsOnly,
  onDeleteCasHistoryOnly,
  theme: themeProp,
  onToggleTheme,
  onOpenAuth,
  onSignOut,
  onPushCloud,
}: {
  state: AppState
  excludedSipIds: string[]
  onUpdateExcludedSipIds: (ids: string[]) => void
  preferredBroker: InvestBroker
  onUpdatePreferredBroker: (b: InvestBroker) => void
  user?: User | null
  syncStatus?: 'idle' | 'syncing' | 'synced' | 'error'
  onImport: (s: AppState) => void
  onReset: () => void
  onLoadDemo: () => void
  onDeleteGoalsOnly?: () => void
  onDeleteHoldingsOnly?: () => void
  onDeleteBucketsOnly?: () => void
  onDeleteCasHistoryOnly?: () => Promise<void> | void
  theme?: 'light' | 'dark'
  onToggleTheme?: () => void
  onOpenAuth?: () => void
  onSignOut?: () => void
  onPushCloud?: () => Promise<boolean>
}) {
  const [message, setMessage] = useState('')
  const [vibration, setVibration] = useState(isHapticsEnabled())
  const [theme, setTheme] = useState<'light' | 'dark'>(loadThemeSetting)
  const [busyCasDelete, setBusyCasDelete] = useState(false)
  const [howOpen, setHowOpen] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [confirm, setConfirm] = useState<
    | { kind: 'demo' }
    | { kind: 'goals' }
    | { kind: 'holdings' }
    | { kind: 'cas' }
    | { kind: 'buckets' }
    | { kind: 'reset' }
    | { kind: 'pushcloud' }
    | { kind: 'restore'; parsed: AppState; savedAt: string | null }
    | null
  >(null)

  const doExport = () => {
    haptics.tap()
    const blob = new Blob([exportJson(state)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `mf-goal-tracker-backup-${localDateString()}.json`
    a.click()
    URL.revokeObjectURL(url)
    setMessage('Backup downloaded. Keep it somewhere safe.')
  }

  const runConfirm = () => {
    if (!confirm) return
    if (confirm.kind === 'demo') {
      onLoadDemo()
      setMessage('Demo data loaded — sample only, not saved to this device or your account. Use Exit demo to return to your real data.')
    } else if (confirm.kind === 'goals') {
      onDeleteGoalsOnly?.()
      setMessage(user ? 'Deleted all goals. This deletion will sync to your cloud account.' : 'Deleted all goals on this device.')
    } else if (confirm.kind === 'holdings') {
      onDeleteHoldingsOnly?.()
      setMessage(user ? 'Deleted all holdings. This deletion will sync to your cloud account.' : 'Deleted all holdings on this device.')
    } else if (confirm.kind === 'cas') {
      setConfirm(null)
      setBusyCasDelete(true)
      Promise.resolve(onDeleteCasHistoryOnly?.())
        .then(() => setMessage('Deleted saved CAS history from MongoDB.'))
        .catch((err) => setMessage(`Delete failed: ${err instanceof Error ? err.message : 'unknown error'}`))
        .finally(() => setBusyCasDelete(false))
      return
    } else if (confirm.kind === 'buckets') {
      onDeleteBucketsOnly?.()
      setMessage(user ? 'Deleted all buckets & activity. This deletion will sync to your cloud account.' : 'Deleted all buckets & activity on this device.')
    } else if (confirm.kind === 'pushcloud') {
      setConfirm(null)
      if (!user) { setMessage('Sign in first to push data to cloud.'); return }
      setMessage('Pushing this device data to cloud…')
      Promise.resolve(onPushCloud?.()).then((ok) => setMessage(ok ? 'Pushed to cloud. This device data is now your cloud copy.' : 'Push failed — check connection and try again.')).catch(() => setMessage('Push failed — check connection and try again.'))
      return
    } else if (confirm.kind === 'restore') {
      const parsed = confirm.parsed
      onImport(parsed)
      setMessage(`Backup restored: ${parsed.holdings.length} holdings, ${parsed.goals.length} goals, ${(parsed.buckets ?? []).length} buckets.`)
    } else {
      onReset()
      setMessage(user ? 'Reset done — this device and your cloud account are now empty.' : 'Reset to empty on this device.')
    }
    setConfirm(null)
  }

  const confirmCopy: Record<
    Exclude<NonNullable<typeof confirm>['kind'], 'restore'>,
    { title: string; body: string; confirmLabel: string }
  > = {
    demo: {
      title: 'Load 29 Nov 2026 demo data?',
      body: 'Sample data only. Your real holdings and goals stay untouched and come back when you click Exit demo. Demo changes are not saved to this device or your account.',
      confirmLabel: 'Load demo data',
    },
    goals: {
      title: 'Delete all goals?',
      body: `Your holdings and saved CAS history stay intact. Money linked to goals becomes unassigned.${user ? ' This deletion will sync to your cloud account.' : ''}`,
      confirmLabel: 'Delete goals',
    },
    holdings: {
      title: 'Delete all holdings?',
      body: `Your goals and saved CAS history stay intact.${user ? ' This deletion will sync to your cloud account.' : ''}`,
      confirmLabel: 'Delete holdings',
    },
    cas: {
      title: 'Delete saved CAS history?',
      body: 'Delete all saved CAS snapshots from MongoDB? Current holdings and goals stay intact.',
      confirmLabel: 'Delete CAS history',
    },
    buckets: {
      title: 'Delete buckets & activity?',
      body: `Delete all buckets and activity log? Holdings and goals stay intact; linked money becomes unassigned.${user ? ' This deletion will sync to your cloud account.' : ''}`,
      confirmLabel: 'Delete buckets',
    },
    pushcloud: {
      title: 'Push this device data to cloud?',
      body: 'Uploads everything on this device and replaces your cloud copy. Use this when this device has the correct latest data.',
      confirmLabel: 'Push to cloud',
    },
    reset: {
      title: 'Reset app data?',
      body: user
        ? 'Clears holdings, goals, buckets and settings on this device AND replaces your cloud account with empty data on every device. Download a backup first if you may need this data. Your CAS can rebuild mutual-fund holdings.'
        : 'Clears holdings, goals, buckets and settings on this device. Download a backup first if you may need this data. Your CAS can rebuild mutual-fund holdings.',
      confirmLabel: 'Reset everything',
    },
  }

  const doImportFile = async (file: File) => {
    try {
      const text = await file.text()
      const parsed = importJson(text)
      let savedAt: string | null = null
      try {
        const raw = JSON.parse(text) as { exportedAt?: string }
        if (raw.exportedAt) savedAt = fmtDate(raw.exportedAt.slice(0, 10))
      } catch {
        // ignore
      }
      setConfirm({ kind: 'restore', parsed, savedAt })
    } catch (e) {
      setMessage(e instanceof Error ? `Import failed: ${e.message}` : 'Import failed.')
    }
  }

  const shownTheme = themeProp ?? theme
  const toggleTheme = () => {
    haptics.tap()
    if (onToggleTheme) {
      onToggleTheme()
      return
    }
    const next = theme === 'dark' ? 'light' : 'dark'
    setTheme(next)
    document.documentElement.dataset.theme = next
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next)
    } catch {
      // ignore
    }
  }

  return (
    <div>
      {message && (
        <div
          role="status"
          className={`gt-banner ${message.startsWith('Import failed') || message.startsWith('Delete failed') ? 'red' : 'green'}`}
          style={{ marginTop: 4, marginBottom: 12 }}
        >
          <b>{message}</b>
          {!message.startsWith('Import failed') && user && (
            <p>
              {syncStatus === 'synced'
                ? 'Synced to cloud.'
                : syncStatus === 'error'
                  ? 'Cloud sync failed — check your connection.'
                  : 'Syncing to your cloud account…'}
            </p>
          )}
        </div>
      )}

      {/* Account */}
      <div className="gt-menu-group">Account</div>
      <div className="gt-rows">
        {user ? (
          <div className="gt-row">
            <span className="ic gold"><RowIcon name="mail" /></span>
            <span className="main">
              <b>Signed in</b>
              <span>{user.email ?? 'Signed in'} · goals and settings sync to the cloud</span>
            </span>
          </div>
        ) : (
          <button
            type="button"
            className="gt-row"
            onClick={() => {
              haptics.tap()
              onOpenAuth?.()
            }}
          >
            <span className="ic gold"><RowIcon name="mail" /></span>
            <span className="main">
              <b>Sign in</b>
              <span>Sign-in syncs your goals and settings to the cloud</span>
            </span>
            <Chevron />
          </button>
        )}
        {user && onSignOut && (
          <button
            type="button"
            className="gt-row"
            onClick={() => {
              haptics.tap()
              onSignOut()
            }}
          >
            <span className="ic red"><RowIcon name="out" /></span>
            <span className="main">
              <b>Sign out</b>
              <span>Clear local session and sign out</span>
            </span>
            <Chevron />
          </button>
        )}
      </div>

      {/* Backup */}
      <div className="gt-menu-group">Backup</div>
      <div className="gt-rows">
        <button type="button" className="gt-row" onClick={doExport}>
          <span className="ic gold"><RowIcon name="download" /></span>
          <span className="main">
            <b>Export backup</b>
            <span>Goals, holdings, splits and settings as JSON</span>
          </span>
          <Chevron />
        </button>
        <button
          type="button"
          className="gt-row"
          onClick={() => {
            haptics.tap()
            fileInputRef.current?.click()
          }}
        >
          <span className="ic blue"><RowIcon name="upload" /></span>
          <span className="main">
            <b>Restore from backup</b>
            <span>Pick a previously exported JSON file</span>
          </span>
          <Chevron />
        </button>
        <button type="button" className="gt-row" onClick={() => { haptics.tap(); setConfirm({ kind: 'pushcloud' }) }}>
          <span className="ic green"><RowIcon name="upload" /></span>
          <span className="main">
            <b>Push data to cloud</b>
            <span>{user ? 'Manually upload this device data, replacing cloud copy' : 'Sign in first, then push this device data to cloud'}</span>
          </span>
          <Chevron />
        </button>
        <button
          type="button"
          className="gt-row"
          onClick={() => {
            haptics.tap()
            setConfirm({ kind: 'demo' })
          }}
        >
          <span className="ic grey"><RowIcon name="spark" /></span>
          <span className="main">
            <b>Load demo data</b>
            <span>Explore with sample numbers (29 Nov 2026)</span>
          </span>
          <Chevron />
        </button>
      </div>
      <input
        ref={fileInputRef}
        type="file"
        accept="application/json"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) void doImportFile(f)
          e.target.value = ''
        }}
      />

      {/* Display */}
      <div className="gt-menu-group">Display</div>
      <div className="gt-rows">
        <div className="gt-row">
          <span className="main">
            <b>Theme</b>
            <span>Navy &amp; Gold dark · red light ({shownTheme === 'light' ? 'Light' : 'Dark'})</span>
          </span>
          <button type="button" className="gt-btn small ghost" onClick={toggleTheme}>
            Switch
          </button>
        </div>
        <div className="gt-row gt-vibration-row">
          <span className="main">
            <b>Vibration</b>
            <span>Light tick on taps, tabs and goal chips</span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={vibration}
            aria-label="Vibration on taps"
            className={`gt-toggle ${vibration ? 'on' : ''}`}
            onClick={() => {
              const next = !vibration
              setVibration(next)
              setHapticsEnabled(next)
              if (next) haptics.tap()
            }}
          />
        </div>
        <div className="gt-row">
          <span className="main">
            <b>Open investments in</b>
            <span>Preferred broker for Invest buttons</span>
          </span>
          <div className="gt-seg" style={{ marginTop: 0, width: 176 }}>
            <button
              type="button"
              className={broker === 'groww' ? 'on' : ''}
              onClick={() => {
                haptics.tap()
                onUpdatePreferredBroker('groww')
              }}
            >
              Groww
            </button>
            <button
              type="button"
              className={broker === 'indmoney' ? 'on' : ''}
              onClick={() => {
                haptics.tap()
                onUpdatePreferredBroker('indmoney')
              }}
            >
              INDmoney
            </button>
          </div>
        </div>
      </div>

      {/* Excluded SIPs */}
      {excludedSipIds.length > 0 && (
        <>
          <div className="gt-menu-group">Detected SIPs</div>
          <div className="gt-rows">
            {excludedSipIds.map((hid) => {
              const h = state.holdings.find((x) => x.id === hid)
              return (
                <div key={hid} className="gt-row">
                  <span className="main">
                    <b>{h?.name ?? hid}</b>
                    <span>Marked as not a SIP</span>
                  </span>
                  <button
                    type="button"
                    className="gt-btn small ghost"
                    onClick={() => onUpdateExcludedSipIds(excludedSipIds.filter((id) => id !== hid))}
                  >
                    Restore
                  </button>
                </div>
              )
            })}
          </div>
        </>
      )}

      {/* Selective cleanup + Reset */}
      <div className="gt-menu-group">Data cleanup</div>
      <div className="gt-rows">
        {onDeleteGoalsOnly && (
          <button
            type="button"
            className="gt-row"
            onClick={() => {
              haptics.tap()
              setConfirm({ kind: 'goals' })
            }}
          >
            <span className="ic red"><RowIcon name="trash" /></span>
            <span className="main">
              <b>Delete Goals only ({state.goals.length})</b>
              <span>Keep holdings and CAS history</span>
            </span>
            <Chevron />
          </button>
        )}
        {onDeleteHoldingsOnly && (
          <button
            type="button"
            className="gt-row"
            onClick={() => {
              haptics.tap()
              setConfirm({ kind: 'holdings' })
            }}
          >
            <span className="ic red"><RowIcon name="trash" /></span>
            <span className="main">
              <b>Delete Holdings only ({state.holdings.length})</b>
              <span>Keep goals and CAS history</span>
            </span>
            <Chevron />
          </button>
        )}
        {onDeleteBucketsOnly && (
          <button
            type="button"
            className="gt-row"
            onClick={() => {
              haptics.tap()
              setConfirm({ kind: 'buckets' })
            }}
          >
            <span className="ic red"><RowIcon name="trash" /></span>
            <span className="main">
              <b>Delete Buckets &amp; Activity</b>
              <span>Keep holdings and goals</span>
            </span>
            <Chevron />
          </button>
        )}
        {user && onDeleteCasHistoryOnly && (
          <button
            type="button"
            className="gt-row"
            disabled={busyCasDelete}
            onClick={() => {
              haptics.tap()
              setConfirm({ kind: 'cas' })
            }}
          >
            <span className="ic red"><RowIcon name="trash" /></span>
            <span className="main">
              <b>{busyCasDelete ? 'Deleting CAS history…' : 'Delete Saved CAS History'}</b>
              <span>Remove archived CAS snapshots from MongoDB</span>
            </span>
            <Chevron />
          </button>
        )}
        <button
          type="button"
          className="gt-row"
          aria-expanded={howOpen}
          onClick={() => {
            haptics.tap()
            setHowOpen((v) => !v)
          }}
        >
          <span className="main">
            <b>How this tracker works</b>
            <span>{howOpen ? 'Click to hide' : 'NAV schedule, CAS privacy & XIRR'}</span>
          </span>
          <Chevron />
        </button>
      </div>

      {howOpen && (
        <div className="gt-banner gold" style={{ marginTop: 8 }}>
          <b>How this tracker works</b>
          <p>
            MF NAV is published once daily (~11pm IST) via mfapi.in (AMFI). CAS PDFs are parsed
            locally in your browser — passwords are never stored. SIP-needed figures assume 10% p.a.
          </p>
        </div>
      )}

      <button
        type="button"
        className="gt-btn ghost"
        style={{ color: 'var(--red)' }}
        onClick={() => {
          haptics.tap()
          setConfirm({ kind: 'reset' })
        }}
      >
        Reset app data
      </button>

      {confirm && confirm.kind === 'restore' && (
        <ConfirmSheet
          open
          title="Restore this backup?"
          body={`This backup has ${confirm.parsed.holdings.length} holding${confirm.parsed.holdings.length === 1 ? '' : 's'}, ${confirm.parsed.goals.length} goal${confirm.parsed.goals.length === 1 ? '' : 's'}, ${(confirm.parsed.buckets ?? []).length} bucket${(confirm.parsed.buckets ?? []).length === 1 ? '' : 's'}${confirm.savedAt ? `, saved ${confirm.savedAt}` : ''}. Restore will replace what is here now${user ? ' and sync to your cloud account' : ''}.`}
          confirmLabel="Restore"
          onConfirm={runConfirm}
          onCancel={() => setConfirm(null)}
        />
      )}

      {confirm && confirm.kind !== 'restore' && (
        <ConfirmSheet
          open
          title={confirmCopy[confirm.kind].title}
          body={confirmCopy[confirm.kind].body}
          confirmLabel={confirmCopy[confirm.kind].confirmLabel}
          danger={confirm.kind !== 'demo'}
          onConfirm={runConfirm}
          onCancel={() => setConfirm(null)}
        />
      )}
    </div>
  )
}
