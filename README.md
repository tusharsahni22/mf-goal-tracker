# Goal Tracker — Mutual Funds

A personal, privacy-first mutual-fund goal tracker. Clean, light, minimal UI in the
style of investapps.in (cards, clear progress bars, no clutter) with PDFTool's
in-browser privacy idea: **your data never leaves your device**. No account, no
server — everything is stored in `localStorage`.

## What it does

- **Dashboard** — total invested / current value / gain / XIRR, per-holding table.
- **Goals** — 7 goals seeded from the 29 Nov 2026 plan (Marriage ₹15L, Car ₹4L,
  Emergency ₹10L, Retirement ₹10.12 Cr at age 50, Child 1 ₹20L, Child 2 ₹20L, Gold
  Reserve ₹5L). Edit the amount, target date and monthly SIP; add or delete goals.
  Each goal shows current value, invested, progress %, remaining gap, blended return,
  1-day change, the SIP needed to close the gap, a projected finish date at the
  planned SIP + 10% p.a., and a conservative / expected / optimistic landing range
  (8% / 11% / 14%) plus a de-risking glide path.
- **Holdings & goal linking** — assign each holding a % split across goals (must sum
  to 100%). Add a fund any time: search by name via mfapi.in, enter units / invested /
  date, assign it to a goal on the same screen. Move a % of a holding from one goal to
  another — both goals recalculate instantly (value, progress %, gap, finish date,
  SIP needed).
- **Import CAS** — upload a CAMS / KFintech Detailed CAS PDF from mfcentral.com. It is
  parsed entirely in your browser (`@chikatina/casparser-js` + `pdfjs-dist`); the CAS
  password (usually your PAN) is used only for the parse and is never stored. Review
  the parsed folios / schemes / units / transactions, then Replace or Merge. A failed
  parse changes nothing.
- **Analysis** — rebalance drift vs the glide path and what to move; buckets (auto
  Equity / Debt / Gold plus your own, each with its own XIRR / gain and 1-day change);
  capital gains with FIFO lots, LTCG / STCG split and the ₹1.25L LTCG exemption;
  risk (annualised volatility, worst drawdown, rolling returns) from live NAV history;
  portfolio vs Nifty 50 (UTI Nifty 50 Index Fund) over 1m / 3m / 6m / 1y / 3y.
- **Daily NAV refresh** — latest NAV from mfapi.in (AMFI data, free, no key), with a
  Refresh NAV button and auto-refresh on load. MF NAV is published once a day by
  ~11pm IST, not intraday live.
- **Backup** — export / import JSON, clear-all-data.

## Seeded data (snapshot — read this)

Holdings are seeded from the 29 Nov 2026 statement: MF invested ₹4,71,209, current
₹5,33,433, XIRR 8.43%. **Units are unknown until a CAS upload**, so seeded holdings
show the snapshot value and cannot be revalued by NAV until units are known (upload
a CAS or enter units). Default allocation (v2, 29 Nov): all MF equity → Retirement,
HDFC Liquid → Emergency, SBI Gold → Gold Reserve; Marriage / Car / Child goals start
at ₹0 and are funded by the fresh ₹50,000/mo SIP from Mar 2027.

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
  XIRR (8.43%) is shown.

## Tech

React 18 + Vite 5 + TypeScript + Tailwind CSS 3. No backend.
