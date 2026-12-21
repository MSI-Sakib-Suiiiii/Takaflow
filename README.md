# TakaFlow

A personal, offline-first budget manager in Bangladeshi Taka (৳): wallets, transactions, monthly budgets and recurring income sources. Data stays on the device (localStorage) with JSON export/import.

Goal: run as an Android app (via Capacitor) that works without internet.

## Project layout

| Path | What it is |
|---|---|
| `www/` | The app: `index.html`, `js/app.js`, generated `css/styles.css`, local Chart.js and fonts |
| `src/input.css` | CSS source (Tailwind directives + custom styles). Edit this, not `www/css/styles.css` |
| `tailwind.config.js` | Theme colours and font |
| `scripts/copy-vendor.js` | Copies Chart.js and the Nunito font from `node_modules` into `www/` |

## Setup

```sh
npm install
npm run build      # copy vendor files + build www/css/styles.css
```

Then open `www/index.html` in a browser.

While editing, run `npm run watch:css` so new Tailwind classes are picked up. Write class names in full (`'bg-[#FF5E8E]'`, not `'bg-' + color`) so Tailwind can find them.

## Data model notes

- Money is stored as whole **poisha** (৳1 = 100) to avoid rounding errors.
- Wallet balances are **derived**: `openingBalance` + the wallet's transactions.
- Dates use the device's local time, not UTC.
- Saved data carries `schemaVersion` (currently 2). Older v1 data is migrated on load.

## Roadmap

1. ~~Offline build, split into HTML/CSS/JS~~
2. Android app with Capacitor, export/import through the Android Share sheet
3. Google Drive auto-backup (`drive.file` scope) with restore on reinstall
