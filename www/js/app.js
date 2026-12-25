const STORAGE_KEY = 'takaflow_sweet_v1';

const CATEGORY_META = {
  'Food':      { emoji: '🍔', grad: 'from-[#FF5E8E] to-[#FF9F43]', type: 'expense', color: '#FF5E8E' },
  'Transport': { emoji: '🚗', grad: 'from-[#3B82F6] to-[#06B6D4]', type: 'expense', color: '#3B82F6' },
  'Shopping':  { emoji: '🛍️', grad: 'from-[#EC4899] to-[#8B5CF6]', type: 'expense', color: '#8B5CF6' },
  'Bills':     { emoji: '💡', grad: 'from-[#FFC312] to-[#FF9F43]', type: 'expense', color: '#FFC312' },
  'Study':     { emoji: '📚', grad: 'from-[#8B5CF6] to-[#6366F1]', type: 'expense', color: '#6366F1' },
  'Salary':    { emoji: '💼', grad: 'from-[#2ED573] to-[#10B981]', type: 'income',  color: '#2ED573' },
  'Tutoring':  { emoji: '🧑‍🏫', grad: 'from-[#3B82F6] to-[#8B5CF6]', type: 'income',  color: '#06B6D4' },
  'Gift':      { emoji: '🎁', grad: 'from-[#FF5E8E] to-[#FFC312]', type: 'income',  color: '#FF9F43' },
  'Transfer':  { emoji: '🔄', grad: 'from-[#6366F1] to-[#3B82F6]', type: 'transfer', color: '#64748B' },
  // Corrects a wallet to its real balance. Not income or spending, so charts and budgets ignore it.
  'Adjustment': { emoji: '⚖️', grad: 'from-[#94A3B8] to-[#8B5CF6]', type: 'adjustment', color: '#8B5CF6' },
  // Money lent to or borrowed from a person. Moves cash only; not income or spending.
  'Loan':      { emoji: '🤝', grad: 'from-[#14B8A6] to-[#3B82F6]', type: 'loan', color: '#14B8A6' }
};

// Loan entries always go through the Cash wallet. sign = effect on cash;
// owed = effect on what the person owes you (negative: what you owe them).
const LOAN_ACTIONS = {
  lend:    { label: 'Lent to',       short: 'Lend',     sign: -1, owed: +1, emoji: '📤' },
  borrow:  { label: 'Borrowed from', short: 'Borrow',   sign: +1, owed: -1, emoji: '📥' },
  collect: { label: 'Got back from', short: 'Got back', sign: +1, owed: -1, emoji: '💰' },
  repay:   { label: 'Paid back to',  short: 'Pay back', sign: -1, owed: +1, emoji: '✅' }
};

const EXPENSE_CATS = Object.keys(CATEGORY_META).filter(k => CATEGORY_META[k].type === 'expense');
const INCOME_CATS = Object.keys(CATEGORY_META).filter(k => CATEGORY_META[k].type === 'income');

let quickAddType = 'expense';
let selectedCategory = 'Food';
let selectedWalletId = null;
let selectedToWalletId = null;
let txTypeFilter = 'all';
let cashFlowChart = null;
let categoryChart = null;
let autoBackupTimer = null;

// Schema v2: all money is stored as whole poisha (৳1 = 100 poisha) to avoid
// floating-point drift, and wallet balances are derived from transactions.
const SCHEMA_VERSION = 2;

// ---- Local-time dates (toISOString() is UTC and is wrong 00:00–06:00 in BD) ----
function pad2(n) { return String(n).padStart(2, '0'); }
function localDateStr(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
function getCurrentMonthStr() {
  return localDateStr().slice(0, 7);
}

// ---- Money helpers ----
function toPoisha(taka) {
  const n = parseFloat(taka);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}
function toTaka(poisha) {
  return (Number(poisha) || 0) / 100;
}

function newId(prefix) {
  const rand = (window.crypto && crypto.randomUUID)
    ? crypto.randomUUID()
    : Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  return `${prefix}-${rand}`;
}

// Net effect (in poisha) of a list of transactions on each wallet id.
function computeNetFlows(txs) {
  const net = {};
  const add = (id, v) => { if (id) net[id] = (net[id] || 0) + v; };
  txs.forEach(t => {
    const a = Number(t.amount) || 0;
    if (t.type === 'income') add(t.walletId, a);
    else if (t.type === 'expense') add(t.walletId, -a);
    else if (t.type === 'transfer') { add(t.walletId, -a); add(t.toWalletId, a); }
    else if (t.type === 'adjustment') add(t.walletId, a); // signed: + adds, − removes
    else if (t.type === 'loan' && LOAN_ACTIONS[t.loanAction]) add(t.walletId, LOAN_ACTIONS[t.loanAction].sign * a);
  });
  return net;
}

// Balance = opening balance + every transaction touching the wallet.
function getBalances() {
  const net = computeNetFlows(state.transactions);
  const out = {};
  state.wallets.forEach(w => { out[w.id] = (Number(w.openingBalance) || 0) + (net[w.id] || 0); });
  return out;
}

function getDefaultIncomeSources() {
  const P = toPoisha;
  return [
    { id: 'is-1', name: 'Allowance / Family Support', amount: P(10000), emoji: '🎁', grad: 'from-[#FF5E8E] to-[#FF9F43]' },
    { id: 'is-2', name: 'Tuition Income',             amount: P(8500),  emoji: '🧑‍🏫', grad: 'from-[#3B82F6] to-[#8B5CF6]' },
    { id: 'is-3', name: 'Freelance / Side Gig',       amount: P(6000),  emoji: '💻', grad: 'from-[#2ED573] to-[#10B981]' }
  ];
}

function getDefaultState() {
  const P = toPoisha;
  const ym = getCurrentMonthStr();
  const now = new Date();
  const m1 = localDateStr(new Date(now.getFullYear(), now.getMonth() - 1, 12));
  const m2 = localDateStr(new Date(now.getFullYear(), now.getMonth() - 2, 14));

  return {
    schemaVersion: SCHEMA_VERSION,
    lastUpdated: new Date().toISOString(),
    settings: {
      currency: 'BDT',
      autoBackupEnabled: true,
      driveConnected: false
    },
    categories: Object.keys(CATEGORY_META),
    // openingBalance = balance before any logged transaction; current balance is derived.
    wallets: [
      { id: 'w-cash',  name: 'Cash',  emoji: '💵', type: 'Cash',           openingBalance: P(3000),  grad: 'from-[#2ED573] to-[#14B8A6]' },
      { id: 'w-bank',  name: 'Bank',  emoji: '🏦', type: 'Bank',           openingBalance: P(20000), grad: 'from-[#3B82F6] to-[#6366F1]' },
      { id: 'w-bkash', name: 'bKash', emoji: '📱', type: 'Mobile Banking', openingBalance: P(2000),  grad: 'from-[#FF5E8E] to-[#EC4899]' }
    ],
    incomeSources: getDefaultIncomeSources(),
    budgets: [
      { category: 'Food',      limit: P(6500) },
      { category: 'Transport', limit: P(3500) },
      { category: 'Shopping',  limit: P(4000) },
      { category: 'Bills',     limit: P(5000) },
      { category: 'Study',     limit: P(2500) }
    ],
    transactions: [
      { id: 'tx-1',  type: 'income',   amount: P(38000), category: 'Salary',    walletId: 'w-bank',  toWalletId: null,      note: 'Monthly salary',         date: `${ym}-01` },
      { id: 'tx-2',  type: 'transfer', amount: P(6000),  category: 'Transfer',  walletId: 'w-bank',  toWalletId: 'w-bkash', note: 'Top up bKash',           date: `${ym}-02` },
      { id: 'tx-3',  type: 'expense',  amount: P(1450),  category: 'Food',      walletId: 'w-bkash', toWalletId: null,      note: 'Burger & iced coffee',   date: `${ym}-04` },
      { id: 'tx-4',  type: 'expense',  amount: P(2200),  category: 'Transport', walletId: 'w-cash',  toWalletId: null,      note: 'Daily commute',          date: `${ym}-06` },
      { id: 'tx-5',  type: 'expense',  amount: P(4600),  category: 'Bills',     walletId: 'w-bkash', toWalletId: null,      note: 'Internet & electricity', date: `${ym}-08` },
      { id: 'tx-6',  type: 'income',   amount: P(8500),  category: 'Tutoring',  walletId: 'w-cash',  toWalletId: null,      note: 'Math tuition batch',     date: `${ym}-10` },
      { id: 'tx-7',  type: 'expense',  amount: P(4300),  category: 'Shopping',  walletId: 'w-bank',  toWalletId: null,      note: 'Cozy hoodie & sneakers', date: `${ym}-12` },
      { id: 'tx-8',  type: 'expense',  amount: P(1200),  category: 'Study',     walletId: 'w-cash',  toWalletId: null,      note: 'Books & stationery',     date: `${ym}-15` },
      { id: 'tx-9',  type: 'income',   amount: P(36000), category: 'Salary',    walletId: 'w-bank',  toWalletId: null,      note: 'Last month salary',      date: m1 },
      { id: 'tx-10', type: 'expense',  amount: P(22400), category: 'Bills',     walletId: 'w-bank',  toWalletId: null,      note: 'Last month total',       date: m1 },
      { id: 'tx-11', type: 'income',   amount: P(34000), category: 'Salary',    walletId: 'w-bank',  toWalletId: null,      note: '2 months ago salary',    date: m2 },
      { id: 'tx-12', type: 'expense',  amount: P(19800), category: 'Food',      walletId: 'w-bank',  toWalletId: null,      note: '2 months ago spend',     date: m2 }
    ]
  };
}

// A fresh start: no entries, budgets or income sources; the three starter
// wallets stay, at ৳0, so loans still have a Cash wallet.
function getEmptyState() {
  const s = getDefaultState();
  s.wallets.forEach(w => { w.openingBalance = 0; });
  s.incomeSources = [];
  s.budgets = [];
  s.transactions = [];
  return s;
}

// v1 stored taka as floats, kept a mutable wallet.balance, and tracked income
// ticks with lastCreditedMonth/lastTxId. Convert in place, keeping each
// wallet's current balance exactly as the user last saw it.
function migrateV1ToV2(raw) {
  const txs = Array.isArray(raw.transactions) ? raw.transactions : [];
  txs.forEach(t => { t.amount = toPoisha(t.amount); });

  if (Array.isArray(raw.budgets)) raw.budgets.forEach(b => { b.limit = toPoisha(b.limit); });

  if (Array.isArray(raw.incomeSources)) {
    raw.incomeSources.forEach(s => {
      s.amount = toPoisha(s.amount);
      if (s.lastTxId) {
        const tx = txs.find(t => t.id === s.lastTxId);
        if (tx) tx.sourceId = s.id;
      }
      delete s.lastCreditedMonth;
      delete s.lastTxId;
    });
  }

  if (Array.isArray(raw.wallets)) {
    const net = computeNetFlows(txs);
    raw.wallets.forEach(w => {
      w.openingBalance = toPoisha(w.balance) - (net[w.id] || 0);
      delete w.balance;
    });
  }
}

function normalizeState(raw) {
  const def = getDefaultState();
  if (!raw || typeof raw !== 'object') return def;
  if ((Number(raw.schemaVersion) || 1) < 2) migrateV1ToV2(raw);

  const safe = {
    schemaVersion: SCHEMA_VERSION,
    lastUpdated: raw.lastUpdated || new Date().toISOString(),
    settings: Object.assign({}, def.settings, raw.settings || {}),
    categories: Array.isArray(raw.categories) && raw.categories.length ? raw.categories : def.categories,
    wallets: Array.isArray(raw.wallets) && raw.wallets.length ? raw.wallets : def.wallets,
    incomeSources: Array.isArray(raw.incomeSources) ? raw.incomeSources : def.incomeSources,
    budgets: Array.isArray(raw.budgets) ? raw.budgets : def.budgets,
    transactions: Array.isArray(raw.transactions) ? raw.transactions : def.transactions
  };
  // Money must always be whole poisha.
  safe.wallets.forEach(w => { w.openingBalance = Math.round(Number(w.openingBalance) || 0); });
  safe.transactions.forEach(t => { t.amount = Math.round(Number(t.amount) || 0); });
  safe.budgets.forEach(b => { b.limit = Math.round(Number(b.limit) || 0); });
  safe.incomeSources.forEach(s => { s.amount = Math.round(Number(s.amount) || 0); });
  return safe;
}

// ---- Android app (Capacitor) ----------------------------------------------
// vendor/capacitor.js defines window.Capacitor. Inside the Android app it
// reports a native platform and registerPlugin() connects to the native
// plugins; in a normal browser (e.g. the GitHub Pages demo) this stays null
// and the web fallbacks are used.
const NativePlugins = (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform())
  ? {
      App: window.Capacitor.registerPlugin('App'),
      Filesystem: window.Capacitor.registerPlugin('Filesystem'),
      Share: window.Capacitor.registerPlugin('Share'),
      Preferences: window.Capacitor.registerPlugin('Preferences'),
      SpeechRecognition: window.Capacitor.registerPlugin('SpeechRecognition')
    }
  : null;

// ---- Storage --------------------------------------------------------------
// In a browser, data lives in localStorage. In the Android app it is ALSO
// written to native storage (Preferences = Android SharedPreferences), because
// the WebView writes localStorage to disk lazily, a few seconds later, so
// changes could be lost when the app was closed right after making them.
// Native storage is the source of truth on Android; see syncWithNativeStorage().

function writeNativeStorage(json) {
  if (!NativePlugins) return;
  NativePlugins.Preferences.set({ key: STORAGE_KEY, value: json }).catch(err => {
    console.error('Native save failed', err);
    showToast('Could not save to phone storage! Export a backup now.', true);
  });
}

// Returns true if the write succeeded.
function writeStorage(s) {
  const json = JSON.stringify(s);
  writeNativeStorage(json);
  try {
    localStorage.setItem(STORAGE_KEY, json);
    return true;
  } catch (err) {
    return Boolean(NativePlugins); // native storage still has it
  }
}

let startupWarning = null;
// True when localStorage had no usable data at startup and demo data was
// loaded instead; native storage (if any) must then win.
let loadedDefaultState = false;

function loadState() {
  let raw = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch (err) {
    startupWarning = 'Browser storage is blocked, so changes will not be saved!';
    loadedDefaultState = true;
    return getDefaultState();
  }
  if (!raw) {
    // Don't write anything yet: on Android, real data may still be in native
    // storage, and writing demo data here would overwrite it.
    loadedDefaultState = true;
    return getDefaultState();
  }
  try {
    return normalizeState(JSON.parse(raw));
  } catch (err) {
    // Never silently overwrite unreadable data: keep a copy for recovery.
    try { localStorage.setItem(`${STORAGE_KEY}_corrupt_${Date.now()}`, raw); } catch (e) {}
    startupWarning = 'Saved data was unreadable. A copy was kept and demo data loaded.';
    loadedDefaultState = true;
    return getDefaultState();
  }
}

// Android only: reconcile with native storage at startup.
// - Native has data and localStorage lost it (or is older) -> restore native.
// - localStorage is newer (e.g. data saved before this version) -> copy it to native.
async function syncWithNativeStorage() {
  if (!NativePlugins) {
    if (loadedDefaultState) writeStorage(state); // browser first run: keep the demo data
    return 'web';
  }
  try {
    const { value } = await NativePlugins.Preferences.get({ key: STORAGE_KEY });
    if (!value) {
      writeStorage(state);
      return 'seeded-native';
    }
    const nativeState = normalizeState(JSON.parse(value));
    const nativeTime = Date.parse(nativeState.lastUpdated) || 0;
    const localTime = Date.parse(state.lastUpdated) || 0;
    if (loadedDefaultState || nativeTime > localTime) {
      state = nativeState;
      loadedDefaultState = false;
      try { localStorage.setItem(STORAGE_KEY, value); } catch (e) {}
      renderAll();
      return 'restored-native';
    }
    if (localTime > nativeTime) {
      writeNativeStorage(JSON.stringify(state));
      return 'updated-native';
    }
    return 'in-sync';
  } catch (err) {
    console.error('Native storage sync failed', err);
    return 'error';
  }
}

let state = loadState();

// While a save error is on screen, ordinary success toasts must not hide it.
let errorToastUntil = 0;

function saveState() {
  state.lastUpdated = new Date().toISOString();
  const ok = writeStorage(state);
  triggerDebouncedBackup();
  renderAll();
  if (!ok) {
    showToast('Could not save! Storage is full or blocked. Export a backup now.', true);
    errorToastUntil = Date.now() + 2800;
  }
  return ok;
}

// =========================================================================
// HELPERS
// =========================================================================
function escapeHTML(str) {
  return String(str || '').replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
}

// Takes poisha. Shows paisa only when present: ৳1,250 or ৳10.50
function formatBDT(poisha) {
  const p = Math.round(Number(poisha) || 0);
  const hasFraction = p % 100 !== 0;
  const text = (Math.abs(p) / 100).toLocaleString('en-IN', {
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: 2
  });
  return (p < 0 ? '−৳' : '৳') + text;
}

function getWallet(id) {
  return state.wallets.find(w => w.id === id);
}

function getCashWallet() {
  return state.wallets.find(w => String(w.name).toLowerCase() === 'cash') || state.wallets[0];
}

// ---- Loans ----------------------------------------------------------------
// The wallet loans use: one named "Cash" or of type Cash. Never a bank or card.
function getLoanCashWallet() {
  return state.wallets.find(w => String(w.name).trim().toLowerCase() === 'cash')
    || state.wallets.find(w => w.type === 'Cash')
    || null;
}

function personKey(name) {
  return String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

// What a loan entry adds to the debt: the cash that moved plus any interest.
function loanOwedAmount(t) {
  return (Number(t.amount) || 0) + (Number(t.interest) || 0);
}

function addMonths(ym, n) {
  const [y, m] = String(ym).split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

// Each borrow/lend entry is its own loan, with its own balance and plan.
// A payment (repay/collect) belongs to one loan through loanId. Payments saved
// before loans were tracked one by one have no loanId: they pay off that
// person's oldest open loan first.
function getLoans() {
  const loans = [], byId = {};
  state.transactions.forEach(t => {
    if (t.type !== 'loan' || !(t.loanAction === 'borrow' || t.loanAction === 'lend')) return;
    const l = {
      id: t.id, tx: t, person: String(t.person || '').trim(), key: personKey(t.person),
      direction: t.loanAction === 'borrow' ? 'owe' : 'owed',
      payAction: t.loanAction === 'borrow' ? 'repay' : 'collect',
      amount: Number(t.amount) || 0, interest: Number(t.interest) || 0,
      total: loanOwedAmount(t), date: String(t.date), payments: [],
      // Old loans: what was repaid before the loan was entered (no cash effect).
      paidBefore: Math.max(0, Number(t.paidBefore) || 0), old: Boolean(t.noCash)
    };
    l.paid = l.paidBefore;
    loans.push(l);
    byId[l.id] = l;
  });
  const oldestFirst = [...loans].sort((a, b) => a.date.localeCompare(b.date));
  const pay = (l, t, amount) => { l.payments.push({ tx: t, amount, date: String(t.date) }); l.paid += amount; };
  const unlinked = [];
  state.transactions.forEach(t => {
    if (t.type !== 'loan' || !(t.loanAction === 'repay' || t.loanAction === 'collect')) return;
    const l = t.loanId && byId[t.loanId];
    if (l && l.payAction === t.loanAction) pay(l, t, Number(t.amount) || 0);
    else unlinked.push(t);
  });
  unlinked.sort((a, b) => String(a.date).localeCompare(String(b.date))).forEach(t => {
    let left = Number(t.amount) || 0;
    const mine = oldestFirst.filter(l => l.key === personKey(t.person) && l.payAction === t.loanAction);
    for (const l of mine) {
      if (left <= 0) break;
      const part = Math.min(left, l.total - l.paid);
      if (part > 0) { pay(l, t, part); left -= part; }
    }
    if (left > 0 && mine.length) pay(mine[mine.length - 1], t, left);
  });
  loans.forEach(l => {
    l.payments.sort((a, b) => a.date.localeCompare(b.date));
    l.remaining = Math.max(0, l.total - l.paid);
    l.open = l.remaining > 0;
    l.plan = l.tx.plan ? computePlanStatus(l) : null;
  });
  return loans;
}

// Monthly plan of one loan, worked out month by month from its first payment
// month: paying more than is due spreads the extra over the remaining months
// (smaller payments); paying less carries the shortfall into next month.
function computePlanStatus(loan, nowYm = getCurrentMonthStr()) {
  const planTx = loan.tx;
  const N = Math.max(1, Math.round(Number(planTx.plan.months) || 1));
  const start = /^\d{4}-\d{2}$/.test(planTx.plan.startMonth || '') ? planTx.plan.startMonth : addMonths(String(planTx.date).slice(0, 7), 1);
  const paidIn = test => loan.payments.filter(x => test(x.date.slice(0, 7))).reduce((s, x) => s + x.amount, 0);
  // An old loan's plan covers what was still owed when it was entered.
  const total = Math.max(0, loan.total - (loan.paidBefore || 0));
  const base = {
    loanId: loan.id, direction: loan.direction, payAction: loan.payAction, total, months: N, startMonth: start,
    interest: loan.interest, interestPct: Number(planTx.plan.interestPct) || 0
  };

  let remaining = total, perMonth = total / N, arrears = 0;
  for (let k = 0; k < N; k++) {
    const m = addMonths(start, k);
    const isLast = k === N - 1;
    const due = isLast ? remaining : Math.min(remaining, Math.round(perMonth + arrears));
    // Payments made before the first payment month count toward the first month.
    const paid = paidIn(x => x === m || (k === 0 && x < start));
    if (nowYm < start || m === nowYm) {
      const after = remaining - paid;
      const monthsAfter = N - k - 1;
      const nextPerMonth = monthsAfter > 0
        ? (paid >= due ? Math.round(Math.max(0, after) / monthsAfter) : Math.round(perMonth))
        : 0;
      return Object.assign(base, {
        state: after <= 0 ? 'done' : (nowYm < start ? 'upcoming' : 'active'),
        month: m, monthNumber: k + 1, monthsLeft: N - k,
        due, paid, leftThisMonth: Math.max(0, due - paid),
        remaining: Math.max(0, after), nextPerMonth
      });
    }
    remaining -= paid;
    if (remaining <= 0) return Object.assign(base, { state: 'done', remaining: 0, due: 0, paid: 0, leftThisMonth: 0, monthsLeft: 0, nextPerMonth: 0 });
    if (paid >= due) {
      arrears = 0;
      if (paid > due && !isLast) perMonth = remaining / (N - k - 1);
    } else {
      arrears = due - paid;
    }
  }
  // Past the last month: everything still unpaid is due now.
  const end = addMonths(start, N - 1);
  remaining -= paidIn(x => x > end && x < nowYm);
  const paidNow = paidIn(x => x === nowYm);
  const after = remaining - paidNow;
  return Object.assign(base, {
    state: after <= 0 ? 'done' : 'overdue', month: nowYm, monthsLeft: 0,
    due: Math.max(0, remaining), paid: paidNow, leftThisMonth: Math.max(0, after),
    remaining: Math.max(0, after), nextPerMonth: 0
  });
}

// Plan of a loan (by id), or of a person's latest loan with a plan (by name).
function getLoanPlanStatus(ref, nowYm = getCurrentMonthStr()) {
  const loans = getLoans();
  const loan = loans.find(l => l.id === ref)
    || [...loans].reverse().find(l => l.key === personKey(ref) && l.tx.plan);
  return loan && loan.tx.plan ? computePlanStatus(loan, nowYm) : null;
}

// What is still to pay (or get) on a loan this month: the unpaid part of this
// month's plan payment, or everything left when the loan has no plan.
function loanDueThisMonth(l) {
  if (!l.open) return 0;
  if (!l.plan) return l.remaining;
  return l.plan.state === 'done' ? 0 : Math.min(l.remaining, l.plan.leftThisMonth);
}

// Per person: net > 0 means they owe you, net < 0 means you owe them.
function getLoanSummary() {
  const loans = getLoans();
  const people = {};
  state.transactions.forEach(t => {
    if (t.type !== 'loan' || !LOAN_ACTIONS[t.loanAction]) return;
    const key = personKey(t.person);
    if (!key) return;
    const p = people[key] || (people[key] = { key, name: String(t.person).trim(), net: 0, lastDate: '', entries: [], loans: [] });
    p.entries.push(t);
    if (String(t.date) > p.lastDate) p.lastDate = String(t.date);
  });
  loans.forEach(l => {
    const p = people[l.key];
    if (!p) return;
    p.loans.push(l);
    p.net += (l.direction === 'owed' ? 1 : -1) * l.remaining;
  });
  const list = Object.values(people).sort((a, b) =>
    (b.net !== 0) - (a.net !== 0) || b.lastDate.localeCompare(a.lastDate));
  const owe = loans.filter(l => l.open && l.direction === 'owe');
  const owed = loans.filter(l => l.open && l.direction === 'owed');
  const planned = (ls) => ls.filter(l => l.plan && (l.plan.state === 'active' || l.plan.state === 'overdue'))
    .reduce((s, l) => s + loanDueThisMonth(l), 0);
  return {
    people: list,
    loans,
    toCollect: owed.reduce((s, l) => s + l.remaining, 0),
    toRepay: owe.reduce((s, l) => s + l.remaining, 0),
    repayThisMonth: owe.reduce((s, l) => s + loanDueThisMonth(l), 0),
    planDueThisMonth: planned(owe),
    planExpectThisMonth: planned(owed)
  };
}

// Records a loan entry on the Cash wallet. Returns { ok, error }.
// A payment (repay/collect) goes to loanId; without one, the person must have
// exactly one open loan in that direction.
// old = true records a loan from before tracking: it never changes a wallet,
// and paidBefore is what had already been repaid on it.
function addLoanEntry({ action, person, amount, note = '', date = localDateStr(), plan = null, loanId = null, old = false, paidBefore = 0 }) {
  const a = LOAN_ACTIONS[action];
  if (!a) return { ok: false, error: 'Pick lend, borrow, got back or pay back.' };
  amount = Math.round(Number(amount) || 0);
  if (amount <= 0) return { ok: false, error: 'Enter an amount above ৳0.' };
  const isOld = Boolean(old) && (action === 'borrow' || action === 'lend');
  const cash = getLoanCashWallet();
  if (!cash && !isOld) return { ok: false, error: 'Loans use your Cash wallet. Add a wallet named Cash first.' };

  let name = String(person || '').trim().replace(/\s+/g, ' ');
  let loan = null;
  const isPayment = action === 'repay' || action === 'collect';
  if (isPayment) {
    const loans = getLoans();
    if (loanId) {
      loan = loans.find(l => l.id === loanId);
      if (!loan || loan.payAction !== action) return { ok: false, error: 'That loan no longer exists.' };
      if (!loan.open) return { ok: false, error: 'That loan is already paid off.' };
    } else {
      if (!name) return { ok: false, error: 'Enter the person\'s name.' };
      const open = loans.filter(l => l.open && l.payAction === action && l.key === personKey(name));
      if (!open.length) {
        return { ok: false, error: action === 'repay' ? `You don't owe ${name} anything.` : `${name} doesn't owe you anything.` };
      }
      if (open.length > 1) return { ok: false, error: 'Choose which loan this payment is for.' };
      loan = open[0];
    }
    if (amount > loan.remaining) return { ok: false, error: `Only ${formatBDT(loan.remaining)} is left on this loan.` };
    name = loan.person;
  } else {
    if (!name) return { ok: false, error: 'Enter the person\'s name.' };
    // Use an existing spelling of the name so one person stays one person.
    const existing = state.transactions.find(t => t.type === 'loan' && personKey(t.person) === personKey(name));
    if (existing) name = String(existing.person).trim();
  }

  let planData = null, interest = 0;
  if (plan && !isPayment) {
    const months = Math.round(Number(plan.months));
    const pct = Number(plan.interestPct) || 0;
    if (!(months >= 1 && months <= 120)) return { ok: false, error: 'Months must be between 1 and 120.' };
    if (pct < 0 || pct > 200) return { ok: false, error: 'Interest must be between 0% and 200%.' };
    const startMonth = /^\d{4}-\d{2}$/.test(plan.startMonth || '') ? plan.startMonth : addMonths(String(date || localDateStr()).slice(0, 7), 1);
    interest = Math.round(amount * pct / 100);
    planData = { months, interestPct: pct, startMonth };
  }

  let before = 0;
  if (isOld) {
    before = Math.round(Number(paidBefore) || 0);
    if (before < 0) return { ok: false, error: 'Already paid can\'t be negative.' };
    if (before > amount + interest) return { ok: false, error: `Already paid can't be more than ${formatBDT(amount + interest)}.` };
  }

  const tx = {
    id: newId('tx'),
    type: 'loan',
    loanAction: action,
    person: name,
    amount,
    category: 'Loan',
    walletId: isOld ? null : cash.id,
    toWalletId: null,
    note: String(note || '').trim(),
    date: date || localDateStr()
  };
  if (planData) { tx.plan = planData; tx.interest = interest; }
  if (isOld) { tx.noCash = true; if (before) tx.paidBefore = before; }
  if (loan) tx.loanId = loan.id;
  state.transactions.push(tx);
  return { ok: true, id: tx.id };
}

function catMeta(name) {
  return CATEGORY_META[name] || { emoji: '✨', grad: 'from-[#FF5E8E] to-[#FF9F43]', color: '#FF5E8E' };
}

function showToast(msg, isErr = false) {
  const t = document.getElementById('toast');
  if (!t) return;
  if (!isErr && Date.now() < errorToastUntil) return;
  t.textContent = msg;
  t.className = `fixed pointer-events-none bottom-24 lg:bottom-6 left-1/2 -translate-x-1/2 lg:left-auto lg:translate-x-0 lg:right-6 z-50 px-5 py-3 rounded-full text-sm font-extrabold shadow-xl max-w-[90vw] text-center animate-toast-mob ${
    isErr ? 'bg-[#E11D48] text-white' : 'bg-slate-800 text-white'
  }`;
  t.classList.remove('hidden');
  clearTimeout(window._toastT);
  window._toastT = setTimeout(() => t.classList.add('hidden'), 2800);
}

// =========================================================================
// NAVIGATION
// =========================================================================
let currentView = 'dashboard';

function switchView(view) {
  const views = ['dashboard', 'transactions', 'budgets', 'loans', 'setter', 'backup'];
  if (!views.includes(view)) view = 'dashboard';
  currentView = view;

  views.forEach(v => {
    const el = document.getElementById(`view-${v}`);
    if (el) el.classList.toggle('hidden', v !== view);
  });

  const titles = {
    dashboard: 'Dashboard',
    transactions: 'Transactions',
    budgets: 'Budgets',
    loans: 'Loans',
    setter: 'Budget Setter',
    backup: 'Backup & Sync'
  };
  const titleEl = document.getElementById('page-title');
  if (titleEl) titleEl.textContent = titles[view];

  document.querySelectorAll('.nav-btn').forEach(btn => {
    const active = btn.dataset.view === view;
    btn.className = active
      ? 'nav-btn push-btn w-full flex items-center gap-3.5 px-4 py-3 rounded-2xl text-sm font-extrabold bg-[#FF5E8E]/15 text-[#FF5E8E] shadow-sm border border-[#FF5E8E]/20'
      : 'nav-btn push-btn w-full flex items-center gap-3.5 px-4 py-3 rounded-2xl text-sm font-extrabold text-slate-600 hover:bg-white/80';
  });

  document.querySelectorAll('.nav-btn-mob').forEach(btn => {
    const active = btn.dataset.view === view;
    btn.className = active
      ? 'nav-btn-mob flex flex-col items-center justify-center w-14 gap-0.5 text-[10px] font-black text-[#FF5E8E]'
      : 'nav-btn-mob flex flex-col items-center justify-center w-14 gap-0.5 text-[10px] font-bold text-slate-400';
  });

  // Re-render charts smoothly when returning to dashboard
  if (view === 'dashboard') {
    try {
      const ym = getCurrentMonthStr();
      const monthTx = state.transactions.filter(t => String(t.date).startsWith(ym));
      renderCharts(monthTx);
    } catch (err) {}
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// =========================================================================
// SYNC / BACKUP
// =========================================================================
function setSyncUI(syncing) {
  const dot = document.getElementById('sync-dot');
  const spin = document.getElementById('sync-spinner');
  const txt = document.getElementById('sync-text');
  const shortTxt = document.getElementById('sync-text-short');
  if (!dot || !spin || !txt || !shortTxt) return;

  if (syncing) {
    dot.classList.add('hidden');
    spin.classList.remove('hidden');
    txt.textContent = 'Syncing...';
    shortTxt.textContent = 'Sync';
  } else {
    spin.classList.add('hidden');
    dot.classList.remove('hidden');
    txt.textContent = state.settings.driveConnected ? 'Synced • Drive connected' : 'All saved • Auto-sync ready';
    shortTxt.textContent = 'Saved';
  }
}

function triggerDebouncedBackup() {
  if (!state.settings.autoBackupEnabled) return;
  clearTimeout(autoBackupTimer);
  setSyncUI(true);
  autoBackupTimer = setTimeout(() => {
    setSyncUI(false);
    updateBackupMeta();
  }, 5000);
}

function toggleAutoBackup() {
  const el = document.getElementById('auto-backup-toggle');
  state.settings.autoBackupEnabled = el ? el.checked : true;
  saveState();
  showToast(state.settings.autoBackupEnabled ? 'Auto-backup ON (5s debounce) ☁️' : 'Auto-backup paused');
}

function connectGoogleDriveStub() {
  state.settings.driveConnected = !state.settings.driveConnected;
  saveState();
  showToast(state.settings.driveConnected ? 'Google Drive stub connected! ✨' : 'Disconnected Drive stub');
}

function triggerManualBackup() {
  setSyncUI(true);
  setTimeout(() => {
    state.lastUpdated = new Date().toISOString();
    const ok = writeStorage(state);
    setSyncUI(false);
    updateBackupMeta();
    showToast(ok ? 'Snapshot saved cleanly! ☁️' : 'Could not save! Storage is full or blocked.', !ok);
  }, 650);
}

const BACKUP_FILE_NAME = 'budget_backup.json';

async function exportJsonBackup() {
  const json = JSON.stringify(state, null, 2);
  try {
    if (NativePlugins) {
      // Android's WebView ignores <a download>. Write the file to the app's
      // cache and open the Android Share sheet (Save to Drive, WhatsApp, Files…).
      const { Filesystem, Share } = NativePlugins;
      await Filesystem.writeFile({ path: BACKUP_FILE_NAME, data: json, directory: 'CACHE', encoding: 'utf8' });
      const { uri } = await Filesystem.getUri({ path: BACKUP_FILE_NAME, directory: 'CACHE' });
      await Share.share({ title: 'TakaFlow backup', files: [uri], dialogTitle: 'Save your TakaFlow backup' });
      return;
    }

    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = BACKUP_FILE_NAME;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(`Exported ${BACKUP_FILE_NAME} 📦`);
  } catch (err) {
    const msg = String((err && err.message) || err);
    if (/cancel/i.test(msg)) return; // closed the share sheet without choosing an app
    showToast('Export failed: ' + msg, true);
  }
}

// Android Back button: close an open pop-up first, then go back to the
// dashboard, and only leave the app from the dashboard.
const MODAL_IDS = ['quick-add-modal', 'budget-modal', 'income-source-modal', 'wallet-modal', 'edit-wallet-modal', 'loan-modal', 'assistant-modal', 'edit-tx-modal', 'reset-modal', 'reset-all-modal'];

function closeTopModal() {
  const open = MODAL_IDS.map(id => document.getElementById(id))
    .find(m => m && !m.classList.contains('hidden'));
  if (!open) return false;
  if (open.id === 'assistant-modal') stopListening();
  open.classList.add('hidden');
  open.classList.remove('flex');
  return true;
}

function setupAndroidBackButton() {
  if (!NativePlugins) return;
  NativePlugins.App.addListener('backButton', () => {
    if (closeTopModal()) return;
    if (currentView !== 'dashboard') { switchView('dashboard'); return; }
    NativePlugins.App.exitApp();
  });
}

function importJsonBackup(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (e) => {
    try {
      const parsed = JSON.parse(e.target.result);
      if (!Array.isArray(parsed.wallets) || !Array.isArray(parsed.transactions)) {
        throw new Error('Invalid backup structure.');
      }
      const restored = normalizeState(parsed);
      restored.lastUpdated = new Date().toISOString();
      if (!writeStorage(restored)) throw new Error('storage is full or blocked.');
      state = restored;
      renderAll();
      showToast('Backup restored! 🎉');
    } catch (err) {
      showToast('Restore failed: ' + err.message, true);
    } finally {
      event.target.value = '';
    }
  };
  reader.readAsText(file);
}

function openResetConfirm() {
  const m = document.getElementById('reset-modal');
  if (m) { m.classList.remove('hidden'); m.classList.add('flex'); }
}
function closeResetConfirm() {
  const m = document.getElementById('reset-modal');
  if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
}
function confirmResetDemoData() {
  state = getDefaultState();
  writeStorage(state);
  closeResetConfirm();
  renderAll();
  showToast('Demo data restored! 🧸');
}

function openResetAll() {
  const m = document.getElementById('reset-all-modal');
  if (!m) return;
  document.getElementById('reset-all-word').value = '';
  document.getElementById('reset-all-key').checked = false;
  updateResetAllButton();
  m.classList.remove('hidden'); m.classList.add('flex');
}
function closeResetAll() {
  const m = document.getElementById('reset-all-modal');
  if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
}
function resetAllWordOk() {
  const el = document.getElementById('reset-all-word');
  return Boolean(el) && el.value.trim().toUpperCase() === 'RESET';
}
function updateResetAllButton() {
  const btn = document.getElementById('reset-all-go');
  if (!btn) return;
  const ok = resetAllWordOk();
  btn.disabled = !ok;
  btn.classList.toggle('opacity-40', !ok);
}
function confirmResetAll() {
  if (!resetAllWordOk()) { showToast('Type RESET to confirm', true); return; }
  state = getEmptyState();
  // Drop old copies kept from unreadable saves too.
  try {
    Object.keys(localStorage).filter(k => k.startsWith(`${STORAGE_KEY}_corrupt_`)).forEach(k => localStorage.removeItem(k));
  } catch (e) {}
  const removeKey = document.getElementById('reset-all-key').checked;
  if (removeKey) { aiSettings.apiKey = ''; saveAiSettings(); }
  saveState();
  closeResetAll();
  switchView('dashboard');
  showToast(removeKey ? 'Everything reset, API key removed 🧹' : 'Everything reset. Fresh start! 🧹');
}

// =========================================================================
// RENDERING
// =========================================================================
function renderAll() {
  try { renderDashboard(); } catch (err) { console.error('Dashboard error:', err); }
  try { renderTransactions(); } catch (err) { console.error('Transactions error:', err); }
  try { renderBudgets(); } catch (err) { console.error('Budgets error:', err); }
  try { renderIncomeSources(); } catch (err) { console.error('Income sources error:', err); }
  try { renderWallets(); } catch (err) { console.error('Wallets error:', err); }
  try { renderLoans(); } catch (err) { console.error('Loans error:', err); }
  try { updateBackupMeta(); } catch (err) { console.error('Backup meta error:', err); }
  try { populateCategoryFilter(); } catch (err) { console.error('Category filter error:', err); }
}

function txRowHTML(tx, allowDelete = false, allowEdit = allowDelete) {
  const m = catMeta(tx.category);
  const w = getWallet(tx.walletId);
  const dest = tx.toWalletId ? getWallet(tx.toWalletId) : null;
  const isExp = tx.type === 'expense';
  const isInc = tx.type === 'income';
  const isAdj = tx.type === 'adjustment';
  const loan = tx.type === 'loan' ? LOAN_ACTIONS[tx.loanAction] : null;
  const amountColor = isInc ? 'text-[#169b4e]' : isExp ? 'text-[#FF5E8E]' : isAdj ? 'text-[#8B5CF6]' : loan ? 'text-[#0F9488]' : 'text-[#3B82F6]';
  const sign = isInc ? '+' : isExp ? '−' : isAdj ? (tx.amount < 0 ? '−' : '+') : loan ? (tx.noCash ? '' : loan.sign < 0 ? '−' : '+') : '⇄';
  const subtitle = dest
    ? `${w ? w.name : 'Wallet'} → ${dest.name}`
    : tx.noCash ? `🕰️ Old loan, no wallet change • ${tx.date}` : `${w ? w.name : 'Wallet'} • ${tx.date}`;
  const title = loan ? `${loan.label} ${tx.person || 'someone'}` : (tx.note || tx.category);
  const planText = loan && tx.plan
    ? `${tx.plan.months} months${tx.interest ? ` • +${formatBDT(tx.interest)} interest` : ''}`
    : '';
  const forLoan = loan && tx.loanId ? state.transactions.find(t => t.id === tx.loanId) : null;
  const forText = forLoan ? `for ${formatBDT(forLoan.amount)} loan of ${forLoan.date}` : '';
  const category = loan ? [tx.note, planText, forText].filter(Boolean).join(' • ') || tx.category : tx.category;

  return `
    <div class="tactile-card rounded-2xl p-3.5 sm:p-4 flex items-center justify-between gap-3">
      <div class="flex items-center gap-3 min-w-0">
        <div class="w-11 h-11 rounded-2xl bg-gradient-to-br ${m.grad} flex items-center justify-center text-xl shadow-sm shrink-0">
          ${m.emoji}
        </div>
        <div class="min-w-0">
          <p class="text-sm font-black text-slate-800 truncate">${escapeHTML(title)}</p>
          <p class="text-[11px] font-bold text-slate-400 truncate">${escapeHTML(category)} • ${escapeHTML(subtitle)}</p>
        </div>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <span class="text-sm sm:text-base font-black ${amountColor}">${sign}${formatBDT(Math.abs(tx.amount))}</span>
        ${allowEdit ? `
          <button type="button" onclick="openEditTx('${tx.id}')" title="Edit" aria-label="Edit" class="push-btn w-8 h-8 rounded-xl bg-slate-100 hover:bg-[#8B5CF6]/15 text-slate-400 hover:text-[#8B5CF6] flex items-center justify-center text-sm">
            ✏️
          </button>` : ''}
        ${allowDelete ? `
          <button type="button" onclick="deleteTransaction('${tx.id}')" title="Delete & reverse" class="push-btn w-8 h-8 rounded-xl bg-slate-100 hover:bg-[#FF5E8E]/15 text-slate-400 hover:text-[#FF5E8E] flex items-center justify-center text-sm">
            🗑️
          </button>
        ` : ''}
      </div>
    </div>
  `;
}

function renderDashboard() {
  const ym = getCurrentMonthStr();
  const monthPill = document.getElementById('dash-month-pill');
  if (monthPill) {
    monthPill.textContent = new Date().toLocaleString('en-US', { month: 'long', year: 'numeric' });
  }

  const balances = getBalances();
  const totalBalance = Object.values(balances).reduce((s, v) => s + v, 0);
  const monthTx = state.transactions.filter(t => String(t.date).startsWith(ym));
  const income = monthTx.filter(t => t.type === 'income').reduce((s, t) => s + Number(t.amount || 0), 0);
  const expense = monthTx.filter(t => t.type === 'expense').reduce((s, t) => s + Number(t.amount || 0), 0);

  const remainingBudgets = state.budgets.reduce((sum, b) => {
    const spent = monthTx.filter(t => t.type === 'expense' && t.category === b.category).reduce((s, t) => s + Number(t.amount || 0), 0);
    return sum + Math.max(0, Number(b.limit || 0) - spent);
  }, 0);
  // Borrowed cash is in your balance but isn't yours to spend.
  const loans = getLoanSummary();
  const safeToSpend = Math.max(0, totalBalance - remainingBudgets - loans.repayThisMonth);

  document.getElementById('dash-total-balance').textContent = formatBDT(totalBalance);
  document.getElementById('dash-safe-spend').textContent = formatBDT(safeToSpend);
  document.getElementById('dash-safe-sub').textContent = loans.repayThisMonth > 0
    ? `${formatBDT(remainingBudgets)} budgets • ${formatBDT(loans.repayThisMonth)} loans`
    : `${formatBDT(remainingBudgets)} reserved for budgets`;
  const collectEl = document.getElementById('dash-loans-collect');
  if (collectEl) {
    collectEl.textContent = formatBDT(loans.toCollect);
    document.getElementById('dash-loans-sub').textContent = loans.planDueThisMonth > 0
      ? `Pay ${formatBDT(loans.planDueThisMonth)} this month`
      : loans.toRepay > 0
        ? `You owe ${formatBDT(loans.toRepay)}`
        : 'Owed to you • tap to manage';
  }
  document.getElementById('dash-monthly-income').textContent = formatBDT(income);
  document.getElementById('dash-monthly-expense').textContent = formatBDT(expense);

  const recent = [...state.transactions].sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 5);
  document.getElementById('dash-recent-tx').innerHTML = recent.length
    ? recent.map(t => txRowHTML(t, false, true)).join('')
    : '<div class="p-6 text-center text-sm font-bold text-slate-400">No entries yet! Tap ＋ to start ✨</div>';

  renderCharts(monthTx);
}

function renderCharts(monthTx) {
  const cfFallback = document.getElementById('cashFlowFallback');
  const catFallback = document.getElementById('categoryFallback');

  if (typeof Chart === 'undefined') {
    if (cfFallback) cfFallback.classList.remove('hidden');
    if (catFallback) catFallback.classList.remove('hidden');
    return;
  }
  if (cfFallback) cfFallback.classList.add('hidden');

  // 1. Cash Flow Bar Chart
  try {
    const labels = [], incData = [], expData = [];
    const now = new Date();
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      labels.push(d.toLocaleString('en-US', { month: 'short' }));
      const txs = state.transactions.filter(t => String(t.date).startsWith(key));
      incData.push(toTaka(txs.filter(t => t.type === 'income').reduce((s, t) => s + Number(t.amount || 0), 0)));
      expData.push(toTaka(txs.filter(t => t.type === 'expense').reduce((s, t) => s + Number(t.amount || 0), 0)));
    }

    const cfCanvas = document.getElementById('cashFlowChart');
    if (cfCanvas) {
      if (cashFlowChart) cashFlowChart.destroy();
      cashFlowChart = new Chart(cfCanvas.getContext('2d'), {
        type: 'bar',
        data: {
          labels,
          datasets: [
            { label: 'Income', data: incData, backgroundColor: '#2ED573', borderRadius: 8, borderSkipped: false },
            { label: 'Expenses', data: expData, backgroundColor: '#FF5E8E', borderRadius: 8, borderSkipped: false }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { position: 'bottom', labels: { font: { family: 'Nunito', weight: 'bold' }, boxWidth: 12, usePointStyle: true } }
          },
          scales: {
            x: { grid: { display: false }, ticks: { font: { family: 'Nunito', weight: 'bold' } } },
            y: { grid: { color: 'rgba(148,163,184,0.18)' }, ticks: { font: { family: 'Nunito', weight: 'bold' } } }
          }
        }
      });
    }
  } catch (err) {
    if (cfFallback) cfFallback.classList.remove('hidden');
  }

  // 2. Category Spending Doughnut Chart
  try {
    const totals = {};
    monthTx.filter(t => t.type === 'expense').forEach(t => {
      totals[t.category] = (totals[t.category] || 0) + Number(t.amount || 0);
    });
    const catLabels = Object.keys(totals);
    const catValues = catLabels.map(k => toTaka(totals[k]));
    const catColors = catLabels.map(k => catMeta(k).color || '#FF5E8E');

    const catCanvas = document.getElementById('categoryChart');
    if (!catLabels.length) {
      if (categoryChart) { categoryChart.destroy(); categoryChart = null; }
      if (catFallback) catFallback.classList.remove('hidden');
    } else if (catCanvas) {
      if (catFallback) catFallback.classList.add('hidden');
      if (categoryChart) categoryChart.destroy();
      categoryChart = new Chart(catCanvas.getContext('2d'), {
        type: 'doughnut',
        data: {
          labels: catLabels,
          datasets: [{ data: catValues, backgroundColor: catColors, borderWidth: 3, borderColor: '#FFFFFF' }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '62%',
          plugins: {
            legend: { position: 'bottom', labels: { font: { family: 'Nunito', weight: 'bold', size: 11 }, boxWidth: 10, usePointStyle: true } }
          }
        }
      });
    }
  } catch (err) {
    if (catFallback) catFallback.classList.remove('hidden');
  }
}

function populateCategoryFilter() {
  const sel = document.getElementById('tx-filter-category');
  if (!sel) return;
  const current = sel.value || 'all';
  sel.innerHTML = `<option value="all">All Categories</option>` +
    Object.keys(CATEGORY_META).map(c => `<option value="${c}">${CATEGORY_META[c].emoji} ${c}</option>`).join('');
  sel.value = current;
}

function setTxTypeFilter(type) {
  txTypeFilter = type;
  renderTransactions();
}

function renderTransactions() {
  const search = (document.getElementById('tx-search')?.value || '').toLowerCase();
  const catFilter = document.getElementById('tx-filter-category')?.value || 'all';

  document.querySelectorAll('.tx-pill').forEach(btn => {
    const active = btn.dataset.txfilter === txTypeFilter;
    btn.className = active
      ? 'tx-pill push-btn px-4 py-2 rounded-full text-xs font-black bg-gradient-to-r from-[#FF5E8E] to-[#FF9F43] text-white shadow-sm'
      : 'tx-pill push-btn px-4 py-2 rounded-full text-xs font-extrabold bg-[#FFF8F6] text-slate-600 border border-slate-100';
  });

  const list = [...state.transactions]
    .filter(t => txTypeFilter === 'all' || t.type === txTypeFilter)
    .filter(t => catFilter === 'all' || t.category === catFilter)
    .filter(t => {
      if (!search) return true;
      const w = getWallet(t.walletId);
      return (t.note || '').toLowerCase().includes(search)
        || (t.person || '').toLowerCase().includes(search)
        || (t.category || '').toLowerCase().includes(search)
        || (w ? w.name.toLowerCase().includes(search) : false);
    })
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));

  const container = document.getElementById('tx-full-list');
  if (!container) return;
  container.innerHTML = list.length
    ? list.map(t => txRowHTML(t, true)).join('')
    : `<div class="tactile-card rounded-3xl p-8 text-center text-sm font-bold text-slate-400">No matching transactions found ✨</div>`;
}

function renderBudgets() {
  const ym = getCurrentMonthStr();
  const monthTx = state.transactions.filter(t => t.type === 'expense' && String(t.date).startsWith(ym));
  const grid = document.getElementById('budgets-grid');
  if (!grid) return;

  if (!state.budgets.length) {
    grid.innerHTML = `<div class="md:col-span-2 tactile-card rounded-3xl p-8 text-center text-sm font-bold text-slate-400">No budgets set yet! Tap “＋ Set Budget” to start 🎯</div>`;
    return;
  }

  grid.innerHTML = state.budgets.map(b => {
    const spent = monthTx.filter(t => t.category === b.category).reduce((s, t) => s + Number(t.amount || 0), 0);
    const pct = b.limit > 0 ? Math.min(100, Math.round((spent / b.limit) * 100)) : 0;
    const m = catMeta(b.category);

    let barGrad = 'from-[#2ED573] to-[#10B981]';
    let pillCls = 'bg-[#2ED573]/15 text-[#169b4e]';
    let statusText = 'Safe ✨';
    if (spent > b.limit) {
      barGrad = 'from-[#FF5E8E] to-[#E11D48]';
      pillCls = 'bg-[#FF5E8E]/15 text-[#E11D48]';
      statusText = 'Over limit!';
    } else if (pct >= 75) {
      barGrad = 'from-[#FFC312] to-[#FF9F43]';
      pillCls = 'bg-[#FF9F43]/15 text-[#d97706]';
      statusText = 'Getting close';
    }

    return `
      <div class="tactile-card tactile-card-hover rounded-3xl p-5 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-3">
            <span class="w-11 h-11 rounded-2xl bg-gradient-to-br ${m.grad} flex items-center justify-center text-xl shadow-sm">${m.emoji}</span>
            <div>
              <h4 class="font-black text-slate-800 text-base">${escapeHTML(b.category)}</h4>
              <span class="inline-block text-[11px] font-extrabold px-2.5 py-0.5 rounded-full ${pillCls}">${statusText}</span>
            </div>
          </div>
          <button type="button" onclick="openBudgetModal('${b.category}', ${b.limit})" class="push-btn px-3 py-1.5 rounded-full bg-slate-100 text-slate-600 text-xs font-extrabold">
            Edit
          </button>
        </div>
        <div class="w-full h-3.5 rounded-full bg-slate-100 overflow-hidden">
          <div class="h-full rounded-full bg-gradient-to-r ${barGrad} transition-all duration-500" style="width:${pct}%"></div>
        </div>
        <div class="flex justify-between text-xs font-extrabold">
          <span class="text-slate-600">Spent: <span class="text-slate-800">${formatBDT(spent)}</span></span>
          <span class="text-slate-400">Limit: <span class="text-slate-700">${formatBDT(b.limit)}</span> (${pct}%)</span>
        </div>
      </div>
    `;
  }).join('');
}

function renderIncomeSources() {
  const ym = getCurrentMonthStr();
  const monthLabel = new Date().toLocaleString('en-US', { month: 'long', year: 'numeric' });
  const shortMonth = new Date().toLocaleString('en-US', { month: 'short', year: 'numeric' });

  const monthEl = document.getElementById('is-month-label');
  if (monthEl) monthEl.textContent = monthLabel;

  const sources = state.incomeSources || [];
  let received = 0;
  let remaining = 0;

  sources.forEach(s => {
    if (getSourceTxForMonth(s.id, ym)) received += Number(s.amount || 0);
    else remaining += Number(s.amount || 0);
  });

  const recEl = document.getElementById('is-received-total');
  const remEl = document.getElementById('is-remaining-total');
  if (recEl) recEl.textContent = formatBDT(received);
  if (remEl) remEl.textContent = formatBDT(remaining);

  const grid = document.getElementById('income-sources-grid');
  if (!grid) return;

  if (!sources.length) {
    grid.innerHTML = `<div class="md:col-span-2 tactile-card rounded-3xl p-8 text-center text-sm font-bold text-slate-400">No income sources yet! Tap “＋ Add Income Source” to add one ✨</div>`;
    return;
  }

  grid.innerHTML = sources.map(s => {
    const isChecked = Boolean(getSourceTxForMonth(s.id, ym));
    const badge = isChecked
      ? `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#2ED573]/15 text-[#169b4e] text-[11px] font-black">Added to Cash ✓</span>`
      : `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#FF9F43]/15 text-[#d97706] text-[11px] font-extrabold">Pending • ${shortMonth}</span>`;

    return `
      <div class="tactile-card tactile-card-hover rounded-3xl p-4 sm:p-5 flex items-center justify-between gap-3 ${isChecked ? 'ring-2 ring-[#2ED573]/30 bg-white' : ''}">
        <div class="flex items-center gap-3.5 min-w-0">
          <div class="w-12 h-12 rounded-2xl bg-gradient-to-br ${s.grad || 'from-[#2ED573] to-[#10B981]'} flex items-center justify-center text-2xl shadow-sm shrink-0">
            ${s.emoji || '💸'}
          </div>
          <div class="min-w-0">
            <h4 class="font-black text-slate-800 text-sm sm:text-base truncate">${escapeHTML(s.name)}</h4>
            <div class="flex flex-wrap items-center gap-2 mt-1">
              <span class="text-sm font-black text-[#169b4e]">${formatBDT(s.amount)}</span>
              ${badge}
            </div>
          </div>
        </div>

        <div class="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onclick="toggleIncomeSourceTick('${s.id}')"
            title="${isChecked ? 'Click to uncheck & reverse' : 'Tick to add to Cash wallet'}"
            class="push-btn w-9 h-9 rounded-xl border-2 flex items-center justify-center transition-all ${
              isChecked
                ? 'bg-gradient-to-br from-[#2ED573] to-[#10B981] border-[#10B981] text-white shadow-md shadow-[#2ED573]/30'
                : 'bg-[#FFF8F6] border-slate-300 hover:border-[#2ED573] text-transparent'
            }"
          >
            <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="3.5" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7" />
            </svg>
          </button>
          <button
            type="button"
            onclick="deleteIncomeSource('${s.id}')"
            title="Delete income source"
            class="push-btn w-9 h-9 rounded-xl bg-slate-100 hover:bg-[#FF5E8E]/15 text-slate-400 hover:text-[#FF5E8E] flex items-center justify-center text-sm"
          >
            🗑️
          </button>
        </div>
      </div>
    `;
  }).join('');
}

// A source is "ticked" for a month exactly when its income transaction for that
// month exists. Deleting that transaction in the Ledger therefore unticks it too,
// and a new month starts unticked automatically.
function getSourceTxForMonth(sourceId, ym) {
  return state.transactions.find(t => t.sourceId === sourceId && String(t.date).startsWith(ym));
}

function toggleIncomeSourceTick(id) {
  const ym = getCurrentMonthStr();
  const source = (state.incomeSources || []).find(s => s.id === id);
  if (!source) return;

  // Already ticked this month: untick by removing that income transaction.
  const existing = getSourceTxForMonth(id, ym);
  if (existing) {
    state.transactions = state.transactions.filter(t => t !== existing);
    const fromWallet = getWallet(existing.walletId);
    saveState();
    showToast(`Unchecked & reversed ${formatBDT(existing.amount)} from ${fromWallet ? fromWallet.name : 'wallet'} 🫧`);
    return;
  }

  const targetWallet = getCashWallet();
  if (!targetWallet) {
    showToast('Please add a wallet first!', true);
    return;
  }

  const amount = Number(source.amount) || 0;

  state.transactions.push({
    id: newId('tx'),
    type: 'income',
    amount,
    category: 'Salary',
    walletId: targetWallet.id,
    toWalletId: null,
    sourceId: source.id,
    note: `Monthly income: ${source.name} (${ym})`,
    date: localDateStr()
  });

  saveState();
  showToast(`${formatBDT(amount)} added to ${targetWallet.name} wallet! 🎉`);
}

function openIncomeSourceModal() {
  document.getElementById('is-name').value = '';
  document.getElementById('is-amount').value = '';
  const m = document.getElementById('income-source-modal');
  m.classList.remove('hidden'); m.classList.add('flex');
}
function closeIncomeSourceModal() {
  const m = document.getElementById('income-source-modal');
  m.classList.add('hidden'); m.classList.remove('flex');
}
function submitIncomeSource(e) {
  e.preventDefault();
  state.incomeSources.push({
    id: newId('is'),
    name: document.getElementById('is-name').value.trim(),
    amount: toPoisha(document.getElementById('is-amount').value),
    emoji: document.getElementById('is-emoji').value,
    grad: document.getElementById('is-grad').value
  });
  closeIncomeSourceModal();
  saveState();
  showToast('Income source added! 💸');
}
function deleteIncomeSource(id) {
  const idx = state.incomeSources.findIndex(s => s.id === id);
  if (idx === -1) return;
  state.incomeSources.splice(idx, 1);
  saveState();
  showToast('Income source removed 🫧');
}

function renderWallets() {
  const cashId = getCashWallet()?.id;
  const balances = getBalances();
  const grid = document.getElementById('wallets-grid');
  if (!grid) return;

  grid.innerHTML = state.wallets.map(w => `
    <button type="button" onclick="openEditWallet('${w.id}')" title="Edit, adjust or delete this wallet" class="push-btn block w-full text-left relative overflow-hidden rounded-3xl p-6 bg-gradient-to-br ${w.grad} text-white shadow-xl transition-transform hover:-translate-y-1">
      <div class="absolute -top-6 -right-6 w-28 h-28 rounded-full bg-white/15"></div>
      <div class="absolute -bottom-8 -left-6 w-24 h-24 rounded-full bg-white/10"></div>
      <div class="relative z-10 flex items-center justify-between mb-6 gap-2">
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="text-xs font-extrabold uppercase tracking-wider bg-white/20 px-3 py-1 rounded-full">${escapeHTML(w.type)}</span>
          ${w.id === cashId ? `<span class="text-[10px] font-black uppercase tracking-wider bg-white text-[#169b4e] px-2.5 py-1 rounded-full shadow-sm">Auto-receive</span>` : ''}
        </div>
        <span class="w-11 h-11 rounded-2xl bg-white/25 backdrop-blur flex items-center justify-center text-2xl shrink-0">${w.emoji || '👛'}</span>
      </div>
      <h4 class="relative z-10 text-lg font-black">${escapeHTML(w.name)}</h4>
      <div class="relative z-10 flex items-end justify-between gap-2 mt-1">
        <p class="text-3xl font-black tracking-tight">${formatBDT(balances[w.id])}</p>
        <span class="text-[11px] font-extrabold bg-white/20 px-2.5 py-1 rounded-full shrink-0">✏️ Edit</span>
      </div>
    </button>
  `).join('');
}

function updateBackupMeta() {
  const lastEl = document.getElementById('backup-last-updated');
  const countEl = document.getElementById('backup-records-count');
  const toggleEl = document.getElementById('auto-backup-toggle');
  const badge = document.getElementById('drive-conn-badge');
  const btn = document.getElementById('connect-drive-btn');

  if (lastEl) lastEl.textContent = new Date(state.lastUpdated).toLocaleString();
  if (countEl) countEl.textContent = `${state.wallets.length} wallets • ${state.incomeSources.length} sources • ${state.transactions.length} tx`;
  const schemaEl = document.getElementById('backup-schema-version');
  if (schemaEl) schemaEl.textContent = `schemaVersion: ${state.schemaVersion}`;
  if (toggleEl) toggleEl.checked = Boolean(state.settings.autoBackupEnabled);

  if (badge && btn) {
    if (state.settings.driveConnected) {
      badge.textContent = 'Connected ✨';
      badge.className = 'text-[11px] font-extrabold px-3 py-1 rounded-full bg-[#2ED573]/15 text-[#169b4e]';
      btn.textContent = 'Disconnect Drive';
    } else {
      badge.textContent = 'Not Connected';
      badge.className = 'text-[11px] font-extrabold px-3 py-1 rounded-full bg-slate-100 text-slate-500';
      btn.textContent = 'Connect Google Drive';
    }
  }
  setSyncUI(false);
}

// =========================================================================
// MODALS (QUICK ADD, BUDGET, WALLET)
// =========================================================================
function openQuickAdd() {
  document.getElementById('qa-date').value = localDateStr();
  document.getElementById('qa-amount').value = '';
  document.getElementById('qa-note').value = '';
  selectedWalletId = state.wallets[0]?.id || null;
  selectedToWalletId = state.wallets[1]?.id || state.wallets[0]?.id || null;
  setQuickType('expense');
  const m = document.getElementById('quick-add-modal');
  m.classList.remove('hidden'); m.classList.add('flex');
}
function closeQuickAdd() {
  const m = document.getElementById('quick-add-modal');
  m.classList.add('hidden'); m.classList.remove('flex');
}
function addQuickAmount(val) {
  const inp = document.getElementById('qa-amount');
  inp.value = (parseFloat(inp.value) || 0) + val;
}

function setQuickType(type) {
  quickAddType = type;
  document.querySelectorAll('.qa-type-btn').forEach(btn => {
    const active = btn.dataset.type === type;
    const styleMap = {
      expense: 'bg-gradient-to-r from-[#FF5E8E] to-[#FF9F43] text-white shadow-sm',
      income: 'bg-gradient-to-r from-[#2ED573] to-[#10B981] text-white shadow-sm',
      transfer: 'bg-gradient-to-r from-[#3B82F6] to-[#8B5CF6] text-white shadow-sm'
    };
    btn.className = active
      ? `qa-type-btn py-2.5 rounded-xl text-xs font-black transition-all ${styleMap[type]}`
      : 'qa-type-btn py-2.5 rounded-xl text-xs font-extrabold text-slate-500';
  });

  const catWrap = document.getElementById('qa-category-wrap');
  const toWrap = document.getElementById('qa-to-wallet-wrap');
  document.getElementById('qa-wallet-label').textContent = type === 'transfer' ? 'From Wallet' : 'Wallet';

  if (type === 'transfer') {
    catWrap.classList.add('hidden');
    toWrap.classList.remove('hidden');
  } else {
    catWrap.classList.remove('hidden');
    toWrap.classList.add('hidden');
    const list = type === 'income' ? INCOME_CATS : EXPENSE_CATS;
    if (!list.includes(selectedCategory)) selectedCategory = list[0];
    renderCategoryGrid(list);
  }
  renderWalletPills();
}

function renderCategoryGrid(list) {
  document.getElementById('qa-category-grid').innerHTML = list.map(c => {
    const m = catMeta(c);
    const active = c === selectedCategory;
    return `
      <button type="button" onclick="selectCategory('${c}')" class="push-btn p-2 rounded-2xl border-2 flex flex-col items-center gap-1 transition-all ${
        active ? 'border-[#FF5E8E] bg-[#FF5E8E]/10 scale-105' : 'border-slate-100 bg-[#FFF8F6]'
      }">
        <span class="w-9 h-9 rounded-xl bg-gradient-to-br ${m.grad} flex items-center justify-center text-lg shadow-sm">${m.emoji}</span>
        <span class="text-[11px] font-extrabold text-slate-700 truncate w-full text-center">${c}</span>
      </button>
    `;
  }).join('');
}
function selectCategory(cat) {
  selectedCategory = cat;
  renderCategoryGrid(quickAddType === 'income' ? INCOME_CATS : EXPENSE_CATS);
}

function renderWalletPills() {
  const renderPills = (targetId, activeId, cbName) => {
    document.getElementById(targetId).innerHTML = state.wallets.map(w => `
      <button type="button" onclick="${cbName}('${w.id}')" class="push-btn px-3.5 py-2 rounded-full text-xs font-extrabold border-2 transition-all ${
        w.id === activeId ? 'border-[#2ED573] bg-[#2ED573]/15 text-[#169b4e]' : 'border-slate-100 bg-[#FFF8F6] text-slate-600'
      }">${w.emoji} ${escapeHTML(w.name)}</button>
    `).join('');
  };
  renderPills('qa-wallet-pills', selectedWalletId, 'selectWallet');
  renderPills('qa-to-wallet-pills', selectedToWalletId, 'selectToWallet');
}
function selectWallet(id) { selectedWalletId = id; renderWalletPills(); }
function selectToWallet(id) { selectedToWalletId = id; renderWalletPills(); }

function submitQuickAdd(e) {
  e.preventDefault();
  const amount = toPoisha(document.getElementById('qa-amount').value);
  const date = document.getElementById('qa-date').value;
  const note = document.getElementById('qa-note').value.trim();

  if (amount <= 0 || !getWallet(selectedWalletId)) return;
  if (quickAddType === 'transfer') {
    if (!getWallet(selectedToWalletId) || selectedWalletId === selectedToWalletId) {
      showToast('Pick two different wallets for transfer!', true);
      return;
    }
  }

  // Balances are derived from transactions, so recording the entry is enough.
  state.transactions.push({
    id: newId('tx'),
    type: quickAddType,
    amount,
    category: quickAddType === 'transfer' ? 'Transfer' : selectedCategory,
    walletId: selectedWalletId,
    toWalletId: quickAddType === 'transfer' ? selectedToWalletId : null,
    note,
    date
  });

  closeQuickAdd();
  saveState();
  showToast(quickAddType === 'income' ? 'Yay! Income added 🌈' : quickAddType === 'transfer' ? 'Transferred smoothly 🔄' : 'Entry saved! ✨');
}

function deleteTransaction(id) {
  const idx = state.transactions.findIndex(t => t.id === id);
  if (idx === -1) return;
  // A loan's own payments go with it, so its cash effect is fully reversed.
  const linked = state.transactions.filter(t => t.loanId === id);
  if (linked.length) {
    const ask = `This loan has ${linked.length} payment${linked.length === 1 ? '' : 's'}. Deleting the loan deletes ${linked.length === 1 ? 'it' : 'them'} too.`;
    if (typeof window.confirm === 'function' && !window.confirm(ask)) return;
    state.transactions = state.transactions.filter(t => t.loanId !== id && t.id !== id);
    saveState();
    showToast('Loan and its payments deleted 🫧');
    return;
  }
  // Removing the transaction reverses its effect on balances (and unticks
  // its income source, if it came from one).
  state.transactions.splice(idx, 1);
  saveState();
  showToast('Deleted & balance reversed 🫧');
}

// =========================================================================
// EDITING SAVED ENTRIES
// =========================================================================
// Changes one saved entry. `changes` may hold: type (expense/income/transfer
// only switch among themselves), loanAction (lend <-> borrow, only while the
// loan has no payments), amount (poisha), date, note, category, walletId,
// toWalletId, person, loanId (which loan a payment is for) and plan
// ({ months, interestPct, startMonth } or null to remove). Returns { ok, error }.
function updateTransaction(id, changes = {}) {
  const idx = state.transactions.findIndex(t => t.id === id);
  if (idx === -1) return { ok: false, error: 'That entry no longer exists.' };
  const snapshot = state.transactions.map(t => Object.assign({}, t));
  const fail = error => { state.transactions = snapshot; return { ok: false, error }; };
  const old = state.transactions[idx];
  const t = Object.assign({}, old);
  const has = k => Object.prototype.hasOwnProperty.call(changes, k);
  const BASIC = ['expense', 'income', 'transfer'];

  if (has('amount')) {
    const a = Math.round(Number(changes.amount) || 0);
    if (t.type === 'adjustment' ? a === 0 : a <= 0) return fail('Enter an amount above ৳0.');
    t.amount = a;
  }
  if (has('date')) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(changes.date || '')) return fail('Pick a valid date.');
    t.date = changes.date;
  }
  if (has('note')) t.note = String(changes.note || '').trim().slice(0, 80);

  if (BASIC.includes(t.type)) {
    if (has('type')) {
      if (!BASIC.includes(changes.type)) return fail('Unknown entry type.');
      if (changes.type !== t.type && t.type === 'income') delete t.sourceId; // no longer that month's income
      t.type = changes.type;
    }
    if (has('walletId')) t.walletId = changes.walletId;
    if (!getWallet(t.walletId)) return fail('Pick a wallet.');
    if (t.type === 'transfer') {
      if (has('toWalletId')) t.toWalletId = changes.toWalletId;
      if (!getWallet(t.toWalletId) || t.toWalletId === t.walletId) return fail('Pick two different wallets.');
      t.category = 'Transfer';
    } else {
      t.toWalletId = null;
      const cats = t.type === 'expense' ? EXPENSE_CATS : INCOME_CATS;
      if (has('category')) t.category = changes.category;
      if (!cats.includes(t.category)) t.category = cats[0];
    }
  } else if (t.type === 'adjustment') {
    if (has('walletId')) t.walletId = changes.walletId;
    if (!getWallet(t.walletId)) return fail('Pick a wallet.');
  } else if (t.type === 'loan') {
    const before = getLoans();
    if (t.loanAction === 'lend' || t.loanAction === 'borrow') {
      const loan = before.find(l => l.id === id);
      if (has('loanAction') && changes.loanAction !== t.loanAction) {
        if (!['lend', 'borrow'].includes(changes.loanAction)) return fail('Unknown loan type.');
        if (loan && loan.payments.length) return fail('This loan already has payments, so lent/borrowed can\'t be switched. Delete the payments first.');
        t.loanAction = changes.loanAction;
      }
      if (has('person')) {
        const name = String(changes.person || '').trim().replace(/\s+/g, ' ');
        if (!name) return fail('Enter the person\'s name.');
        t.person = name;
      }
      if (has('plan')) {
        if (changes.plan) {
          const months = Math.round(Number(changes.plan.months));
          const pct = Number(changes.plan.interestPct) || 0;
          if (!(months >= 1 && months <= 120)) return fail('Months must be between 1 and 120.');
          if (pct < 0 || pct > 200) return fail('Interest must be between 0% and 200%.');
          const startMonth = /^\d{4}-\d{2}$/.test(changes.plan.startMonth || '') ? changes.plan.startMonth : addMonths(String(t.date).slice(0, 7), 1);
          t.plan = { months, interestPct: pct, startMonth };
        } else {
          delete t.plan;
          delete t.interest;
        }
      }
      if (t.plan) t.interest = Math.round(t.amount * (Number(t.plan.interestPct) || 0) / 100);
      if (has('old')) {
        if (changes.old) { t.noCash = true; t.walletId = null; }
        else {
          const cash = getLoanCashWallet();
          if (!cash) return fail('Loans use your Cash wallet. Add a wallet named Cash first.');
          delete t.noCash;
          delete t.paidBefore;
          t.walletId = cash.id;
        }
      }
      if (has('paidBefore') && t.noCash) {
        const pb = Math.round(Number(changes.paidBefore) || 0);
        if (pb < 0) return fail('Already paid can\'t be negative.');
        if (pb) t.paidBefore = pb; else delete t.paidBefore;
      }
      // Keep this loan's payments with it (also older payments without a loanId).
      if (loan) {
        loan.payments.forEach(p => {
          const pt = state.transactions.find(x => x.id === p.tx.id);
          if (pt && !pt.loanId) pt.loanId = id;
        });
      }
      state.transactions.forEach(x => { if (x.loanId === id) x.person = t.person; });
    } else {
      if (has('loanId') && changes.loanId !== t.loanId) {
        const target = before.find(l => l.id === changes.loanId);
        if (!target || target.payAction !== t.loanAction) return fail('Pick the loan this payment is for.');
        t.loanId = target.id;
        t.person = target.person;
      }
    }
  } else {
    return fail('This entry can\'t be edited.');
  }

  state.transactions[idx] = t;
  if (t.type === 'loan') {
    const over = getLoans().find(l => l.paid > l.total);
    if (over) return fail(`That would make more than ${formatBDT(over.total)} paid on the ${formatBDT(over.amount)} loan with ${over.person}.`);
  }
  return { ok: true };
}

// ---- Edit pop-up ----
let editTx = null; // { id, type, loanAction }

function walletOptionsHTML(selected) {
  return state.wallets.map(w => `<option value="${w.id}" ${w.id === selected ? 'selected' : ''}>${escapeHTML((w.emoji || '') + ' ' + w.name)}</option>`).join('');
}

function setEditType(type) {
  if (!editTx || !['expense', 'income', 'transfer'].includes(editTx.type)) return;
  editTx.type = type;
  renderEditTxFields();
}

function setEditLoanAction(action) {
  if (!editTx || editTx.type !== 'loan') return;
  editTx.loanAction = action;
  renderEditTxFields();
}

function renderEditTxFields() {
  const t = state.transactions.find(x => x.id === editTx.id);
  if (!t) return;
  const show = (id, on) => document.getElementById(id).classList.toggle('hidden', !on);
  const type = editTx.type;
  const isBasic = ['expense', 'income', 'transfer'].includes(type);
  const isLoan = type === 'loan';
  const isLoanStart = isLoan && (editTx.loanAction === 'lend' || editTx.loanAction === 'borrow');
  const isPayment = isLoan && !isLoanStart;

  show('et-type-wrap', isBasic);
  document.querySelectorAll('.et-type-btn').forEach(b => {
    const on = b.dataset.type === type;
    b.className = on
      ? 'et-type-btn push-btn py-2 rounded-2xl text-xs font-black bg-gradient-to-r from-[#8B5CF6] to-[#3B82F6] text-white'
      : 'et-type-btn push-btn py-2 rounded-2xl text-xs font-extrabold bg-[#FFF8F6] text-slate-600 border border-slate-100';
  });
  const loan = isLoanStart ? getLoans().find(l => l.id === t.id) : null;
  show('et-kind-wrap', isLoanStart);
  document.querySelectorAll('.et-kind-btn').forEach(b => {
    const on = b.dataset.action === editTx.loanAction;
    b.disabled = Boolean(loan && loan.payments.length) && !on;
    b.className = on
      ? 'et-kind-btn push-btn py-2 rounded-2xl text-xs font-black bg-gradient-to-r from-[#14B8A6] to-[#3B82F6] text-white'
      : 'et-kind-btn push-btn py-2 rounded-2xl text-xs font-extrabold bg-[#FFF8F6] text-slate-600 border border-slate-100 disabled:opacity-40';
  });

  show('et-category-wrap', type === 'expense' || type === 'income');
  if (type === 'expense' || type === 'income') {
    const cats = type === 'expense' ? EXPENSE_CATS : INCOME_CATS;
    const sel = document.getElementById('et-category');
    const cur = cats.includes(sel.value) ? sel.value : (cats.includes(t.category) ? t.category : cats[0]);
    sel.innerHTML = cats.map(c => `<option value="${c}">${CATEGORY_META[c].emoji} ${c}</option>`).join('');
    sel.value = cur;
  }
  show('et-wallet-wrap', isBasic || type === 'adjustment');
  document.getElementById('et-wallet-label').textContent = type === 'transfer' ? 'From wallet' : 'Wallet';
  show('et-to-wrap', type === 'transfer');
  show('et-person-wrap', isLoanStart);
  show('et-plan-wrap', isLoanStart);
  show('et-old-wrap', isLoanStart);
  document.getElementById('et-old-fields').classList.toggle('hidden', !document.getElementById('et-old-on').checked);
  document.getElementById('et-paid-before-label').textContent = editTx.loanAction === 'lend' ? 'Already got back (৳)' : 'Already paid back (৳)';
  show('et-loan-wrap', isPayment);
  if (isPayment) {
    const loans = getLoans().filter(l => l.payAction === editTx.loanAction && (l.open || l.id === t.loanId));
    const sel = document.getElementById('et-loan');
    sel.innerHTML = loans.map(l => `<option value="${l.id}">${escapeHTML(l.person)} • ${formatBDT(l.amount)} (${escapeHTML(l.date)}) • ${formatBDT(l.remaining)} left</option>`).join('');
    const current = t.loanId || (getLoans().find(l => l.payments.some(p => p.tx.id === t.id)) || {}).id;
    if (current) sel.value = current;
  }
  document.getElementById('et-plan-fields').classList.toggle('hidden', !document.getElementById('et-plan-on').checked);
  const hint = document.getElementById('et-hint');
  hint.textContent = type === 'adjustment'
    ? 'Balance correction: use a minus sign to take money out.'
    : isLoan ? (isLoanStart && document.getElementById('et-old-on').checked ? 'Old loan: your wallets don\'t change.' : 'Loans always use your Cash wallet.') : '';
  hint.classList.toggle('hidden', !hint.textContent);
}

function openEditTx(id) {
  const t = state.transactions.find(x => x.id === id);
  if (!t) return;
  editTx = { id, type: t.type, loanAction: t.loanAction || null };
  const titles = { expense: 'Edit Expense', income: 'Edit Income', transfer: 'Edit Transfer', adjustment: 'Edit Adjustment' };
  document.getElementById('et-title').textContent = t.type === 'loan'
    ? { lend: 'Edit Loan (lent)', borrow: 'Edit Loan (borrowed)', repay: 'Edit Payment', collect: 'Edit Payment (got back)' }[t.loanAction] || 'Edit Loan'
    : titles[t.type] || 'Edit Entry';
  const amt = document.getElementById('et-amount');
  amt.value = toTaka(t.amount);
  amt.min = t.type === 'adjustment' ? '' : '0.01';
  document.getElementById('et-date').value = t.date || localDateStr();
  document.getElementById('et-note').value = t.note || '';
  document.getElementById('et-category').innerHTML = `<option value="${escapeHTML(t.category || '')}"></option>`;
  document.getElementById('et-category').value = t.category || '';
  const toId = t.toWalletId || (state.wallets.find(w => w.id !== t.walletId) || {}).id;
  document.getElementById('et-wallet').innerHTML = walletOptionsHTML(t.walletId);
  document.getElementById('et-wallet').value = t.walletId || '';
  document.getElementById('et-to').innerHTML = walletOptionsHTML(toId);
  document.getElementById('et-to').value = toId || '';
  document.getElementById('et-person').value = t.person || '';
  document.getElementById('et-plan-on').checked = Boolean(t.plan);
  document.getElementById('et-old-on').checked = Boolean(t.noCash);
  document.getElementById('et-paid-before').value = t.paidBefore ? toTaka(t.paidBefore) : '';
  document.getElementById('et-months').value = t.plan ? t.plan.months : 12;
  document.getElementById('et-interest').value = t.plan && t.plan.interestPct ? t.plan.interestPct : '';
  document.getElementById('et-start').value = t.plan ? t.plan.startMonth : addMonths(String(t.date || localDateStr()).slice(0, 7), 1);
  renderEditTxFields();
  const m = document.getElementById('edit-tx-modal');
  m.classList.remove('hidden');
  m.classList.add('flex');
}

function closeEditTx() {
  const m = document.getElementById('edit-tx-modal');
  m.classList.add('hidden');
  m.classList.remove('flex');
  editTx = null;
}

function submitEditTx(e) {
  e.preventDefault();
  if (!editTx) return;
  const t = state.transactions.find(x => x.id === editTx.id);
  if (!t) { closeEditTx(); return; }
  const val = id => document.getElementById(id).value;
  const changes = { amount: toPoisha(val('et-amount')), date: val('et-date'), note: val('et-note') };
  const type = editTx.type;
  if (['expense', 'income', 'transfer'].includes(type)) {
    changes.type = type;
    changes.walletId = val('et-wallet');
    if (type === 'transfer') changes.toWalletId = val('et-to');
    else changes.category = val('et-category');
  } else if (type === 'adjustment') {
    changes.walletId = val('et-wallet');
  } else if (type === 'loan') {
    if (editTx.loanAction === 'lend' || editTx.loanAction === 'borrow') {
      changes.loanAction = editTx.loanAction;
      changes.person = val('et-person');
      changes.old = document.getElementById('et-old-on').checked;
      changes.paidBefore = changes.old ? toPoisha(val('et-paid-before')) : 0;
      changes.plan = document.getElementById('et-plan-on').checked
        ? { months: Number(val('et-months')), interestPct: Number(val('et-interest')) || 0, startMonth: val('et-start') }
        : null;
    } else if (val('et-loan')) {
      changes.loanId = val('et-loan');
    }
  }
  const res = updateTransaction(editTx.id, changes);
  if (!res.ok) { showToast(res.error, true); return; }
  closeEditTx();
  saveState();
  showToast('Updated ✏️');
}

// ---- Loans screen and pop-up ----
function renderLoans() {
  const { people, toCollect, toRepay } = getLoanSummary();
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('loans-to-collect', formatBDT(toCollect));
  set('loans-to-repay', formatBDT(toRepay));
  const cash = getLoanCashWallet();
  set('loans-cash-note', cash
    ? `Loans move money in and out of your ${cash.name} wallet (${formatBDT(getBalances()[cash.id])} now).`
    : 'Loans use your Cash wallet. Add a wallet named Cash in Budget Setter first.');

  const dl = document.getElementById('loan-people');
  if (dl) dl.innerHTML = people.map(p => `<option value="${escapeHTML(p.name)}"></option>`).join('');

  const list = document.getElementById('loans-list');
  if (!list) return;
  if (!people.length) {
    list.innerHTML = `<div class="tactile-card rounded-3xl p-8 text-center text-sm font-bold text-slate-400">No loans yet. Tap “＋ New Loan” when you lend or borrow cash 🤝</div>`;
    return;
  }
  list.innerHTML = people.map(p => {
    const owesYou = p.net > 0, youOwe = p.net < 0;
    const status = owesYou ? `Owes you ${formatBDT(p.net)}` : youOwe ? `You owe ${formatBDT(-p.net)}` : 'Settled ✓';
    const color = owesYou ? 'text-[#0F9488]' : youOwe ? 'text-[#FF5E8E]' : 'text-slate-400';
    const nameArg = escapeHTML(JSON.stringify(p.name));
    const open = p.loans.filter(l => l.open).sort((a, b) => a.date.localeCompare(b.date));
    const closed = p.loans.length - open.length;
    const history = [...p.entries].sort((a, b) => String(b.date).localeCompare(String(a.date)))
      .map(t => txRowHTML(t, true)).join('');
    return `
      <div class="tactile-card rounded-3xl p-4 sm:p-5 space-y-3">
        <div class="flex items-center justify-between gap-3">
          <div class="flex items-center gap-3 min-w-0">
            <div class="w-11 h-11 rounded-2xl bg-gradient-to-br from-[#14B8A6] to-[#3B82F6] flex items-center justify-center text-lg font-black text-white shadow-sm shrink-0">${escapeHTML(p.name.charAt(0).toUpperCase())}</div>
            <div class="min-w-0">
              <p class="text-base font-black text-slate-800 truncate">${escapeHTML(p.name)}</p>
              <p class="text-sm font-black ${color}">${status}</p>
            </div>
          </div>
          <button type="button" onclick="openLoanModal(${youOwe ? "'borrow'" : "'lend'"}, ${nameArg})" class="push-btn px-3 py-1.5 rounded-full bg-slate-100 text-slate-600 text-xs font-extrabold shrink-0">＋ New loan</button>
        </div>
        ${open.map(l => loanCardHTML(l, nameArg)).join('')}
        <details class="group">
          <summary class="cursor-pointer text-xs font-extrabold text-slate-400 select-none">${p.entries.length} ${p.entries.length === 1 ? 'entry' : 'entries'}${closed ? ` • ${closed} paid off` : ''} • last ${escapeHTML(p.lastDate)}</summary>
          <div class="space-y-2 mt-3">${history}</div>
        </details>
      </div>`;
  }).join('');
}

// One open loan: what it was, what is left, its plan and its own pay button.
function loanCardHTML(l, nameArg) {
  const owe = l.direction === 'owe';
  const plan = l.plan && l.plan.state !== 'done' ? l.plan : null;
  // The button fills in what is left for this month when there is a plan.
  const settle = plan
    ? Math.min(l.remaining, plan.leftThisMonth > 0 ? plan.leftThisMonth : (plan.nextPerMonth || l.remaining))
    : l.remaining;
  const pct = l.total > 0 ? Math.min(100, Math.round((l.paid / l.total) * 100)) : 0;
  const title = `${owe ? '📥 Borrowed' : '📤 Lent'} ${formatBDT(l.amount)}`;
  const sub = [l.old ? '🕰️ Old loan' : '', l.date, l.tx.note, l.paidBefore ? `${formatBDT(l.paidBefore)} ${owe ? 'paid' : 'received'} before` : ''].filter(Boolean).join(' • ');
  return `
    <div class="rounded-2xl border-2 border-slate-100 p-3 space-y-2">
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0">
          <p class="text-sm font-black text-slate-800 truncate">${escapeHTML(title)}</p>
          <p class="text-[11px] font-bold text-slate-400 break-words">${escapeHTML(sub)}</p>
        </div>
        <div class="flex gap-1.5 shrink-0">
          <button type="button" onclick="openEditTx('${l.id}')" title="Edit loan" aria-label="Edit loan" class="push-btn w-8 h-8 rounded-full bg-slate-100 text-slate-500 text-xs flex items-center justify-center">✏️</button>
          <button type="button" onclick="openLoanModal('${l.payAction}', ${nameArg}, ${settle}, '${l.id}')" class="push-btn px-3 py-1.5 rounded-full bg-[#14B8A6]/15 text-[#0F9488] text-xs font-black">${owe ? '✅ Pay back' : '💰 Got back'}</button>
        </div>
      </div>
      ${plan ? loanPlanHTML(plan) : `
        <div class="h-2 rounded-full bg-slate-100 overflow-hidden"><div class="h-full bg-gradient-to-r from-[#14B8A6] to-[#3B82F6]" style="width:${pct}%"></div></div>
        <p class="text-[11px] font-bold text-slate-500">${formatBDT(l.remaining)} left${l.paid ? ` • ${formatBDT(l.paid)} ${owe ? 'paid' : 'received'}` : ''}</p>`}
    </div>`;
}

function monthLabel(ym) {
  const [y, m] = String(ym).split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'short', year: 'numeric' });
}

function loanPlanHTML(plan) {
  const you = plan.direction === 'owe';
  const paidWord = you ? 'paid' : 'received';
  const pctPaid = plan.total > 0 ? Math.min(100, Math.round(((plan.total - plan.remaining) / plan.total) * 100)) : 0;
  let status, badge = '';
  if (plan.state === 'upcoming') {
    status = plan.leftThisMonth === 0
      ? `${monthLabel(plan.startMonth)} already covered ✓ (${formatBDT(plan.paid)} ${paidWord} early)`
      : plan.paid > 0
        ? `${formatBDT(plan.leftThisMonth)} left for ${monthLabel(plan.startMonth)} (${formatBDT(plan.paid)} ${paidWord} early)`
        : `First payment ${formatBDT(plan.due)} in ${monthLabel(plan.startMonth)}`;
  } else if (plan.state === 'overdue') {
    status = `Plan ended • ${formatBDT(plan.leftThisMonth)} still ${you ? 'to pay' : 'to get'}`;
    badge = '<span class="px-2 py-0.5 rounded-full bg-[#FF5E8E]/15 text-[#E11D48] text-[10px] font-black">Overdue</span>';
  } else if (plan.leftThisMonth > 0) {
    status = `This month: ${formatBDT(plan.paid)} of ${formatBDT(plan.due)} ${paidWord}`;
    if (plan.due > plan.nextPerMonth && plan.nextPerMonth > 0 && plan.monthNumber > 1) {
      badge = '<span class="px-2 py-0.5 rounded-full bg-[#FFC312]/20 text-[#B45309] text-[10px] font-black">Includes last month</span>';
    }
  } else {
    status = `This month ${paidWord} ✓`;
    badge = '<span class="px-2 py-0.5 rounded-full bg-[#2ED573]/15 text-[#169b4e] text-[10px] font-black">Done for this month</span>';
  }
  const next = plan.monthsLeft > 1 && plan.nextPerMonth > 0
    ? `Next ${plan.monthsLeft - 1 === 1 ? 'month' : `${plan.monthsLeft - 1} months`}: ${formatBDT(plan.nextPerMonth)}/month`
    : '';
  const terms = `${formatBDT(plan.total)} over ${plan.months} months${plan.interest ? ` (incl. ${plan.interestPct}% interest, ${formatBDT(plan.interest)})` : ''}`;
  return `
    <div class="rounded-2xl bg-[#14B8A6]/5 border border-[#14B8A6]/20 p-3 space-y-1.5">
      <div class="flex items-center justify-between gap-2">
        <p class="text-xs font-black text-slate-700">📅 ${escapeHTML(status)}</p>
        ${badge}
      </div>
      <div class="h-2 rounded-full bg-white overflow-hidden"><div class="h-full bg-gradient-to-r from-[#14B8A6] to-[#3B82F6]" style="width:${pctPaid}%"></div></div>
      <p class="text-[11px] font-bold text-slate-500">${escapeHTML(terms)} • ${formatBDT(plan.remaining)} left${next ? ` • ${escapeHTML(next)}` : ''}</p>
    </div>`;
}

let loanModalAction = 'lend';

function setLoanAction(action) {
  if (!LOAN_ACTIONS[action]) return;
  loanModalAction = action;
  document.querySelectorAll('.loan-action-btn').forEach(btn => {
    const active = btn.dataset.action === action;
    btn.className = active
      ? 'loan-action-btn push-btn py-2.5 rounded-2xl text-xs font-black bg-gradient-to-r from-[#14B8A6] to-[#3B82F6] text-white shadow-sm'
      : 'loan-action-btn push-btn py-2.5 rounded-2xl text-xs font-extrabold bg-[#FFF8F6] text-slate-600 border border-slate-100';
  });
  const hint = document.getElementById('loan-hint');
  if (hint) {
    const cash = getLoanCashWallet();
    const wallet = `your ${cash ? cash.name : 'Cash'} wallet`;
    hint.textContent = {
      lend: `You give money. It leaves ${wallet}, and they owe you.`,
      borrow: `You receive money. It goes into ${wallet}, and you owe them.`,
      collect: `They pay you back. It goes into ${wallet}.`,
      repay: `You pay them back. It leaves ${wallet}.`
    }[action];
  }
  const planWrap = document.getElementById('loan-plan-wrap');
  if (planWrap) planWrap.classList.toggle('hidden', !(action === 'borrow' || action === 'lend'));
  const oldWrap = document.getElementById('loan-old-wrap');
  if (oldWrap) oldWrap.classList.toggle('hidden', !(action === 'borrow' || action === 'lend'));
  const pbLabel = document.getElementById('loan-paid-before-label');
  if (pbLabel) pbLabel.textContent = action === 'lend' ? 'Already got back (৳)' : 'Already paid back (৳)';
  refreshLoanChoices();
  const planLabel = document.getElementById('loan-plan-label');
  if (planLabel) planLabel.textContent = action === 'lend' ? 'They pay me back monthly' : 'I pay back monthly';
  updateLoanPlanPreview();
}

// For a payment: which of this person's open loans it is for.
let loanModalLoanId = null;

function refreshLoanChoices() {
  const wrap = document.getElementById('loan-which-wrap');
  const sel = document.getElementById('loan-which');
  if (!wrap || !sel) return;
  const isPayment = loanModalAction === 'repay' || loanModalAction === 'collect';
  wrap.classList.toggle('hidden', !isPayment);
  if (!isPayment) return;
  const key = personKey(document.getElementById('loan-person').value);
  const open = getLoans().filter(l => l.open && l.payAction === loanModalAction && l.key === key)
    .sort((a, b) => a.date.localeCompare(b.date));
  const keep = sel.value || loanModalLoanId;
  sel.innerHTML = open.length
    ? open.map(l => `<option value="${l.id}">${formatBDT(l.amount)} (${escapeHTML(l.date)}) • ${formatBDT(l.remaining)} left</option>`).join('')
    : `<option value="">${key ? 'No open loans with this person' : 'Enter the person first'}</option>`;
  if (open.some(l => l.id === keep)) sel.value = keep;
}

function openLoanModal(action = 'lend', person = '', amountPoisha = '', loanId = null) {
  loanModalLoanId = loanId;
  const sel = document.getElementById('loan-which');
  if (sel) sel.innerHTML = '';
  document.getElementById('loan-person').value = person || '';
  document.getElementById('loan-amount').value = amountPoisha ? toTaka(amountPoisha) : '';
  document.getElementById('loan-note').value = '';
  document.getElementById('loan-date').value = localDateStr();
  document.getElementById('loan-plan-on').checked = false;
  document.getElementById('loan-old-on').checked = false;
  document.getElementById('loan-paid-before').value = '';
  document.getElementById('loan-months').value = '12';
  document.getElementById('loan-interest').value = '';
  document.getElementById('loan-start').value = addMonths(getCurrentMonthStr(), 1);
  setLoanAction(action);
  const m = document.getElementById('loan-modal');
  m.classList.remove('hidden');
  m.classList.add('flex');
}

function readLoanPlanForm() {
  if (!(loanModalAction === 'borrow' || loanModalAction === 'lend')) return null;
  if (!document.getElementById('loan-plan-on').checked) return null;
  return {
    months: Number(document.getElementById('loan-months').value),
    interestPct: Number(document.getElementById('loan-interest').value) || 0,
    startMonth: document.getElementById('loan-start').value
  };
}

function readLoanOldForm() {
  const isStart = loanModalAction === 'borrow' || loanModalAction === 'lend';
  const on = isStart && document.getElementById('loan-old-on').checked;
  return { old: on, paidBefore: on ? toPoisha(document.getElementById('loan-paid-before').value) : 0 };
}

function updateLoanPlanPreview() {
  const on = document.getElementById('loan-plan-on');
  const fields = document.getElementById('loan-plan-fields');
  if (!on || !fields) return;
  fields.classList.toggle('hidden', !on.checked);
  const oldInfo = readLoanOldForm();
  const oldFields = document.getElementById('loan-old-fields');
  if (oldFields) oldFields.classList.toggle('hidden', !oldInfo.old);
  const amount = toPoisha(document.getElementById('loan-amount').value);
  const oldPreview = document.getElementById('loan-old-preview');
  if (oldPreview) {
    oldPreview.textContent = oldInfo.old && amount > 0
      ? `Still ${loanModalAction === 'borrow' ? 'to pay' : 'to get'}: ${formatBDT(Math.max(0, amount - oldInfo.paidBefore))}${on.checked ? ' (plus any interest)' : ''}. Cash won't change.`
      : '';
  }
  document.getElementById('loan-months-label').textContent = oldInfo.old ? 'Months left' : 'Months';
  const hint = document.getElementById('loan-hint');
  if (hint && oldInfo.old) {
    hint.textContent = loanModalAction === 'borrow'
      ? 'Old loan: you borrowed this before. Your wallets don\'t change; you owe what is left.'
      : 'Old loan: you lent this before. Your wallets don\'t change; they owe you what is left.';
  } else if (hint && (loanModalAction === 'borrow' || loanModalAction === 'lend')) {
    const cash = getLoanCashWallet();
    const wallet = `your ${cash ? cash.name : 'Cash'} wallet`;
    hint.textContent = loanModalAction === 'borrow'
      ? `You receive money. It goes into ${wallet}, and you owe them.`
      : `You give money. It leaves ${wallet}, and they owe you.`;
  }
  const preview = document.getElementById('loan-plan-preview');
  const plan = readLoanPlanForm();
  if (!preview || !plan) return;
  if (!(amount > 0) || !(plan.months >= 1)) { preview.textContent = 'Enter the amount and number of months.'; return; }
  const interest = Math.round(amount * plan.interestPct / 100);
  const total = amount + interest;
  const left = Math.max(0, total - oldInfo.paidBefore);
  preview.textContent = `Total ${formatBDT(total)}${interest ? ` (${formatBDT(interest)} interest)` : ''}`
    + (oldInfo.paidBefore ? `, ${formatBDT(left)} left` : '')
    + ` → ${formatBDT(Math.round(left / Math.round(plan.months)))}/month for ${Math.round(plan.months)} months`;
}

function closeLoanModal() {
  const m = document.getElementById('loan-modal');
  m.classList.add('hidden');
  m.classList.remove('flex');
}

function submitLoan(e) {
  e.preventDefault();
  const res = addLoanEntry({
    action: loanModalAction,
    person: document.getElementById('loan-person').value,
    amount: toPoisha(document.getElementById('loan-amount').value),
    note: document.getElementById('loan-note').value,
    date: document.getElementById('loan-date').value,
    plan: readLoanPlanForm(),
    old: readLoanOldForm().old,
    paidBefore: readLoanOldForm().paidBefore,
    loanId: (loanModalAction === 'repay' || loanModalAction === 'collect')
      ? (document.getElementById('loan-which').value || null) : null
  });
  if (!res.ok) { showToast(res.error, true); return; }
  closeLoanModal();
  saveState();
  showToast({ lend: 'Loan saved 📤', borrow: 'Borrowed cash saved 📥', collect: 'Got it back 💰', repay: 'Paid back ✅' }[loanModalAction]);
}

// limitPoisha is in poisha; the input shows taka.
function openBudgetModal(cat = '', limitPoisha = '') {
  const sel = document.getElementById('b-category');
  sel.innerHTML = EXPENSE_CATS.map(c => `<option value="${c}">${catMeta(c).emoji} ${c}</option>`).join('');
  if (cat) sel.value = cat;
  document.getElementById('b-limit').value = limitPoisha === '' ? '' : toTaka(limitPoisha);
  const m = document.getElementById('budget-modal');
  m.classList.remove('hidden'); m.classList.add('flex');
}
function closeBudgetModal() {
  const m = document.getElementById('budget-modal');
  m.classList.add('hidden'); m.classList.remove('flex');
}
function submitBudget(e) {
  e.preventDefault();
  const category = document.getElementById('b-category').value;
  const limit = toPoisha(document.getElementById('b-limit').value);
  const ex = state.budgets.find(b => b.category === category);
  if (ex) ex.limit = limit; else state.budgets.push({ category, limit });
  closeBudgetModal();
  saveState();
  showToast(`Budget set for ${category} 🎯`);
}

function openWalletModal() {
  document.getElementById('w-name').value = '';
  document.getElementById('w-balance').value = '0';
  const m = document.getElementById('wallet-modal');
  m.classList.remove('hidden'); m.classList.add('flex');
}
function closeWalletModal() {
  const m = document.getElementById('wallet-modal');
  m.classList.add('hidden'); m.classList.remove('flex');
}
function submitWallet(e) {
  e.preventDefault();
  const emojiSel = document.getElementById('w-emoji');
  const label = emojiSel.options[emojiSel.selectedIndex].text.split(' ').slice(1).join(' ') || 'Wallet';
  state.wallets.push({
    id: newId('w'),
    name: document.getElementById('w-name').value.trim(),
    emoji: emojiSel.value,
    type: label,
    openingBalance: toPoisha(document.getElementById('w-balance').value),
    grad: document.getElementById('w-theme').value
  });
  closeWalletModal();
  saveState();
  showToast('New wallet added! 👛');
}

// =========================================================================
// WALLET EDITING (rename, adjust balance, delete)
// These change `state` only; the UI functions below save and re-render.
// =========================================================================
function updateWalletDetails(id, { name, emoji, type, grad }) {
  const w = getWallet(id);
  if (!w) return false;
  if (name) w.name = name;
  if (emoji) w.emoji = emoji;
  if (type) w.type = type;
  if (grad) w.grad = grad;
  return true;
}

// Records the difference between the real balance and the app's balance as a
// "Balance adjustment" entry, so history stays consistent and it can be undone.
// Returns the adjustment in poisha (0 = nothing to record).
function adjustWalletBalance(id, targetPoisha) {
  const w = getWallet(id);
  if (!w || !Number.isFinite(targetPoisha)) return 0;
  const diff = Math.round(targetPoisha) - getBalances()[id];
  if (diff === 0) return 0;
  state.transactions.push({
    id: newId('tx'),
    type: 'adjustment',
    amount: diff,
    category: 'Adjustment',
    walletId: id,
    toWalletId: null,
    note: `Balance adjusted to ${formatBDT(targetPoisha)}`,
    date: localDateStr()
  });
  return diff;
}

/**
 * mode 'move':   its entries and remaining balance move to `moveToId`
 *                (transfers between the two wallets cancel out and are dropped).
 * mode 'remove': its entries and balance are removed. Transfers to or from other
 *                wallets become adjustments on those wallets, so their balances
 *                don't change.
 * Returns { ok: true } or { ok: false, error }.
 */
function deleteWallet(id, mode, moveToId) {
  const w = getWallet(id);
  if (!w) return { ok: false, error: 'Wallet not found.' };
  if (state.wallets.length <= 1) return { ok: false, error: 'You need at least one wallet.' };
  const touches = t => t.walletId === id || t.toWalletId === id;

  if (mode === 'move') {
    const target = getWallet(moveToId);
    if (!target || moveToId === id) return { ok: false, error: 'Pick another wallet to move to.' };
    target.openingBalance = (Number(target.openingBalance) || 0) + (Number(w.openingBalance) || 0);
    state.transactions = state.transactions.filter(t =>
      !(t.type === 'transfer' && touches(t) && (t.walletId === moveToId || t.toWalletId === moveToId)));
    state.transactions.forEach(t => {
      if (t.walletId === id) t.walletId = moveToId;
      if (t.toWalletId === id) t.toWalletId = moveToId;
    });
  } else if (mode === 'remove') {
    const kept = [];
    state.transactions.forEach(t => {
      if (!touches(t)) { kept.push(t); return; }
      if (t.type !== 'transfer') return; // the deleted wallet's own entries go
      const otherId = t.walletId === id ? t.toWalletId : t.walletId;
      if (!otherId || otherId === id || !getWallet(otherId)) return;
      const arrived = t.walletId === id; // money came into the other wallet
      kept.push({
        id: t.id,
        type: 'adjustment',
        amount: arrived ? t.amount : -t.amount,
        category: 'Adjustment',
        walletId: otherId,
        toWalletId: null,
        note: `${t.note ? t.note + ' • ' : ''}Transfer ${arrived ? 'from' : 'to'} deleted wallet ${w.name}`,
        date: t.date
      });
    });
    state.transactions = kept;
  } else {
    return { ok: false, error: 'Unknown delete option.' };
  }

  state.wallets = state.wallets.filter(x => x.id !== id);
  return { ok: true };
}

// ---- Edit wallet pop-up ----
let editingWalletId = null;

function openEditWallet(id) {
  const w = getWallet(id);
  if (!w) return;
  editingWalletId = id;
  const balance = getBalances()[id];

  document.getElementById('ew-name').value = w.name;
  const emojiSel = document.getElementById('ew-emoji');
  emojiSel.value = w.emoji;
  if (emojiSel.value !== w.emoji) emojiSel.selectedIndex = 0;
  const themeSel = document.getElementById('ew-theme');
  themeSel.value = w.grad;
  if (themeSel.value !== w.grad) themeSel.selectedIndex = 0;
  document.getElementById('ew-balance').value = toTaka(balance);
  document.getElementById('ew-balance-hint').textContent =
    `The app shows ${formatBDT(balance)}. Change it to what you really have; the difference is saved as a balance adjustment.`;

  // Delete section
  const others = state.wallets.filter(x => x.id !== id);
  const entryCount = state.transactions.filter(t => t.walletId === id || t.toWalletId === id).length;
  document.getElementById('ew-delete-panel').classList.add('hidden');
  document.getElementById('ew-delete-toggle').classList.toggle('hidden', !others.length);
  document.getElementById('ew-delete-disabled').classList.toggle('hidden', others.length > 0);
  document.getElementById('ew-move-to').innerHTML = others
    .map(x => `<option value="${x.id}">${x.emoji || '👛'} ${escapeHTML(x.name)}</option>`).join('');
  document.getElementById('ew-delete-summary').textContent =
    `${w.name} has ${entryCount} ${entryCount === 1 ? 'entry' : 'entries'} and a balance of ${formatBDT(balance)}. What should happen to them?`;
  document.getElementById('ew-mode-move').checked = true;

  const m = document.getElementById('edit-wallet-modal');
  m.classList.remove('hidden'); m.classList.add('flex');
}

function closeEditWallet() {
  const m = document.getElementById('edit-wallet-modal');
  m.classList.add('hidden'); m.classList.remove('flex');
  editingWalletId = null;
}

function toggleDeleteWalletPanel() {
  document.getElementById('ew-delete-panel').classList.toggle('hidden');
}

function submitEditWallet(e) {
  e.preventDefault();
  const id = editingWalletId;
  if (!getWallet(id)) return;
  const name = document.getElementById('ew-name').value.trim();
  if (!name) return;
  const emojiSel = document.getElementById('ew-emoji');
  const type = emojiSel.options[emojiSel.selectedIndex].text.split(' ').slice(1).join(' ') || 'Wallet';
  updateWalletDetails(id, { name, emoji: emojiSel.value, type, grad: document.getElementById('ew-theme').value });

  const balanceInput = document.getElementById('ew-balance').value;
  const diff = balanceInput === '' ? 0 : adjustWalletBalance(id, toPoisha(balanceInput));

  closeEditWallet();
  saveState();
  showToast(diff
    ? `Saved. Balance adjusted by ${diff > 0 ? '+' : '−'}${formatBDT(Math.abs(diff))} ⚖️`
    : 'Wallet saved ✨');
}

function confirmDeleteWallet() {
  const id = editingWalletId;
  const w = getWallet(id);
  if (!w) return;
  const mode = document.getElementById('ew-mode-remove').checked ? 'remove' : 'move';
  const moveToId = document.getElementById('ew-move-to').value;
  const target = getWallet(moveToId);
  const question = mode === 'move'
    ? `Delete "${w.name}" and move its entries and balance to "${target ? target.name : ''}"?`
    : `Delete "${w.name}" with all its entries and its balance? This can't be undone (unless you have an exported backup).`;
  if (!window.confirm(question)) return;

  const result = deleteWallet(id, mode, moveToId);
  if (!result.ok) { showToast(result.error, true); return; }
  closeEditWallet();
  saveState();
  showToast(mode === 'move' ? `Wallet deleted, entries moved to ${target.name} 👛` : 'Wallet deleted 🫧');
}

// =========================================================================
// INIT
// =========================================================================
// =========================================================================
// VOICE ASSISTANT (Google Gemini)
// =========================================================================
// Say or type an instruction ("spent 250 on food from bKash"). Gemini turns it
// into entries; every entry is checked here and shown on a card, and nothing is
// saved until the user taps Save. The API key is the user's own: it is kept on
// this device only (outside `state`, so it is never in an exported backup).
const AI_SETTINGS_KEY = 'takaflow_ai_settings_v1';
const DEFAULT_AI_MODEL = 'gemini-3.5-flash-lite';
const AI_TYPES = ['expense', 'income', 'transfer', 'lend', 'borrow', 'repay', 'collect'];

function loadAiSettings() {
  const def = { apiKey: '', model: DEFAULT_AI_MODEL, lang: 'en-US', keep: true };
  let out;
  try { out = Object.assign(def, JSON.parse(localStorage.getItem(AI_SETTINGS_KEY) || '{}')); }
  catch (err) { out = def; }
  // Two choices: standard (international) English, or Bangla.
  if (out.lang !== 'bn-BD') out.lang = 'en-US';
  return out;
}
let aiSettings = loadAiSettings();

function saveAiSettings() {
  const json = JSON.stringify(aiSettings);
  try { localStorage.setItem(AI_SETTINGS_KEY, json); } catch (err) {}
  if (NativePlugins) NativePlugins.Preferences.set({ key: AI_SETTINGS_KEY, value: json }).catch(() => {});
}

// Android may drop localStorage (see writeStorage); native storage keeps the key.
async function restoreAiSettingsFromNative() {
  if (!NativePlugins || aiSettings.apiKey) return;
  try {
    const { value } = await NativePlugins.Preferences.get({ key: AI_SETTINGS_KEY });
    if (value) {
      aiSettings = Object.assign(loadAiSettings(), JSON.parse(value));
      try { localStorage.setItem(AI_SETTINGS_KEY, value); } catch (err) {}
    }
  } catch (err) { console.error('Could not read assistant settings', err); }
}

// The JSON shape Gemini must answer with. Amounts are in taka.
const AI_SCHEMA = {
  type: 'object',
  properties: {
    actions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: AI_TYPES },
          amount: { type: 'number', description: 'Amount in taka' },
          category: { type: 'string' },
          walletId: { type: 'string' },
          toWalletId: { type: 'string' },
          person: { type: 'string' },
          loanId: { type: 'string' },
          note: { type: 'string' },
          date: { type: 'string', description: 'YYYY-MM-DD' }
        },
        required: ['type', 'amount']
      }
    },
    message: { type: 'string', description: 'Short note to the user, e.g. what was unclear' }
  },
  required: ['actions']
};

// Only what Gemini needs to pick the right ids: no balances are sent.
function buildAiContext() {
  return {
    today: localDateStr(),
    wallets: state.wallets.map(w => ({ id: w.id, name: w.name, type: w.type })),
    cashWalletId: (getLoanCashWallet() || getCashWallet() || {}).id || null,
    expenseCategories: EXPENSE_CATS,
    incomeCategories: INCOME_CATS,
    openLoans: getLoans().filter(l => l.open).map(l => ({
      loanId: l.id, person: l.person,
      kind: l.direction === 'owe' ? 'user borrowed from this person' : 'user lent to this person',
      amount: toTaka(l.amount), left: toTaka(l.remaining), date: l.date
    }))
  };
}

// `alternatives`: other guesses from speech recognition for the same words.
function buildAiPrompt(text, alternatives = []) {
  const alts = (Array.isArray(alternatives) ? alternatives : [])
    .map(a => String(a).trim()).filter(a => a && a !== String(text).trim()).slice(0, 12);
  return [
    'You turn what a user of a Bangladeshi personal budget app says into entries. The user may speak English, Bangla or a mix.',
    'Return JSON only, matching the schema. Types:',
    '- expense: money spent. Needs amount, category (one of expenseCategories), walletId.',
    '- income: money received as income. Needs amount, category (one of incomeCategories), walletId.',
    '- transfer: moving money between the user\'s own wallets. Needs amount, walletId (from), toWalletId (to).',
    '- lend: user gives money to a person as a loan. Needs amount, person.',
    '- borrow: user takes a loan from a person. Needs amount, person.',
    '- repay: user pays back money they borrowed. Needs amount, person and the loanId from openLoans ("user borrowed from this person").',
    '- collect: a person pays the user back. Needs amount, person and the loanId from openLoans ("user lent to this person").',
    'Rules: amounts are numbers in taka (৳, tk, taka; Bangla digits and words like "pach sho" = 500, "hajar" = 1000).',
    'Use wallet ids from the context; if no wallet is said, use cashWalletId. Pick the closest category; if none fits an expense, use the closest anyway.',
    'For repay/collect pick the loanId that matches the person (and amount or date if they have several). If you cannot tell which loan, leave loanId empty.',
    'date: YYYY-MM-DD, default today; work out words like yesterday from today.',
    'note: a few words describing the entry (e.g. "lunch", "rickshaw"), in the user\'s words.',
    'One entry per thing said. If nothing can be recorded, return an empty actions list and explain in message.',
    'The text usually comes from speech recognition, which writes words that only SOUND like what was said. Read it as speech: e.g. "cache"/"cass" = cash, "T"/"tee" = tea, "bee cash"/"bikash" may be the bKash wallet, "nagar"/"nogod" = Nagad, "rocket" = Rocket, "lunch"/"launch" = lunch, "taka"/"tk"/"tea car" = taka, "T 20" after a food word = tea 20. Use the wallet names and loan people in the context to correct sound-alike words. Never treat a sound-alike as a sports or brand name when a money meaning fits.',
    'Context: ' + JSON.stringify(buildAiContext()),
    'User said: ' + JSON.stringify(String(text)),
    alts.length ? 'Other guesses from speech recognition (pick whichever makes sense): ' + JSON.stringify(alts) : '',
    'If the text has several parts separated by commas, they were said with pauses: each part may be a separate entry.'
  ].filter(Boolean).join('\n');
}

// Google's docs show two spellings of the JSON-output setting; try each, then
// plain JSON mode (the prompt also asks for JSON). Remember what worked.
const AI_OUTPUT_FORMATS = [
  { responseMimeType: 'application/json', responseJsonSchema: AI_SCHEMA },
  { responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema: AI_SCHEMA } } },
  { responseMimeType: 'application/json' }
];
let aiFormatIndex = 0;

function aiErrorMessage(status, message, modelName = aiSettings.model) {
  const m = String(message || '');
  if (/api key/i.test(m) || status === 401) return 'Gemini rejected the API key. Check it in assistant settings.';
  if (status === 403) return 'This API key isn\'t allowed to use Gemini. Check it in Google AI Studio.';
  if (status === 404) return `Model "${modelName}" was not found. Check the model name in assistant settings.`;
  if (status === 429) return 'Gemini limit reached for now. Wait a minute and try again.';
  if (status >= 500) return 'Gemini is having trouble right now. Try again soon.';
  return `Gemini error ${status}${m ? ': ' + m.slice(0, 140) : ''}`;
}

function parseAiText(text) {
  const clean = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const obj = JSON.parse(clean);
  return { actions: Array.isArray(obj.actions) ? obj.actions : [], message: typeof obj.message === 'string' ? obj.message : '' };
}

// When the chosen model's free limit runs out (HTTP 429), the request is
// retried on Flash-Lite, which has a much larger free limit. A daily limit
// keeps using Flash-Lite until Google resets it (midnight Pacific, taken as
// 08:00 UTC); a per-minute limit only for a couple of minutes.
const AI_FALLBACK_MINUTE_MS = 2 * 60 * 1000;
let aiLastModel = '';

function nextDailyReset(nowMs) {
  const d = new Date(nowMs);
  const reset = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 8, 0, 0);
  return reset > nowMs ? reset : reset + 24 * 60 * 60 * 1000;
}

function isDailyLimit(err) {
  return /per ?day|PerDay|daily/i.test(String(err.detail || '') + ' ' + String(err.rawMessage || ''));
}

async function callGemini(text, alternatives = []) {
  if (!aiSettings.apiKey) throw new Error('Add your Gemini API key first.');
  const chosen = (aiSettings.model || DEFAULT_AI_MODEL).trim();
  const canFall = chosen !== DEFAULT_AI_MODEL;
  const now = Date.now();
  const onFallback = canFall && Number(aiSettings.fallbackUntil) > now;
  if (!onFallback) {
    try {
      const result = await requestGemini(chosen, text, alternatives);
      aiLastModel = chosen;
      return Object.assign(result, { model: chosen, fellBack: false });
    } catch (err) {
      if (!canFall || err.status !== 429) throw err;
      aiSettings.fallbackUntil = isDailyLimit(err) ? nextDailyReset(now) : now + AI_FALLBACK_MINUTE_MS;
      saveAiSettings();
    }
  }
  const result = await requestGemini(DEFAULT_AI_MODEL, text, alternatives);
  aiLastModel = DEFAULT_AI_MODEL;
  return Object.assign(result, { model: DEFAULT_AI_MODEL, fellBack: true, fallbackUntil: aiSettings.fallbackUntil });
}

async function requestGemini(modelName, text, alternatives) {
  const model = encodeURIComponent(modelName);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const prompt = buildAiPrompt(text, alternatives);
  for (let i = aiFormatIndex; i < AI_OUTPUT_FORMATS.length; i++) {
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': aiSettings.apiKey.trim() },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: Object.assign({ temperature: 0 }, AI_OUTPUT_FORMATS[i])
        })
      });
    } catch (err) {
      throw new Error('Could not reach Gemini. Check your internet connection.');
    }
    let data = null;
    try { data = await res.json(); } catch (err) {}
    if (!res.ok) {
      const msg = data && data.error && data.error.message;
      // An unknown field in the output setting: try the next spelling.
      if (res.status === 400 && i < AI_OUTPUT_FORMATS.length - 1 && !/api key/i.test(msg || '')) continue;
      const e = new Error(aiErrorMessage(res.status, msg, modelName));
      e.status = res.status;
      e.rawMessage = msg || '';
      try { e.detail = JSON.stringify(data && data.error && data.error.details || ''); } catch (x) { e.detail = ''; }
      throw e;
    }
    aiFormatIndex = i;
    const parts = data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts;
    const out = Array.isArray(parts) ? parts.map(p => p.text || '').join('') : '';
    if (!out) throw new Error('Gemini gave no answer. Try saying it differently.');
    try { return parseAiText(out); }
    catch (err) { throw new Error('Gemini\'s answer could not be read. Try again.'); }
  }
  throw new Error('Gemini did not accept the request.');
}

function findWalletLoose(idOrName) {
  if (!idOrName) return null;
  const v = String(idOrName).trim().toLowerCase();
  return state.wallets.find(w => w.id === idOrName) || state.wallets.find(w => String(w.name).trim().toLowerCase() === v) || null;
}

// Checks one entry from Gemini against the real data. Returns a draft card:
// { ok, action (amounts in poisha), summary, warnings[], error }.
function normalizeAiAction(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const type = AI_TYPES.includes(r.type) ? r.type : null;
  const warnings = [];
  const draft = { ok: false, action: null, summary: '', warnings, error: '' };
  if (!type) { draft.error = 'Unknown kind of entry.'; return draft; }
  const amount = toPoisha(r.amount);
  if (!(amount > 0)) { draft.error = 'No amount was understood.'; draft.summary = type; return draft; }
  let date = /^\d{4}-\d{2}-\d{2}$/.test(r.date || '') ? r.date : localDateStr();
  if (date > localDateStr()) { warnings.push('Date was in the future, so today is used.'); date = localDateStr(); }
  const note = String(r.note || '').trim().slice(0, 80);
  const a = { type, amount, date, note };
  const money = formatBDT(amount);

  if (type === 'expense' || type === 'income') {
    const cats = type === 'expense' ? EXPENSE_CATS : INCOME_CATS;
    let cat = cats.find(c => c.toLowerCase() === String(r.category || '').trim().toLowerCase());
    if (!cat) { cat = cats[0]; warnings.push(`Category set to ${cat}; change it if needed.`); }
    let w = findWalletLoose(r.walletId);
    if (!w) { w = getCashWallet(); warnings.push(`No wallet understood, so ${w.name} is used.`); }
    Object.assign(a, { category: cat, walletId: w.id });
    draft.summary = `${catMeta(cat).emoji} ${type === 'expense' ? 'Spent' : 'Income'} ${money} • ${cat} • ${type === 'expense' ? 'from' : 'to'} ${w.name}`;
  } else if (type === 'transfer') {
    const from = findWalletLoose(r.walletId), to = findWalletLoose(r.toWalletId);
    if (!from || !to || from.id === to.id) { draft.error = 'Transfer needs two different wallets.'; draft.summary = `🔄 Transfer ${money}`; return draft; }
    Object.assign(a, { category: 'Transfer', walletId: from.id, toWalletId: to.id });
    draft.summary = `🔄 Transfer ${money} • ${from.name} → ${to.name}`;
  } else {
    const person = String(r.person || '').trim();
    if (!getLoanCashWallet()) { draft.error = 'Loans use your Cash wallet. Add a wallet named Cash first.'; return draft; }
    if (type === 'lend' || type === 'borrow') {
      if (!person) { draft.error = 'Whose loan? No name was understood.'; draft.summary = `${LOAN_ACTIONS[type].emoji} ${money}`; return draft; }
      Object.assign(a, { person });
      draft.summary = `${LOAN_ACTIONS[type].emoji} ${type === 'lend' ? 'Lent' : 'Borrowed'} ${money} ${type === 'lend' ? 'to' : 'from'} ${person} • Cash`;
    } else {
      const loans = getLoans().filter(l => l.open && l.payAction === type);
      let loan = loans.find(l => l.id === r.loanId);
      if (!loan) {
        const mine = loans.filter(l => l.key === personKey(person));
        if (mine.length === 1) loan = mine[0];
        else {
          draft.summary = `${LOAN_ACTIONS[type].emoji} ${type === 'repay' ? 'Pay back' : 'Got back'} ${money}${person ? ` • ${person}` : ''}`;
          draft.error = mine.length > 1
            ? `${person} has ${mine.length} open loans. Say which one (e.g. "the ৳${toTaka(mine[0].amount)} one") or use Loans.`
            : (person ? `No open loan ${type === 'repay' ? 'from' : 'to'} ${person}.` : 'Whose loan? No name was understood.');
          return draft;
        }
      }
      if (amount > loan.remaining) { draft.error = `Only ${formatBDT(loan.remaining)} is left on that loan.`; }
      Object.assign(a, { person: loan.person, loanId: loan.id });
      draft.summary = `${LOAN_ACTIONS[type].emoji} ${type === 'repay' ? 'Paid back' : 'Got back'} ${money} ${type === 'repay' ? 'to' : 'from'} ${loan.person} • ${formatBDT(loan.amount)} loan of ${loan.date}`;
      if (draft.error) return draft;
    }
  }
  if (note) draft.summary += ` • “${note}”`;
  if (date !== localDateStr()) draft.summary += ` • ${date}`;
  draft.ok = true;
  draft.action = a;
  return draft;
}

// Adds an expense, income or transfer. Returns { ok, error }.
function addBasicTransaction({ type, amount, category, walletId, toWalletId = null, note = '', date = localDateStr() }) {
  if (!['expense', 'income', 'transfer'].includes(type)) return { ok: false, error: 'Unknown entry type.' };
  amount = Math.round(Number(amount) || 0);
  if (amount <= 0) return { ok: false, error: 'Enter an amount above ৳0.' };
  if (!getWallet(walletId)) return { ok: false, error: 'Wallet not found.' };
  if (type === 'transfer' && (!getWallet(toWalletId) || toWalletId === walletId)) return { ok: false, error: 'Pick two different wallets.' };
  state.transactions.push({
    id: newId('tx'), type, amount,
    category: type === 'transfer' ? 'Transfer' : category,
    walletId, toWalletId: type === 'transfer' ? toWalletId : null,
    note: String(note || '').trim(), date
  });
  return { ok: true };
}

function applyAiAction(a) {
  if (a.type === 'expense' || a.type === 'income' || a.type === 'transfer') return addBasicTransaction(a);
  return addLoanEntry({ action: a.type, person: a.person, amount: a.amount, note: a.note, date: a.date, loanId: a.loanId || null });
}

// ---- Assistant pop-up ----
let aiDrafts = [];
let aiHeard = null; // { text, alternatives } from speech, for the text now in the box
let aiListening = false;
let aiBusy = false;

function setAiStatus(text, isErr = false) {
  const el = document.getElementById('ai-status');
  if (!el) return;
  el.textContent = text || '';
  el.className = `text-xs font-bold min-h-[1rem] ${isErr ? 'text-[#E11D48]' : 'text-slate-500'}`;
}

function showAiSetup(show) {
  document.getElementById('ai-setup').classList.toggle('hidden', !show);
  document.getElementById('ai-main').classList.toggle('hidden', show);
  if (show) {
    document.getElementById('ai-key').value = aiSettings.apiKey || '';
    document.getElementById('ai-model').value = aiSettings.model || DEFAULT_AI_MODEL;
    document.getElementById('ai-remove-key').classList.toggle('hidden', !aiSettings.apiKey);
  }
}

function setAiLang(lang) {
  aiSettings.lang = lang === 'bn-BD' ? 'bn-BD' : 'en-US';
  saveAiSettings();
  document.querySelectorAll('.ai-lang-btn').forEach(b => {
    const on = b.dataset.lang === aiSettings.lang;
    b.className = on
      ? 'ai-lang-btn push-btn px-3 py-1.5 rounded-full text-xs font-black bg-[#8B5CF6] text-white'
      : 'ai-lang-btn push-btn px-3 py-1.5 rounded-full text-xs font-extrabold bg-slate-100 text-slate-600';
  });
}

function openAssistant() {
  aiDrafts = [];
  aiHeard = null;
  renderAiDrafts();
  setAiStatus('');
  document.getElementById('ai-text').value = '';
  showAiSetup(!aiSettings.apiKey);
  setAiLang(aiSettings.lang);
  setAiKeep(aiSettings.keep !== false);
  const m = document.getElementById('assistant-modal');
  m.classList.remove('hidden');
  m.classList.add('flex');
}

function closeAssistant() {
  stopListening();
  const m = document.getElementById('assistant-modal');
  m.classList.add('hidden');
  m.classList.remove('flex');
}

function submitAiSettings(e) {
  e.preventDefault();
  const key = document.getElementById('ai-key').value.trim();
  if (!key) { showToast('Paste your Gemini API key first.', true); return; }
  aiSettings.apiKey = key;
  aiSettings.model = document.getElementById('ai-model').value.trim() || DEFAULT_AI_MODEL;
  aiSettings.fallbackUntil = 0;
  aiFormatIndex = 0;
  saveAiSettings();
  showAiSetup(false);
  showToast('Assistant ready 🎙️');
}

function removeAiKey() {
  aiSettings.apiKey = '';
  saveAiSettings();
  document.getElementById('ai-key').value = '';
  document.getElementById('ai-remove-key').classList.add('hidden');
  showToast('API key removed from this phone');
}

function setMicUI(on) {
  aiListening = on;
  const btn = document.getElementById('ai-mic');
  const label = document.getElementById('ai-mic-label');
  if (btn) btn.className = on
    ? 'push-btn w-20 h-20 rounded-full bg-gradient-to-br from-[#FF5E8E] to-[#FF9F43] text-white text-3xl shadow-lg shadow-[#FF5E8E]/40 animate-pulse'
    : 'push-btn w-20 h-20 rounded-full bg-gradient-to-br from-[#8B5CF6] to-[#3B82F6] text-white text-3xl shadow-lg shadow-[#8B5CF6]/30';
  if (btn) btn.textContent = on ? '⏹' : '🎙️';
  if (label) label.textContent = on
    ? (aiSettings.keep !== false ? 'Listening… tap ⏹ when done' : 'Listening… tap to stop')
    : (aiSettings.keep !== false ? 'Tap and say everything' : 'Tap and speak');
}

let webRecognition = null;

function speechSupported() {
  return Boolean(NativePlugins || window.SpeechRecognition || window.webkitSpeechRecognition);
}

// Problems that listening again can't fix (no recognizer, no permission).
function fatalSpeechError(msg) {
  const err = new Error(msg);
  err.fatal = true;
  return err;
}

async function ensureSpeechReady() {
  if (NativePlugins) {
    const SR = NativePlugins.SpeechRecognition;
    const { available } = await SR.available();
    if (!available) throw fatalSpeechError('Speech recognition isn\'t available on this phone. Type instead.');
    let perm = await SR.checkPermissions();
    if (perm.speechRecognition !== 'granted') perm = await SR.requestPermissions();
    if (perm.speechRecognition !== 'granted') throw fatalSpeechError('Microphone permission is needed to listen.');
    return;
  }
  if (!(window.SpeechRecognition || window.webkitSpeechRecognition)) throw fatalSpeechError('This browser can\'t listen. Type instead.');
}

// Listens until the next pause and resolves with up to 5 guesses, best first.
async function listenOnce(lang) {
  if (NativePlugins) {
    const r = await NativePlugins.SpeechRecognition.start({ language: lang, maxResults: 5, partialResults: false, popup: false });
    return (r && Array.isArray(r.matches) ? r.matches : []).filter(Boolean);
  }
  const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
  return new Promise((resolve, reject) => {
    let done = false;
    const rec = new Ctor();
    webRecognition = rec;
    rec.lang = lang;
    rec.interimResults = false;
    rec.maxAlternatives = 5;
    rec.onresult = e => {
      done = true;
      const res = e.results[0] || [];
      const out = [];
      for (let i = 0; i < res.length; i++) if (res[i] && res[i].transcript) out.push(res[i].transcript);
      resolve(out);
    };
    rec.onerror = e => {
      if (done) return;
      done = true;
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') reject(fatalSpeechError('Microphone permission is needed to listen.'));
      else if (e.error === 'no-speech' || e.error === 'aborted') resolve([]);
      else reject(new Error(`Could not listen (${e.error}).`));
    };
    rec.onend = () => { webRecognition = null; if (!done) { done = true; resolve([]); } };
    rec.start();
  });
}

// Keep-listening mode: what was heard, one list of guesses per pause.
let aiSegments = [];
let aiStopRequested = false;
let aiCancelled = false;

// Text for the box: the best guess of each part, in order.
function speechText(segments) {
  return segments.map(g => g[0]).join(', ');
}

// The other guesses, for Gemini to pick from. One part: the guesses as they are.
// Several parts: "part 2 may also be: …" for each part that has other guesses.
function speechAlternatives(segments) {
  if (segments.length === 1) return segments[0].slice(1);
  return segments.flatMap((g, i) => g.length > 1 ? [`part ${i + 1} ("${g[0]}") may also be: ${g.slice(1).map(x => `"${x}"`).join(' / ')}`] : []);
}

// Stops listening. finish = true sends what was heard to Gemini; false discards.
function stopListening(finish = false) {
  if (!aiListening) return;
  aiStopRequested = true;
  aiCancelled = !finish;
  const label = document.getElementById('ai-mic-label');
  if (label && finish) label.textContent = 'Finishing…';
  if (NativePlugins) NativePlugins.SpeechRecognition.stop().catch(() => {});
  else if (webRecognition) webRecognition.stop();
}

function setAiKeep(on) {
  aiSettings.keep = Boolean(on);
  saveAiSettings();
  const box = document.getElementById('ai-keep');
  if (box) box.checked = aiSettings.keep;
  setMicUI(aiListening);
}

// Listens in a loop, restarting after each pause, until stopped. Returns the parts heard.
async function listenSession(lang, keep, onPart) {
  const segments = [];
  let quiet = 0;
  while (!aiStopRequested) {
    let guesses = [];
    try {
      guesses = (await listenOnce(lang)).map(g => String(g).trim()).filter(Boolean);
    } catch (err) {
      if (err.fatal || !keep) throw err;
      guesses = []; // e.g. "no match" after silence: just listen again
    }
    if (guesses.length) {
      segments.push(guesses);
      quiet = 0;
      if (onPart) onPart(segments);
      if (!keep) break;
    } else if (!keep || ++quiet >= 3) {
      break; // silence: stop by itself
    }
  }
  return segments;
}

async function toggleListening() {
  if (aiListening) { stopListening(true); return; }
  if (aiBusy) return;
  const keep = aiSettings.keep !== false;
  aiStopRequested = false;
  aiCancelled = false;
  aiSegments = [];
  aiHeard = null;
  const box = document.getElementById('ai-text');
  box.value = '';
  setMicUI(true);
  setAiStatus(keep ? 'Say everything, with pauses if you like. Tap ⏹ when done.' : '');
  try {
    await ensureSpeechReady();
    aiSegments = await listenSession(aiSettings.lang, keep, segs => {
      box.value = speechText(segs);
      setAiStatus(`Heard ${segs.length} part${segs.length === 1 ? '' : 's'}. Keep going, or tap ⏹ when done.`);
    });
    setMicUI(false);
    if (aiCancelled) return;
    if (!aiSegments.length) { setAiStatus('Didn\'t catch that. Tap the mic and try again.'); return; }
    box.value = speechText(aiSegments);
    aiHeard = { text: box.value, alternatives: speechAlternatives(aiSegments) };
    runAssistant();
  } catch (err) {
    setMicUI(false);
    setAiStatus(err.message || 'Could not listen.', true);
  }
}

async function runAssistant() {
  const text = document.getElementById('ai-text').value.trim();
  if (!text) { setAiStatus('Say or type what to record.', true); return; }
  if (aiBusy) return;
  aiBusy = true;
  aiDrafts = [];
  renderAiDrafts();
  setAiStatus('Thinking… ✨');
  try {
    // Speech guesses only help if the user didn't retype the text.
    const result = await callGemini(text, aiHeard && aiHeard.text === text ? aiHeard.alternatives : []);
    aiDrafts = result.actions.slice(0, 10).map(normalizeAiAction);
    renderAiDrafts();
    if (!aiDrafts.length) setAiStatus(result.message || 'Nothing to record was found. Try saying it differently.', true);
    else setAiStatus(result.message || 'Check the entries, then tap Save.');
    if (result.fellBack) {
      const until = new Date(result.fallbackUntil);
      const daily = result.fallbackUntil - Date.now() > AI_FALLBACK_MINUTE_MS + 1000;
      const note = daily
        ? `${aiSettings.model} reached its free daily limit, so Flash-Lite answered. Back to ${aiSettings.model} after ${until.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`
        : `${aiSettings.model} is busy for a minute, so Flash-Lite answered.`;
      const st = document.getElementById('ai-status');
      if (st) st.textContent = `${st.textContent} (${note})`;
    }
  } catch (err) {
    setAiStatus(err.message || 'Something went wrong.', true);
  } finally {
    aiBusy = false;
  }
}

function renderAiDrafts() {
  const box = document.getElementById('ai-results');
  const saveBtn = document.getElementById('ai-save');
  if (!box) return;
  box.innerHTML = aiDrafts.map((d, i) => `
    <label class="flex items-start gap-2.5 rounded-2xl border-2 ${d.ok ? 'border-[#8B5CF6]/30 bg-[#8B5CF6]/5' : 'border-[#FF5E8E]/30 bg-[#FF5E8E]/5'} p-3 ${d.ok ? 'cursor-pointer' : ''}">
      <input type="checkbox" class="ai-draft-check mt-0.5 w-5 h-5 accent-[#8B5CF6] shrink-0" data-index="${i}" ${d.ok ? 'checked' : 'disabled'} />
      <span class="min-w-0">
        <span class="block text-sm font-black text-slate-800">${escapeHTML(d.summary || 'Entry')}</span>
        ${d.error ? `<span class="block text-[11px] font-bold text-[#E11D48]">${escapeHTML(d.error)}</span>` : ''}
        ${d.warnings.map(w => `<span class="block text-[11px] font-bold text-[#B45309]">${escapeHTML(w)}</span>`).join('')}
      </span>
    </label>`).join('');
  if (saveBtn) {
    const n = aiDrafts.filter(d => d.ok).length;
    saveBtn.classList.toggle('hidden', n === 0);
    saveBtn.textContent = n === 1 ? 'Save entry' : `Save ${n} entries`;
  }
}

function confirmAiDrafts() {
  const picked = [];
  document.querySelectorAll('.ai-draft-check').forEach(cb => {
    if (cb.checked && !cb.disabled) picked.push(aiDrafts[Number(cb.dataset.index)]);
  });
  if (!picked.length) { setAiStatus('Tick at least one entry to save.', true); return 0; }
  return saveAiDrafts(picked);
}

// Saves the given drafts in order. Returns how many were saved.
function saveAiDrafts(list) {
  let saved = 0;
  const failed = [];
  list.forEach(d => {
    if (!d || !d.ok) return;
    const res = applyAiAction(d.action);
    if (res.ok) saved++; else failed.push(res.error);
  });
  if (saved) saveState();
  if (failed.length) {
    setAiStatus(`${saved} saved. Not saved: ${failed.join(' ')}`, true);
  } else if (saved) {
    closeAssistant();
    showToast(saved === 1 ? 'Saved by voice 🎙️' : `${saved} entries saved 🎙️`);
  }
  return saved;
}

function initApp() {
  document.querySelectorAll('.nav-btn, .nav-btn-mob').forEach(btn => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  renderAll();
  switchView('dashboard');
  setupAndroidBackButton();
  syncWithNativeStorage();
  // Save once more whenever the app goes to the background, so Android has the
  // latest data even if it closes the app afterwards.
  if (NativePlugins) {
    NativePlugins.App.addListener('pause', () => writeNativeStorage(JSON.stringify(state)));
  }
  restoreAiSettingsFromNative();
  if (startupWarning) showToast(startupWarning, true);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp);
} else {
  initApp();
}