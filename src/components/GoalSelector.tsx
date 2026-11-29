import { useEffect, useRef } from 'react'
import type { Goal } from '../lib/types'
import { inrShort, pct } from '../lib/format'
import { haptics } from '../lib/haptics'

/**
 * Goal selector chips — the header pill follows this selection.
 * Horizontal scroll on mobile, wraps on desktop. Each chip shows the goal
 * name and its progress %; the selected chip is red.
 */
export default function GoalSelector({
  goals,
  selectedId,
  progressById,
  onSelect,
}: {
  goals: Goal[]
  selectedId: string | null
  progressById: Record<string, number>
  onSelect: (id: string) => void
}) {
  const listRef = useRef<HTMLDivElement>(null)
  // Smooth-slide the selected chip into view when the selection changes.
  useEffect(() => {
    if (!selectedId) return
    const el = listRef.current?.querySelector(`[data-goal-id="${selectedId}"]`)
    el?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' })
  }, [selectedId])

  if (goals.length === 0) return null
  return (
    <div
      ref={listRef}
      className="mb-5 -mx-4 flex gap-2 overflow-x-auto px-4 pb-1"
      role="tablist"
      aria-label="Select a goal"
      style={{
        scrollbarWidth: 'none',
        // Edge fade so the half-cut chips at either end look intentional.
        WebkitMaskImage:
          'linear-gradient(90deg, transparent, black 24px, black calc(100% - 24px), transparent)',
        maskImage:
          'linear-gradient(90deg, transparent, black 24px, black calc(100% - 24px), transparent)',
      }}
    >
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
              onSelect(g.id)
            }}
            className="flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full border px-3.5 py-2 text-xs font-semibold"
            style={
              active
                ? {
                    background: 'linear-gradient(135deg,#ef2d2d,#e53935)',
                    borderColor: 'transparent',
                    color: '#fff',
                    boxShadow: '0 6px 18px rgba(239,45,45,.35)',
                  }
                : { borderColor: 'var(--border-strong)', background: 'var(--card)', color: 'var(--text-2)' }
            }
          >
            <span>{g.name}</span>
            <span
              className="rounded-full px-1.5 py-0.5 text-[10px] font-bold"
              style={active ? { background: 'rgba(255,255,255,.22)', color: '#fff' } : { background: 'var(--accent-soft)', color: '#ef4444' }}
            >
              {pct(progressById[g.id] ?? 0)}
            </span>
            <span style={{ opacity: 0.75 }}>{inrShort(g.targetAmount)}</span>
          </button>
        )
      })}
    </div>
  )
}
