import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

export interface FundPickerOption {
  value: string
  label: string
  /** Small second line, e.g. "5.928 units · ₹33,501". */
  sub?: string
}

/**
 * Fund picker for the redeem preview — replaces SheetSelect here only.
 *
 * Why not SheetSelect: it renders the desktop menu via createPortal to
 * document.body with position:fixed + getBoundingClientRect() coordinates.
 * If any ancestor of the tab creates a containing block (transform/filter),
 * `fixed` anchors to that ancestor instead of the viewport and the menu
 * lands mid-page, detached from its field (the live bug). This picker
 * never measures the viewport:
 * - Desktop (md+): the menu is `position: absolute` inside the field's own
 *   `relative` wrapper — it opens directly under the field and physically
 *   cannot detach. Outside taps are caught by a document mousedown
 *   listener, not a fixed veil.
 * - Mobile: the sheet IS portaled to document.body, so no ancestor
 *   transform can offset it; it slides up from the bottom of the screen
 *   with a grab handle, search, and a ✓ on the current fund.
 */
export default function FundPicker({
  value,
  options,
  onChange,
  label,
  ariaLabel,
  placeholder = 'Choose…',
}: {
  value: string
  options: FundPickerOption[]
  onChange: (value: string) => void
  label?: string
  ariaLabel?: string
  placeholder?: string
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const wrapRef = useRef<HTMLDivElement>(null)
  const sheetRef = useRef<HTMLDivElement>(null)
  const current = options.find((o) => o.value === value)
  const q = query.trim().toLowerCase()
  const filtered = q ? options.filter((o) => `${o.label} ${o.sub ?? ''}`.toLowerCase().includes(q)) : options

  // Desktop: close on outside tap / Escape. (The mobile sheet is portaled to
  // document.body and has its own veil button + ✕, so ignore taps inside it.)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (wrapRef.current?.contains(target) || sheetRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open ])

  useEffect(() => {
    if (!open) setQuery('')
  }, [open])

  const pick = (v: string) => {
    onChange(v)
    setOpen(false)
  }

  const optionButton = (o: FundPickerOption) => (
    <button
      key={o.value}
      type="button"
      role="option"
      aria-selected={o.value === value}
      onClick={() => pick(o.value)}
      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-sm font-medium"
      style={
        o.value === value
          ? { background: 'var(--bg-base)', color: 'var(--primary)' }
          : { color: 'var(--text)' }
      }
    >
      <span className="min-w-0">
        <span className="block truncate">{o.label}</span>
        {o.sub && (
          <span className="block text-xs font-normal" style={{ color: 'var(--text-muted)' }}>
            {o.sub}
          </span>
        )}
      </span>
      {o.value === value && (
        <span aria-hidden className="shrink-0 font-bold">
          ✓
        </span>
      )}
    </button>
  )

  return (
    <div ref={wrapRef} className="fund-picker relative min-w-0">
      {label && (
        <span className="mb-1 block text-xs font-semibold" style={{ color: 'var(--text-2)' }}>
          {label}
        </span>
      )}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel ?? label}
        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left text-sm font-medium"
        style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-surface)', color: 'var(--text)' }}
      >
        <span className="min-w-0 truncate">{current ? current.label : placeholder}</span>
        <span
          aria-hidden
          className="shrink-0 transition-transform duration-200"
          style={{ color: 'var(--text-muted)', transform: open ? 'rotate(180deg)' : 'rotate(0deg)' }}
        >
          ▾
        </span>
      </button>

      {open && (
        <>
          {/* Desktop: anchored menu — absolute inside the field wrapper. */}
          <div className="fund-picker-menu hidden md:block">
            <div className="p-1.5">
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search funds…"
                aria-label="Search funds"
                className="w-full rounded-lg border px-3 py-2 text-sm"
                style={{ borderColor: 'var(--card-border)', background: 'var(--bg-surface)', color: 'var(--text-primary)' }}
              />
            </div>
            <div role="listbox" aria-label={ariaLabel ?? label} className="max-h-64 overflow-y-auto p-1.5 pt-0">
              {filtered.length === 0 ? (
                <p className="px-3 py-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
                  No funds match “{query}”.
                </p>
              ) : (
                filtered.map(optionButton)
              )}
            </div>
          </div>

          {/* Mobile: bottom sheet portaled to document.body — no ancestor
              transform can offset it. */}
          {typeof document !== 'undefined' &&
            createPortal(
              <div className="fixed inset-0 z-[100] md:hidden" role="dialog" aria-label={ariaLabel ?? label}>
                <button
                  type="button"
                  className="absolute inset-0 h-full w-full bg-black/60"
                  aria-label="Close fund picker"
                  onClick={() => setOpen(false)}
                />
                <div ref={sheetRef} className="fund-sheet sheet-panel">
                  <div className="fund-sheet-grab" aria-hidden />
                  <div className="flex items-center justify-between gap-2 px-4 pb-1 pt-2">
                    <p className="text-sm font-bold" style={{ color: 'var(--text)' }}>
                      {label ?? 'Choose a fund'}
                    </p>
                    <button
                      type="button"
                      onClick={() => setOpen(false)}
                      aria-label="Close fund picker"
                      className="rounded-full px-2 py-1 text-sm font-bold"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      ✕
                    </button>
                  </div>
                  <div className="px-4 pt-1">
                    <input
                      type="search"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Search funds…"
                      aria-label="Search funds"
                      className="w-full rounded-lg border px-3 py-2 text-sm"
                      style={{ borderColor: 'var(--card-border)', background: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                    />
                  </div>
                  <div className="fund-sheet-body px-2 pb-4 pt-1" role="listbox" aria-label={ariaLabel ?? label}>
                    {filtered.length === 0 ? (
                      <p className="px-3 py-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
                        No funds match “{query}”.
                      </p>
                    ) : (
                      filtered.map(optionButton)
                    )}
                  </div>
                </div>
              </div>,
              document.body,
            )}
        </>
      )}
    </div>
  )
}
