# TakaFlow 🌸

[![CI](https://github.com/MSI-Sakib-Suiiiii/Takaflow/actions/workflows/ci.yml/badge.svg)](https://github.com/MSI-Sakib-Suiiiii/Takaflow/actions/workflows/ci.yml)

An offline-first personal budget manager for Bangladeshi Taka (৳). Track Cash, Bank and mobile-banking wallets (bKash, Nagad), log expenses, income and transfers, set monthly category budgets, and see where your money goes, without an internet connection.

**[▶ Try the live demo](https://msi-sakib-suiiiii.github.io/Takaflow/)** (runs on sample data; anything you enter stays in your own browser)
· **[📱 Download the Android app](https://github.com/MSI-Sakib-Suiiiii/Takaflow/releases/latest)**

<p align="center">
  <img src="docs/screenshots/mobile-dashboard.png" width="200" alt="Dashboard on a phone" />
  <img src="docs/screenshots/mobile-quick-add.png" width="200" alt="Quick Add entry form" />
  <img src="docs/screenshots/mobile-budgets.png" width="200" alt="Monthly budgets with progress bars" />
  <img src="docs/screenshots/mobile-setter.png" width="200" alt="Income sources and wallets" />
</p>

<p align="center">
  <img src="docs/screenshots/desktop-dashboard.png" width="820" alt="Desktop dashboard with cash-flow and spending charts" />
</p>

## Features

- **Wallets:** Cash, Bank, Mobile Banking and Card, each with its own balance and colour theme
- **Quick Add:** expense, income or wallet-to-wallet transfer in a few taps, with +50/+100/+500/+1000 shortcuts
- **Budgets:** monthly limit per category, colour-coded safe / getting close / over limit
- **"Safe to Spend":** total balance minus what is still reserved for this month's budgets and loan payments
- **Loans:** record money you lend or borrow, and repayments. Each loan is tracked on its own (its own balance, plan and Pay back button), grouped by person. Loans always move money in and out of the Cash wallet, never a bank or card, and don't count as income or spending. Paying back more than is owed is refused.
- **Assistant model fallback:** uses your chosen Gemini model and switches to Flash-Lite automatically when its free limit runs out.
- **Reset everything:** start from zero (type RESET to confirm), with a backup export one tap away.
- **Old loans:** enter a loan from before you started tracking, with what was already repaid, without changing any wallet.
- **Repayment plans:** split a loan into monthly payments with optional flat interest. Paying extra lowers the remaining monthly payments; paying less carries the difference into next month. Safe to Spend only reserves what is due this month.
- **Monthly income sources:** tick tuition, allowance or freelance income once a month to credit it; it resets automatically each month
- **Charts:** 6-month income vs expense, and this month's spending by category
- **Ledger:** search and filter by type, category or wallet; edit any entry (amount, category, wallet, date, note, loan details and plans) or delete it, and balances follow
- **Voice assistant (Google Gemini):** say or type "lunch 180 from cash" or "paid Bikash 1000" (English or Bangla). Gemini turns it into entries using structured JSON output; each entry is checked against your real wallets, categories and loans and shown on a card, and nothing is saved until you confirm. Uses your own API key, kept on the device and never in backups. Optional: the rest of the app stays fully offline.
- **Backup:** export and import all data as `budget_backup.json`
- **Responsive:** sidebar on desktop, floating bottom bar on phones

## Tech stack

| | |
|---|---|
| UI | HTML, [Tailwind CSS](https://tailwindcss.com) v3 (compiled at build time, not the CDN) |
| Logic | Plain JavaScript, no framework |
| Charts | [Chart.js](https://www.chartjs.org) 4, bundled locally |
| Storage | `localStorage`, versioned schema with migrations |
| AI | [Gemini API](https://ai.google.dev) (`generateContent` with a JSON schema), called directly from the app with the user's own key; Android speech recognition / Web Speech API |
| Tests | Node's built-in test runner (`node:test`) |
| Android | [Capacitor](https://capacitorjs.com) 9 with the App, Filesystem, Share and Preferences plugins, plus community Speech Recognition |
| CI/CD | GitHub Actions: tests, build check, GitHub Pages deploy |

## Technical decisions

**Money is stored as integer poisha, not floating-point taka.**
`0.1 + 0.2` is `0.30000000000000004` in JavaScript, and those errors add up over months of transactions. Every amount is stored as a whole number of poisha (৳1 = 100 poisha) and only converted to taka for display.

**Wallet balances are derived, never stored.**
Each wallet keeps only an `openingBalance`. Its current balance is always `openingBalance + Σ(its transactions)`. An earlier version kept a running `balance` field and updated it on every add, delete and income tick. That allowed bugs where a deleted entry was reversed twice. With derived balances, the transaction list is the single source of truth, so deleting an entry *is* the reversal.

**"Ticked this month" is derived too.**
A monthly income source counts as received exactly when an income transaction linked to it (`sourceId`) exists for the current month. Unticking, deleting the entry in the ledger, and a new month starting all reset it correctly, with no separate flag to fall out of sync.

**Dates use the device's local time.**
`new Date().toISOString()` returns the UTC date. In Bangladesh (UTC+6), anything logged between midnight and 6 AM landed on the previous day, and on the 1st it landed in the previous month's budget. Dates are now built from local date parts, and a test runs with the clock frozen at 2 AM Dhaka time.

**Saved data is versioned and migrated, and never silently discarded.**
Data carries a `schemaVersion`. Version 1 data (floats, stored balances) is converted on load while keeping every wallet's balance exactly as the user last saw it. If saved data cannot be parsed, a copy is kept under a separate key and the user is warned, instead of it being overwritten.

**Offline-first, no runtime dependencies on the network.**
Tailwind is compiled to a small static stylesheet, and Chart.js and the Nunito font ship inside `www/`. That is what allows the planned Android build to run with no connection at all.

## Getting started

```sh
npm install
npm run build      # copy Chart.js + font into www/, compile www/css/styles.css
npm test           # run the test suite
```

Then open `www/index.html` in a browser.

| Script | What it does |
|---|---|
| `npm run build` | Copy vendor files and compile Tailwind CSS (minified) |
| `npm run watch:css` | Recompile CSS on every change while developing |
| `npm test` | Run the tests in `tests/` |
| `npm run screenshots` | Regenerate `docs/screenshots/` with a local Chrome/Edge |

Write Tailwind class names in full (`'bg-[#FF5E8E]'`, not `'bg-' + color`) so the compiler can find them.

## Android app

TakaFlow runs as a native Android app through [Capacitor](https://capacitorjs.com) 9. The same `www/` files are packaged into the APK, so it works fully offline.

Requirements: Node 24+ and Android Studio (for the Android SDK and its bundled JDK). Gradle downloads the Java 21 toolchain some plugins need automatically.

```sh
npm run android:run    # build, sync and install on a connected phone (USB or Wi-Fi debugging)
npm run android:open   # build, sync and open the project in Android Studio
```

On Android:

- **Export** writes `budget_backup.json` and opens the Android Share sheet, so you can save it to Drive, WhatsApp or Files. Browsers get a normal download instead.
- **Storage:** every save also goes to native storage (`@capacitor/preferences`, i.e. Android SharedPreferences), because the WebView's localStorage is written to disk lazily and recent changes could be lost when the app was closed. At startup the app compares both copies and keeps the newer one.
- **Back button** closes an open pop-up, then returns to the dashboard, and exits only from the dashboard.
- The layout respects the status bar and gesture bar (edge-to-edge with safe-area insets).

The plugins (App, Filesystem, Share, Preferences, SpeechRecognition) are registered at runtime with `Capacitor.registerPlugin()`, because the app has no JavaScript bundler.

**Release builds** are signed when `android/keystore.properties` exists (git-ignored; see the comment in `android/app/build.gradle`). The signing key itself is kept outside the repository. Build with `cd android && gradlew assembleRelease`.

## Project layout

```
www/                 The app: index.html, js/app.js, built css/, vendor/, fonts/
src/input.css        CSS source (Tailwind directives + custom styles)
tests/               Test harness (runs app.js in Node with a fake DOM and clock) + tests
scripts/             Vendor copy and screenshot scripts
docs/screenshots/    Images used in this README
.github/workflows/   CI and GitHub Pages deployment
```

## Roadmap

- [x] Fix money logic: integer poisha, derived balances, local dates, safe data loading
- [x] Offline build with no CDN dependencies
- [x] Automated tests, CI and live demo
- [x] Android app with Capacitor, with export through the Android Share sheet (tested on a Galaxy A35, Android 16)
- [x] Signed release APK on GitHub Releases
- [x] Edit wallets: rename, adjust balance, delete
- [x] Loans and lending, settled in cash
- [x] Monthly repayment plans with interest
- [x] Track and repay each loan separately
- [x] Voice assistant with Gemini (confirm before saving)
- [ ] Google Drive auto-backup (`drive.file` scope) with restore on reinstall
- [x] Edit any saved entry, including loans and payments
- [ ] Delete budgets, custom categories
