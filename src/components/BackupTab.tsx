import { useRef, useState } from 'react'
import type { User } from 'firebase/auth'
import type { AppState } from '../lib/types'
import { exportJson, importJson } from '../lib/store'
import { localDateString } from '../lib/format'
import { haptics, isHapticsEnabled, setHapticsEnabled } from '../lib/haptics'
import ConfirmSheet from './ConfirmSheet'

export default function BackupTab({
  state,
  user,
  onImport,
  onReset,
  onLoadDemo,
  onDeleteGoalsOnly,
  onDeleteHoldingsOnly,
  onDeleteBucketsOnly,
  onDeleteCasHistoryOnly,
}: {
  state: AppState
  user?: User | null
  onImport: (s: AppState) => void
  onReset: () => void
  onLoadDemo: () => void
  onDeleteGoalsOnly?: () => void
  onDeleteHoldingsOnly?: () => void
  onDeleteBucketsOnly?: () => void
  onDeleteCasHistoryOnly?: () => Promise<void> | void
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [message, setMessage] = useState('')
  const [vibration, setVibration] = useState(isHapticsEnabled())
  const [busyCasDelete, setBusyCasDelete] = useState(false)
  // In-app confirm (no window.confirm — native dialogs are auto-dismissed by
  // automated browsers and suppressed by some webviews, so the button looked dead).
  const [confirm, setConfirm] = useState<
    | { kind: 'demo' }
    | { kind: 'goals' }
    | { kind: 'holdings' }
    | { kind: 'cas' }
    | { kind: 'buckets' }
    | { kind: 'reset' }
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
    }
    setConfirm(null)
  }

  const confirmCopy: Record<NonNullable<typeof confirm>['kind'], { title: string; body: string; confirmLabel: string }> = {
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
      onImport(parsed)
      setMessage('Backup imported. Your goals, holdings and allocations were replaced with the file.')
    } catch (e) {
      setMessage(e instanceof Error ? `Import failed: ${e.message}` : 'Import failed.')
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-base font-semibold text-slate-900">Backup &amp; data</h2>
        <p className="mt-1 text-sm leading-relaxed text-slate-600">
          Everything lives in this browser's localStorage — no account, no server, nothing uploaded. That
          also means clearing browser data erases it. Export a backup regularly, especially before a CAS
          replace or a browser clean-up.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <button onClick={doExport} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white">
            Export backup (JSON)
          </button>
          <button
            onClick={() => fileRef.current?.click()}
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700"
          >
            Import backup
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void doImportFile(f)
              e.target.value = ''
            }}
          />
        </div>
        {message && <p className="mt-3 text-sm text-slate-700">{message}</p>}
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h3 className="font-semibold text-slate-900">Demo data (optional)</h3>
        <p className="mt-1 text-sm leading-relaxed text-slate-600">
          The app ships empty. To explore with sample numbers, load the 29 Nov 2026 demo snapshot
          (7 holdings, 7 goals — sample data, not your data). It replaces what is here now, so export
          a backup first if you have added anything you want to keep.
        </p>
        <button
          onClick={() => setConfirm({ kind: 'demo' })}
          className="mt-3 w-full rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 sm:w-auto"
        >
          Load demo data (29 Nov 2026 snapshot)
        </button>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h3 className="font-semibold text-slate-900">Settings</h3>
        <div className="mt-3 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-slate-900">Vibration</p>
            <p className="mt-0.5 text-sm leading-relaxed text-slate-600">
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
            className="relative h-8 w-14 shrink-0 rounded-full transition-colors"
            style={{ background: vibration ? 'var(--gradient-brand)' : '#cbd5e1' }}
          >
            <span
              className="absolute top-1 h-6 w-6 rounded-full bg-white shadow transition-all"
              style={{ left: vibration ? '28px' : '4px' }}
            />
          </button>
        </div>
      </div>

      <div className="rounded-2xl border border-rose-200 bg-rose-50 p-5">
        <h3 className="font-semibold text-rose-800">Delete data selectively or reset</h3>
        <p className="mt-1 text-sm text-rose-700">
          Delete only one part of your data (for example, Goals only or Saved CAS history only) without erasing
          everything else — or do a full reset below.
        </p>

        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          {onDeleteGoalsOnly && (
            <button
              type="button"
              onClick={() => setConfirm({ kind: 'goals' })}
              className="rounded-lg border border-rose-300 bg-white px-3 py-2 text-left text-xs font-semibold text-rose-700 hover:bg-rose-100"
            >
              Delete Goals only ({state.goals.length})
            </button>
          )}
          {onDeleteHoldingsOnly && (
            <button
              type="button"
              onClick={() => setConfirm({ kind: 'holdings' })}
              className="rounded-lg border border-rose-300 bg-white px-3 py-2 text-left text-xs font-semibold text-rose-700 hover:bg-rose-100"
            >
              Delete Holdings only ({state.holdings.length})
            </button>
          )}
          {user && onDeleteCasHistoryOnly && (
            <button
              type="button"
              disabled={busyCasDelete}
              onClick={() => setConfirm({ kind: 'cas' })}
              className="rounded-lg border border-rose-300 bg-white px-3 py-2 text-left text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
            >
              {busyCasDelete ? 'Deleting CAS history…' : 'Delete Saved CAS History only (MongoDB)'}
            </button>
          )}
          {onDeleteBucketsOnly && (
            <button
              type="button"
              onClick={() => setConfirm({ kind: 'buckets' })}
              className="rounded-lg border border-rose-300 bg-white px-3 py-2 text-left text-xs font-semibold text-rose-700 hover:bg-rose-100"
            >
              Delete Buckets &amp; Activity only
            </button>
          )}
        </div>

        <div className="mt-4 border-t border-rose-200 pt-3">
          <button
            onClick={() => setConfirm({ kind: 'reset' })}
            className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white"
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

      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h3 className="font-semibold text-slate-900">How this tracker works</h3>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-relaxed text-slate-600">
          <li>MF NAV is published once a day by ~11pm IST — values refresh overnight, not intraday.</li>
          <li>NAV comes from mfapi.in (AMFI data), free and public, no key.</li>
          <li>CAS PDFs are parsed in your browser only. Your CAS password is never stored.</li>
          <li>XIRR is live only when CAS transactions are present; until then it shows "—".</li>
          <li>SIP-needed figures assume 10% p.a. — illustrative only, not a promise of returns.</li>
        </ul>
      </div>
    </div>
  )
}
