import { useEffect } from 'react'

/**
 * Gmail auto-import honesty (fault 63): there is no Gmail connection —
 * no OAuth, no watching of statement emails. This card says so plainly
 * and points at the manual upload that does work. The old
 * connect button only saved a preference flag; it is gone, and
 * the legacy flag is cleared so nothing pretends to be connected.
 */
export default function CasAutoImportCard() {
  useEffect(() => {
    try {
      localStorage.removeItem('mf-goal-tracker-cas-auto-import')
    } catch {
      // ignore
    }
  }, [])

  return (
    <div>
      <div className="gt-banner gold" style={{ marginTop: 0 }}>
        <div className="flex items-center justify-between gap-2">
          <b>Auto-import from Gmail</b>
          <span className="gt-pill gt-pill-grey">Not available yet</span>
        </div>
        <p>
          Gmail auto-import is not built yet — nothing is connected and no emails are read.
          For now, download your CAMS / KFintech CAS PDF and upload it manually below; that
          path works today and keeps your goal links.
        </p>
      </div>
    </div>
  )
}
