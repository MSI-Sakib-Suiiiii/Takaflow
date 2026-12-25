// Loads the real www/js/app.js inside Node with a minimal fake DOM, fake
// localStorage and an optional frozen clock, so the money logic can be tested
// exactly as it ships.
const fs = require('fs');
const path = require('path');

// All date logic is tested in Bangladesh time (UTC+6), where the old
// toISOString() bug showed up between 00:00 and 06:00.
process.env.TZ = 'Asia/Dhaka';

const APP_SRC = fs.readFileSync(path.join(__dirname, '..', 'www', 'js', 'app.js'), 'utf8');

const EXPORTS = [
  'getBalances', 'formatBDT', 'toPoisha', 'toTaka', 'localDateStr', 'getCurrentMonthStr',
  'toggleIncomeSourceTick', 'deleteTransaction', 'getSourceTxForMonth',
  'openQuickAdd', 'setQuickType', 'selectWallet', 'selectToWallet', 'submitQuickAdd',
  'openBudgetModal', 'submitBudget', 'normalizeState',
  'getWallet', 'getCashWallet', 'updateWalletDetails', 'adjustWalletBalance', 'deleteWallet',
  'syncWithNativeStorage', 'saveState',
  'addLoanEntry', 'getLoanPlanStatus', 'getLoanSummary', 'getLoanCashWallet', 'openLoanModal', 'setLoanAction', 'submitLoan', 'renderDashboard',
  'updateTransaction', 'openEditTx', 'submitEditTx', 'callGemini', 'openAssistant', 'listenSession', 'speechAlternatives', 'toggleListening', 'normalizeAiAction', 'saveAiDrafts', 'buildAiContext', 'exportJsonBackup', 'openResetAll', 'updateResetAllButton', 'confirmResetAll'
];

// A Date class whose "now" is frozen at `iso`; explicit constructor args still work.
function frozenDate(iso) {
  const fixed = new Date(iso).getTime();
  return class FrozenDate extends Date {
    constructor(...args) { super(...(args.length ? args : [fixed])); }
    static now() { return fixed; }
  };
}

function makeElement() {
  return {
    classList: (() => {
      const set = new Set();
      return {
        add: (...c) => c.forEach(x => set.add(x)),
        remove: (...c) => c.forEach(x => set.delete(x)),
        toggle: (c, force) => { const on = force === undefined ? !set.has(c) : Boolean(force); on ? set.add(c) : set.delete(c); return on; },
        contains: c => set.has(c)
      };
    })(),
    dataset: {}, value: '', textContent: '', innerHTML: '', className: '',
    options: [], selectedIndex: 0,
    getContext() { return {}; }
  };
}

// A fake Capacitor runtime for "running inside the Android app".
// `prefs` backs the native Preferences plugin (share it to simulate a reload).
// `speech`: what the fake recognizer hears, one item per start(): a list of
// guesses, [] for silence, or an Error.
function fakeCapacitor(prefs, speech = []) {
  const plugins = {
    SpeechRecognition: {
      available: async () => ({ available: true }),
      checkPermissions: async () => ({ speechRecognition: 'granted' }),
      requestPermissions: async () => ({ speechRecognition: 'granted' }),
      start: async () => {
        const next = speech.length ? speech.shift() : [];
        if (next instanceof Error) throw next;
        return { matches: next };
      },
      stop: async () => {}
    },
    App: { addListener: async () => ({ remove() {} }), exitApp: async () => {} },
    Filesystem: {},
    Share: {},
    Preferences: {
      get: async ({ key }) => ({ value: Object.prototype.hasOwnProperty.call(prefs, key) ? prefs[key] : null }),
      set: async ({ key, value }) => { prefs[key] = value; }
    }
  };
  return { isNativePlatform: () => true, registerPlugin: name => plugins[name] };
}

/**
 * @param {object} [opts]
 * @param {object} [opts.storage] backing object for localStorage (share it to simulate a reload)
 * @param {string} [opts.now] ISO time to freeze the clock at
 * @param {object} [opts.nativePrefs] if given, run "inside the Android app" with this
 *                                     object as native Preferences storage
 */
function loadApp({ storage = {}, now, nativePrefs, speech, fetch = async () => { throw new Error('offline'); } } = {}) {
  const elements = {};
  const document = {
    readyState: 'complete',
    getElementById: id => (elements[id] ||= makeElement()),
    querySelectorAll: () => [],
    addEventListener() {},
    createElement: makeElement,
    body: { appendChild() {} }
  };
  const localStorage = {
    getItem: k => (Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null),
    setItem: (k, v) => { storage[k] = String(v); }
  };
  const window = { crypto: globalThis.crypto, scrollTo() {} };
  if (nativePrefs) window.Capacitor = fakeCapacitor(nativePrefs, speech);
  const noTimer = () => 0; // keep tests fast: no debounce/toast timers

  const factory = new Function(
    'document', 'window', 'localStorage', 'Date', 'setTimeout', 'clearTimeout', 'fetch',
    `${APP_SRC}\nreturn { getState: () => state, getStartupWarning: () => startupWarning, getAiLang: () => aiSettings.lang, getAiKey: () => aiSettings.apiKey, getDoc: () => document, ${EXPORTS.join(', ')} };`
  );
  const app = factory(document, window, localStorage, now ? frozenDate(now) : Date, noTimer, noTimer, fetch);
  return { app, elements, storage };
}

const submitEvent = { preventDefault() {} };

module.exports = { loadApp, submitEvent, STORAGE_KEY: 'takaflow_sweet_v1' };
