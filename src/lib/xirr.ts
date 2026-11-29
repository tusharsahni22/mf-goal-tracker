import type { Tx } from './types'

/**
 * XIRR by Newton–Raphson on dated cash flows.
 * `txns`: purchases/SIPs are negative (money out), redemptions positive.
 * `finalValue` + `finalDate`: current value treated as a redemption on that date.
 * Returns annualised rate as a decimal (0.0843 = 8.43%), or null if it cannot converge.
 */
export function xirr(txns: Tx[], finalValue: number, finalDate: string): number | null {
  const flows: { date: Date; amount: number }[] = txns
    .filter((t) => t.amount !== 0)
    .map((t) => ({ date: new Date(t.date + 'T00:00:00'), amount: -t.amount }))
  const end = new Date(finalDate + 'T00:00:00')
  if (Number.isNaN(end.getTime()) || finalValue <= 0) return null
  flows.push({ date: end, amount: finalValue })
  if (flows.length < 2) return null

  const d0 = flows[0].date.getTime()
  const npv = (r: number) =>
    flows.reduce(
      (sum, f) => sum + f.amount / Math.pow(1 + r, (f.date.getTime() - d0) / 31557600000),
      0,
    )
  const dNpv = (r: number) =>
    flows.reduce(
      (sum, f) =>
        sum -
        ((f.date.getTime() - d0) / 31557600000) *
          f.amount /
          Math.pow(1 + r, (f.date.getTime() - d0) / 31557600000 + 1),
      0,
    )

  let r = 0.1
  for (let i = 0; i < 100; i++) {
    const v = npv(r)
    const d = dNpv(r)
    if (!Number.isFinite(v) || !Number.isFinite(d) || d === 0) return null
    const next = r - v / d
    if (Math.abs(next - r) < 1e-7) return next
    r = next
    if (r <= -0.9999 || r > 10) return null
  }
  return null
}
