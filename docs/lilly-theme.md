# Lilly Glass Theme Spec (`lilly.com`, scraped 30 Nov 2026)

## Palette & Surfaces
- **Page background:** `#FBF5F4`
- **Alternate section background:** `#F9EEED`
- **Card / surface:** `#FFFFFF` (20px radius, no border, no box-shadow)
- **Primary text:** `#191919`
- **Secondary text:** `#333333`
- **Primary action / link red:** `#D31710` (hover `#9F180F`, white text on buttons)
- **Logo mark red (GT):** `#D52B1E` (distinct from button red `#D31710` — preserved)
- **Header & mobile bottom dock:** Floating black glass pill `rgba(0, 0, 0, 0.80)`, white text, full pill radius (`9999px`), sticky with ~12px top inset on mobile.

## Typography
- **Display headings (`--font-display`):** Serif display face (`Georgia, 'Times New Roman', Garamond, serif` fallback — exact webfont family on lilly.com not verified).
- **Body, numbers, stats, buttons:** Sans-serif (`Inter, ui-sans-serif, system-ui, sans-serif`).
- **Eyebrows / section labels:** 14px, uppercase, wide letter-spacing.
- **Body:** ~18–20px / ~28–30px line-height where appropriate (mobile body >= 14px, key numbers >= 18px).
- **Unverified items (do not present as confirmed):** Exact proprietary font families, motion/transition timings, exact backdrop-blur pixel value.

## How This Maps to Goal Tracker
- Default theme for first-time visitors: `'lilly'`.
- Saved `'light'` or `'dark'` preferences in `localStorage` (`mf-goal-tracker-theme`) are honored.
- Signed performance colours remain green (`>= 0`) and red (`< 0`); neutral amounts stay `#191919` (never `#D31710`).

## Applied
- **Date applied:** 2026-11-30
- **Changes:** Created `src/theme/lilly-glass.css` (`:root[data-theme='lilly']`), imported after `./index.css` in `src/main.tsx`, extended `App.tsx` theme switcher to `'lilly' | 'light' | 'dark'` with `'lilly'` as default, and styled header/dock pills, 48px `#D31710` pill buttons, `#FFFFFF` 20px borderless/shadowless cards, `#FBF5F4`/`#F9EEED` backgrounds, and `--font-display` serif headings.
- **Deliberate deviations:** `docs/lilly-theme.md` and `src/theme/lilly-glass.css` were not present in the workspace initially, so both were authored directly from the scraped spec.
