/**
 * Home list compaction (owner request, 14 Dec 2026): Home showed the
 * December buy list and the next-30-days SIP list as two near-identical
 * long lists, same funds repeated (two HDFC Liquid SIPs, two Parag
 * Parikh SIPs) with full "-Direct Plan-Growth Option" names.
 *
 * Pure helpers so the combine/collapse rules are unit-tested:
 *  - shortFundName strips plan/option suffixes for Home lists only
 *    (full legal name stays on detail screens).
 *  - combineHomeRows groups same scheme + platform rows into one row
 *    with the summed amount; the group is "done" only when every
 *    member is done. Amounts stay exact — grouping is display-only.
 *  - splitBought splits combined rows into remaining vs bought so the
 *    bought ones collapse under one summary line.
 */

const SUFFIX_PATTERNS: RegExp[] = [
  /\s*[-–—]\s*direct plan\s*[-–—]?\s*(growth|idcw|dividend)?\s*(option|plan)?\s*$/i,
  /\s*[-–—]\s*regular plan\s*[-–—]?\s*(growth|idcw|dividend)?\s*(option|plan)?\s*$/i,
  /\s*[-–—]\s*(growth|idcw|dividend)\s*(option|plan)?\s*$/i,
  /\s+(direct|regular)\s+plan\s*$/i,
]

/** "HDFC Liquid Fund-Direct Plan-Growth Option" → "HDFC Liquid Fund". */
export function shortFundName(name: string): string {
  let out = name.trim().replace(/\s+/g, ' ')
  for (const re of SUFFIX_PATTERNS) out = out.replace(re, '').trim()
  out = out.replace(/[-–—\s]+$/, '').trim()
  // House casing fixes already applied elsewhere on Home.
  out = out.replace(/^quant\b/i, 'Quant').replace(/Nifty50Index/g, 'Nifty 50 Index')
  return out || name.trim()
}

export interface HomeListRow {
  /** Stable row id (buy-list row id / upcoming SIP key). */
  id: string
  /** Full fund name as stored. */
  name: string
  /** Platform/broker display name, '' when unknown. */
  platform: string
  amount: number
  done: boolean
}

export interface CombinedHomeRow<T extends HomeListRow> {
  /** Group key: short name + platform. */
  key: string
  shortName: string
  platform: string
  /** Summed amount of every member — exact, never rounded away. */
  amount: number
  /** True only when EVERY member row is done. */
  done: boolean
  members: T[]
}

/**
 * Group rows for the same scheme on the same platform into one row.
 * Order follows first appearance; members keep their input order.
 */
export function combineHomeRows<T extends HomeListRow>(rows: T[]): CombinedHomeRow<T>[] {
  const groups = new Map<string, CombinedHomeRow<T>>()
  for (const row of rows) {
    const shortName = shortFundName(row.name)
    const key = `${shortName.toLowerCase()}|${row.platform.toLowerCase()}`
    const existing = groups.get(key)
    if (existing) {
      existing.members.push(row)
      existing.amount += row.amount
      existing.done = existing.done && row.done
    } else {
      groups.set(key, {
        key,
        shortName,
        platform: row.platform,
        amount: row.amount,
        done: row.done,
        members: [row],
      })
    }
  }
  return [...groups.values()]
}

/**
 * Split combined rows into what still needs action vs bought. Bought
 * rows collapse under one summary line on Home (tap to expand); when
 * everything is bought the whole list collapses to that line.
 */
export function splitBought<T extends HomeListRow>(combined: CombinedHomeRow<T>[]): {
  remaining: CombinedHomeRow<T>[]
  bought: CombinedHomeRow<T>[]
  boughtAmount: number
  allBought: boolean
} {
  const remaining = combined.filter((r) => !r.done)
  const bought = combined.filter((r) => r.done)
  return {
    remaining,
    bought,
    boughtAmount: bought.reduce((s, r) => s + r.amount, 0),
    allBought: combined.length > 0 && remaining.length === 0,
  }
}

/**
 * Cap Home list rows (owner refinement, 14 Dec 2026): both the SIPs
 * next-30-days list and the payday buy list show at most `max` combined
 * rows on Home; the rest live behind See all / Open list. Hidden count
 * and amount cover the underlying member rows so the "+ N more" line
 * stays exact. Headline totals are computed from the full list by the
 * caller and are unaffected.
 */
export function capHomeRows<T extends HomeListRow>(
  combined: CombinedHomeRow<T>[],
  max = 3,
): {
  shown: CombinedHomeRow<T>[]
  hiddenCount: number
  hiddenAmount: number
} {
  const shown = combined.slice(0, max)
  const hidden = combined.slice(max)
  return {
    shown,
    hiddenCount: hidden.reduce((n, g) => n + g.members.length, 0),
    hiddenAmount: hidden.reduce((s, g) => s + g.amount, 0),
  }
}
