import { useEffect, useRef } from 'react'
import type { Goal } from '../lib/types'
import { inrShort, pct } from '../lib/format'
import { haptics } from '../lib/haptics'
import { goalEmoji } from '../lib/goalIcons'
import { toggleHomeFilter } from '../lib/homeFilter'

/**
 * Goal selector chips — the header pill follows this selection.
 * Horizontal scroll on mobile, wraps on desktop. Each chip shows the goal
 * name and its progress %; the selected chip uses the theme primary (gold in
 * dark, red in light). With showAll, an "All goals" chip leads the row and
 * selects the aggregate view (id null).
 */
export default function GoalSelector({
  goals,
  selectedId,
  progressById,
  onSelect,
  showAll = false,
  allProgress = 0,
  allTarget = 0,
  hideAmounts = false,
}: {
  goals: Goal[]
  selectedId: string | null
  progressById: Record<string, number>
  onSelect: (id: string | null) => void
  showAll?: boolean
  allProgress?: number
  allTarget?: number
  /** Hide-amounts mode: mask progress % and target (fault 51). */
  hideAmounts?: boolean
}) {
  const listRef = useRef<HTMLDivElement>(null)
  // Smooth-slide the selected chip into view when the selection changes.
  // Not on Home (showAll): "All goals" must stay visible so the filter
  // can always be cleared (fault 62).
  useEffect(() => {
    if (!selectedId || showAll) return
    const el = listRef.current?.querySelector(`[data-goal-id="${selectedId}"]`)
    el?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' })
  }, [selectedId, showAll])

  if (goals.length === 0) return null
  return (
    <div
      ref={listRef}
      className="gt-chip-scroll mb-5 flex flex-nowrap items-center gap-2 overflow-x-auto pb-1"
      role="tablist"
      aria-label="Select a goal"
      style={{ scrollbarWidth: 'none' }}
    >
      {showAll && (
        <button
          type="button"
          data-goal-id="all"
          role="tab"
          aria-selected={selectedId === null}
          onClick={() => {
            haptics.selection()
            onSelect(null)
          }}
          className="flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full border px-3.5 py-2 text-xs font-semibold"
          style={{
            minHeight: 44,
            ...(selectedId === null
              ? {
                  background: 'var(--gradient-brand)',
                  borderColor: 'transparent',
                  color: 'var(--on-primary)',
                  boxShadow: '0 6px 18px var(--primary-glow)',
                }
              : { borderColor: 'var(--border-strong)', background: 'var(--card)', color: 'var(--text-2)' }),
          }}
        >
          <span>All goals</span>
          <span
            className="rounded-full px-1.5 py-0.5 text-[10px] font-bold"
            style={selectedId === null ? { background: 'var(--on-primary-soft)', color: 'var(--on-primary)' } : { background: 'var(--accent-soft)', color: 'var(--primary)' }}
          >
            {hideAmounts ? '••%' : pct(allProgress)}
          </span>
          <span style={{ opacity: 0.75 }}>{hideAmounts ? '₹••' : inrShort(allTarget)}</span>
        </button>
      )}
      {goals.map((g) => {
        const active = g.id === selectedId
        return (
          <button
            key={g.id}
            data-goal-id={g.id}
            role="tab"
            aria-selected={active}
            onClick={() => {
              haptics.selection()
              onSelect(showAll ? toggleHomeFilter(selectedId, g.id) : g.id)
            }}
            className="flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full border px-3.5 py-2 text-xs font-semibold"
            style={{
              minHeight: 44,
              ...(active
                ? {
                    background: 'var(--gradient-brand)',
                    borderColor: 'transparent',
                    color: 'var(--on-primary)',
                    boxShadow: '0 6px 18px var(--primary-glow)',
                  }
                : { borderColor: 'var(--border-strong)', background: 'var(--card)', color: 'var(--text-2)' }),
            }}
          >
            <span aria-hidden="true">{goalEmoji(g)}</span>
            <span>{g.name}</span>
            <span
              className="rounded-full px-1.5 py-0.5 text-[10px] font-bold"
              style={active ? { background: 'var(--on-primary-soft)', color: 'var(--on-primary)' } : { background: 'var(--accent-soft)', color: 'var(--primary)' }}
            >
              {hideAmounts ? '••%' : pct(progressById[g.id] ?? 0)}
            </span>
            <span style={{ opacity: 0.75 }}>{hideAmounts ? '₹••' : inrShort(g.targetAmount)}</span>
          </button>
        )
      })}
    </div>
  )
}
