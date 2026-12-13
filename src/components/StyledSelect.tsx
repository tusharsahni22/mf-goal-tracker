import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

export interface SelectOption {
  value: string
  label: string
}

function pillStyle(active: boolean): React.CSSProperties {
  return active
    ? { background: 'var(--gradient-brand)', color: 'var(--on-primary)', boxShadow: 'var(--shadow-glow)' }
    : { color: 'var(--text-2)', background: 'var(--input-bg)' }
}

/**
 * Segmented pill control — for SHORT option lists (sort / filter, 3–6
 * options). Replaces a native <select> with tappable pills; same values,
 * same onChange contract.
 */
export function SegmentedSelect({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: string
  options: SelectOption[]
  onChange: (value: string) => void
  ariaLabel?: string
}) {
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={ariaLabel}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          aria-pressed={value === o.value}
          className="rounded-full px-3 py-1.5 text-xs font-semibold"
          style={pillStyle(value === o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/**
 * Button + option sheet — for LONG option lists (goal pickers, bucket goal
 * picker). The button shows the current choice; tapping opens a bottom
 * sheet (mobile) / centred panel (desktop) with the full option list.
 * Same value/onChange contract as a native <select>.
 */
export function SheetSelect({
  value,
  options,
  onChange,
  label,
  ariaLabel,
  placeholder = 'Choose…',
}: {
  value: string
  options: SelectOption[]
  onChange: (value: string) => void
  label?: string
  ariaLabel?: string
  placeholder?: string
}) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; width: number }>({ top: 0, left: 0, width: 240 })
  const current = options.find((o) => o.value === value)

  useEffect(() => {
    if (!open) return
    const updatePos = () => {
      const rect = triggerRef.current?.getBoundingClientRect()
      if (rect) {
        setMenuPos({ top: rect.bottom + 6, left: rect.left, width: rect.width })
      }
    }
    updatePos()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('resize', updatePos)
    window.addEventListener('scroll', updatePos, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('resize', updatePos)
      window.removeEventListener('scroll', updatePos, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div className="relative min-w-0">
      {label && (
        <span className="mb-1 block text-xs font-semibold" style={{ color: 'var(--text-2)' }}>
          {label}
        </span>
      )}
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel ?? label}
        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left text-sm font-medium"
        style={{ borderColor: 'var(--border-strong)', background: 'var(--input-bg)', color: 'var(--text)' }}
      >
        <span className="min-w-0 truncate">{current ? current.label : placeholder}</span>
        <span aria-hidden style={{ color: 'var(--text-muted)' }}>▾</span>
      </button>
      {open && (
        <>
          {/* Desktop: portaled dropdown directly below trigger so sibling cards/stacking contexts never overlap it */}
          {typeof document !== 'undefined' &&
            createPortal(
              <div className="hidden md:block">
                <button
                  type="button"
                  className="fixed inset-0 z-[998] cursor-default"
                  aria-label="Close options"
                  onClick={() => setOpen(false)}
                />
                <div
                  role="listbox"
                  aria-label={ariaLabel ?? label}
                  className="fixed z-[999] max-h-64 overflow-y-auto rounded-2xl border p-1.5 shadow-xl"
                  style={{
                    top: menuPos.top,
                    left: menuPos.left,
                    width: menuPos.width,
                    background: 'var(--bg-surface)',
                    borderColor: 'var(--border-strong)',
                  }}
                >
                  {options.map((o) => (
                    <button
                      key={o.value}
                      type="button"
                      role="option"
                      aria-selected={o.value === value}
                      onClick={() => {
                        onChange(o.value)
                        setOpen(false)
                      }}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-sm font-medium hover:bg-black/[0.04] dark:hover:bg-white/[0.04]"
                      style={
                        o.value === value
                          ? { background: 'var(--accent-soft)', color: 'var(--primary)' }
                          : { color: 'var(--text)' }
                      }
                    >
                      <span className="min-w-0 truncate">{o.label}</span>
                      {o.value === value && <span aria-hidden>✓</span>}
                    </button>
                  ))}
                </div>
              </div>,
              document.body,
            )}

          {/* Mobile: bottom sheet */}
          <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-label={ariaLabel ?? label}>
            <button
              className="sheet-backdrop absolute inset-0 h-full w-full bg-black/60"
              aria-label="Close options"
              onClick={() => setOpen(false)}
            />
            <div className="sheet-panel">
              <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-4">
                <p className="text-sm font-bold" style={{ color: 'var(--text)' }}>{label ?? 'Choose'}</p>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label="Close options"
                  className="rounded-full px-2 py-1 text-sm font-bold"
                  style={{ color: 'var(--text-muted)' }}
                >
                  ✕
                </button>
              </div>
              <div className="sheet-body px-2 pb-4" role="listbox" aria-label={ariaLabel ?? label}>
                {options.map((o) => (
                  <button
                    key={o.value}
                    type="button"
                    role="option"
                    aria-selected={o.value === value}
                    onClick={() => {
                      onChange(o.value)
                      setOpen(false)
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-left text-sm font-medium"
                    style={
                      o.value === value
                        ? { background: 'var(--accent-soft)', color: 'var(--primary)' }
                        : { color: 'var(--text)' }
                    }
                  >
                    <span className="min-w-0 truncate">{o.label}</span>
                    {o.value === value && <span aria-hidden>✓</span>}
                  </button>
                ))}
              </div>
              <div className="gt-sheet-picker-actions">
                <button type="button" className="gt-btn ghost" onClick={() => setOpen(false)}>
                  Close
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
