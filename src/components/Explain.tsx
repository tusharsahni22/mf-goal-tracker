import { useState } from 'react'

/**
 * Click-to-explain: a "?" button with plain words, for jargon (XIRR, NAV,
 * LTCG, FIFO, glide path, drawdown…). The button is a full 44px-tall row so
 * it stays tappable on mobile; the explanation is one plain sentence.
 */
export default function Explain({ label, children }: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex min-h-[44px] items-center gap-1.5 rounded-lg px-1 py-1 text-left text-sm font-medium"
        style={{ color: 'var(--primary)' }}
      >
        <span
          aria-hidden
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-xs font-bold"
          style={{ borderColor: 'var(--primary)' }}
        >
          ?
        </span>
        {label}
        <span aria-hidden>{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <p
          className="rounded-xl px-3 py-2 text-sm leading-relaxed"
          style={{ background: 'var(--accent-soft)', color: 'var(--text-secondary)' }}
        >
          {children}
        </p>
      )}
    </div>
  )
}
