import { useState } from 'react'

export default function CasAutoImportCard() {
  const [enabled, setEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem('mf-goal-tracker-cas-auto-import') === 'true'
    } catch {
      return false
    }
  })

  const toggle = () => {
    const next = !enabled
    setEnabled(next)
    try {
      localStorage.setItem('mf-goal-tracker-cas-auto-import', String(next))
    } catch {
      // ignore
    }
  }

  return (
    <div>
      <div className="gt-banner gold" style={{ marginTop: 0 }}>
        <div className="flex items-center justify-between gap-2">
          <b>Auto-import from Gmail</b>
          <span className={`gt-pill ${enabled ? 'gt-pill-gold' : 'gt-pill-grey'}`}>
            {enabled ? 'Pending OAuth setup' : 'Not connected'}
          </span>
        </div>
        <p>
          We watch for CAMS / KFintech statement emails and merge them automatically. Read-only (gmail.readonly), filtered to CAS sender addresses only.
        </p>
      </div>

      <div className="gt-rows">
        <div className="gt-row">
          <span className={`gt-ic ${enabled ? 'gold' : 'grey'}`}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <rect x="3" y="5" width="18" height="14" rx="2" />
              <path d="M3 7l9 6 9-6" />
            </svg>
          </span>
          <span className="main">
            <b>{enabled ? 'Pending OAuth setup' : 'Not connected'}</b>
            <span>Manual upload below still works</span>
          </span>
          <span className={`gt-pill ${enabled ? 'gt-pill-gold' : 'gt-pill-grey'}`}>
            {enabled ? 'On' : 'Off'}
          </span>
        </div>
      </div>

      <button type="button" className={enabled ? 'gt-btn ghost' : 'gt-btn'} onClick={toggle}>
        {enabled ? 'Disable auto-import preference' : 'Connect Gmail'}
      </button>

      {enabled && (
        <p className="gt-sub mt-2">
          Preference saved. Live Gmail OAuth will activate once token storage (MongoDB vs browser) is finalized.
        </p>
      )}
    </div>
  )
}
