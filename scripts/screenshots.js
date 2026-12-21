// Regenerates the README screenshots in docs/screenshots/ from www/index.html
// using the demo data. Needs a locally installed Chrome or Edge.
// Run with: npm run screenshots   (set CHROME_PATH to use another browser)
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const puppeteer = require('puppeteer-core');

const root = path.join(__dirname, '..');
const outDir = path.join(root, 'docs', 'screenshots');
const appUrl = pathToFileURL(path.join(root, 'www', 'index.html')).href;

function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium'
  ].filter(Boolean);
  const found = candidates.find(p => fs.existsSync(p));
  if (!found) throw new Error('No Chrome/Edge found. Set CHROME_PATH to your browser executable.');
  return found;
}

const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const DESKTOP = { width: 1440, height: 900, deviceScaleFactor: 1 };

// [file name, viewport, code to run in the page before the shot]
const SHOTS = [
  ['mobile-dashboard.png', PHONE, ''],
  ['mobile-budgets.png', PHONE, "switchView('budgets')"],
  ['mobile-setter.png', PHONE, "switchView('setter')"],
  ['mobile-quick-add.png', PHONE, 'openQuickAdd()'],
  ['desktop-dashboard.png', DESKTOP, '']
];

const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await puppeteer.launch({ executablePath: findBrowser(), headless: true });
  try {
    for (const [file, viewport, action] of SHOTS) {
      const page = await browser.newPage();
      await page.setViewport(viewport);
      await page.goto(appUrl, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready);
      if (action) await page.evaluate(action);
      await wait(1200); // let chart and pop-in animations finish
      await page.screenshot({ path: path.join(outDir, file) });
      await page.close();
      console.log(`saved docs/screenshots/${file}`);
    }
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err.message); process.exit(1); });
