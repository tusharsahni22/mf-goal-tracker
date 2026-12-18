/**
 * Goal icons — the prototype set (goal-tracker-redesign.html).
 *
 * Prototype picker order: 🎯 💍 🌴 🛟 🏠 🚗 🧒 🪙
 * Prototype defaults: marriage/sister 💍, retirement 🌴, emergency 🛟,
 * short-term 🎯, child 🧒, gold 🪙, fallback 🎯.
 *
 * Stored icon ids are unchanged from the previous line-icon set
 * (target/heart/shield/briefcase/coin/family/home/car/plane/book/gift/wallet)
 * so existing custom choices keep working — only the rendering changed
 * from SVG line icons to the prototype emoji. Travel/education/gift/wallet
 * had no prototype equivalent, so they use same-style emoji
 * (✈️ 🎓 🎁 👛) to preserve those custom choices.
 */
export interface GoalIconDef {
  id: string
  label: string
  emoji: string
}

export const GOAL_ICONS: GoalIconDef[] = [
  { id: 'target', label: 'Target', emoji: '🎯' },
  { id: 'heart', label: 'Marriage', emoji: '💍' },
  { id: 'briefcase', label: 'Retirement', emoji: '🌴' },
  { id: 'shield', label: 'Emergency', emoji: '🚨' },
  { id: 'home', label: 'Home', emoji: '🏠' },
  { id: 'car', label: 'Car', emoji: '🚗' },
  { id: 'family', label: 'Family / child', emoji: '🧒' },
  { id: 'coin', label: 'Gold / money', emoji: '🥇' },
  { id: 'plane', label: 'Travel', emoji: '✈️' },
  { id: 'book', label: 'Education', emoji: '🎓' },
  { id: 'gift', label: 'Gift', emoji: '🎁' },
  { id: 'wallet', label: 'Savings', emoji: '👛' },
]

const BY_ID = new Map(GOAL_ICONS.map((i) => [i.id, i]))

/** Default icon id for a goal name, matching the prototype defaults. */
export function defaultGoalIconId(name: string): string {
  if (/emerg/i.test(name)) return 'shield'
  if (/retire|pension/i.test(name)) return 'briefcase'
  if (/child|kid/i.test(name)) return 'family'
  if (/marriage|wedding|sister/i.test(name)) return 'heart'
  if (/gold/i.test(name)) return 'coin'
  if (/edu|school|college|study/i.test(name)) return 'book'
  if (/home|house/i.test(name)) return 'home'
  if (/car/i.test(name)) return 'car'
  if (/travel|trip|vacation|holiday/i.test(name)) return 'plane'
  if (/gift/i.test(name)) return 'gift'
  // Short-Term / savings / anything else: prototype fallback 🎯.
  return 'target'
}

/**
 * Resolve a goal's icon: the user's chosen icon wins; otherwise the
 * prototype default for the goal's name; unknown ids fall back to 🎯.
 */
export function goalIconFor(goal: { name: string; icon?: string }): GoalIconDef {
  if (goal.icon) {
    const chosen = BY_ID.get(goal.icon)
    if (chosen) return chosen
  }
  return BY_ID.get(defaultGoalIconId(goal.name)) ?? GOAL_ICONS[0]
}

/** Emoji for a goal (chosen icon wins, else prototype default by name). */
export function goalEmoji(goal: { name: string; icon?: string }): string {
  return goalIconFor(goal).emoji
}
