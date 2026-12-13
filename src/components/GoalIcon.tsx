import { goalEmoji } from '../lib/goalIcons'

/**
 * Prototype goal icon tile: 46×46, 16px radius, gold-tint background,
 * 22px emoji centred (.goal-emoji in goal-tracker-redesign.html).
 * `sm` is the same tile scaled down for rows/chips (32×32, 10px radius).
 */
export default function GoalIcon({
  goal,
  size = 'md',
}: {
  goal: { name: string; icon?: string }
  size?: 'md' | 'sm'
}) {
  return (
    <span className={`gt-goal-tile${size === 'sm' ? ' sm' : ''}`} aria-hidden="true">
      {goalEmoji(goal)}
    </span>
  )
}
