/**
 * Small pure UI guards (Batch 6A, faults 56/57): kebab-menu flip and
 * carousel-dot selection. Kept pure so they are unit-tested; components
 * only supply measured rects/offsets.
 */

/** True when a dropdown menu of `menuHeight` opened below a button whose
 *  bottom edge is `buttonBottom` would run past `bottomLimit` (the visible
 *  scroller bottom, above the bottom nav) and must flip upward instead. */
export function menuShouldFlipUp(buttonBottom: number, bottomLimit: number, menuHeight: number): boolean {
  return buttonBottom + menuHeight > bottomLimit
}

/** Index of the carousel card actually snapped into view: the card whose
 *  start (offsetLeft minus the strip's left padding) is nearest scrollLeft.
 *  The old step approximation (scrollLeft / (cardWidth + gap)) drifted and
 *  highlighted the wrong dot. */
export function nearestCardIndex(cardOffsetLefts: number[], scrollLeft: number, stripPaddingLeft: number): number {
  let idx = 0
  let best = Infinity
  cardOffsetLefts.forEach((offsetLeft, i) => {
    const dist = Math.abs(offsetLeft - stripPaddingLeft - scrollLeft)
    if (dist < best) {
      best = dist
      idx = i
    }
  })
  return idx
}
