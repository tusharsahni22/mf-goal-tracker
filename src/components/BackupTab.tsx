import { useRef, useState } from 'react'
import type { User } from 'firebase/auth'
import type { AppState } from '../lib/types'
import { exportJson, importJson } from '../lib/store'
import { fmtDate, localDateString } from '../lib/format'
import { haptics, isHapticsEnabled, setHapticsEnabled } from '../lib/haptics'
import { getPreferredBroker, setPreferredBroker, type InvestBroker } from '../lib/investLinks'
import { getExcludedSipIds, setSipExcluded } from '../lib/sipMissed'
import ConfirmSheet from './ConfirmSheet'
import { Collapsible } from './Accordion'

const THEME_STORAGE_KEY = 'mf-goal-tracker-theme'

function loadThemeSetting(): 'light' | 'dark' {
  // Same key App.tsx reads on load and writes from the header toggle; the
  // live value is the <html> data-theme attribute App's effect maintains.
  if (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light') return 'light'
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark'
  } catch {
    return 'dark'
  }
}

export default function BackupTab({
  state,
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
}: {
  state: AppState
  user?: User | null
  syncStatus?: 'idle' | 'syncing' | 'synced' | 'error'
  onImport: (s: AppState) => void
  onReset: () => void
  onLoadDemo: () => void
  onDeleteGoalsOnly?: () => void
  onDeleteHoldingsOnly?: () => void
  onDeleteBucketsOnly?: () => void
  onDeleteCasHistoryOnly?: () => Promise<void> | void
  /** Theme owned by App (single source of truth — the header toggle reads the same state). */
  theme?: 'light' | 'dark'
  onToggleTheme?: () => void
}) {
  const [message, setMessage] = useState('')
  const [broker, setBroker] = useState<InvestBroker>(() => getPreferredBroker())
  const [excludedSipIds, setExcludedSipIds] = useState<string[]>(() => getExcludedSipIds())
  const [vibration, setVibration] = useState(isHapticsEnabled())
  const [theme, setTheme] = useState<'light' | 'dark'>(loadThemeSetting)
  const [busyCasDelete, setBusyCasDelete] = useState(false)
  const [isDragOver, setIsDragOver] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  // In-app confirm (no window.confirm — native dialogs are auto-dismissed by
  // automated browsers and suppressed by some webviews, so the button looked dead).
  const [confirm, setConfirm] = useState<
    | { kind: 'demo' }
    | { kind: 'goals' }
    | { kind: 'holdings' }
    | { kind: 'cas' }
    | { kind: 'buckets' }
    | { kind: 'reset' }
    | { kind: 'restore'; parsed: AppState; savedAt: string | null }
    | null
  >(null)

  const doExport = () => {
    const blob = new Blob([exportJson(state)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `mf-goal-tracker-backup-${localDateString()}.json`
    a.click()
    URL.revokeObjectURL(url)
    setMessage('Backup downloaded. Keep it somewhere safe — it is the only copy outside this browser.')
  }

  /** Run the pending destructive action after the in-app confirm. */
  const runConfirm = () => {
    if (!confirm) return
    if (confirm.kind === 'demo') {
      onLoadDemo()
      setMessage('Demo data loaded (29 Nov 2026 snapshot — sample data). Reset to empty any time from the Danger zone below.')
    } else if (confirm.kind === 'goals') {
      onDeleteGoalsOnly?.()
      setMessage('All goals deleted. Holdings and CAS history were kept.')
    } else if (confirm.kind === 'holdings') {
      onDeleteHoldingsOnly?.()
      setMessage('All holdings deleted. Goals and saved CAS history were kept.')
    } else if (confirm.kind === 'cas') {
      setBusyCasDelete(true)
      Promise.resolve(onDeleteCasHistoryOnly?.())
        .then(() => setMessage('Saved CAS history & archived assets deleted from MongoDB.'))
        .catch((e) => setMessage(e instanceof Error ? e.message : 'Failed to delete CAS history.'))
        .finally(() => setBusyCasDelete(false))
    } else if (confirm.kind === 'buckets') {
      onDeleteBucketsOnly?.()
      setMessage('Buckets, fund groups, and activity log cleared.')
    } else if (confirm.kind === 'reset') {
      onReset()
    } else if (confirm.kind === 'restore') {
      onImport(confirm.parsed)
      const bCount = confirm.parsed.buckets?.length ?? 0
      setMessage(
        `Backup restored successfully: ${confirm.parsed.holdings.length} holdings, ${confirm.parsed.goals.length} goals, ${bCount} buckets.`,
      )
    }
    setConfirm(null)
  }

  const confirmCopy: Record<NonNullable<typeof confirm>['kind'], { title: string; body: string; confirmLabel: string }> = {
    restore:
      confirm?.kind === 'restore'
        ? {
            title: 'Restore this backup?',
            body: `This backup has ${confirm.parsed.holdings.length} holdings, ${confirm.parsed.goals.length} goals, ${confirm.parsed.buckets?.length ?? 0} buckets${confirm.savedAt ? `, saved ${confirm.savedAt}` : ''}. Restore will replace what's here now.`,
            confirmLabel: 'Restore',
          }
        : { title: 'Restore backup?', body: '', confirmLabel: 'Restore' },
    demo: {
      title: 'Load demo data?',
      body: 'Load the 29 Nov 2026 demo snapshot (7 holdings, 7 goals — sample data, not your data)? Your current data will be replaced. Export a backup first if you have added anything you want to keep.',
      confirmLabel: 'Load demo data',
    },
    goals: {
      title: `Delete all ${state.goals.length} goal(s)?`,
      body: 'Your holdings and CAS history will stay intact. Goal links on holdings will be removed.',
      confirmLabel: 'Delete goals',
    },
    holdings: {
      title: `Delete all ${state.holdings.length} holding(s)?`,
      body: 'Your goals and saved CAS history will stay intact.',
      confirmLabel: 'Delete holdings',
    },
    cas: {
      title: 'Delete saved CAS history?',
      body: 'Delete all saved CAS snapshots & archived older assets from MongoDB? Current holdings and goals will stay intact.',
      confirmLabel: 'Delete CAS history',
    },
    buckets: {
      title: 'Delete buckets & activity?',
      body: 'Delete all buckets, fund groups, and activity log? Holdings and goals will stay intact.',
      confirmLabel: 'Delete buckets',
    },
    reset: {
      title: 'Clear ALL data & reset?',
      body: 'This erases everything in this browser — holdings, goals, buckets, expenses — and resets to empty. Export a backup first if you want to keep anything.',
      confirmLabel: 'Clear all data',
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

  // Theme toggle: when App passes its theme + toggle, use them (single source
  // of truth — the header icon can never disagree). Otherwise fall back to
  // writing the same key + data-theme attribute directly, as before.
  const shownTheme = themeProp ?? theme
  const toggleTheme = () => {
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
    <div className="space-y-6">
      {/* (1) Backup — export, restore, demo data */}
      <div className="card p-5">
        <h2 className="text-base font-semibold" style={{ color: 'var(--text)' }}>Backup</h2>
        <p className="mt-1 text-sm leading-relaxed" style={{ color: 'var(--text-2)' }}>
          Everything lives in this browser's localStorage — no account, no server, nothing uploaded. That
          also means clearing browser data erases it. Export a backup regularly, especially before a CAS
          replace or a browser clean-up.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <button onClick={doExport} className="btn-primary text-sm">
            Export backup (JSON)
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="btn-ghost text-sm font-semibold"
          >
            Restore backup
          </button>
        </div>
        <label
          onDragOver={(e) => {
            e.preventDefault()
            setIsDragOver(true)
          }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={(e) => {
            e.preventDefault()
            setIsDragOver(false)
            const f = e.dataTransfer.files?.[0]
            if (f) void doImportFile(f)
          }}
          className="mt-3 block cursor-pointer rounded-2xl border-2 border-dashed px-4 py-5 text-center transition"
          style={{
            borderColor: isDragOver ? 'var(--primary)' : 'var(--border-strong)',
            background: isDragOver ? 'var(--accent-soft)' : 'var(--card)',
          }}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json"
            className="sr-only"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void doImportFile(f)
              e.target.value = ''
            }}
          />
          <span className="block text-sm font-semibold" style={{ color: 'var(--text)' }}>
            {isDragOver ? 'Drop the backup file to restore it' : 'Restore a backup — drop a JSON file here'}
          </span>
          <span className="mt-0.5 block text-xs" style={{ color: 'var(--muted)' }}>
            or tap to choose a backup file · it replaces your goals, holdings and allocations
          </span>
        </label>
        {message && (
          <div
            role="status"
            className="mt-3 rounded-xl border px-3.5 py-2.5 text-sm font-medium"
            style={
              message.startsWith('Import failed')
                ? { borderColor: 'color-mix(in srgb, var(--error) 45%, transparent)', background: 'var(--rose-soft)', color: 'var(--error)' }
                : { borderColor: 'color-mix(in srgb, var(--success) 45%, transparent)', background: 'color-mix(in srgb, var(--success) 10%, transparent)', color: 'var(--success)' }
            }
          >
            {message}
            {!message.startsWith('Import failed') && user && (
              <span className="ml-1.5">
                {syncStatus === 'synced'
                  ? 'Synced to cloud.'
                  : syncStatus === 'error'
                    ? 'Cloud sync failed — check your connection.'
                    : 'Syncing to your cloud account…'}
              </span>
            )}
          </div>
        )}
        <div className="mt-4 border-t pt-4" style={{ borderColor: 'var(--border)' }}>
          <h3 className="font-semibold" style={{ color: 'var(--text)' }}>Demo data (optional)</h3>
          <p className="mt-1 text-sm leading-relaxed" style={{ color: 'var(--text-2)' }}>
            The app ships empty. To explore with sample numbers, load the 29 Nov 2026 demo snapshot
            (7 holdings, 7 goals — sample data, not your data). It replaces what is here now, so export
            a backup first if you have added anything you want to keep.
          </p>
          <button
            onClick={() => setConfirm({ kind: 'demo' })}
            className="btn-ghost mt-3 w-full text-sm font-semibold sm:w-auto"
          >
            Load demo data (29 Nov 2026 snapshot)
          </button>
        </div>
      </div>

      {/* (2) Settings — theme + haptics */}
      <div className="card p-5">
        <h2 className="text-base font-semibold" style={{ color: 'var(--text)' }}>Settings</h2>
        <div className="mt-3 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm font-semibold" style={{ color: 'var(--text)' }}>Theme</p>
            <p className="mt-0.5 text-sm leading-relaxed" style={{ color: 'var(--text-2)' }}>
              Dark is Navy + Gold; light keeps the existing light look. Same switch as the header — both
              change the same setting.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={shownTheme === 'light'}
            aria-label="Light theme"
            onClick={toggleTheme}
            className="relative h-8 w-14 min-h-0 shrink-0 rounded-full transition-colors"
            style={{ background: shownTheme === 'light' ? 'var(--gradient-brand)' : 'var(--border-strong)' }}
          >
            <span
              className="absolute top-1 h-6 w-6 rounded-full switch-knob shadow transition-all"
              style={{ left: shownTheme === 'light' ? '28px' : '4px' }}
            />
          </button>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t pt-4" style={{ borderColor: 'var(--border)' }}>
          <div className="min-w-0">
            <p className="text-sm font-semibold" style={{ color: 'var(--text)' }}>Open investments in</p>
            <p className="mt-0.5 text-xs" style={{ color: 'var(--text-2)' }}>Preferred broker for one-tap Invest buttons.</p>
          </div>
          <div className="gt-seg" style={{ marginTop: 0, width: 200 }}>
            <button
              type="button"
              className={broker === 'groww' ? 'on' : ''}
              onClick={() => {
                setBroker('groww')
                setPreferredBroker('groww')
              }}
            >
              Groww
            </button>
            <button
              type="button"
              className={broker === 'indmoney' ? 'on' : ''}
              onClick={() => {
                setBroker('indmoney')
                setPreferredBroker('indmoney')
              }}
            >
              INDmoney
            </button>
          </div>
        </div>

        {excludedSipIds.length > 0 && (
          <div className="mt-4 border-t pt-4" style={{ borderColor: 'var(--border)' }}>
            <p className="text-sm font-semibold" style={{ color: 'var(--text)' }}>Excluded SIP detections</p>
            <div className="gt-rows mt-1">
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
                      onClick={() => setExcludedSipIds(setSipExcluded(hid, false))}
                    >
                      Restore
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        )}
        <p className="mt-1 text-xs" style={{ color: 'var(--muted)' }}>
          Currently: {shownTheme === 'light' ? 'Light' : 'Dark'} theme.
        </p>
        <div className="mt-4 flex items-center justify-between gap-4 border-t pt-4" style={{ borderColor: 'var(--border)' }}>
          <div className="min-w-0">
            <p className="text-sm font-semibold" style={{ color: 'var(--text)' }}>Vibration</p>
            <p className="mt-0.5 text-sm leading-relaxed" style={{ color: 'var(--text-2)' }}>
              A light tick when you tap buttons, tabs and goal chips. Turn it off and nothing vibrates
              anywhere. (Only works on phones that support vibration — silent on desktop.)
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={vibration}
            aria-label="Vibration on taps"
            onClick={() => {
              const next = !vibration
              setVibration(next)
              setHapticsEnabled(next)
              if (next) haptics.tap()
            }}
            className="relative h-8 w-14 min-h-0 shrink-0 rounded-full transition-colors"
            style={{ background: vibration ? 'var(--gradient-brand)' : 'var(--border-strong)' }}
          >
            <span
              className="absolute top-1 h-6 w-6 rounded-full switch-knob shadow transition-all"
              style={{ left: vibration ? '28px' : '4px' }}
            />
          </button>
        </div>
      </div>

      {/* (3) Danger zone — visually separated, every action confirmed in-app. */}
      <div className="rounded-2xl border-2 p-5" style={{ borderColor: 'var(--rose)', background: 'var(--rose-soft)' }}>
        <h2 className="font-semibold" style={{ color: 'var(--rose)' }}>Danger zone</h2>
        <p className="mt-1 text-sm" style={{ color: 'var(--text-2)' }}>
          Delete only one part of your data (for example, Goals only or Saved CAS history only) without erasing
          everything else — or do a full reset below. Each action asks you to confirm first.
        </p>

        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          {onDeleteGoalsOnly && (
            <button
              type="button"
              onClick={() => setConfirm({ kind: 'goals' })}
              className="rounded-lg border bg-white px-3 py-2 text-left text-xs font-semibold hover:opacity-85"
              style={{ borderColor: 'var(--rose)', color: 'var(--rose)' }}
            >
              Delete Goals only ({state.goals.length})
            </button>
          )}
          {onDeleteHoldingsOnly && (
            <button
              type="button"
              onClick={() => setConfirm({ kind: 'holdings' })}
              className="rounded-lg border bg-white px-3 py-2 text-left text-xs font-semibold hover:opacity-85"
              style={{ borderColor: 'var(--rose)', color: 'var(--rose)' }}
            >
              Delete Holdings only ({state.holdings.length})
            </button>
          )}
          {user && onDeleteCasHistoryOnly && (
            <button
              type="button"
              disabled={busyCasDelete}
              onClick={() => setConfirm({ kind: 'cas' })}
              className="rounded-lg border bg-white px-3 py-2 text-left text-xs font-semibold hover:opacity-85 disabled:opacity-50"
              style={{ borderColor: 'var(--rose)', color: 'var(--rose)' }}
            >
              {busyCasDelete ? 'Deleting CAS history…' : 'Delete Saved CAS History only (MongoDB)'}
            </button>
          )}
          {onDeleteBucketsOnly && (
            <button
              type="button"
              onClick={() => setConfirm({ kind: 'buckets' })}
              className="rounded-lg border bg-white px-3 py-2 text-left text-xs font-semibold hover:opacity-85"
              style={{ borderColor: 'var(--rose)', color: 'var(--rose)' }}
            >
              Delete Buckets &amp; Activity only
            </button>
          )}
        </div>

        <div className="mt-4 border-t pt-4" style={{ borderColor: 'var(--rose)' }}>
          <button
            onClick={() => setConfirm({ kind: 'reset' })}
            className="rounded-full px-4 py-2 text-sm font-semibold text-white"
            style={{ background: 'var(--rose)' }}
          >
            Clear all data &amp; reset to empty
          </button>
        </div>
      </div>

      {confirm && (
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

      {/* Help — collapsed by default. */}
      <div className="card px-4 py-3 sm:px-5">
        <Collapsible
          open={helpOpen}
          onToggle={() => setHelpOpen((v) => !v)}
          ariaLabel="How this tracker works"
          summary={
            <span className="block text-base font-semibold" style={{ color: 'var(--text)' }}>
              How this tracker works
            </span>
          }
        >
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-relaxed" style={{ color: 'var(--text-2)' }}>
            <li>MF NAV is published once a day by ~11pm IST — values refresh overnight, not intraday.</li>
            <li>NAV comes from mfapi.in (AMFI data), free and public, no key.</li>
            <li>CAS PDFs are parsed in your browser only. Your CAS password is never stored.</li>
            <li>XIRR is live only when CAS transactions are present; until then it shows "—".</li>
            <li>SIP-needed figures assume 10% p.a. — illustrative only, not a promise of returns.</li>
          </ul>
        </Collapsible>
      </div>
    </div>
  )
}
