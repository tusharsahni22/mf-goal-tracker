import { useEffect, useRef, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'

/**
 * In-app confirm sheet — replaces native window.confirm() everywhere.
 * Native confirms are auto-dismissed by automated/headless browsers (so the
 * "Load demo data" button looked dead) and suppressed by some webviews, so
 * destructive actions must ask in-app. Backdrop click or Escape cancels.
 */
export default function ConfirmSheet({
  open,
  title,
  body,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  onConfirm,
  onCancel,
}: {
  open: boolean
  title: string
  body: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  const cancelRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    cancelRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, onCancel])

  if (!open) return null
  return createPortal(
    <div className="gt-confirm-overlay fixed inset-0 z-50" role="alertdialog" aria-modal="true" aria-label={title}>
      <button
        className="sheet-backdrop absolute inset-0 h-full w-full bg-black/60"
        aria-label="Cancel"
        onClick={onCancel}
      />
      <div
        className="gt-sheet-panel gt-confirm absolute inset-x-4 bottom-24 mx-auto max-w-md overflow-y-auto rounded-3xl border p-5 shadow-xl"
        style={{
          background: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
          color: 'var(--text)',
          // p-5 panel: footer spans 20px sides and the 20px bottom pad.
          ['--sheet-px' as string]: '20px',
          ['--sheet-pb' as string]: '20px',
          paddingBottom: 20,
        } as CSSProperties}
      >
        <h3 className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>{title}</h3>
        <p className="mt-1.5 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>{body}</p>
        <div className="gt-sheet-actions">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            className="rounded-lg border px-4 py-2 text-sm font-semibold"
            style={{ borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' }}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="rounded-lg px-4 py-2 text-sm font-semibold text-white"
            style={{ background: danger ? 'var(--gradient-brand)' : 'var(--primary)' }}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
