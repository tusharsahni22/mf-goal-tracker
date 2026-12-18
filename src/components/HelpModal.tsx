import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { haptics } from '../lib/haptics'

const HELP_SECTIONS = [
  {
    title: 'Goals',
    tone: 'gold',
    path: 'M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18Zm0-4.5a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9Zm0-3a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Z',
    body: 'On the Goals tab, click + Add goal to create one with a target, date and monthly SIP. Edit and Delete sit on every goal row. Click a goal for its projection, Monte Carlo odds and the Extra SIP slider.',
  },
  {
    title: 'Buckets',
    tone: 'blue',
    path: 'm12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5',
    body: 'A bucket is a named group of holdings linked to one goal. Create one in Analysis → Buckets → + New bucket, add holdings and set each holding’s percentage allocation.',
  },
  {
    title: 'CAS import',
    tone: 'green',
    path: 'M12 16V4m0 0 4 4m-4-4L8 8M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3',
    body: 'On the Upload tab, drop a CAMS or KFintech CAS PDF (password is usually your PAN). Imports merge transactions and keep goal links. Gmail auto-import is not available yet, so upload the PDF manually each time; past imports stay viewable as snapshots.',
  },
  {
    title: 'SIPs',
    tone: 'amber',
    path: 'M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Zm-1 5h16M8 3v4m8-4v4',
    body: 'Home lists SIPs due in the next 30 days. A missed SIP can be caught up with a lump sum or by raising the next few SIPs.',
  },
  {
    title: 'Redeem preview',
    tone: 'gold',
    path: 'M19 5 5 19M7.5 9a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5Zm9 11a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5Z',
    body: 'In Analysis, the redeem preview calculator shows FIFO gains and estimated tax before you redeem. Expand Tax-saver split to compare redeeming this financial year vs next. It is a preview only — you redeem at your broker.',
  },
] as const

export default function HelpModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        haptics.tap()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-end justify-center sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-label="Help"
    >
      <div
        className="fixed inset-0"
        style={{ background: 'rgba(4, 8, 18, 0.55)' }}
        onClick={() => {
          haptics.tap()
          onClose()
        }}
        aria-hidden
      />
      <div
        className="gt-sheet-panel relative z-10 w-full max-w-md rounded-t-[32px] border-t px-5 pb-6 pt-3 sm:rounded-[32px] sm:border"
        style={{
          background: 'var(--surface)',
          borderColor: 'var(--border)',
          maxHeight: '88dvh',
          overflowY: 'auto',
        }}
      >
        <div
          className="mx-auto mb-4 h-[5px] w-11 rounded-full sm:hidden"
          style={{ background: 'var(--border)' }}
          aria-hidden
        />
        <h3 className="text-[19px] font-bold tracking-tight" style={{ color: 'var(--text)' }}>
          Help
        </h3>
        <p className="gt-sub mt-1">How the main parts of Goal Tracker work.</p>

        <div className="gt-rows" style={{ marginTop: 10 }}>
          {HELP_SECTIONS.map((s) => (
            <div key={s.title} className="gt-row">
              <span className={`ic ${s.tone}`} aria-hidden>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d={s.path} />
                </svg>
              </span>
              <span className="main">
                <b>{s.title}</b>
                <span>{s.body}</span>
              </span>
            </div>
          ))}
        </div>

        <div className="gt-sheet-actions">
        <button
          type="button"
          className="gt-btn"
          onClick={() => {
            haptics.tap()
            onClose()
          }}
        >
          Close
        </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
