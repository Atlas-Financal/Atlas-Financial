'use strict';
// The chat's quick answers (public/money-bot.js), on readings the page's real scripts drew. `node test/test-money-quick-answers.js`
//
// Failure it detects: an everyday question about a figure on the page that goes to Money, which takes minutes; an answer
// that prints anything but a published or printed figure (a sum, a difference, another period's figure without its name, a
// saved close, a withheld row); an answer to a question that was not wholly understood, which would keep a correction from
// Money. Release decision: any failure blocks.
//
// Three invented households. By hand:
//   HOME  test/fixtures/budget-surface-data.js, Aug 14 to 27: Groceries 212.40 + 96.15 = 308.55 of 450, Fuel 74.20 of 160 (85.80
//         left), Eating out 38.75 of 120 (81.25 left), 22.99 not sorted; 444.49 of 730 in all (285.51 left). The mortgage is paid,
//         hydro (Aug 18) and internet (Aug 24) are not. Income 2,600 in on Aug 14, 1,450 expected Aug 25. Surplus 1,655.
//   GOALS 700 saved: Lake trip 500 of 500, Winter tires 200 of 900. Water is due Oct 28, in the next pay period.
//   CARDS test/fixtures/money-chat-credit.js: Harbour card 34.40 still owing, the line of credit paid, Meadow card not known.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Quick = require('../public/money-bot.js');
const Forecast = require('../public/forecast');
const { loadStackPage } = require('./lib/budget-page-harness');
const H = require('./acceptance/harness');
const fx = require('./fixtures/budget-surface-data');

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log('  ok ' + name); };
// A page and the question it is asked, with everything handed over as the page hands it (public/money-bot.js, quickAnswer).
function household(page) {
  assert.equal(page.status(), 'rendered');
  const { StackBlocks, StackSheet } = page.sandbox, ctx = () => page.context();
  const html = () => ['waterfall', 'cards', 'credit'].map(name => page.blockHtml(name)).join('');
  const sheet = (key, start) => StackSheet.html(start ? { ...ctx(), selectedPeriodKey: start } : ctx(), key);
  const ask = (text, over = {}) => Quick.answer(text, { ctx: ctx(), html: html(), sheet, money: (v, o) => StackBlocks.money(v, o),
    billName: label => StackBlocks.billName(label), rangeLabel: v => StackBlocks.rangeLabel(v), ...over });
  return { page, ask, ctx, html, sheet, view: () => ctx().recommendation.payPeriodViews.find(v => v.start === ctx().selectedPeriodKey) };
}
const pick = (kind, ref, name) => ({ kind, ref, name });

(async () => {
  console.log('=== the chat\'s quick answers ===');
  const home = household(await loadStackPage({ data: fx.served({ mortgageObligation: true }) }));
  const world = H.baseWorld('2026-10-14'); world.savingsPool = {}; world.accounts.find(a => a.id === 'savings').value = 700;
  world.commitments = [['trip', 'Lake trip', '2026-11-20', 500], ['tires', 'Winter tires', '2026-12-10', 900]].map(([id, label, date, amount]) => ({ id, label, date, amount, confidence: 'confirmed', sinkingFund: true }));
  world.bills = [{ id: 'water', label: 'Water', frequency: 'monthly', day: 28, amount: 64.15, confidence: 'confirmed', payingAccount: 'chequing-a' }];
  const goals = household(await loadStackPage({ data: H.dataOf(world).data }));
  const plain = require('./fixtures/savings-daily-consumer-data')(); plain.debts = [];
  const cards = household(await loadStackPage({ data: plain, Forecast: { ...Forecast, recommend: require('./fixtures/money-chat-credit') } }));

  const SURPLUS = 'The surplus for this pay period is +$1,655.', BUDGET = 'The Budget has $285.51 left of $730.', WHOLE = 'The Budget: $444 of $730 is spent.';
  const GROCERIES = 'Groceries: $308.55 of $450 is spent.', FUEL = 'Fuel has $85.80 left of $160.', HYDRO = 'Hydro, $120, is due Aug 18.', UNPAID = 'Not yet. Hydro, $120, is not marked paid, due Aug 18.';
  const BILLS = 'Bills: $0 of $205 is paid.\nStill to pay:\nHydro, $120, due Aug 18\nInternet, $85, due Aug 24', WATER = 'Not in this pay period. Water, $64, is next due Oct 28.';
  const DALE = 'Dale\u2019s income: $2,600, in since Aug 14.', INCOME = DALE + '\nAmanda\u2019s income: $0.\nOther income: $1,450, expected Aug 25.\nTotal income: $4,050.';
  const HARBOUR = 'Harbour card: still owing $34.40 in this pay period (spent $53.40, paid back $19.00). Last balance $413.', LINE = 'HELOC: still owing $0 in this pay period (minimum $30, paid back $30).';
  const TRIP = 'Lake trip: goal $500, funded $500.', TIRES = 'Winter tires: goal $900, funded $200.', MONEY = null;
  // What people type, and what happens to it. MONEY: the message goes to Money.
  const TABLE = [
    [home, 'whats my surplus', SURPLUS], [home, 'What is the surplus?', SURPLUS], [home, 'hows the surplus looking', SURPLUS], [home, 'surplus', SURPLUS], [home, 'surpluss', SURPLUS], [home, 'how much surplus do we have right now', SURPLUS],
    [home, 'how much is left for groceries', GROCERIES], [home, 'grocerys left', GROCERIES], [home, 'whats left in fuel', FUEL], [home, 'fule left?', FUEL], [home, 'how much can we still spend on fuel', FUEL],
    [home, 'Hey Money, how much is left for fuel please', FUEL], [home, 'are we over on groceries', GROCERIES], [home, 'hows groceries doing', GROCERIES], [home, 'what are we over on', 'No budget line is over.'],
    [home, 'how much is left in the budget', BUDGET], [home, 'how much do we have left to spend', BUDGET], [home, 'whats left in the budgit', BUDGET], [home, 'how much have we spent', WHOLE], [home, 'how much did we spend in total', WHOLE],
    [home, 'what did we spend on eating out', '$38.75 spent on Eating out, of $120.'], [home, 'spent on other spending so far', '$22.99 spent on Other spending.'],
    [home, 'how much did we spend at the diner', 'One purchase at Synthetic diner in the budget: Aug 18, $38.75 in Eating out.'], [home, 'spent at synthetic market', 'One purchase at Synthetic market in the budget: Aug 19, $96.15 in Groceries.'],
    [home, 'is hydro paid', UNPAID], [home, 'did we pay hydro yet', UNPAID], [home, 'has the mortgage been paid', 'Yes, Mortgage, $1,400, is paid.'],
    [home, 'when is hydro due', HYDRO], [home, 'hydor due', HYDRO], [home, 'whens hydro due', HYDRO], [home, 'how much is hydro', HYDRO], [home, 'when does internet come out', 'Internet, $85, is due Aug 24.'], [goals, 'when is water due', WATER], [goals, 'is water paid', WATER],
    [home, 'what bills are still to come', BILLS], [home, 'which bills are left', BILLS], [home, 'whats the next bill', BILLS], [home, 'are all the bills paid', BILLS], [home, 'how much are the bills', BILLS],
    [home, 'what income is expected', INCOME], [home, 'total income', INCOME], [home, 'did dale get paid', DALE], [home, 'how much is amandas income', 'Amanda\u2019s income: $0.'],
    [cards, 'how much do we owe on harbour', HARBOUR], [cards, 'harbour card balance', HARBOUR], [cards, 'whats left to pay on the harbor card', HARBOUR], [cards, 'how much have we paid back on harbour', HARBOUR],
    [cards, 'what do we still owe on the line of credit', LINE], [cards, 'heloc minimum', LINE], [cards, 'how much do we owe on the cards', 'Credit: $49 paid back of $83.40.'],
    [goals, 'how much is saved for the lake trip', TRIP], [goals, 'how much do we still need for winter tires', TIRES], [goals, 'whats needed for the tires', TIRES],
    // Not sure which one is meant.
    [home, 'how much is left', MONEY], [home, 'is it paid', MONEY], [home, 'whats this', MONEY], [home, 'when is it due', MONEY], [home, 'spent at synthetic', MONEY], [home, 'did my pay come in', MONEY], [cards, 'how much do we owe on the visa', MONEY],
    // Not known to the page.
    [cards, 'how much do we owe on meadow', MONEY], [cards, 'heloc balance', MONEY], [goals, 'whats left for the lake trip', MONEY], [home, 'how much did we spend last month', MONEY], [home, 'whats the surplus next pay period', MONEY],
    // A why, a wish, a change, a plan, a correction, an ordinary sentence.
    [home, 'why is the surplus so low', MONEY], [home, 'the surplus is wrong', MONEY], [home, 'move the diner to groceries', MONEY], [home, 'the diner was not groceries', MONEY], [home, 'hydro was paid by amanda', MONEY], [home, 'I paid hydro', MONEY], [home, 'hydro is paid', MONEY], [home, 'paid hydro today', MONEY], [home, 'have paid the internet', MONEY], [home, 'dale got paid', MONEY], [home, 'hydro is due today', MONEY], [home, 'we spent on groceries', MONEY],
    [home, 'hydro paid?', UNPAID], [home, 'tell me the surplus', SURPLUS],
    [home, 'is hydro paid twice', MONEY], [home, 'can we afford a new tv', MONEY], [home, 'how much is left for groceries after the refund', MONEY], [home, 'we spent 40 on groceries for my mother', MONEY], [home, 'make the fuel budget 200', MONEY],
    [home, 'there is 20 left on the gift card', MONEY], [home, 'groceries', MONEY], [home, 'paid', MONEY], [home, 'left', MONEY], [home, 'yes', MONEY], [home, 'No', MONEY], [home, 'ok', MONEY], [home, '', MONEY], [home, 'got it', MONEY], [home, 'hows dale', MONEY],
  ];
  check('what happens to ' + TABLE.length + ' everyday phrasings', () => {
    const wrong = TABLE.map(([where, text, expected]) => [text, where.ask(text), expected]).filter(([, got, expected]) => got !== expected);
    assert.deepEqual(wrong, []);
    assert.ok(TABLE.filter(row => row[2]).length >= 50 && TABLE.filter(row => !row[2]).length >= 30);
  });

  check('no answer holds a figure that is not published for the period or printed by the page', () => {
    const numbers = value => (typeof value === 'number' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(numbers) : []);
    for (const where of [home, goals, cards]) {
      const money = v => [false, true].map(cents => where.page.sandbox.StackBlocks.money(Math.abs(v), { cents }));
      const published = new Set(numbers(where.view()).flatMap(money));
      const keys = [...where.html().matchAll(/data-stack-sheet="([^"]+)"/g)].map(m => m[1]);
      for (const text of [where.html(), ...keys.map(key => where.sheet(key))]) for (const m of String(text).matchAll(/\$\d(?:[\d,]*\d)?(?:\.\d\d)?/g)) published.add(m[0]);
      if (where === goals) published.add('$64');
      for (const [from, text] of TABLE) if (from === where) for (const m of String(where.ask(text) || '').matchAll(/\$\d(?:[\d,]*\d)?(?:\.\d\d)?/g)) assert.ok(published.has(m[0]), text + ': ' + m[0]);
    }
  });

  check('one wrong letter is put right only when a single word of ours fits; an ordinary word is never bent into one', () => {
    for (const [text, expected] of [['whats left for feul', FUEL], ['how much is lefft for fuel', FUEL], ['how much is lft for fuel', null], ['is hydr paid', UNPAID], ['internt due', 'Internet, $85, is due Aug 24.'], ['wats the surplus', SURPLUS], ['full left', null], ['pool left', null], ['is hydra apid', null], ['what is feel', null]]) assert.equal(home.ask(text), expected, text);
  });

  check('what is pointed at answers "this", "here" and "it"', () => {
    const fuel = pick('budget row', 'budget:fuel', 'Fuel'), out = pick('budget row', 'budget:restaurants', 'Eating out'), hydro = pick('bill', 'bill:hydro@2026-08-18', 'Hydro');
    for (const [where, text, picks, expected] of [[home, 'How much is left?', [fuel, out], FUEL + '\nEating out has $81.25 left of $120.'], [home, 'What did we spend here?', [fuel], '$74.20 spent on Fuel, of $160.'], [home, 'whats this', [fuel], FUEL],
      [home, 'Is it paid?', [hydro], UNPAID], [home, 'when is this due', [hydro], HYDRO], [home, 'what is this', [hydro], HYDRO], [home, 'whats this', [pick('line', undefined, 'Surplus after deductions')], SURPLUS],
      [home, 'whats this', [pick('line', undefined, 'Total income')], 'Total income: $4,050.'], [home, 'what is this', [pick('card', undefined, 'Budget')], BUDGET], [home, 'what is this', [pick('card', undefined, 'Bills')], BILLS],
      [cards, 'whats this', [pick('credit card', 'card:harbour', 'Harbour card')], HARBOUR], [goals, 'whats this', [pick('savings goal', 'savings:commitment:tires', 'Winter tires')], TIRES],
      [home, 'What did we spend here?', [pick('purchase', undefined, 'Synthetic diner')], 'One purchase at Synthetic diner in the budget: Aug 18, $38.75 in Eating out.'],
      // What a purchase was is what Money is asked for; a mixed choice, a bank account and something else than was asked are no clear question.
      [home, 'whats this', [pick('purchase', undefined, 'Synthetic diner')], null], [home, 'whats this', [fuel, hydro], null], [home, 'Is it paid?', [fuel], null], [home, 'whats this', [pick('card', undefined, 'Bills account')], null]]) {
      assert.equal(where.ask(text, { picks }), expected, text + ' ' + picks.map(p => p.name));
    }
  });

  check('several purchases at a shop are listed, never added up', () => {
    const view = structuredClone(home.view()), groceries = view.householdBudget.find(r => r.id === 'groceries');
    for (const buy of groceries.recon) buy.displayedPayee = 'Synthetic market';
    const two = home.ask('What did we spend at the market?', { ctx: { ...home.ctx(), recommendation: { payPeriodViews: [view] } } });
    assert.equal(two, '2 purchases at Synthetic market in the budget:\nAug 19, $96.15 in Groceries\nAug 16, $212.40 in Groceries');
  });

  const changed = (where, change) => { const view = structuredClone(where.view()); change(view); return { ctx: { ...where.ctx(), recommendation: { payPeriodViews: [view] } } }; };
  check('a payment that is no clear yes or no, a withheld row and a reading that is not there go to Money', () => {
    for (const [name, over] of Object.entries({ pending: { stackBillPaymentEvidence: 'pending' }, tied: { stackBillPaid: true, stackBillPaymentEvidence: 'pending-tied' }, 'another amount': { stackBillPaymentEvidence: 'posted-differs' },
      'part paid': { partlyPaidRemainder: true }, 'not published': { stackBillPaid: undefined } })) {
      const with$ = changed(home, view => Object.assign(view.bills.find(b => b.id === 'hydro'), over));
      for (const text of ['is hydro paid', 'when is hydro due', 'which bills are left']) assert.equal(home.ask(text, with$), null, name + ': ' + text);
    }
    const held = changed(home, view => Object.assign(view.householdBudget.find(r => r.id === 'fuel'), { withheldReason: 'invented' }));
    for (const text of ['how much is left for fuel', 'spent on fuel', 'what did we spend at the diner', 'what are we over on']) assert.equal(home.ask(text, held), null, text);
    for (const over of [{ savedClose: true }, { ctx: { ...home.ctx(), recommendation: null } }, { html: '' }]) assert.equal(home.ask('surplus', over), null);
  });

  check('an older reading is answered with its day, another pay period with its name, and never as the running one', () => {
    assert.equal(home.ask('surplus', { stale: true }), 'As of Aug 20: ' + SURPLUS);
    const { data } = home.ctx(), retained = { ...data, liveOverlay: { ...data.liveOverlay, retainedRefresh: { reason: 'invented' } } };
    assert.equal(home.ask('surplus', { ctx: { ...home.ctx(), data: retained } }), 'As of Aug 20: ' + SURPLUS);
    const keys = home.page.periodKeys(), now = home.page.selectedKey();
    home.page.selectPeriod(keys[keys.indexOf(now) + 1]);
    assert.equal(home.ask('whats the surplus'), 'Aug 28 \u2013 Sep 10: The surplus is +$1,870.');
    assert.equal(home.ask('total income'), 'Aug 28 \u2013 Sep 10: Dale\u2019s income: $2,600.\nAmanda\u2019s income: $0.\nOther income: $0.\nTotal income: $2,600.');
    for (const text of ['how much is left for fuel', 'how much have we spent', 'when is hydro due']) assert.equal(home.ask(text), null, 'nothing is known there yet: ' + text);
    home.page.selectPeriod(now); assert.equal(home.ask('surplus'), SURPLUS);
  });

  const over = household(await loadStackPage({ data: fx.served({ mortgageObligation: true, groceriesExtra: 300 }) }));
  check('a row over its budget says by how much, as published', () => {
    assert.equal(over.view().householdBudget.find(r => r.id === 'groceries').overspend, 158.55);
    for (const text of ['how much is left for groceries', 'what are we over on', 'which budgets are over']) assert.equal(over.ask(text), 'Groceries is $158.55 over its $450.', text);
  });

  check('the reading is only read', () => {
    const before = JSON.stringify(home.view());
    for (const [where, text] of TABLE) if (where === home) where.ask(text);
    assert.equal(JSON.stringify(home.view()), before);
  });

  check('the script writes text only, keeps settings only, and does nothing without the server\'s mark', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'money-bot.js'), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '');
    assert.ok(!/innerHTML|insertAdjacentHTML|createContextualFragment|DOMParser|document\.write|srcdoc|setHTML|\bhref\s*=|\.src\s*=/.test(code), 'no way from text to markup');
    assert.deepEqual(code.match(/\S+outerHTML\S*/g), ['pile.outerHTML,'], 'the page\'s own markup is read once and never written');
    assert.equal((code.match(/localStorage/g) || []).length, 2);
    assert.ok(code.includes("const { name, side, anim, who, seen } = mine;") && code.includes('localStorage.setItem(KEY, JSON.stringify({ name, side, anim, who, seen }))'));
    assert.ok(!/sessionStorage|indexedDB|document\.cookie|caches\./.test(code));
    assert.deepEqual([...code.matchAll(/fetch\(([^)]{0,18})/g)].map(m => m[1]), ["'/money/messages' "], 'one address, this server\'s own');
    assert.ok(!/Forecast\.|\/data\.json|refresh=/.test(code), 'it asks Forecast nothing and never loads or refreshes a reading');
    const seen = [], vm = require('node:vm');
    const document = { querySelector: s => { seen.push(s); return null; }, createElement() { throw new Error('touched the page'); } };
    vm.runInNewContext(source, { document, Intl }, { filename: 'money-bot.js' });
    assert.deepEqual(seen, ['meta[name="atlas-money"][content="on"]'], 'without the mark it looks for it and stops');
  });
  console.log(`ALL QUICK ANSWER CHECKS PASSED (${passed}, ${TABLE.length} phrasings)`);
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
