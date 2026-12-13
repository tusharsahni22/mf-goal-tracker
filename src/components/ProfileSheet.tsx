import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import type { User } from 'firebase/auth'
import { inr } from '../lib/format'
import { haptics } from '../lib/haptics'

export default function ProfileSheet({
  open,
  onClose,
  user,
  goalsCount,
  holdingsCount,
  folioCount,
  totalValue,
  monthlyCommitment,
  onOpenBackup,
  onOpenAuth,
  onSignOut,
}: {
  open: boolean
  onClose: () => void
  user: User | null
  goalsCount: number
  holdingsCount: number
  folioCount: number
  totalValue: number
  monthlyCommitment: number
  onOpenBackup: () => void
  onOpenAuth: () => void
  onSignOut: () => void
}) {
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

  const displayName = user?.displayName?.trim() || user?.email?.split('@')[0] || 'Local Tracker'

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-end justify-center sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-label="Profile"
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
          {displayName}
        </h3>
        <p className="gt-sub mt-1">
          Tracking {goalsCount} goal{goalsCount === 1 ? '' : 's'} across {holdingsCount} holding
          {holdingsCount === 1 ? '' : 's'} and {folioCount} folio{folioCount === 1 ? '' : 's'}.
        </p>

        <div className="gt-rows" style={{ marginTop: 10 }}>
          <div className="gt-row">
            <span className="main"><b>Portfolio</b></span>
            <span className="amt"><b>{inr(totalValue)}</b></span>
          </div>
          <div className="gt-row">
            <span className="main"><b>Monthly commitment</b></span>
            <span className="amt"><b>{inr(monthlyCommitment)}</b></span>
          </div>
          <div className="gt-row">
            <span className="main">
              <b>Cloud sync</b>
              <span>{user ? user.email ?? 'Signed in' : 'Local browser only'}</span>
            </span>
            <span className="amt">
              <span className={`gt-pill ${user ? 'green' : 'grey'}`}>
                {user ? 'Synced' : 'Off'}
              </span>
            </span>
          </div>
        </div>

        <div className="gt-sheet-actions">
        <button
          type="button"
          className="gt-btn"
          onClick={() => {
            haptics.tap()
            onClose()
            onOpenBackup()
          }}
        >
          Backup &amp; Settings
        </button>

        {user ? (
          <button
            type="button"
            className="gt-btn ghost"
            style={{ color: 'var(--red)' }}
            onClick={() => {
              haptics.tap()
              onClose()
              onSignOut()
            }}
          >
            Sign out
          </button>
        ) : (
          <button
            type="button"
            className="gt-btn ghost"
            onClick={() => {
              haptics.tap()
              onClose()
              onOpenAuth()
            }}
          >
            Sign in
          </button>
        )}

        <button
          type="button"
          className="gt-btn ghost"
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
