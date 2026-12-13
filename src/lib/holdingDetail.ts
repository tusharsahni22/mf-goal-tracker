import type { Holding } from './types'

/**
 * Which fund detail to open.
 *
 * A combined same-scheme row reuses its primary folio's holding id (see
 * combineSameHoldings), so a bare id cannot tell "the user picked the
 * primary folio" apart from "the user opened the combined row". Carrying
 * `combined` explicitly keeps a chosen folio on its own detail — its own
 * value, units, transactions and goal link — instead of silently resolving
 * to the merged holding that happens to share its id.
 */
export interface FundDetailSelection {
  holdingId: string
  combined: boolean
}

export function singleFundDetail(holdingId: string): FundDetailSelection {
  return { holdingId, combined: false }
}

export type HoldingRowDetailAction =
  | { kind: 'picker'; sourceIds: string[] }
  | { kind: 'detail'; selection: FundDetailSelection }

/**
 * What tapping a Holdings row (or its "View details" menu item) should do:
 * a combined row opens the folio picker; any other row opens that holding's
 * own detail.
 */
export function detailActionForHoldingRow(
  holdingId: string,
  sourceIds: string[],
  combineView: boolean,
): HoldingRowDetailAction {
  if (combineView && sourceIds.length > 1) return { kind: 'picker', sourceIds }
  return { kind: 'detail', selection: singleFundDetail(holdingId) }
}

export interface ResolvedFundDetail {
  holding: Holding
  /** Folios whose goal links the detail should summarise. */
  sourceHoldings: Holding[]
}

/**
 * Resolve a selection to the holding whose figures the detail renders.
 * A single selection always resolves against the original holdings — never
 * the combined display list — so the primary folio of a combined group
 * still opens on its own. A combined selection resolves against the
 * display list and summarises every source folio's goal links.
 */
export function resolveFundDetail(
  selection: FundDetailSelection,
  holdings: Holding[],
  displayHoldings: Holding[],
  sourceIdsByPrimaryId: Map<string, string[]>,
): ResolvedFundDetail | null {
  if (!selection.combined) {
    const holding = holdings.find((x) => x.id === selection.holdingId)
    return holding ? { holding, sourceHoldings: [holding] } : null
  }
  const holding = displayHoldings.find((x) => x.id === selection.holdingId)
  if (!holding) return null
  const sourceIds = sourceIdsByPrimaryId.get(holding.id) ?? [holding.id]
  const sourceHoldings = sourceIds
    .map((id) => holdings.find((x) => x.id === id))
    .filter((x): x is Holding => Boolean(x))
  return { holding, sourceHoldings: sourceHoldings.length > 0 ? sourceHoldings : [holding] }
}
