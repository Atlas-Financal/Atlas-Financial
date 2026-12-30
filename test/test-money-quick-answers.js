'use strict';
// The chat's quick answers (public/money-bot.js) against a reading the real Forecast published. `node test/test-money-quick-answers.js`
//
// Failure it detects: an answer that prints anything but a published figure (a sum, a difference, a figure of another
// period, of a saved close, or of a withheld row); an answer to a question that was not wholly understood, which would keep
// a correction from Money; a stale reading answered without its date. Release decision: any failure blocks.
//
// Invented household (test/fixtures/budget-surface-data.js), pay period Aug 14 to 27. By hand, from its purchases:
//   Groceries 212.40 + 96.15 = 308.55 of 450. Fuel 74.20 of 160, so 85.80 left. Eating out 38.75 of 120, so 81.25 left.
//   With 300.00 more groceries: 608.55 of 450, 158.55 over. The mortgage is paid; hydro (Aug 18) and internet (Aug 24) are not.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Quick = require('../public/money-bot.js');
const { loadStackPage } = require('./lib/budget-page-harness');
const fx = require('./fixtures/budget-surface-data');

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log('  ok ' + name); };
const money = (v, { cents } = {}) => (v < 0 ? '\u2212' : '') + '$' + (cents && !Number.isInteger(v) ? Math.abs(v).toFixed(2) : String(Math.round(Math.abs(v)))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

(async () => {
  console.log('=== the chat\'s quick answers ===');
  const page = await loadStackPage({ data: fx.served({ mortgageObligation: true }) });
  assert.equal(page.status(), 'rendered');
  const ctx = page.context(), view = ctx.recommendation.payPeriodViews.find(v => v.start === ctx.selectedPeriodKey);
  const ask = (text, over = {}) => Quick.answer(text, { ctx, money, ...over });
  const rowPick = id => ({ kind: 'budget row', ref: 'budget:' + id, name: id });

  check('what is left in a budget row: the published rest, and the two printed figures where the published rest holds back more', () => {
    for (const text of ['How much is left for fuel?', 'left for fuel', 'What is left in Fuel this pay period?', 'How much can we still spend on fuel', 'fuel left?', 'Whats remaining for fuel please']) {
      assert.equal(ask(text), 'Fuel has $85.80 left of $160.', text);
    }
    assert.equal(ask('How much is left for eating out?'), 'Eating out has $81.25 left of $120.');
    // Forecast holds the 22.99 not yet sorted against Groceries, the page prints 308.55 of 450: no third figure is made up.
    assert.notEqual(view.householdBudget.find(r => r.id === 'groceries').remaining, 141.45);
    assert.equal(ask('How much is left for groceries?'), 'Groceries: $308.55 of $450 is spent.');
  });
  check('what was spent in a row', () => {
    assert.equal(ask('How much did we spend on groceries?'), '$308.55 spent on Groceries, of $450.');
    assert.equal(ask('spent on eating out'), '$38.75 spent on Eating out, of $120.');
    assert.equal(ask('How much have we spent on other spending so far'), '$22.99 spent on Other spending.', 'a row without a plan names none');
  });
  check('what was spent at a shop: each purchase as published, never a sum', () => {
    assert.equal(ask('What did we spend at Synthetic diner?'), 'One purchase at Synthetic diner in the budget: Aug 18, $38.75 in Eating out.');
    assert.equal(ask('how much did I spend at the diner'), 'One purchase at Synthetic diner in the budget: Aug 18, $38.75 in Eating out.');
    assert.equal(ask('spent at synthetic'), null, 'six shops share that word');
    const twice = structuredClone(view), groceries = twice.householdBudget.find(r => r.id === 'groceries');
    for (const buy of groceries.recon) buy.displayedPayee = 'Synthetic market';
    const two = Quick.answer('What did we spend at the market?', { ctx: { ...ctx, recommendation: { payPeriodViews: [twice] } }, money });
    assert.equal(two, '2 purchases at Synthetic market in the budget:\nAug 19, $96.15 in Groceries\nAug 16, $212.40 in Groceries');
    assert.ok(!two.includes('308'), 'what they come to is not published for a shop, so it is not said');
  });
  check('is a bill paid, with the date line the page prints', () => {
    assert.equal(ask('Is the mortgage paid?'), 'Yes, Mortgage, $1,400, is paid.');
    assert.equal(ask('is hydro paid yet', { when: b => (b.id === 'hydro' ? 'Due Aug 18' : '') }), 'Not yet. Hydro, $120, is not marked paid, due Aug 18.');
    assert.equal(ask('Have we paid the internet bill?'), 'Not yet. Internet, $85, is not marked paid.');
    for (const [name, over] of Object.entries({ pending: { stackBillPaymentEvidence: 'pending' }, tied: { stackBillPaid: true, stackBillPaymentEvidence: 'pending-tied' },
      'another amount': { stackBillPaymentEvidence: 'posted-differs' }, 'part paid': { partlyPaidRemainder: true }, 'not published': { stackBillPaid: undefined } })) {
      const changed = structuredClone(view); Object.assign(changed.bills.find(b => b.id === 'hydro'), over);
      assert.equal(Quick.answer('is hydro paid', { ctx: { ...ctx, recommendation: { payPeriodViews: [changed] } }, money }), null, name);
    }
  });
  check('only a question about a bill is answered; that it was paid is news for Money', () => {
    for (const text of ['we paid hydro', 'hydro paid', 'internet paid', 'paid hydro', 'paid the internet bill', 'Hydro has been paid', 'hydro is paid', 'the mortgage is paid.', 'I did pay hydro', 'have paid hydro', 'did pay the hydro bill', 'pay hydro', 'hydro already paid!']) assert.equal(ask(text), null, text);
    for (const text of ['hydro paid?', 'We paid hydro? ', 'is hydro paid', 'was hydro paid', 'has hydro been paid', 'have we paid hydro', 'did we pay hydro yet', 'Please, is hydro paid']) assert.equal(ask(text), 'Not yet. Hydro, $120, is not marked paid.', text);
    assert.equal(ask('are the internet bills paid'), null, 'bills: not understood'); assert.equal(ask('it is paid', { picks: [{ kind: 'bill', ref: 'bill:hydro@2026-08-18', name: 'Hydro' }] }), null, 'said of what is pointed at');
  });
  check('a word that more than one shop carries names none of them, not even the one it is the whole name of', () => {
    const cafes = structuredClone(view), [a, b] = cafes.householdBudget.find(r => r.id === 'groceries').recon; a.displayedPayee = 'Cafe'; b.displayedPayee = 'Cafe Luna';
    const say = text => Quick.answer(text, { ctx: { ...ctx, recommendation: { payPeriodViews: [cafes] } }, money });
    for (const text of ['spent at cafe', 'What did we spend at the cafe?', 'spent on cafe']) assert.equal(say(text), null, text);
    assert.match(say('spent at cafe luna'), /^One purchase at Cafe Luna in the budget: /); b.displayedPayee = 'Luna'; assert.match(say('spent at cafe'), /^One purchase at Cafe in the budget: /);
    assert.equal(say('spent on groceries'), '$308.55 spent on Groceries, of $450.');
  });
  check('the Surplus, as published', () => {
    assert.equal(view.stackSummary.surplus.amount, 1655);
    for (const text of ['What is the surplus?', 'surplus', 'How much is our surplus now?']) assert.equal(ask(text), 'The surplus for this pay period is $1,655.', text);
  });
  check('what is pointed at answers "here" and "it"', () => {
    assert.equal(ask('How much is left?', { picks: [rowPick('fuel'), rowPick('restaurants')] }), 'Fuel has $85.80 left of $160.\nEating out has $81.25 left of $120.');
    assert.equal(ask('What did we spend here?', { picks: [rowPick('fuel')] }), '$74.20 spent on Fuel, of $160.');
    assert.equal(ask('Is it paid?', { picks: [{ kind: 'bill', ref: 'bill:hydro@2026-08-18', name: 'Hydro' }] }), 'Not yet. Hydro, $120, is not marked paid.');
    assert.equal(ask('What did we spend here?', { picks: [{ kind: 'purchase', name: 'Synthetic diner' }] }), 'One purchase at Synthetic diner in the budget: Aug 18, $38.75 in Eating out.');
    for (const text of ['How much is left?', 'Is it paid?', 'What did we spend here?']) {
      assert.equal(ask(text), null, 'nothing pointed at: ' + text);
      assert.equal(ask(text, { picks: [{ kind: 'card', name: 'Savings' }] }), null, 'something else pointed at: ' + text);
    }
  });
  check('one word that is not understood, and the message is for Money', () => {
    for (const text of ['Move the diner to groceries', 'How much is left for groceries after the refund?', 'We spent 40 on groceries for my mother', 'Is hydro paid twice?', 'hydro was paid by Amanda',
      'How much did we spend on groceries last month?', 'Why is the surplus so low?', 'The surplus is wrong', 'How much is left for holidays?', 'I paid hydro', 'We still have to pay hydro', 'I spent this on groceries and fuel',
      'There is 20 left on the gift card', 'Yes', 'No', 'ok', '', 'groceries', 'paid', 'left', 'spent', 'Is groceries paid?', 'the diner was not groceries', 'x'.repeat(300)]) assert.equal(ask(text), null, text);
  });
  check('a row that is over, a withheld row, another period, a saved close, a dated reading', () => {
    const others = ctx.recommendation.payPeriodViews.filter(v => v.role !== 'active' && Number.isFinite(v.stackSummary?.surplus?.amount));
    assert.ok(others.length > 0, 'positive control: a period to come publishes a surplus too');
    for (const other of others) assert.equal(Quick.answer('What is the surplus?', { ctx: { ...ctx, selectedPeriodKey: other.start }, money }), null);
    assert.equal(ask('What is the surplus?', { savedClose: true }), null);
    assert.equal(ask('What is the surplus?', { stale: true }), 'As of Aug 20: The surplus for this pay period is $1,655.');
    assert.equal(Quick.answer('What is the surplus?', { ctx: { ...ctx, data: { ...ctx.data, liveOverlay: { ...ctx.data.liveOverlay, retainedRefresh: { reason: 'invented' } } } }, money }), 'As of Aug 20: The surplus for this pay period is $1,655.');
    assert.equal(Quick.answer('What is the surplus?', { ctx: { ...ctx, recommendation: null }, money }), null);
    const held = structuredClone(view); Object.assign(held.householdBudget.find(r => r.id === 'fuel'), { withheldReason: 'invented' });
    const heldCtx = { ...ctx, recommendation: { payPeriodViews: [held] } };
    for (const text of ['How much is left for fuel?', 'spent on fuel', 'What did we spend at Synthetic diner?']) assert.equal(Quick.answer(text, { ctx: heldCtx, money }), null, text);
    const none = structuredClone(view); none.stackSummary.surplus.amount = null;
    assert.equal(Quick.answer('surplus', { ctx: { ...ctx, recommendation: { payPeriodViews: [none] } }, money }), null);
  });
  const over = await loadStackPage({ data: fx.served({ mortgageObligation: true, groceriesExtra: 300 }) });
  check('a row over its budget says by how much, as published', () => {
    const c = over.context(), row = c.recommendation.payPeriodViews.find(v => v.start === c.selectedPeriodKey).householdBudget.find(r => r.id === 'groceries');
    assert.equal(row.overspend, 158.55);
    assert.equal(Quick.answer('How much is left for groceries?', { ctx: c, money }), 'Groceries is $158.55 over its $450.');
  });
  check('the reading is only read', () => {
    const before = JSON.stringify(view);
    for (const text of ['How much is left for fuel?', 'What did we spend at Synthetic diner?', 'Is the mortgage paid?', 'surplus']) ask(text);
    assert.equal(JSON.stringify(view), before);
  });
  check('the script writes text only, keeps settings only, and does nothing without the server\'s mark', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'money-bot.js'), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '');
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment|DOMParser|document\.write|srcdoc|\bhref\s*=|\.src\s*=/.test(code), 'no way from text to markup');
    assert.equal((code.match(/localStorage/g) || []).length, 2);
    assert.ok(code.includes('const { name, side, anim, who, seen, refreshedYes } = mine;')
      && code.includes('localStorage.setItem(KEY, JSON.stringify({ name, side, anim, who, seen, ...(refreshedYes.length ? { refreshedYes } : {}) }))'));
    // The approved reload recovery adds only completed decision identifiers,
    // never the Yes text, a selected item, or any figure to this settings key.
    let stored;
    const saved = require('node:vm').runInNewContext(
      source.slice(source.indexOf('const KEY ='), source.indexOf('const moving =')) + '\nkeep();result();',
      { PEOPLE: { dale: 'Dale' },
        localStorage: { getItem: () => JSON.stringify({ name: 'Penny', seen: 'msg-' + 'a'.repeat(32),
          refreshedYes: ['msg-' + 'b'.repeat(32), 'invented text'], text: 'not settings' }),
          setItem: (key, value) => { assert.equal(key, 'atlas.money.v1'); stored = JSON.parse(value); } },
        result: () => stored });
    assert.deepEqual(saved, { name: 'Penny', side: 'right', anim: null, who: 'dale', seen: 'msg-' + 'a'.repeat(32),
      refreshedYes: ['msg-' + 'b'.repeat(32)] });
    assert.ok(!/sessionStorage|indexedDB|document\.cookie|caches\./.test(code));
    assert.deepEqual([...code.matchAll(/fetch\(([^)]{0,18})/g)].map(m => m[1]), ["'/money/messages' "], 'one address, this server\'s own');
    assert.ok(!/Forecast\.|\/data\.json|refresh=/.test(code), 'it asks Forecast nothing and never loads or refreshes a reading');
    const seen = [], vm = require('node:vm');
    const document = { querySelector: s => { seen.push(s); return null; }, createElement() { throw new Error('touched the page'); } };
    vm.runInNewContext(source, { document, Intl }, { filename: 'money-bot.js' });
    assert.deepEqual(seen, ['meta[name="atlas-money"][content="on"]'], 'without the mark it looks for it and stops');
  });
  console.log(`ALL QUICK ANSWER CHECKS PASSED (${passed})`);
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
