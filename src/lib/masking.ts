/**
 * "Hide amounts" masking (fault 51).
 *
 * ONE rule on every screen that offers hide (Home, Family view): when hide
 * is on, every rupee amount AND every percentage derived from money
 * (gain %, XIRR, % funded, progress %) is replaced with a placeholder
 * BEFORE it reaches the DOM — never blurred, so nothing remains in the
 * accessibility tree, in copy-to-clipboard text, or in print. A gain %
 * next to a masked invested amount would let anyone work the gain back
 * out, so percentages are masked with the amounts, consistently.
 * Names, counts (holdings/folios/goals) and dates stay visible: they are
 * structure, not money.
 */
export const MASKED_AMOUNT = '₹••••'
export const MASKED_PCT = '••%'

/** Mask every ₹ amount and money-derived % inside a composed string. */
export function maskAmountsInText(text: string): string {
  return text
    .replace(/[+−-]?₹[\d,]+(?:\.\d+)?(?:\s?(?:Cr|L|k))?/g, MASKED_AMOUNT)
    .replace(/[+−-]?\d+(?:\.\d+)?%/g, MASKED_PCT)
}

/** Amount for display under the hide rule. */
export function maskedAmount(formatted: string, hide: boolean): string {
  return hide ? MASKED_AMOUNT : formatted
}

/** Percentage for display under the hide rule. */
export function maskedPct(formatted: string, hide: boolean): string {
  return hide ? MASKED_PCT : formatted
}
