'use strict';
const { assert, money, loadStackPage, text, withInventedCards } = require('./switch-guard-lib');
const { data } = require('../fixtures/chronological-savings-data');
const ledger = require('../fixtures/savings-deficit-coverage-data');

// Amendment 3.5. A closed goal frees its share without adding cash.
// Each receipt moves on the next payday and never repeats.
// The day each open item is due, written from the household's own date (owner, December 30, 2026).
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const due = item => { const [y, m, d] = item.date.split('-').map(Number); return 'Due ' + MONTHS[m - 1] + ' ' + d + ', ' + y; };
async function proveSavingsSweepClosesOnce() {
  // The day's close takes effect today. An undated need cannot displace dated shares.
  for (const [settledOn, undated, expected] of [
    [null, false, [40, 70]], [null, true, [40, 70]],
    ['2026-10-06', false, [null, 110]], ['2026-10-07', false, [null, 110]],
  ]) {
    const doc = data();
    const { plan, opts } = ledger(30, 0, 110, 0);
    plan.bills = [];
    Object.assign(plan.commitments[0], { amount: 40, date: '2026-12-18' });
    plan.commitments[1].amount = 2000;
    if (settledOn) plan.commitments[0].settledOn = settledOn;
    if (undated) plan.commitments.push({ id: 'undated', label: 'Invented undated', amount: 500,
      confidence: 'confirmed', sinkingFund: true });
    doc.plan = plan;
    doc.debts = withInventedCards(doc.meta.asOf, []);
    doc.liveOverlay.currentPeriodActuals = opts.currentPeriodActuals;
    for (const row of doc.liveOverlay.observedCash.accounts) row.value = 0;
    const page = await loadStackPage({ data: doc });
    assert.equal(page.status(), 'rendered');
    const card = text(page.blockHtml('cards'));
    const shares = ['first', 'second'].map(name => money(card.match(new RegExp('Invented ' + name + ' goal Due [A-Z][a-z]{2} \\d{1,2}, \\d{4} (\\S+)'))?.[1]));
    assert.deepEqual(shares, expected, 'dated shares at close ' + settledOn + ', undated=' + undated);
    if (settledOn) assert.ok(!card.includes('Invented first goal'), 'closed goal retired');
  }
  // Round 6: a close dated the day after the Oct 7 observation has not taken effect yet.
  {
    const doc = data();
    const { plan, opts } = ledger(30, 0, 110, 0);
    plan.bills = [];
    Object.assign(plan.commitments[0], { amount: 40, date: '2026-12-18', settledOn: '2026-10-08' });
    plan.commitments[1].amount = 2000;
    doc.plan = plan;
    doc.debts = withInventedCards(doc.meta.asOf, []);
    doc.liveOverlay.currentPeriodActuals = opts.currentPeriodActuals;
    for (const row of doc.liveOverlay.observedCash.accounts) row.value = 0;
    const page = await loadStackPage({ data: doc });
    assert.equal(page.status(), 'rendered');
    const card = text(page.blockHtml('cards'));
    const shares = ['first', 'second'].map(name => money(card.match(new RegExp('Invented ' + name + ' goal Due [A-Z][a-z]{2} \\d{1,2}, \\d{4} (\\S+)'))?.[1]));
    assert.deepEqual(shares, [40, 70], 'dated shares at close 2026-10-08, after observation');
  }
  for (const [closed, third, variant] of [
    [false, false], [true, false], [false, true], [true, true],
    [false, true, 'close car'], [true, true, 'far car'], [true, false, 'larger close'],
  ]) {
    const doc = data();
    const { plan, opts } = ledger(30, 0, 110, 0);
    plan.bills = [];
    Object.assign(plan.commitments[0], { amount: 40, date: '2026-12-18' });
    plan.commitments[1].amount = 2000;
    if (third) {
      plan.commitments.push({ id: 'car', label: 'Invented car', amount: 500, date: '2026-12-24',
        sinkingFund: true, confidence: 'confirmed' });
      plan.income.find(row => row.id === 'p2').amount = 17;
    }
    if (variant === 'close car') plan.commitments[2].settledOn = '2026-10-06';
    if (variant === 'far car') plan.commitments[2].date = '2027-02-20';
    if (variant === 'larger close') plan.commitments[0].amount = 60;
    if (closed) plan.commitments[0].settledOn = '2026-10-06';
    doc.plan = plan;
    doc.debts = withInventedCards(doc.meta.asOf, []);
    doc.liveOverlay.currentPeriodActuals = opts.currentPeriodActuals;
    for (const row of doc.liveOverlay.observedCash.accounts) row.value = 0;
    const page = await loadStackPage({ data: doc });
    assert.equal(page.status(), 'rendered');
    // Bills opening, outgoing sweep, Savings contribution, Savings close.
    const expected = {
      '2026-10-16': [0, 30, 0, 110],
      '2026-10-30': third ? [0, 17, 30, 140] : [0, 0, 30, 140],
      '2026-11-13': third ? [0, 0, 17, 157] : [0, 0, 0, 140],
      '2026-11-27': third ? [0, 0, 0, 157] : [0, 0, 0, 140],
    };
    for (const key of ['2026-10-02', ...Object.keys(expected), '2026-10-02']) {
      assert.equal(page.selectPeriod(key), key);
      if (key === '2026-10-02') {
        const card = text(page.blockHtml('cards'));
        assert.ok(card.includes('Savings $110 / '), 'closing does not create stock');
        assert.equal(card.includes('Invented first goal'), !closed, 'closed goal retires');
        const share = closed ? '$110' : '$70';
        if (variant === 'close car') {
          assert.ok(!card.includes('Invented car'), 'later-listed closed goal retires');
          assert.ok(card.includes('Invented first goal Due Dec 18, 2026 $40 of $40'), 'first share stays intact');
          assert.ok(card.includes('Invented second goal ' + due(plan.commitments[1]) + ' $70 of $2,000'), 'released share goes to next open goal');
        } else if (variant === 'far car') {
          assert.ok(card.includes('Invented second goal ' + due(plan.commitments[1]) + ' $110 of $2,000'), 'nearer large goal first');
          assert.ok(card.includes('Invented car ' + due(plan.commitments[2]) + ' $0 of $500'), 'cheaper distant goal waits');
        } else if (third) {
          assert.ok(card.includes('Invented car ' + due(plan.commitments[2]) + ' ' + share + ' of $500'), 'nearest open goal gets the share');
          assert.ok(card.includes('Invented second goal ' + due(plan.commitments[1]) + ' $0 of $2,000'), 'later goal waits');
        } else {
          assert.ok(card.includes('Invented second goal ' + due(plan.commitments[1]) + ' ' + share + ' of $2,000'),
            'the second goal gets the released share once');
        }
      } else {
        const a = page.context().recommendation;
        const bills = a.payPeriodViews.find(p => p.start === key);
        const savings = a.savingsFunding.periodViews.find(p => p.start === key).packet.forecastClosing;
        assert.deepEqual([bills.opening, bills.paydaySweep, savings.contribution, savings.stock],
          expected[key], 'one payday transfer on ' + key);
      }
    }
  }
}
module.exports = { proveSavingsSweepClosesOnce };
