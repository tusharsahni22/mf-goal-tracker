import { useRef, useState } from 'react'
import type { AppState } from '../lib/types'
import { exportJson, importJson } from '../lib/store'

export default function BackupTab({
  state,
  onImport,
  onReset,
}: {
  state: AppState
  onImport: (s: AppState) => void
  onReset: () => void
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [message, setMessage] = useState('')

  const doExport = () => {
    const blob = new Blob([exportJson(state)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `mf-goal-tracker-backup-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
    setMessage('Backup downloaded. Keep it somewhere safe — it is the only copy outside this browser.')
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

      <div className="rounded-2xl border border-rose-200 bg-rose-50 p-5">
        <h3 className="font-semibold text-rose-800">Danger zone</h3>
        <p className="mt-1 text-sm text-rose-700">
          Clear all data resets the tracker to the 29 Nov 2026 seed snapshot. Export a backup first if you
          have added anything you want to keep.
        </p>
        <button
          onClick={() => {
            if (window.confirm('Clear ALL data and reset to the 29 Nov 2026 seed?')) onReset()
          }}
          className="mt-3 rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white"
        >
          Clear all data &amp; reset
        </button>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h3 className="font-semibold text-slate-900">How this tracker works</h3>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-relaxed text-slate-600">
          <li>MF NAV is published once a day by ~11pm IST — values refresh overnight, not intraday.</li>
          <li>NAV comes from mfapi.in (AMFI data), free and public, no key.</li>
          <li>CAS PDFs are parsed in your browser only. Your CAS password is never stored.</li>
          <li>XIRR is live only when CAS transactions are present; until then the 29 Nov 2026 statement XIRR (8.43%) is shown.</li>
          <li>SIP-needed figures assume 10% p.a. — illustrative only, not a promise of returns.</li>
        </ul>
      </div>
    </div>
  )
}
