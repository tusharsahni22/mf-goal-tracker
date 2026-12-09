# MF Goal Tracker

A personal, local-first **Mutual Fund & Goal Tracker** built with React, TypeScript, Tailwind CSS, and optional Netlify + MongoDB + Firebase cloud sync.

Your portfolio works completely offline in `localStorage` out of the box, with optional cloud sync when signed in.

---

## Complete Feature List

### 1. Home (`src/components/Dashboard.tsx`, `src/components/PortfolioCharts.tsx`)
- **Portfolio KPI Cards**:
  - **Current Value** with 1-day change indicator.
  - **Gain / Loss** (₹ and overall %) with an expandable **1-day** fund-wise breakdown popup (`DayChangeSheet.tsx`).
  - **XIRR** (annualised return calculated across dated cashflows, including full historical buy/sell flows).
- **Portfolio Value Chart**:
  - Chronological portfolio value timeline with goal filtering (starts from the goal's first holding date when filtered).
  - Responsive mobile & desktop ticks with hover/tap inspection.
- **Asset Allocation Donut**:
  - Equity / Debt / Gold & Metal / Cash breakdown with largest-remainder rounding so slices always sum to 100%.
- **Investments & Withdrawals Chart (`PortfolioCharts.tsx`)**:
  - Switch between **Bar** and **Line** charts across `3M`, `6M`, `1Y`, `3Y`, `5Y`, and `All` timelines.
  - Shows monthly invested and withdrawn amounts from dated CAS/manual transactions, with interactive hover tooltips and responsive mobile layout.
- **SIPs & Activity Feed (`ActivityFeed.tsx`)**:
  - Upcoming/active monthly SIPs per fund and folio, plus recent buy/redeem/goal activity.
- **Header & Navigation**:
  - Solid header with sync status, 1-day portfolio change pill (opens fund-by-fund NAV sheet), manual **Refresh NAV** trigger, Light/Dark theme toggle, and Household member switcher.
  - Mobile bottom dock (`Home`, `Goals`, `Funds`, `Analysis`, `More`) and Desktop top bar.

### 2. Goals (`src/components/GoalsTab.tsx`, `src/components/GoalCharts.tsx`)
- **Goal Management**:
  - Create, edit target amount/date/planned SIP/glide shift, and delete goals.
  - Search and filter goals (`All`, `In progress`, `Reached`, `Unfunded`) and sort by target date, progress %, current value, target amount, or name.
- **Per-Goal Metrics**:
  - Current value, invested amount, progress bar, remaining gap, status pill (`On track`, `Building`, `Reached`, etc.), per-goal XIRR (allocation-weighted from CAS transactions), 1-day change, SIP needed, and projected finish date.
- **Accordion Sections (collapsed by default except Buckets)**:
  - **Buckets feeding this goal**: Lists linked buckets with invested/current value, % of target, and constituent funds; tapping a bucket jumps directly to that bucket in **Analysis → Tax & Buckets**.
  - **Where it lands**: Conservative / Expected / Optimistic (`8% / 11% / 14%`) landing values and **Monte Carlo** P10 / P50 / P90 outcomes + success probability.
  - **Projection Chart**: Growth lines (`8% / 11% / 14%`) plotted to the goal's real target horizon.
  - **Glide Path**: De-risking Equity vs Liquid/Safe target curve matching the remaining time horizon.
  - **What extra SIP does**: Interactive slider showing how additional monthly SIP pulls the projected finish date forward.

### 3. Funds (`src/components/HoldingsTab.tsx`, `src/components/HoldingChart.tsx`)
- **Multi-Asset Holdings**:
  - Supports **Mutual Funds** (linked to AMFI scheme codes via `mfapi.in`) as well as **Bank / FD**, **Gold / Silver** (with live spot & purity adjustments), **PPF / EPF / NPS**, **Stocks**, and **Other** assets.
- **Zero-Value Filter (`Show ₹0 funds` / `Hide ₹0 funds`)**:
  - Fully redeemed (`₹0`) holdings are hidden by default and excluded from fund counts and portfolio calculations on Home and Funds; toggleable anytime.
- **Combine Same Funds (Funds-Tab-Only Display Toggle)**:
  - Groups duplicate folios (e.g., Demat + Non-Demat of the same scheme) visually in the **Funds** tab without altering `holdings`, `buckets`, or goal allocations — keeping separate folios' goal assignments intact.
  - Expanded combined rows show merged **Growth & P/L chart**, **Orders & monthly**, and all underlying bucket slices, while prompting to separate before editing or removing individual folios.
- **Filtering, Sorting & Search**:
  - Search by fund name, folio number, broker, or AMFI scheme code.
  - Filter by asset type (`All`, `Equity`, `Debt`, `Metal`, `Bank`) and bucket link status (`All`, `Linked`, `Unassigned`); sort by current value, gain ₹, gain %, invested, or name.
- **Per-Fund Details & Actions**:
  - Units, latest NAV & date, invested, current value, gain/loss, 1-day change, XIRR, folio & broker tags (`Direct`, `Groww`, `INDmoney`, `INDstocks`, etc.).
  - **Growth & P/L chart**: Interactive NAV & invested/value history chart.
  - **Orders & monthly**: Full transaction log with ability to add/remove manual buy or redemption orders.
  - **Edit asset**, **Link NAV scheme** (live AMFI search), and **Remove** holding.

### 4. Analysis (`src/components/AnalysisTab.tsx`)
Organized into three collapsible sections:
- **Actions**:
  - **Rebalance**: Per-goal equity vs safe drift against the glide path with exact ₹ move amounts.
  - **Insights & Tax-Saver Tips**: Actionable portfolio tips, including FY LTCG tax-harvesting guidance aware of YTD realised gains against the ₹1.25L exemption.
- **Performance**:
  - **Risk Metrics (`src/lib/riskMetrics.ts`)**: Annualised volatility, worst drawdown, and rolling returns computed from live NAV history.
  - **Portfolio vs Nifty 50**: Value-weighted benchmark comparison against UTI Nifty 50 Index Fund across multiple windows.
- **Tax & Buckets**:
  - **Buckets (`src/lib/buckets.ts`)**: Create, edit, and delete buckets; split any holding's % across buckets feeding specific goals or unassigned groups; view per-bucket current value, invested, XIRR, 1-day change, and constituent funds.
  - **Redeem / Exit Load & Tax Preview (`src/lib/exitLoad.ts`, `src/lib/tax.ts`)**: Simulate partial or full redemptions with FIFO lot consumption, graded/tiered exit loads, dynamic tax treatment (equity STCG/LTCG vs debt/liquid slab rates), and an optimized **Tax-split plan**.
  - **Capital Gains**: Realised & unrealised FIFO LTCG/STCG breakdown and ₹1.25L LTCG exemption tracking.

### 5. Import CAS (`src/components/CasTab.tsx`, `src/lib/cas.ts`)
- **In-Browser PDF Parsing**:
  - Parses CAMS / KFintech Detailed CAS PDFs using `@chikatina/casparser-js` + `pdfjs-dist`, with a built-in fallback parser for **MFCentral** Detailed CAS (Stimulsoft) PDFs.
  - Optional PDF password (e.g., PAN) is used strictly in-memory for parsing and is never stored.
- **Review Before Applying**:
  - Inspect parsed schemes, folios, units, advisor/broker tags, transactions, and per-folio XIRR.
  - Choose **Replace** or **Merge** — merging deduplicates holdings and preserves historical transactions when importing newer partial-year statements on top of full-history CAS data.

### 6. Retirement (`src/components/RetirementTab.tsx`, `src/lib/montecarlo.ts`, `src/lib/withdrawal.ts`)
- Dedicated retirement corpus planner combining **Monte Carlo simulation** (survival probability, P10/P50/P90 pot, shortfall age) with fixed-return projections.
- Models CPI inflation (`src/lib/cpi.ts`), monthly retirement expenses, and Systematic Withdrawal Plan (SWP) sustainability.

### 7. Expenses (`src/components/ExpensesTab.tsx`)
- Track baseline monthly expenses (with explicit assumption warning if not yet set), category-level spending, monthly budgets vs actuals, and 6-month history.

### 8. Backup, Settings & Cloud Sync (`src/components/BackupTab.tsx`, `src/components/AuthModal.tsx`)
- **JSON Backup**: Export full portfolio state to JSON and restore with a pre-restore summary confirmation.
- **Reset & Demo Data**: Reset to a clean empty state or load opt-in sample data for exploration.
- **Cloud Sync (Optional)**: Firebase Authentication + Netlify Functions (`netlify/functions/`) backed by MongoDB for syncing state across devices.
- **Household Support (`src/lib/household.ts`)**: Manage multiple family member profiles/views.
- **Preferences**: Light/Dark theme toggle and haptic feedback toggle (`navigator.vibrate`).

---

## Tech Stack

- **Frontend**: React 18, TypeScript, Vite 5, Tailwind CSS 3
- **CAS Parsing**: `@chikatina/casparser-js`, `pdfjs-dist`, custom MFCentral parser (`src/lib/cas.ts`)
- **Market Data**: AMFI NAV & history via `https://api.mfapi.in` (throttled, deduplicated per scheme code) + Netlify Functions (`nav`, `metals`, `exit-load`, `cas`, `goals`, `state`)
- **Cloud / Auth**: Firebase Auth, MongoDB, `jose`, `@netlify/functions`
- **Testing**: Vitest (`src/lib/__tests__/`)

---

## Local Development

```bash
npm install
npm run dev        # Start Vite dev server (http://localhost:5173)
npm test           # Run Vitest unit tests
npm run build      # Type-check (tsc -b) and build production bundle to dist/
npm run preview    # Preview production build locally
```

---

## Deployment (Netlify)

Configured via `netlify.toml`:
- **Build command**: `npm run build`
- **Publish directory**: `dist`
- **Functions directory**: `netlify/functions` (`/api/*` redirects to `/.netlify/functions/:splat`)
- **SPA fallback**: `/*` → `/index.html`

> **Disclaimer**: Capital gains, exit-load estimates, Monte Carlo simulations, and return projections are informational tools only and do not constitute tax or investment advice.
