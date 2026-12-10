import type { ReactNode } from 'react'

/**
 * Hide-and-see building block: a summary row (title + the one number that
 * matters + a status word + chevron) that expands its detail. One open at a
 * time is the parent's job — pass `open` + `onToggle` from a single
 * `openId` state. Default-open choice (first on desktop / none on mobile)
 * is also the parent's job.
 */
export function Collapsible({
  open,
  onToggle,
  summary,
  children,
  ariaLabel,
  className = '',
  headerClassName = 'px-1 py-2',
  bodyClassName = 'pb-2',
  hideChevron = false,
}: {
  open: boolean
  onToggle: () => void
  summary: ReactNode
  children: ReactNode
  ariaLabel?: string
  className?: string
  headerClassName?: string
  bodyClassName?: string
  hideChevron?: boolean
}) {
  return (
    <div className={className}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-label={ariaLabel}
        className={`flex w-full cursor-pointer select-none items-center justify-between gap-3 rounded-2xl text-left active:transform-none ${headerClassName}`}
      >
        <span className="min-w-0 flex-1">{summary}</span>
        {!hideChevron && (
          <span
            aria-hidden
            className="shrink-0 text-lg transition-transform duration-200"
            style={{ color: 'var(--text-muted)', transform: open ? 'rotate(180deg)' : 'rotate(0deg)' }}
          >
            ▾
          </span>
        )}
      </button>
      {open && <div className={bodyClassName}>{children}</div>}
    </div>
  )
}
