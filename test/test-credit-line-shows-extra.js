'use strict';
// Manual 17.1, Amendment 3.11: what was paid on a card beyond its purchases and minimum stays with that card. The Credit term of the Surplus
// takes it once, so the card's own deduction says it too, and the lines add up to that term. No Surplus moves. Invented data only.
// `node test/test-credit-line-shows-extra.js`
const H = require('./acceptance/harness'), Live = require('../scripts/live-plan');
const { loadStackPage } = require('./lib/budget-page-harness');
const { readForecastPageProbe, compileForecastPageProbe, replaceForecastPageProbeSource } = require('./lib/engine-source');
let checks = 0, failures = 0;
const ok = (cond, label, detail = '') => { checks++; if (!cond) failures++; console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${cond ? '' : ' - ' + detail}`); };

const DAY = '2026-10-22', CARDS = { travelvisa: 9101, mbna: 9102 }, NOTE = { travelvisa: 'card payment: Travel Visa', mbna: 'card payment: MBNA' };
const lm = row => H.lm(CARDS[row.account] ? { ...row, account: 'none', providerAccountId: CARDS[row.account] } : row);
const pay = (amount, day, card = 'travelvisa', notes = NOTE[card]) => [
  { account: 'chequing-a', amount, date: '2026-10-' + day, category: 'Transfer', payee: 'AB123 TFR-TO C/C', notes },
  { account: card, amount: -amount, date: '2026-10-' + day, category: 'Transfer', payee: 'PAYMENT - THANK YOU' }];
const buy = amount => ({ account: 'travelvisa', amount, date: '2026-10-12', category: 'Groceries', payee: 'Invented grocer' });

// Income 1,400, Budget 400, minimums 160 and 50. feed: the last day the paid card's own feed answered (null: never).
async function active(rows, { feed, payDown, whole }) {
  const w = H.baseWorld(DAY), ids = Object.keys(CARDS), instant = DAY + 'T18:00:00Z';
  w.debts = ids.map(id => ({ id, label: 'Invented card ' + id, structure: 'Revolving', secured: false, balance: 900, pending: 0, rate: .2,
    limit: 5000, evidenceDate: DAY, statementCloseDay: 9 }));
  for (const id of ids) w.accounts.push({ id, providerId: CARDS[id], role: 'revolving-credit', collection: 'debts', label: 'Invented card ' + id,
    value: 900, held: true, raw: { credit_limit: 5000 } });
  for (const account of w.accounts) {
    const at = account.id !== 'travelvisa' || feed === undefined ? instant : feed && feed + 'T18:00:00Z';
    account.raw = { ...account.raw, status: 'active', ...(at ? { plaid_last_successful_update: at } : {}) };
  }
  w.obligations = [['travelvisa', 160, '2026-10-13'], ['mbna', 50, '2026-10-14']].map(([debtId, amount, date]) => ({ id: 'min-' + debtId,
    label: 'Invented minimum', debtId, effect: 'payment', frequency: 'once', date, amount, payingAccount: 'chequing-a', confidence: 'confirmed' }));
  w.transactions = [{ date: '2026-10-09', amount: -1400, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' }, ...rows].map(lm);
  w.planPatch = p => { p.opening.priorAsOf = '2026-10-09'; p.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period',
    ...require('./fixtures/card-coverage-opening')('2026-10-09'), ...(payDown ? { payDownOnly: ids } : {}) }; };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = instant;
  for (const account of payload.plaid_accounts) account.balance_last_update = instant;
  const { data } = Live.fromObservation({ payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] });
  const page = await loadStackPage({ data });
  if (page.status() !== 'rendered') throw new Error('the page fell back: ' + page.status());
  if (whole) return JSON.parse(JSON.stringify(page.context().recommendation));
  return page.context().recommendation.payPeriodViews.find(view => view.role === 'active').stackSummary;
}

const minimum = pay(160, '13'), other = pay(50, '14', 'mbna');
// name, rows, Surplus, then what the Credit term takes for each card: its hold (3.8: the larger of purchases and minimum, less what Budget
// holds) and, beside it, what was paid beyond.
const WORLDS = [
  ['nothing paid', [], 790, [160, 0], [50, 0]],
  ['the minimums only', [...minimum, ...other], 790, [160, 0], [50, 0]],
  ['160 twice on one card', [...minimum, ...pay(160, '19'), ...other], 630, [160, 160], [50, 0]],
  ['160 on each card', [...minimum, ...pay(160, '13', 'mbna')], 680, [160, 0], [50, 110]],
  ['160 twice, and 160 on the other', [...minimum, ...pay(160, '19'), ...pay(160, '14', 'mbna')], 520, [160, 160], [50, 110]],
  ['40 more, the other minimum still open', [...minimum, ...pay(40, '19')], 750, [160, 40], [50, 0]],
  ['300 for 250 of groceries', [buy(250), ...minimum, ...pay(140, '19'), ...other], 900, [0, 50], [50, 0], 'everyday'],
];
// The rule itself, by hand: a card holds 160, another 50, and 30 more went to the first.
function byHand() {
  const at = '  function extraOnItsCard(view, credit, breakdown, bills, surplus) {';
  compileForecastPageProbe(replaceForecastPageProbeSource(readForecastPageProbe(), at, '  globalThis.__extra = (extraRows, ...rest) => {'
    + ' const view = {}; periodCardCreditByPeriod.set(view, { extraRows }); return extraOnItsCard(view, ...rest); };\n' + at, 'expose the card line'), module, 'card-line');
  const run = globalThis.__extra;
  delete globalThis.__extra;
  const lines = (...amounts) => ({ lines: amounts.map((amount, i) => ({ id: 'card' + i, deduction: { amount } })), totals: { deduction: { amount: 210 } } });
  const rows = [{ account: 'card0', amount: 30 }], targets = { basis: 'targets', total: 210 }, term = credit => ({ terms: { credit } });
  const same = (label, credit, breakdown, bills, surplus) => { const out = run(rows, credit, breakdown, bills, surplus);
    ok(out.credit === credit && out.creditBreakdown === breakdown, label, JSON.stringify(out)); };
  const shown = run(rows, lines(160, 50), targets, {}, term(240));
  ok(shown.credit.lines[0].deduction.amount === 190 && shown.credit.lines[1].deduction.amount === 50 && shown.credit.totals.deduction.amount === 240
    && shown.creditBreakdown.total === 240, 'by hand: 190 and 50 make the 240', JSON.stringify(shown));
  const unlined = run(rows, lines(160, 50), targets, { cardMinimums: [{ debtId: 'card0', amount: 160 }, { debtId: 'other', amount: 25 }] }, term(265));
  ok(unlined.credit.lines[0].deduction.amount === 190, 'by hand: a minimum of a card without a line is part of the term, on no line', JSON.stringify(unlined));
  same('by hand: a term the lines would not add up to leaves every line as it was', lines(160, 50), targets, {}, term(225));
  same('by hand: a term that already holds only the lines gets no extra', lines(160, 50), targets, {}, term(210));
  same('by hand: a line that reads a dash leaves them all', lines(160, null), targets, {}, term(190));
  same('by hand: a finished period keeps its card minimums', lines(160, 50), { basis: 'minimums', total: 210 }, {}, term(240));
}
// The shared proof (forecast-authorized-additions) takes the real publication and refuses a figure the payments do not show.
async function forged() {
  const { withoutStackSummary } = require('./forecast-authorized-additions');
  const [name, rows] = WORLDS.find(world => world[0] === '160 twice, and 160 on the other'), nothing = WORLDS[0][1];
  // Moves a card's extra by `amount` with everything that must add up to it: the line, the totals, the breakdown, the Surplus.
  const move = (view, id, amount) => { const s = view.stackSummary, d = s.credit.lines.find(line => line.id === id).deduction;
    d.amount += amount; d.paidBeyond = (d.paidBeyond || 0) + amount; s.credit.totals.deduction.amount += amount; s.creditBreakdown.total += amount;
    s.surplus.terms.credit += amount; s.surplus.amount -= amount; };
  const refused = async (label, from, change, payDown) => {
    const result = await active(from, { payDown, whole: true });
    change(result.payPeriodViews.find(view => view.role === 'active'));
    let said = '';
    try { withoutStackSummary(result); } catch (error) { said = error.message; }
    ok(label.startsWith('real') ? said === '' : said.includes('paidBeyond'), `the shared proof, ${payDown ? 'pay-down' : 'everyday'} cards: ${label}`, said || 'taken');
  };
  for (const payDown of [false, true]) {
    await refused('real, ' + name, rows, () => {}, payDown);
    await refused('real, nothing paid', nothing, () => {}, payDown);
    await refused('50 too little on a card nothing was paid on', nothing, view => move(view, 'travelvisa', -50), payDown);
    await refused('50 too much on a card nothing was paid on', nothing, view => move(view, 'travelvisa', 50), payDown);
    await refused('30 moved from one card to the other', rows, view => { move(view, 'travelvisa', 30); move(view, 'mbna', -30); }, payDown);
    await refused('all of it moved to the other card', rows, view => { move(view, 'mbna', 160); move(view, 'travelvisa', -160);
      delete view.stackSummary.credit.lines.find(line => line.id === 'travelvisa').deduction.paidBeyond; }, payDown);
    await refused('a zero', nothing, view => { view.stackSummary.credit.lines[0].deduction.paidBeyond = 0; }, payDown);
    await refused('no number', nothing, view => { view.stackSummary.credit.lines[0].deduction.paidBeyond = null; }, payDown);
  }
}
(async () => {
  byHand();
  await forged();
  for (const payDown of [false, true]) for (const [feedName, feed] of [['today', undefined], ['two days old', '2026-10-20'], ['none', null]])
    for (const [name, rows, surplus, travel, mbna, only] of WORLDS) {
      if (only && payDown) continue;
      const what = `${payDown ? 'pay-down' : 'everyday'} cards, feed ${feedName}: ${name}`, s = await active(rows, { feed, payDown });
      const line = id => s.credit.lines.find(row => row.id === id).deduction, term = travel[0] + travel[1] + mbna[0] + mbna[1];
      ok(s.surplus.amount === surplus && s.surplus.terms.credit === term, what + `: Surplus ${surplus}, Credit takes ${term}`, JSON.stringify([s.surplus.amount, s.surplus.terms]));
      for (const [id, [hold, beyond]] of [['travelvisa', travel], ['mbna', mbna]]) ok(line(id).amount === hold + beyond && (line(id).paidBeyond || 0) === beyond,
        what + `: ${id} takes ${hold + beyond}, of it ${beyond} beyond`, JSON.stringify(line(id)));
      ok(s.credit.lines.reduce((sum, row) => sum + row.deduction.amount, 0) === term && s.credit.totals.deduction.amount === term && s.creditBreakdown.total === term,
        what + ': the lines, their total and the breakdown are that one figure', JSON.stringify([s.credit.totals.deduction.amount, s.creditBreakdown.total]));
    }
  console.log(failures ? `\n${failures} of ${checks} FAILED` : `\nAll ${checks} checks passed`);
  process.exit(failures ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
