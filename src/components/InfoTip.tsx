import { useState } from 'react'

/**
 * Compact ⓘ — the one pattern for every explanation on the Analysis tab.
 * A small gold circle with an italic "i"; tapping toggles an inline muted
 * detail block right under the heading/row it belongs to. Numbers and
 * actions stay visible; the "why" is one tap away.
 *
 * Layout: the wrapper uses `display: contents`, so the circle and the
 * detail join the PARENT's flow directly — the circle sits inline next to
 * the heading, and the detail (flex-basis 100% / display block) takes its
 * own line spanning the parent's width. So: place <InfoTip> as a direct
 * child of a `flex flex-wrap` container (or a block container) that is
 * wide — e.g. inside the label span of a rowline, or in the header row.
 *
 * Renders a <button> normally. Pass `asSpan` when the tip sits inside
 * another <button> (e.g. a Collapsible header) — a <button> inside a
 * <button> is invalid HTML and the parser silently breaks it, so the span
 * variant carries role="button" + Enter/Space handling instead.
 */
export default function InfoTip({
  label,
  children,
  asSpan = false,
}: {
  /** Accessible name, e.g. "Why NAV is not live". */
  label: string
  /** The detail text shown when the tip is open. */
  children: React.ReactNode
  asSpan?: boolean
}) {
  const [open, setOpen] = useState(false)
  const toggle = (e: React.SyntheticEvent) => {
    e.stopPropagation()
    setOpen((v) => !v)
  }
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      e.stopPropagation()
      setOpen((v) => !v)
    }
  }

  const circle = asSpan ? (
    <span
      role="button"
      tabIndex={0}
      aria-label={label}
      aria-expanded={open}
      onClick={toggle}
      onKeyDown={onKeyDown}
      className="info-tip"
      data-open={open || undefined}
    >
      i
    </span>
  ) : (
    <button
      type="button"
      aria-label={label}
      aria-expanded={open}
      onClick={toggle}
      className="info-tip"
      data-open={open || undefined}
    >
      i
    </button>
  )

  return (
    <span className="info-tip-wrap">
      {circle}
      {open && <span className="info-text">{children}</span>}
    </span>
  )
}
