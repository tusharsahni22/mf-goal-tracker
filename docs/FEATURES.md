# MF Goal Tracker — Features & Verification Guide

## Implemented Phases (1–10)

### Phase 1 — Monte Carlo Goal Probability & Retirement Verdict
- **Engine:** [`src/lib/montecarlo.ts`](../src/lib/montecarlo.ts) (`mulberry32` seeded PRNG, Box-Muller normal variates, `Float64Array`, 10,000 paths, monthly steps).
- **Defaults (editable in UI):** Equity 11% return / 15% volatility, Debt 6% return / 3% volatility, Gold 8% return / 12% volatility.
- **UI:**
  - `GoalsTab`: Editable assumptions panel, per-goal probability %, plain-words odds (e.g. "7 in 10 chance"), and 10th / 50th / 90th percentile corpus.
  - `RetirementTab`: **Retirement Verdict** simulating accumulation + inflation-adjusted monthly withdrawals, reporting survival % and median shortfall age.
- **Verification:** `src/lib/__tests__/montecarlo.test.ts` (determinism at `vol = 0`, `< 2 pp` seed variance, 100% funded, < 5% impossible, `< 2s` runtime, monotonicity).

### Phase 2 — Non-MF Assets (One Portfolio)
- **Engine:** [`src/lib/assets.ts`](../src/lib/assets.ts) supporting `mf`, `epf`, `ppf`, `nps`, `fd`, `rd`, `stock`, `bond` (including SGB).
- **Defaults & Sources (as of 2026-11-30):** EPF `8.25%` (EPFO FY 2024-25 notified rate, configurable), PPF `7.1%` (Ministry of Finance small savings rate, configurable).
- **Verification:** `src/lib/__tests__/assets.test.ts` (Vectors **V4** FD `₹1,07,185.90` and **V6** PPF `₹10,650`, RD maturity, goal progress delta).

### Phase 3 — Real (Inflation-Adjusted) Returns
- **Engine:** [`src/lib/cpi.ts`](../src/lib/cpi.ts) bundling monthly India CPI-C (MOSPI Base 2012 = 100, `2013-01` to `2026-11`, as of `2026-11-30`; future dates extrapolated at configurable inflation default 6%).
- **UI:** `Dashboard` displays Real Gain & Real XIRR alongside nominal figures with CPI source and as-of date.
- **Verification:** `src/lib/__tests__/cpi.test.ts` (Vector **V3** `3.78%`, inflationary `real < nominal`, flat CPI `real == nominal`).

### Phase 4 — Discover & Compare Funds
- **Engine & UI:** [`src/lib/research.ts`](../src/lib/research.ts) and [`src/components/DiscoverTab.tsx`](../src/components/DiscoverTab.tsx).
- **Features:** Search via `mfapi.in`, Direct/Regular plan badge on every row, 1Y/3Y/5Y trailing CAGR, all-month rolling returns, annualised volatility, worst drawdown, compare up to 5 funds normalised to 100, and benchmark comparison against real index fund NAV (`UTI Nifty 50 Index Fund - Direct Plan - Growth`, scheme `120716`). Refuses comparison if benchmark history is shorter than the requested window.

### Phase 5 — Active SIP Tracking
- **Engine:** [`src/lib/sips.ts`](../src/lib/sips.ts) extracting systematic/SIP rows from CAS transactions and computing upcoming 30-day SIP dates and total monthly SIP commitment.
- **UI:** `Dashboard` shows **Active & Upcoming SIPs (Next 30 Days)**.
- **Verification:** `src/lib/__tests__/phases5to7.test.ts`.

### Phase 6 — Retirement 3-Bucket & 5-Bucket Withdrawal Strategy
- **Engine:** [`src/lib/withdrawal.ts`](../src/lib/withdrawal.ts) supporting `three-bucket` (Safety/Income/Growth with refill) and `five-bucket` time-segmented strategies, separate healthcare inflation, per-bucket tax drag, and EPF/NPS unlock age.
- **Verification:** `src/lib/__tests__/phases5to7.test.ts` (0%/0% depletion = `corpus / withdrawal`, bucket sum invariant, higher healthcare inflation never lengthens survival).

### Phase 7 — Fund Groups & Correlation Matrix
- **Engine:** [`src/lib/groups.ts`](../src/lib/groups.ts) computing weighted return/volatility/drawdown, ₹10,000/month SIP simulation (`never` / `quarterly` / `half-yearly` / `yearly` rebalancing), and Pearson correlation matrix.
- **Verification:** `src/lib/__tests__/phases5to7.test.ts` (Vector **V9** `1.00` / `-1.00`, rebalancing outcome difference).

### Phase 8 — Expense Tracker Depth, Loans & EMI
- **Engine:** [`src/lib/loans.ts`](../src/lib/loans.ts) and [`src/lib/csvStatement.ts`](../src/lib/csvStatement.ts) (pure in-browser CSV statement parser, EMI + amortisation schedule + prepayments, and separate unspent budget carry-over).
- **Verification:** `src/lib/__tests__/phase8.test.ts` (Vector **V5** EMI `₹8,997.26`, amortisation principal/interest sum within `₹1`, prepayment tenure/EMI reduction, CSV parsing).

### Phase 9 — Family / Household
- **Engine:** [`src/lib/household.ts`](../src/lib/household.ts) for member ownership, moving holdings between members, and household total = sum of members invariant.
- **Verification:** `src/lib/__tests__/phases9to10.test.ts`.

### Phase 10 — Sharpe, Sortino, SGB, US Shares, Spreadsheet Export & Help
- **Engine & UI:** [`src/lib/riskMetrics.ts`](../src/lib/riskMetrics.ts) and [`src/components/HelpModal.tsx`](../src/components/HelpModal.tsx).
- **Defaults:** 91-day India T-bill indicative yield `6.5%` (configurable), SGB coupon `2.5% p.a.` half-yearly on issue price.
- **Verification:** `src/lib/__tests__/phases9to10.test.ts` (Vectors **V7** Sharpe `0.25`/`0.87`, **V8** Sortino `0.42`, SGB ₹125 coupon, US USD/INR metrics, CSV round-trip).

## Running Tests & Build
```bash
npm test
npm run build
```
