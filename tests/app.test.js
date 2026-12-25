const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, submitEvent, STORAGE_KEY } = require('./harness');

const settle = () => new Promise(r => setImmediate(r)); // let pending async work finish
const sum = obj => Object.values(obj).reduce((a, b) => a + b, 0);

describe('money formatting', () => {
  const { app } = loadApp();

  test('stores taka as whole poisha', () => {
    assert.equal(app.toPoisha('10.50'), 1050);
    assert.equal(app.toPoisha(0.1 + 0.2), 30); // no floating-point drift
    assert.equal(app.toPoisha('abc'), 0);
  });

  test('formats with Indian digit grouping and paisa only when present', () => {
    assert.equal(app.formatBDT(12500000), '৳1,25,000');
    assert.equal(app.formatBDT(1050), '৳10.50');
    assert.equal(app.formatBDT(-50000), '−৳500');
  });
});

describe('local dates (Asia/Dhaka)', () => {
  test('2 AM on the 1st is still the 1st, not the previous month', () => {
    const { app, elements } = loadApp({ now: '2026-12-01T02:00:00+06:00' });
    assert.equal(app.localDateStr(), '2026-12-01');
    assert.equal(app.getCurrentMonthStr(), '2026-12');
    app.openQuickAdd();
    assert.equal(elements['qa-date'].value, '2026-12-01');
  });
});

describe('derived wallet balances', () => {
  test('demo balances equal opening balance + transactions', () => {
    const { app } = loadApp({ now: '2026-12-21T12:00:00+06:00' });
    assert.deepEqual(app.getBalances(), { 'w-cash': 810000, 'w-bank': 7550000, 'w-bkash': 195000 });
  });

  test('expense reduces only its wallet, and deleting it restores the balance', () => {
    const { app, elements } = loadApp({ now: '2026-12-21T12:00:00+06:00' });
    const before = app.getBalances();

    app.openQuickAdd();
    app.selectWallet('w-cash');
    elements['qa-amount'].value = '10.50';
    app.submitQuickAdd(submitEvent);

    const after = app.getBalances();
    assert.equal(after['w-cash'], before['w-cash'] - 1050);
    assert.equal(after['w-bank'], before['w-bank']);

    const tx = app.getState().transactions.at(-1);
    app.deleteTransaction(tx.id);
    assert.deepEqual(app.getBalances(), before);
  });

  test('transfer moves money between wallets without changing the total', () => {
    const { app, elements } = loadApp({ now: '2026-12-21T12:00:00+06:00' });
    const before = app.getBalances();

    app.openQuickAdd();
    app.setQuickType('transfer');
    app.selectWallet('w-bank');
    app.selectToWallet('w-bkash');
    elements['qa-amount'].value = '2000';
    app.submitQuickAdd(submitEvent);

    const after = app.getBalances();
    assert.equal(after['w-bank'], before['w-bank'] - 200000);
    assert.equal(after['w-bkash'], before['w-bkash'] + 200000);
    assert.equal(sum(after), sum(before));
  });

  test('transfer to the same wallet is rejected', () => {
    const { app, elements } = loadApp({ now: '2026-12-21T12:00:00+06:00' });
    const count = app.getState().transactions.length;

    app.openQuickAdd();
    app.setQuickType('transfer');
    app.selectWallet('w-bank');
    app.selectToWallet('w-bank');
    elements['qa-amount'].value = '500';
    app.submitQuickAdd(submitEvent);

    assert.equal(app.getState().transactions.length, count);
  });
});

describe('monthly income sources', () => {
  const NOW = '2026-12-21T12:00:00+06:00';

  test('tick credits Cash once; untick reverses it exactly', () => {
    const { app } = loadApp({ now: NOW });
    const cash = app.getBalances()['w-cash'];

    app.toggleIncomeSourceTick('is-1');
    assert.equal(app.getBalances()['w-cash'], cash + 1000000);
    app.toggleIncomeSourceTick('is-1');
    assert.equal(app.getBalances()['w-cash'], cash);
  });

  test('deleting the income entry in the ledger unticks it (no double reversal)', () => {
    const { app } = loadApp({ now: NOW });
    const cash = app.getBalances()['w-cash'];

    app.toggleIncomeSourceTick('is-1');
    const tx = app.getSourceTxForMonth('is-1', '2026-12');
    app.deleteTransaction(tx.id);

    assert.equal(app.getSourceTxForMonth('is-1', '2026-12'), undefined);
    assert.equal(app.getBalances()['w-cash'], cash);
  });

  test('a new month starts unticked and keeps last month\'s income', () => {
    const storage = {};
    const dec = loadApp({ storage, now: NOW });
    dec.app.toggleIncomeSourceTick('is-1');

    const jan = loadApp({ storage, now: '2027-01-05T09:00:00+06:00' });
    assert.equal(jan.app.getSourceTxForMonth('is-1', '2027-01'), undefined);
    assert.ok(jan.app.getSourceTxForMonth('is-1', '2026-12'));
  });
});

describe('editing wallets', () => {
  const NOW = '2026-12-21T12:00:00+06:00';
  const monthIncomeAndSpend = app => app.getState().transactions
    .filter(t => t.date.startsWith('2026-12') && (t.type === 'income' || t.type === 'expense'))
    .map(t => `${t.type}:${t.amount}`).sort().join();

  test('rename, type and theme change only the wallet details', () => {
    const { app } = loadApp({ now: NOW });
    const before = app.getBalances();
    app.updateWalletDetails('w-bkash', { name: 'Nagad', emoji: '📱', type: 'Mobile Banking', grad: 'from-[#8B5CF6] to-[#EC4899]' });
    assert.equal(app.getWallet('w-bkash').name, 'Nagad');
    assert.deepEqual(app.getBalances(), before);
  });

  test('adjusting the balance up or down hits the target without touching income or spending', () => {
    const { app } = loadApp({ now: NOW });
    const flows = monthIncomeAndSpend(app);

    assert.equal(app.adjustWalletBalance('w-cash', 425000), 425000 - 810000);
    assert.equal(app.getBalances()['w-cash'], 425000);
    assert.equal(app.adjustWalletBalance('w-cash', 500050), 75050);
    assert.equal(app.getBalances()['w-cash'], 500050);

    const adjustments = app.getState().transactions.filter(t => t.type === 'adjustment');
    assert.equal(adjustments.length, 2);
    assert.equal(monthIncomeAndSpend(app), flows); // charts and budgets unaffected
  });

  test('adjusting to the same balance records nothing; deleting an adjustment undoes it', () => {
    const { app } = loadApp({ now: NOW });
    const count = app.getState().transactions.length;
    assert.equal(app.adjustWalletBalance('w-bank', app.getBalances()['w-bank']), 0);
    assert.equal(app.getState().transactions.length, count);

    const before = app.getBalances()['w-bank'];
    app.adjustWalletBalance('w-bank', 100000);
    app.deleteTransaction(app.getState().transactions.at(-1).id);
    assert.equal(app.getBalances()['w-bank'], before);
  });

  test('delete with "move": entries and balance move, total stays the same', () => {
    const { app } = loadApp({ now: NOW });
    const before = app.getBalances();

    assert.deepEqual(app.deleteWallet('w-bkash', 'move', 'w-bank'), { ok: true });

    const after = app.getBalances();
    assert.deepEqual(Object.keys(after).sort(), ['w-bank', 'w-cash']);
    assert.equal(after['w-bank'], before['w-bank'] + before['w-bkash']);
    assert.equal(after['w-cash'], before['w-cash']);
    const refs = app.getState().transactions.filter(t => t.walletId === 'w-bkash' || t.toWalletId === 'w-bkash');
    assert.equal(refs.length, 0);
    // the Bank→bKash top-up became a transfer to itself, so it is dropped
    assert.equal(app.getState().transactions.some(t => t.type === 'transfer'), false);
  });

  test('delete with "remove": the wallet\'s money goes, other wallets keep their balances', () => {
    const { app } = loadApp({ now: NOW });
    const before = app.getBalances();

    assert.deepEqual(app.deleteWallet('w-bkash', 'remove'), { ok: true });

    const after = app.getBalances();
    assert.equal(after['w-bank'], before['w-bank']); // the Bank→bKash top-up still left Bank
    assert.equal(after['w-cash'], before['w-cash']);
    assert.equal(sum(after), sum(before) - before['w-bkash']);
    const refs = app.getState().transactions.filter(t => t.walletId === 'w-bkash' || t.toWalletId === 'w-bkash');
    assert.equal(refs.length, 0);
  });

  test('the last wallet cannot be deleted, and bad options are rejected', () => {
    const { app } = loadApp({ now: NOW });
    assert.equal(app.deleteWallet('w-bank', 'move', 'w-bank').ok, false);
    assert.equal(app.deleteWallet('w-bank', 'explode').ok, false);
    app.deleteWallet('w-bkash', 'remove');
    app.deleteWallet('w-bank', 'move', 'w-cash');
    const last = app.deleteWallet('w-cash', 'remove');
    assert.equal(last.ok, false);
    assert.equal(app.getState().wallets.length, 1);
  });

  test('after deleting Cash, monthly income goes to another wallet', () => {
    const { app } = loadApp({ now: NOW });
    app.deleteWallet('w-cash', 'move', 'w-bank');
    assert.equal(app.getCashWallet().id, app.getState().wallets[0].id);

    const target = app.getCashWallet().id;
    const before = app.getBalances()[target];
    app.toggleIncomeSourceTick('is-1');
    assert.equal(app.getBalances()[target], before + 1000000);
  });
});

describe('loans', () => {
  const NOW = '2026-12-21T12:00:00+06:00';
  const others = (before, after) => { const b = { ...before }, a = { ...after }; delete b['w-cash']; delete a['w-cash']; return [b, a]; };

  test('lending takes cash out, getting it back puts it in; other wallets never change', () => {
    const { app } = loadApp({ now: NOW });
    const before = app.getBalances();
    assert.equal(app.addLoanEntry({ action: 'lend', person: 'Rafi', amount: 50000 }).ok, true);
    assert.equal(app.getBalances()['w-cash'], before['w-cash'] - 50000);
    assert.equal(app.getLoanSummary().toCollect, 50000);

    assert.equal(app.addLoanEntry({ action: 'collect', person: ' rafi ', amount: 20000 }).ok, true);
    const after = app.getBalances();
    assert.equal(after['w-cash'], before['w-cash'] - 30000);
    assert.deepEqual(...others(before, after));
    const s = app.getLoanSummary();
    assert.equal(s.people.length, 1, 'same person despite spacing and case');
    assert.equal(s.people[0].name, 'Rafi');
    assert.equal(s.people[0].net, 30000);
  });

  test('borrowing adds cash and counts as owed; paying back settles it', () => {
    const { app } = loadApp({ now: NOW });
    const cash0 = app.getBalances()['w-cash'];
    app.addLoanEntry({ action: 'borrow', person: 'Mitu', amount: 100000 });
    assert.equal(app.getBalances()['w-cash'], cash0 + 100000);
    assert.equal(app.getLoanSummary().toRepay, 100000);
    app.addLoanEntry({ action: 'repay', person: 'Mitu', amount: 100000 });
    assert.equal(app.getBalances()['w-cash'], cash0);
    const s = app.getLoanSummary();
    assert.equal(s.toRepay, 0);
    assert.equal(s.people[0].net, 0);
  });

  test('cannot get back or pay back more than is owed', () => {
    const { app } = loadApp({ now: NOW }); const getState = app.getState;
    app.addLoanEntry({ action: 'lend', person: 'Rafi', amount: 10000 });
    const n = getState().transactions.length;
    assert.equal(app.addLoanEntry({ action: 'collect', person: 'Rafi', amount: 10001 }).ok, false);
    assert.equal(app.addLoanEntry({ action: 'repay', person: 'Rafi', amount: 100 }).ok, false);
    assert.equal(app.addLoanEntry({ action: 'collect', person: 'Nobody', amount: 100 }).ok, false);
    assert.equal(app.addLoanEntry({ action: 'lend', person: '  ', amount: 100 }).ok, false);
    assert.equal(app.addLoanEntry({ action: 'lend', person: 'Rafi', amount: 0 }).ok, false);
    assert.equal(getState().transactions.length, n);
  });

  test('loans are not income or spending, and borrowed money is not safe to spend', () => {
    const { app, elements } = loadApp({ now: NOW });
    app.renderDashboard();
    const income = elements['dash-monthly-income'].textContent;
    const expense = elements['dash-monthly-expense'].textContent;
    const safe = app.toPoisha(elements['dash-safe-spend'].textContent.replace(/[৳,]/g, ''));
    app.addLoanEntry({ action: 'borrow', person: 'Mitu', amount: 200000 });
    app.addLoanEntry({ action: 'lend', person: 'Rafi', amount: 50000 });
    app.renderDashboard();
    assert.equal(elements['dash-monthly-income'].textContent, income);
    assert.equal(elements['dash-monthly-expense'].textContent, expense);
    // +2000 borrowed (owed back) −500 lent → safe to spend drops by the ৳500 that left.
    assert.equal(app.toPoisha(elements['dash-safe-spend'].textContent.replace(/[৳,]/g, '')), safe - 50000);
    assert.equal(elements['dash-loans-collect'].textContent, '৳500');
  });

  test('needs a Cash wallet: never falls back to a bank or card', () => {
    const { app } = loadApp({ now: NOW }); const getState = app.getState;
    getState().wallets.find(w => w.id === 'w-cash').name = 'Pocket';
    getState().wallets.find(w => w.id === 'w-cash').type = 'Bank';
    assert.equal(app.getLoanCashWallet(), null);
    const res = app.addLoanEntry({ action: 'lend', person: 'Rafi', amount: 100 });
    assert.equal(res.ok, false);
    assert.match(res.error, /Cash/);
  });

  test('the pop-up saves an entry and survives a reload', () => {
    const storage = {};
    const first = loadApp({ now: NOW, storage });
    first.app.openLoanModal('lend', 'Rafi');
    first.elements['loan-amount'].value = '250';
    first.app.submitLoan(submitEvent);
    const again = loadApp({ now: NOW, storage });
    const s = again.app.getLoanSummary();
    assert.equal(s.toCollect, 25000);
    assert.equal(again.app.getState().transactions.at(-1).walletId, 'w-cash');
  });
});

describe('separate loans with the same person', () => {
  const NOW = '2026-12-21T12:00:00+06:00';
  function twoLoans() {
    const { app } = loadApp({ now: NOW });
    const first = app.addLoanEntry({ action: 'borrow', person: 'Bikash', amount: 500000, date: '2026-11-01' }).id;
    const second = app.addLoanEntry({ action: 'borrow', person: 'Bikash', amount: 200000, date: '2026-12-01' }).id;
    return { app, first, second };
  }
  const loan = (app, id) => app.getLoanSummary().loans.find(l => l.id === id);

  test('a payment goes only to the loan it is for', () => {
    const { app, first, second } = twoLoans();
    assert.equal(app.addLoanEntry({ action: 'repay', amount: 50000, loanId: second }).ok, true);
    assert.equal(loan(app, first).remaining, 500000);
    assert.equal(loan(app, second).remaining, 150000);
    assert.equal(app.getLoanSummary().toRepay, 650000);
  });

  test('with two open loans you must choose one, and cannot pay more than it has left', () => {
    const { app, second } = twoLoans();
    const res = app.addLoanEntry({ action: 'repay', person: 'Bikash', amount: 100 });
    assert.equal(res.ok, false);
    assert.match(res.error, /which loan/);
    assert.equal(app.addLoanEntry({ action: 'repay', amount: 200001, loanId: second }).ok, false);
    assert.equal(app.addLoanEntry({ action: 'repay', amount: 200000, loanId: second }).ok, true);
    assert.equal(loan(app, second).open, false);
    assert.equal(app.addLoanEntry({ action: 'repay', amount: 100, loanId: second }).ok, false, 'already paid off');
  });

  test('each loan keeps its own monthly plan', () => {
    const { app } = loadApp({ now: '2027-01-10T12:00:00+06:00' });
    const a = app.addLoanEntry({ action: 'borrow', person: 'Bikash', amount: 1200000, date: '2026-12-01', plan: { months: 12, startMonth: '2027-01' } }).id;
    const b = app.addLoanEntry({ action: 'borrow', person: 'Bikash', amount: 600000, date: '2026-12-05', plan: { months: 3, startMonth: '2027-01' } }).id;
    app.addLoanEntry({ action: 'repay', amount: 300000, loanId: b, date: '2027-01-08' });
    assert.equal(app.getLoanPlanStatus(a).leftThisMonth, 100000);
    assert.equal(app.getLoanPlanStatus(b).leftThisMonth, 0);
    assert.equal(app.getLoanPlanStatus(b).nextPerMonth, 150000);
    assert.equal(app.getLoanSummary().repayThisMonth, 100000);
  });

  test('older payments without a loan pay off the oldest loan first', () => {
    const { app, first, second } = twoLoans();
    // A payment saved by v1.2.0 or earlier has no loanId.
    app.getState().transactions.push({ id: 'old', type: 'loan', loanAction: 'repay', person: 'Bikash', amount: 600000,
      category: 'Loan', walletId: 'w-cash', toWalletId: null, note: '', date: '2026-12-10' });
    assert.equal(loan(app, first).remaining, 0);
    assert.equal(loan(app, second).remaining, 100000);
    // Now only one loan is open, so a payment without a choice goes to it.
    assert.equal(app.addLoanEntry({ action: 'repay', person: 'Bikash', amount: 100000 }).ok, true);
    assert.equal(app.getLoanSummary().toRepay, 0);
  });

  test('deleting a loan deletes its payments, restoring cash exactly', () => {
    const { app, second } = twoLoans();
    const cashBefore = app.getBalances()['w-cash'];
    const third = app.addLoanEntry({ action: 'lend', person: 'Rafi', amount: 30000 }).id;
    app.addLoanEntry({ action: 'collect', amount: 10000, loanId: third });
    app.deleteTransaction(third);
    assert.equal(app.getBalances()['w-cash'], cashBefore);
    assert.equal(app.getState().transactions.some(t => t.loanId === third), false);
    assert.ok(loan(app, second));
  });
});

describe('loan repayment plans', () => {
  const T = taka => taka * 100;
  // Borrow ৳12,000 on 20 Dec 2025, 12 monthly payments starting Jan 2026.
  function setup(now, { interestPct = 0, payments = [] } = {}) {
    const storage = {};
    const first = loadApp({ now: '2025-12-20T12:00:00+06:00', storage });
    first.app.addLoanEntry({ action: 'borrow', person: 'Bikash', amount: T(12000), date: '2025-12-20',
      plan: { months: 12, interestPct, startMonth: '2026-01' } });
    payments.forEach(([date, taka]) => assert.equal(
      first.app.addLoanEntry({ action: 'repay', person: 'Bikash', amount: T(taka), date }).ok, true));
    first.app.saveState();
    return loadApp({ now, storage }).app;
  }

  test('interest is added to the total and split evenly', () => {
    const app = setup('2026-01-10T12:00:00+06:00', { interestPct: 12 });
    const p = app.getLoanPlanStatus('Bikash');
    assert.equal(p.total, T(13440));
    assert.equal(p.due, T(1120));
    assert.equal(app.getLoanSummary().toRepay, T(13440), 'you owe the interest too');
  });

  test('paying extra lowers the payment for the remaining months', () => {
    const app = setup('2026-02-10T12:00:00+06:00', { payments: [['2026-01-15', 3000]] });
    const p = app.getLoanPlanStatus('Bikash');
    // ৳9,000 left over 11 months
    assert.equal(p.due, Math.round(T(9000) / 11));
    assert.equal(p.monthsLeft, 11);
    assert.equal(p.remaining, T(9000));
  });

  test('paying extra this month shows the new monthly amount straight away', () => {
    const app = setup('2026-01-20T12:00:00+06:00', { payments: [['2026-01-15', 3000]] });
    const p = app.getLoanPlanStatus('Bikash');
    assert.equal(p.leftThisMonth, 0);
    assert.equal(p.nextPerMonth, Math.round(T(9000) / 11));
  });

  test('paying less carries the difference into next month', () => {
    const app = setup('2026-02-10T12:00:00+06:00', { payments: [['2026-01-15', 400]] });
    const p = app.getLoanPlanStatus('Bikash');
    assert.equal(p.due, T(1000 + 600));
  });

  test('after the last month everything left is due; paying it all finishes the plan', () => {
    const late = setup('2027-03-05T12:00:00+06:00', { payments: [['2026-01-15', 1000]] });
    const p = late.getLoanPlanStatus('Bikash');
    assert.equal(p.state, 'overdue');
    assert.equal(p.leftThisMonth, T(11000));

    const done = setup('2026-03-05T12:00:00+06:00', { payments: [['2026-01-15', 2000], ['2026-02-10', 10000]] });
    assert.equal(done.getLoanPlanStatus('Bikash').state, 'done');
    assert.equal(done.getLoanSummary().toRepay, 0);
  });

  test('Safe to Spend subtracts only what is left to pay this month', () => {
    const app = setup('2026-01-10T12:00:00+06:00', { payments: [['2026-01-05', 300]] });
    const s = app.getLoanSummary();
    assert.equal(s.toRepay, T(11700));
    assert.equal(s.repayThisMonth, T(700));
    assert.equal(s.planDueThisMonth, T(700));
  });

  test('bad plans are refused', () => {
    const { app } = loadApp();
    assert.equal(app.addLoanEntry({ action: 'borrow', person: 'X', amount: 100, plan: { months: 0 } }).ok, false);
    assert.equal(app.addLoanEntry({ action: 'borrow', person: 'X', amount: 100, plan: { months: 6, interestPct: -5 } }).ok, false);
  });
});

describe('voice assistant (Gemini)', () => {
  const NOW = '2026-12-21T12:00:00+06:00';
  const KEY = 'takaflow_ai_settings_v1';
  // A fake Gemini: records requests and answers with `reply` (an object) or an error.
  function fakeGemini(replies) {
    const calls = [];
    const fetch = async (url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push({ url, headers: opts.headers, body });
      const r = replies.shift();
      if (r.status) return { ok: false, status: r.status, json: async () => ({ error: { message: r.message || '' } }) };
      return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(r) }] } }] }) };
    };
    return { fetch, calls };
  }
  const withKey = () => ({ [KEY]: JSON.stringify({ apiKey: 'test-key' }) });

  test('turns an instruction into checked entries, and saves only on confirm', async () => {
    const g = fakeGemini([{ actions: [
      { type: 'expense', amount: 250, category: 'Food', walletId: 'w-bkash', note: 'lunch' },
      { type: 'lend', amount: 500, person: 'Rafi' }
    ] }]);
    const { app } = loadApp({ now: NOW, storage: withKey(), fetch: g.fetch });
    const before = app.getState().transactions.length;
    const bkashBefore = app.getBalances()['w-bkash'];
    const res = await app.callGemini('lunch 250 from bkash and lent rafi 500');
    assert.equal(g.calls[0].headers['x-goog-api-key'], 'test-key');
    assert.match(g.calls[0].url, /models\/gemini-3\.5-flash-lite:generateContent$/);
    const drafts = res.actions.map(app.normalizeAiAction);
    assert.deepEqual(drafts.map(d => d.ok), [true, true]);
    assert.equal(drafts[0].action.amount, 25000);
    assert.equal(app.getState().transactions.length, before, 'nothing saved before confirming');
    assert.equal(app.saveAiDrafts(drafts), 2);
    assert.equal(app.getState().transactions.length, before + 2);
    assert.equal(app.getBalances()['w-bkash'], bkashBefore - 25000);
    assert.equal(app.getLoanSummary().toCollect, 50000);
  });

  test('sends wallet names and open loans, but no balances', async () => {
    const g = fakeGemini([{ actions: [] }]);
    const { app } = loadApp({ now: NOW, storage: withKey(), fetch: g.fetch });
    app.addLoanEntry({ action: 'borrow', person: 'Bikash', amount: 200000 });
    await app.callGemini('hello');
    const prompt = g.calls[0].body.contents[0].parts[0].text;
    assert.match(prompt, /bKash/);
    assert.match(prompt, /Bikash/);
    assert.doesNotMatch(prompt, /openingBalance|balance"/);
  });

  test('bad answers are not saved: unknown wallet, missing amount, unclear loan', () => {
    const { app } = loadApp({ now: NOW });
    app.addLoanEntry({ action: 'borrow', person: 'Bikash', amount: 100000 });
    app.addLoanEntry({ action: 'borrow', person: 'Bikash', amount: 50000 });
    const noWallet = app.normalizeAiAction({ type: 'expense', amount: 100, category: 'Snacks', walletId: 'nope' });
    assert.equal(noWallet.ok, true);
    assert.equal(noWallet.action.walletId, 'w-cash', 'falls back to Cash');
    assert.equal(noWallet.action.category, 'Food', 'falls back to a real category');
    assert.equal(noWallet.warnings.length, 2);
    assert.equal(app.normalizeAiAction({ type: 'expense', amount: 0 }).ok, false);
    assert.equal(app.normalizeAiAction({ type: 'teleport', amount: 5 }).ok, false);
    const unclear = app.normalizeAiAction({ type: 'repay', amount: 100, person: 'Bikash' });
    assert.equal(unclear.ok, false);
    assert.match(unclear.error, /2 open loans/);
    assert.equal(app.normalizeAiAction({ type: 'transfer', amount: 100, walletId: 'w-cash', toWalletId: 'w-cash' }).ok, false);
    const future = app.normalizeAiAction({ type: 'income', amount: 100, category: 'Salary', walletId: 'w-bank', date: '2030-01-01' });
    assert.equal(future.action.date, '2026-12-21');
  });

  test('tells Gemini about sound-alike speech mistakes and sends the other guesses', async () => {
    const g = fakeGemini([{ actions: [{ type: 'expense', amount: 20, category: 'Food', walletId: 'w-cash', note: 'tea' }] }]);
    const { app } = loadApp({ now: NOW, storage: withKey(), fetch: g.fetch });
    await app.callGemini('T 20 on cache', ['T 20 on cache', 'tea 20 on cash', 'T20 on cache']);
    const prompt = g.calls[0].body.contents[0].parts[0].text;
    assert.match(prompt, /"cache".*= cash/);
    assert.match(prompt, /User said: "T 20 on cache"/);
    assert.match(prompt, /Other guesses.*"tea 20 on cash".*"T20 on cache"/);
    assert.doesNotMatch(prompt, /Other guesses.*"T 20 on cache"/, 'the main text is not repeated as a guess');
  });

  test('English uses standard (international) English; any other saved value falls back to it', () => {
    const { app } = loadApp({ now: NOW, storage: { takaflow_ai_settings_v1: JSON.stringify({ apiKey: 'k', lang: 'en-IN' }) } });
    assert.equal(app.getAiLang(), 'en-US');
    const bn = loadApp({ now: NOW, storage: { takaflow_ai_settings_v1: JSON.stringify({ apiKey: 'k', lang: 'bn-BD' }) } });
    assert.equal(bn.app.getAiLang(), 'bn-BD');
  });

  test('keep listening: restarts after each pause, skips errors, stops after silence', async () => {
    const speech = [
      ['T 20 on cache', 'tea 20 on cash'],
      new Error('No match'),            // a pause with nothing understood
      ['rickshaw 50 bikash'],
      [], [], []                        // silence: stops by itself
    ];
    const { app } = loadApp({ now: NOW, nativePrefs: {}, speech });
    const parts = await app.listenSession('en-US', true);
    assert.deepEqual(parts.map(p => p[0]), ['T 20 on cache', 'rickshaw 50 bikash']);
    assert.deepEqual(app.speechAlternatives(parts), ['part 1 ("T 20 on cache") may also be: "tea 20 on cash"']);
  });

  test('without keep listening, one pause ends it', async () => {
    const { app } = loadApp({ now: NOW, nativePrefs: {}, speech: [['tea 20 cash'], ['never heard']] });
    const parts = await app.listenSession('en-US', false);
    assert.equal(parts.length, 1);
  });

  test('everything said is sent to Gemini together, with each part\'s other guesses', async () => {
    const g = fakeGemini([{ actions: [
      { type: 'expense', amount: 20, category: 'Food', walletId: 'w-cash', note: 'tea' },
      { type: 'expense', amount: 50, category: 'Transport', walletId: 'w-bkash', note: 'rickshaw' }
    ] }]);
    const speech = [['T 20 on cache', 'tea 20 on cash'], ['rickshaw 50 bikash'], [], [], []];
    const { app, elements } = loadApp({ now: NOW, nativePrefs: {}, speech, storage: withKey(), fetch: g.fetch });
    app.openAssistant();
    await app.toggleListening();
    for (let i = 0; i < 5; i++) await settle();
    assert.equal(elements['ai-text'].value, 'T 20 on cache, rickshaw 50 bikash');
    assert.equal(g.calls.length, 1, 'one request for everything');
    const prompt = g.calls[0].body.contents[0].parts[0].text;
    assert.match(prompt, /part 1 .{0,30}T 20 on cache.{0,10} may also be: .{0,4}tea 20 on cash/);
    assert.match(elements['ai-results'].innerHTML, /Spent ৳20/);
    assert.match(elements['ai-results'].innerHTML, /Spent ৳50/);
  });

  test('falls back to the other JSON-output setting when Gemini rejects one', async () => {
    const g = fakeGemini([{ status: 400, message: 'Invalid JSON payload received. Unknown name "responseJsonSchema"' }, { actions: [] }]);
    const { app } = loadApp({ now: NOW, storage: withKey(), fetch: g.fetch });
    await app.callGemini('hi');
    assert.ok(g.calls[0].body.generationConfig.responseJsonSchema);
    assert.ok(g.calls[1].body.generationConfig.responseFormat);
  });

  test('clear errors: no key, bad key, rate limit, offline', async () => {
    const { app } = loadApp({ now: NOW });
    await assert.rejects(app.callGemini('x'), /API key first/);
    const bad = loadApp({ now: NOW, storage: withKey(), fetch: fakeGemini([{ status: 400, message: 'API key not valid. Please pass a valid API key.' }]).fetch });
    await assert.rejects(bad.app.callGemini('x'), /rejected the API key/);
    const busy = loadApp({ now: NOW, storage: withKey(), fetch: fakeGemini([{ status: 429 }]).fetch });
    await assert.rejects(busy.app.callGemini('x'), /limit reached/);
    const off = loadApp({ now: NOW, storage: withKey() });
    await assert.rejects(off.app.callGemini('x'), /internet/);
  });

  test('auto switch: a used-up daily limit falls back to Flash-Lite until the reset', async () => {
    const storage = { [KEY]: JSON.stringify({ apiKey: 'test-key', model: 'gemini-3.8-flash' }) };
    const g = fakeGemini([
      { status: 429, message: 'Quota exceeded for metric: generate_content_free_tier_requests, limit: 20, quotaId: GenerateRequestsPerDayPerProjectPerModel-FreeTier' },
      { actions: [] },
      { actions: [] }
    ]);
    const { app } = loadApp({ now: NOW, storage, fetch: g.fetch });
    const r = await app.callGemini('tea 20');
    assert.equal(r.fellBack, true);
    assert.match(g.calls[0].url, /gemini-3\.8-flash:/);
    assert.match(g.calls[1].url, /gemini-3\.5-flash-lite:/);
    const saved = JSON.parse(storage[KEY]);
    assert.equal(saved.model, 'gemini-3.8-flash', 'the chosen model is kept');
    assert.equal(saved.fallbackUntil, Date.UTC(2026, 11, 21, 8), 'until midnight Pacific (08:00 UTC)');
    await app.callGemini('lunch 100');
    assert.equal(g.calls.length, 3, 'no wasted request on the used-up model');
    assert.match(g.calls[2].url, /flash-lite:/);
  });

  test('auto switch: a per-minute limit falls back only briefly; Flash-Lite itself has no fallback', async () => {
    const storage = { [KEY]: JSON.stringify({ apiKey: 'test-key', model: 'gemini-3.8-flash' }) };
    const g = fakeGemini([{ status: 429, message: 'Resource exhausted. Please try again later.' }, { actions: [] }]);
    const { app } = loadApp({ now: NOW, storage, fetch: g.fetch });
    assert.equal((await app.callGemini('x')).fellBack, true);
    assert.equal(JSON.parse(storage[KEY]).fallbackUntil, new Date(NOW).getTime() + 2 * 60 * 1000);
    const lite = loadApp({ now: NOW, storage: withKey(), fetch: fakeGemini([{ status: 429 }]).fetch });
    await assert.rejects(lite.app.callGemini('x'), /limit reached/);
  });

  test('auto switch: other errors are not hidden by the fallback', async () => {
    const storage = { [KEY]: JSON.stringify({ apiKey: 'test-key', model: 'gemini-9-nope' }) };
    const g = fakeGemini([{ status: 404, message: 'not found' }]);
    const { app } = loadApp({ now: NOW, storage, fetch: g.fetch });
    await assert.rejects(app.callGemini('x'), /gemini-9-nope" was not found/);
    assert.equal(g.calls.length, 1);
  });

  test('a new install has no key: the assistant asks for the user\'s own key and calls nothing', async () => {
    let called = false;
    const { app, elements } = loadApp({ now: NOW, fetch: async () => { called = true; } });
    app.openAssistant();
    assert.equal(elements['ai-setup'].classList.contains('hidden'), false, 'key setup is shown');
    assert.equal(elements['ai-main'].classList.contains('hidden'), true);
    assert.equal(elements['ai-key'].value, '', 'no key is pre-filled');
    await assert.rejects(app.callGemini('lunch 100'), /API key first/);
    assert.equal(called, false, 'Gemini is never called without the user\'s key');
  });

  test('importing a backup from someone else never brings a key with it', () => {
    const storage = withKey();
    const { app } = loadApp({ now: NOW, storage });
    app.saveState();
    const exported = storage[STORAGE_KEY];
    const fresh = loadApp({ now: NOW, storage: { [STORAGE_KEY]: exported } });
    fresh.app.openAssistant();
    assert.equal(fresh.elements['ai-key'].value, '');
  });

  test('the API key is never part of the saved data or backups', () => {
    const storage = withKey();
    const { app } = loadApp({ now: NOW, storage });
    app.saveState();
    assert.doesNotMatch(storage[STORAGE_KEY], /test-key/);
    assert.doesNotMatch(JSON.stringify(app.getState()), /test-key/);
  });
});

describe('old loans (from before tracking)', () => {
  const NOW = '2026-12-21T12:00:00+06:00';
  const T = taka => taka * 100;
  const loan = (app, id) => app.getLoanSummary().loans.find(l => l.id === id);

  test('an old loan never changes a wallet; already-paid lowers what is left', () => {
    const { app } = loadApp({ now: NOW });
    const before = app.getBalances();
    const id = app.addLoanEntry({ action: 'borrow', person: 'Bikash', amount: T(10000), date: '2026-06-01', old: true, paidBefore: T(4000) }).id;
    assert.deepEqual(app.getBalances(), before, 'no wallet changed');
    assert.equal(loan(app, id).remaining, T(6000));
    assert.equal(app.getLoanSummary().toRepay, T(6000));
  });

  test('payments after entering it change Cash as usual and cannot exceed what is left', () => {
    const { app } = loadApp({ now: NOW });
    const id = app.addLoanEntry({ action: 'lend', person: 'Rafi', amount: T(3000), old: true, paidBefore: T(1000) }).id;
    const cash = app.getBalances()['w-cash'];
    assert.equal(app.addLoanEntry({ action: 'collect', amount: T(2001), loanId: id }).ok, false);
    assert.equal(app.addLoanEntry({ action: 'collect', amount: T(2000), loanId: id }).ok, true);
    assert.equal(app.getBalances()['w-cash'], cash + T(2000));
    assert.equal(loan(app, id).open, false);
  });

  test('already paid cannot be more than the loan', () => {
    const { app } = loadApp({ now: NOW });
    assert.equal(app.addLoanEntry({ action: 'borrow', person: 'X', amount: T(100), old: true, paidBefore: T(101) }).ok, false);
    assert.equal(app.addLoanEntry({ action: 'borrow', person: 'X', amount: T(100), old: true, paidBefore: -1 }).ok, false);
  });

  test('a plan on an old loan spreads only what is still owed', () => {
    const { app } = loadApp({ now: '2027-01-10T12:00:00+06:00' });
    const id = app.addLoanEntry({ action: 'borrow', person: 'Bikash', amount: T(12000), date: '2026-01-01', old: true, paidBefore: T(6000),
      plan: { months: 6, startMonth: '2027-01' } }).id;
    const p = app.getLoanPlanStatus(id);
    assert.equal(p.total, T(6000));
    assert.equal(p.due, T(1000));
  });

  test('works without a Cash wallet, since no wallet is used', () => {
    const { app } = loadApp({ now: NOW });
    const w = app.getState().wallets.find(x => x.id === 'w-cash');
    w.name = 'Pocket'; w.type = 'Bank';
    assert.equal(app.addLoanEntry({ action: 'borrow', person: 'Bikash', amount: T(500), old: true }).ok, true);
  });

  test('editing: turn a normal loan into an old one (cash restored) and set already paid', () => {
    const { app } = loadApp({ now: NOW });
    const cash = app.getBalances()['w-cash'];
    const id = app.addLoanEntry({ action: 'borrow', person: 'Bikash', amount: T(5000) }).id;
    assert.equal(app.getBalances()['w-cash'], cash + T(5000));
    assert.equal(app.updateTransaction(id, { old: true, paidBefore: T(2000) }).ok, true);
    assert.equal(app.getBalances()['w-cash'], cash, 'the borrowed cash is taken back out');
    assert.equal(loan(app, id).remaining, T(3000));
    assert.equal(app.updateTransaction(id, { paidBefore: T(6000) }).ok, false, 'more than the loan');
    assert.equal(app.updateTransaction(id, { old: false }).ok, true);
    assert.equal(app.getBalances()['w-cash'], cash + T(5000));
    assert.equal(loan(app, id).paidBefore, 0);
  });
});

describe('reset everything', () => {
  const NOW = '2026-12-21T12:00:00+06:00';
  const KEY = 'takaflow_ai_settings_v1';

  test('needs RESET typed; then empties everything but keeps 3 wallets at 0', () => {
    const storage = { [KEY]: JSON.stringify({ apiKey: 'k1' }) };
    const { app } = loadApp({ now: NOW, storage });
    app.addLoanEntry({ action: 'borrow', person: 'Bikash', amount: 50000 });
    const doc = app.getDoc();
    app.openResetAll();
    assert.equal(doc.getElementById('reset-all-go').disabled, true);
    doc.getElementById('reset-all-word').value = 'reste';
    app.confirmResetAll();
    assert.ok(app.getState().transactions.length > 0, 'wrong word: nothing deleted');
    doc.getElementById('reset-all-word').value = ' reset ';
    app.updateResetAllButton();
    assert.equal(doc.getElementById('reset-all-go').disabled, false);
    app.confirmResetAll();
    const st = app.getState();
    assert.deepEqual([st.transactions.length, st.budgets.length, st.incomeSources.length], [0, 0, 0]);
    assert.deepEqual(Object.values(app.getBalances()), [0, 0, 0]);
    assert.ok(app.getLoanCashWallet(), 'loans still have a Cash wallet');
    assert.equal(app.getAiKey(), 'k1', 'API key kept unless asked');
    const saved = JSON.parse(storage.takaflow_sweet_v1);
    assert.equal(saved.transactions.length, 0, 'saved, so it stays reset after reopening');
    assert.equal(loadApp({ now: NOW, storage }).app.getState().transactions.length, 0);
  });

  test('can also remove the Gemini key', () => {
    const storage = { [KEY]: JSON.stringify({ apiKey: 'k1' }) };
    const { app } = loadApp({ now: NOW, storage });
    app.openResetAll();
    app.getDoc().getElementById('reset-all-key').checked = true;
    app.getDoc().getElementById('reset-all-word').value = 'RESET';
    app.confirmResetAll();
    assert.equal(app.getAiKey(), '');
    assert.equal(JSON.parse(storage[KEY]).apiKey, '');
  });
});

describe('editing saved entries', () => {
  const NOW = '2026-12-21T12:00:00+06:00';
  const tx = (app, id) => app.getState().transactions.find(t => t.id === id);
  function withExpense() {
    const { app, elements } = loadApp({ now: NOW });
    app.getState().transactions.push({ id: 'e1', type: 'expense', amount: 50000, category: 'Food', walletId: 'w-cash', toWalletId: null, note: 'lunch', date: '2026-12-20' });
    return { app, elements };
  }

  test('expense: change amount, category, wallet, date and note; balances follow', () => {
    const { app } = withExpense();
    const before = app.getBalances();
    const res = app.updateTransaction('e1', { amount: 20000, category: 'Transport', walletId: 'w-bkash', date: '2026-12-19', note: 'rickshaw' });
    assert.equal(res.ok, true);
    const after = app.getBalances();
    assert.equal(after['w-cash'], before['w-cash'] + 50000, 'old wallet gets the money back');
    assert.equal(after['w-bkash'], before['w-bkash'] - 20000);
    assert.deepEqual([tx(app, 'e1').category, tx(app, 'e1').date, tx(app, 'e1').note], ['Transport', '2026-12-19', 'rickshaw']);
  });

  test('expense can become income or a transfer; a same-wallet transfer is refused', () => {
    const { app } = withExpense();
    assert.equal(app.updateTransaction('e1', { type: 'income', category: 'Salary' }).ok, true);
    assert.equal(tx(app, 'e1').type, 'income');
    assert.equal(app.updateTransaction('e1', { type: 'transfer', walletId: 'w-cash', toWalletId: 'w-cash' }).ok, false);
    assert.equal(tx(app, 'e1').type, 'income', 'a refused edit changes nothing');
    assert.equal(app.updateTransaction('e1', { type: 'transfer', walletId: 'w-bank', toWalletId: 'w-cash' }).ok, true);
    assert.equal(tx(app, 'e1').category, 'Transfer');
  });

  test('bad values are refused: zero amount, bad date, missing wallet', () => {
    const { app } = withExpense();
    assert.equal(app.updateTransaction('e1', { amount: 0 }).ok, false);
    assert.equal(app.updateTransaction('e1', { date: '21/12/2026' }).ok, false);
    assert.equal(app.updateTransaction('e1', { walletId: 'nope' }).ok, false);
    assert.equal(tx(app, 'e1').amount, 50000);
  });

  test('loan: cannot shrink below what was already paid; renaming moves its payments too', () => {
    const { app } = loadApp({ now: NOW });
    const id = app.addLoanEntry({ action: 'borrow', person: 'Bikash', amount: 500000 }).id;
    app.addLoanEntry({ action: 'repay', amount: 200000, loanId: id });
    assert.equal(app.updateTransaction(id, { amount: 100000 }).ok, false);
    assert.equal(app.updateTransaction(id, { amount: 300000 }).ok, true);
    assert.equal(app.updateTransaction(id, { person: 'Bikash Roy' }).ok, true);
    const s = app.getLoanSummary();
    assert.equal(s.people.filter(p => p.net !== 0).length, 1);
    assert.equal(s.people.find(p => p.name === 'Bikash Roy').net, -100000);
  });

  test('loan: lent/borrowed can be switched only while there are no payments', () => {
    const { app } = loadApp({ now: NOW });
    const id = app.addLoanEntry({ action: 'lend', person: 'Rafi', amount: 50000 }).id;
    assert.equal(app.updateTransaction(id, { loanAction: 'borrow' }).ok, true);
    app.addLoanEntry({ action: 'repay', amount: 10000, loanId: id });
    const res = app.updateTransaction(id, { loanAction: 'lend' });
    assert.equal(res.ok, false);
    assert.match(res.error, /already has payments/);
  });

  test('loan: adding a plan by editing works out the interest', () => {
    const { app } = loadApp({ now: NOW });
    const id = app.addLoanEntry({ action: 'borrow', person: 'Bikash', amount: 1000000 }).id;
    assert.equal(app.updateTransaction(id, { plan: { months: 12, interestPct: 12, startMonth: '2027-01' } }).ok, true);
    assert.equal(tx(app, id).interest, 120000);
    assert.equal(app.updateTransaction(id, { amount: 2000000 }).ok, true);
    assert.equal(tx(app, id).interest, 240000, 'interest follows the new amount');
    assert.equal(app.updateTransaction(id, { plan: null }).ok, true);
    assert.equal(tx(app, id).interest, undefined);
  });

  test('payment: move to another loan; paying more than a loan has is refused', () => {
    const { app } = loadApp({ now: NOW });
    const a = app.addLoanEntry({ action: 'borrow', person: 'Bikash', amount: 100000 }).id;
    const b = app.addLoanEntry({ action: 'borrow', person: 'Mitu', amount: 30000 }).id;
    const pay = app.addLoanEntry({ action: 'repay', amount: 50000, loanId: a }).id;
    assert.equal(app.updateTransaction(pay, { loanId: b }).ok, false, 'Mitu\'s loan is only ৳300');
    assert.equal(app.updateTransaction(pay, { amount: 30000, loanId: b }).ok, true);
    assert.equal(tx(app, pay).person, 'Mitu');
    const loans = app.getLoanSummary().loans;
    assert.equal(loans.find(l => l.id === a).remaining, 100000);
    assert.equal(loans.find(l => l.id === b).remaining, 0);
    assert.equal(app.updateTransaction(pay, { amount: 30001 }).ok, false);
  });

  test('adjustment: a signed amount can be edited', () => {
    const { app } = loadApp({ now: NOW });
    app.getState().transactions.push({ id: 'adj', type: 'adjustment', amount: -5000, category: 'Adjustment', walletId: 'w-cash', toWalletId: null, note: '', date: '2026-12-20' });
    assert.equal(app.updateTransaction('adj', { amount: -7000 }).ok, true);
    assert.equal(tx(app, 'adj').amount, -7000);
  });

  test('the edit pop-up saves changes', () => {
    const { app, elements } = withExpense();
    app.openEditTx('e1');
    assert.equal(elements['et-amount'].value, 500);
    elements['et-amount'].value = '120';
    elements['et-note'].value = 'tea and snacks';
    app.submitEditTx(submitEvent);
    assert.equal(tx(app, 'e1').amount, 12000);
    assert.equal(tx(app, 'e1').note, 'tea and snacks');
  });
});

describe('budgets', () => {
  test('edit modal shows taka and saves poisha', () => {
    const { app, elements } = loadApp();
    app.openBudgetModal('Food', 650000);
    assert.equal(elements['b-limit'].value, 6500);

    elements['b-category'].value = 'Food';
    elements['b-limit'].value = '7000.50';
    app.submitBudget(submitEvent);
    assert.equal(app.getState().budgets.find(b => b.category === 'Food').limit, 700050);
  });
});

describe('persistence', () => {
  test('v1 data migrates to poisha while keeping every wallet balance', () => {
    const v1 = {
      schemaVersion: 1,
      wallets: [{ id: 'w-cash', name: 'Cash', balance: 1234.5 }, { id: 'w-b', name: 'Bank', balance: 100 }],
      transactions: [
        { id: 't1', type: 'expense', amount: 10.25, walletId: 'w-cash', date: '2026-12-02' },
        { id: 't2', type: 'transfer', amount: 50, walletId: 'w-cash', toWalletId: 'w-b', date: '2026-12-03' }
      ],
      incomeSources: [{ id: 's1', name: 'Tuition', amount: 500, lastCreditedMonth: '2026-12', lastTxId: 't1' }],
      budgets: [{ category: 'Food', limit: 99.99 }]
    };
    const { app } = loadApp({ storage: { [STORAGE_KEY]: JSON.stringify(v1) }, now: '2026-12-21T12:00:00+06:00' });

    assert.deepEqual(app.getBalances(), { 'w-cash': 123450, 'w-b': 10000 });
    assert.equal(app.getState().schemaVersion, 2);
    assert.equal(app.getState().budgets[0].limit, 9999);
    assert.equal(app.getState().incomeSources[0].amount, 50000);
    assert.equal(app.getSourceTxForMonth('s1', '2026-12').id, 't1');
  });

  test('Android: data survives when the WebView loses localStorage', async () => {
    const storage = {};
    const nativePrefs = {};
    const first = loadApp({ storage, nativePrefs, now: '2026-12-21T12:00:00+06:00' });
    await first.app.syncWithNativeStorage();
    first.app.adjustWalletBalance('w-cash', 123400);
    first.app.saveState();
    await new Promise(r => setImmediate(r)); // let the async native write finish

    // The WebView never flushed localStorage to disk, so it comes back empty
    for (const k of Object.keys(storage)) delete storage[k];
    const reopened = loadApp({ storage, nativePrefs, now: '2026-12-21T12:05:00+06:00' });
    assert.equal(reopened.app.getBalances()['w-cash'], 810000); // demo data at first paint...
    await settle(); // ...the app checks native storage by itself at startup...
    assert.equal(reopened.app.getBalances()['w-cash'], 123400); // ...and restores the real data
    assert.ok(storage[STORAGE_KEY], 'localStorage is refilled from native storage');
  });

  test('Android: data saved before native storage existed is copied into it', async () => {
    const storage = {};
    const web = loadApp({ storage, now: '2026-12-21T12:00:00+06:00' }); // old version: localStorage only
    web.app.adjustWalletBalance('w-bank', 5000000);
    web.app.saveState();

    const nativePrefs = {};
    const upgraded = loadApp({ storage, nativePrefs, now: '2026-12-22T09:00:00+06:00' });
    await settle();
    assert.equal(JSON.parse(nativePrefs[STORAGE_KEY]).transactions.at(-1).type, 'adjustment');
    assert.equal(upgraded.app.getBalances()['w-bank'], 5000000);
  });

  test('Android: the newer copy wins when both storages have data', async () => {
    const storage = {};
    const nativePrefs = {};
    const a = loadApp({ storage, nativePrefs, now: '2026-12-21T12:00:00+06:00' });
    await a.app.syncWithNativeStorage();
    await new Promise(r => setImmediate(r));

    // Native has a newer save than localStorage (e.g. localStorage write was lost)
    const newer = JSON.parse(nativePrefs[STORAGE_KEY]);
    newer.lastUpdated = '2026-12-21T13:00:00.000Z';
    newer.wallets[0].name = 'Pocket';
    nativePrefs[STORAGE_KEY] = JSON.stringify(newer);

    const b = loadApp({ storage, nativePrefs, now: '2026-12-21T20:00:00+06:00' });
    await settle();
    assert.equal(b.app.getWallet('w-cash').name, 'Pocket');
  });

  test('unreadable saved data is kept as a copy, never silently overwritten', () => {
    const storage = { [STORAGE_KEY]: '{not json' };
    const { app } = loadApp({ storage });

    const copies = Object.keys(storage).filter(k => k.startsWith(`${STORAGE_KEY}_corrupt_`));
    assert.equal(copies.length, 1);
    assert.equal(storage[copies[0]], '{not json');
    assert.ok(app.getStartupWarning());
  });
});
