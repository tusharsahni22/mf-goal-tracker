# Goal Tracker — Mutual Funds (v2)

A personal, privacy-first mutual-fund goal tracker. **Your data never leaves your
device** — no account, no server, everything in `localStorage`.

## v2 — empty start, liquid glass

- **Starts empty.** Every user opens the app with no holdings, goals or amounts —
  "Upload your Detailed CAS or add a fund to start". The 29 Nov 2026 snapshot
  lives only as opt-in demo data (Backup → "Load demo data", labelled as sample
  data). Backup → Reset returns to empty.
- **Liquid glass theme (PDFTool style)** — dark by default, light theme available
  via the toggle (persists, applied before first paint). Glass bars are 90%
  transparent (alpha 0.10) with a strong blur, bright top rim, border and sheen,
  so content shows through. Slim floating glass dock (~50px, 16px side margins,
  radius 32px) with Home / Goals / Upload (+) / Analysis / More — the red gradient
  + button floats up out of the bar. The More menu is a tall narrow vertical glass
  pill (Holdings, Retirement, Expenses, Backup, Close). Haptics on taps
  (`navigator.vibrate`, toggle in Backup).
- **Header chip — today's change.** The header shows the portfolio's 1-day change
  (▲/▼ ₹ and %, e.g. "▲ ₹1,240 · +0.12% today") once a CAS is uploaded and NAV
  history is available. Tap it for a fund-wise NAV sheet (each fund's NAV, date
  and 1-day change, plus last refresh time and how many funds updated). No CAS
  yet → "NAV · pending"; history unavailable → "NAV · \<last refresh date\>".
  Never a made-up number.
- **Broker tags.** Every holding and activity entry shows where it was registered
  ("via INDmoney" / "via Groww" / "via INDstocks" / "Direct"), taken from the
  CAS "(Advisor: …)" annotation, plus folio number.
- **NAV history that actually loads.** mfapi.in returns a scheme's whole NAV
  history per call and chokes on many parallel downloads, so history fetches are
  capped at 2 at a time (150ms apart), shared per scheme code while in flight,
  and deduped across folios (the 3 HDFC Liquid folios share one fetch). Latest NAV
  reuses the history fetch instead of downloading twice.

## Tabs — every InvestApps feature, mapped

InvestApps has four apps; all four are here, plus the extras. Nothing is
code-only — every feature below has a UI.

| InvestApps feature | Tab | Status |
| --- | --- | --- |
| Goal Planner: custom amount + target date (editable), progress %, SIP needed to close the gap, 8% / 11% / 14% projections, glide path | Goals | Working |
| Per-goal XIRR | Goals (each goal card) | Working after CAS upload; shows "— needs CAS" until then |
| Per-goal 1-day change | Goals (each goal card) | Working after NAV refresh + units; "— (needs NAV)" until then |
| "Funds feeding this goal" — each goal card lists its funding holdings with % and ₹ | Goals (each goal card) | Working |
| Goal analysis + rebalance drift with ₹ amount to move | Analysis → Rebalance | Working |
| Investment Tracker: CAS upload (in-browser parsing), holdings list, daily NAV refresh via mfapi.in | Import CAS / Holdings / Dashboard | Working |
| Per-folio XIRR | Import CAS → parsed review (per folio) | Working after CAS parse |
| Add-a-fund (mfapi.in search → units/invested → assign to goal on same screen) | Holdings → + Add holding manually | Working |
| Move a % of a holding between goals, instant recalculation of value / progress / gap / finish date / SIP for both goals | Holdings → Move between goals | Working |
| Retirement Planner: age 50, ₹10.12 Cr target, current pot, progress %, SIP needed, year-by-year projection, gap | Retirement | Working (new in v2) |
| Expense Tracker: add by category + month, monthly totals, category breakdown, budget vs actual per category, local-only | Expenses | Working (new in v2) |
| Capital Gains: FIFO LTCG/STCG, ₹1.25L LTCG exemption | Analysis → Capital gains | Working after CAS import; "needs CAS upload" until then |
| Buckets with their own XIRR | Analysis → Buckets | Working (XIRR live only with CAS transactions; blended gain % otherwise) |
| Risk: volatility, worst drawdown, rolling returns from NAV history | Analysis → Risk | Working (loads NAV history on open) |
| Portfolio vs Nifty 50 (UTI Nifty 50, AMFI 120716) | Analysis → Portfolio vs Nifty 50 | Working |
| Backup: export/import JSON, reset to empty | Backup (in More on mobile) | Working |

## What it does

- **Dashboard** — total invested / current value / gain / XIRR, per-holding cards
  on mobile, table on desktop.
- **Goals** — create your own goals (name, amount, target date, monthly SIP) or
  load the demo set (Marriage ₹15L, Car ₹4L, Emergency ₹10L, Retirement ₹10.12 Cr
  at age 50, Child 1 ₹20L, Child 2 ₹20L, Gold Reserve ₹5L). Edit the amount,
  target date and monthly SIP; add or delete goals. Each goal shows current value,
  invested, progress %, remaining gap, blended return, per-goal XIRR, 1-day change,
  the SIP needed to close the gap, a projected finish date at the planned SIP +
  10% p.a., a conservative / expected / optimistic landing range (8% / 11% / 14%)
  plus a de-risking glide path — and a "Funds feeding this goal" list naming every
  holding linked to it with its % and ₹ amount, so the number is explainable.
- **Holdings & goal linking** — assign each holding a % split across goals (must sum
  to 100%). Add a fund any time: search by name via mfapi.in, enter units / invested,
  assign it to a goal on the same screen. Move a % of a holding from one goal to
  another — both goals recalculate instantly (value, progress %, gap, finish date,
  SIP needed). Verified: moving 50% of Parag Parikh Flexi Cap from Retirement to
  Marriage moves exactly ₹82,718 of current value (₹70,997 invested) between the
  two goals, portfolio total unchanged, split persists after reload.
- **Import CAS** — upload a CAMS / KFintech Detailed CAS PDF from mfcentral.com. It is
  parsed entirely in your browser (`@chikatina/casparser-js` + `pdfjs-dist`); the CAS
  password (usually your PAN) is used only for the parse and is never stored. Review
  the parsed folios / schemes / units / transactions and per-folio XIRR, then Replace
  or Merge. A failed parse changes nothing.
  - **MFCentral fallback:** MFCentral Detailed CAS files (Stimulsoft) carry no
    CAMS/KFintech issuer markers, so `casparser-js` rejects them ("Could not identify
    the CAS issuer"). A built-in fallback parser (`src/lib/cas.ts`) reads the
    MFCentral format directly — folios, schemes, units, transactions and the
    "(Advisor: …)" broker annotation. The password field is optional and only
    asked for if the file is actually encrypted. Verified against a real MFCentral
    Detailed CAS: 10 schemes across 9 folios, ₹10,28,112 total, 182 transactions.
- **Retirement** — dedicated planner for the age-50 / ₹10.12 Cr goal: current pot,
  progress, gap, SIP needed, 8% / 11% / 14% landing range and a year-by-year
  projection to 2050.
- **Expenses** — add expenses by date + category, monthly totals, category
  breakdown with budget vs actual (set a monthly budget per category), last-6-months
  totals, per-month expense list. Local only.
- **Analysis** — rebalance drift vs the glide path and what to move; buckets (auto
  Equity / Debt / Gold plus your own, each with its own XIRR / gain and 1-day change);
  capital gains with FIFO lots, LTCG / STCG split and the ₹1.25L LTCG exemption;
  risk (annualised volatility, worst drawdown, rolling returns) from live NAV history;
  portfolio vs Nifty 50 (UTI Nifty 50 Index Fund) over 1m / 3m / 6m / 1y / 3y.
- **Daily NAV refresh** — latest NAV from mfapi.in (AMFI data, free, no key), with a
  Refresh NAV button and auto-refresh on load. MF NAV is published once a day by
  ~11pm IST, not intraday live.
- **Backup** — export / import JSON, reset to empty, load demo data, vibration
  toggle.

## Demo data (opt-in only — read this)

The app starts empty. Backup → "Load demo data" loads the 29 Nov 2026 snapshot
as clearly-labelled sample data: MF invested ₹4,71,209, current ₹5,33,433,
XIRR 8.43%. **Units are unknown until a CAS upload**, so demo holdings show the
snapshot value and cannot be revalued by NAV until units are known (upload a CAS
or enter units). Default allocation (29 Nov): all MF equity → Retirement,
HDFC Liquid → Emergency, SBI Gold → Gold Reserve; Marriage / Car / Child goals
start at ₹0 and are funded by the fresh ₹50,000/mo SIP from Mar 2027.

Scheme codes (Direct Growth, verified against AMFI listings): Parag Parikh Flexi Cap
122639, Quant Small Cap 120828, SBI Mid Cap 119716, ICICI Prudential Technology
120594, UTI Nifty 50 Index 120716, HDFC Liquid 119091. SBI Gold's code was not
verified — link it in-app via scheme search instead of guessing.

## Run locally

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # production build into dist/
npm run preview    # serve the production build
```

## Deploy to Netlify

The repo includes `netlify.toml` (`npm run build`, publish `dist/`, SPA fallback).
Netlify is connected to the GitHub repo, so **every push to `main` redeploys
automatically** — no manual deploy step.

- **Netlify UI:** New site → Import from Git → pick this repo → build command
  `npm run build`, publish directory `dist` → Deploy.
- **Netlify CLI:** `npm i -g netlify-cli && netlify init && netlify deploy --prod`

No environment variables are needed. The app calls `https://api.mfapi.in` directly
from the browser at runtime.

## Simplified vs full (honest labels, also shown in the app)

- **Capital gains:** FIFO lots work only after a CAS import (no transactions without
  it). Equity holding-period rule (>12m = LTCG) is used; debt / gold rules differ and
  are noted in the app. Not tax advice.
- **Risk:** volatility / drawdown / rolling returns are simple calculations on daily
  NAV history — no Monte Carlo or factor model.
- **Portfolio vs Nifty:** compares value-weighted NAV moves over the same windows,
  not your personal XIRR (snapshot holdings have no purchase dates).
- **Projections:** 8% / 11% / 14% p.a. and a 10% finish-date assumption are
  illustrative, not predictions. Glide-path targets are a simple rule of thumb.
- **XIRR:** live only with CAS transactions; until then the 29 Nov 2026 statement
  XIRR (8.43%) is shown, and per-goal / per-folio XIRR shows "needs CAS".
- **Per-goal XIRR:** allocation-weighted from each holding's transactions — an
  approximation, labelled as such in the app.

## Tech

React 18 + Vite 5 + TypeScript + Tailwind CSS 3. No backend.
