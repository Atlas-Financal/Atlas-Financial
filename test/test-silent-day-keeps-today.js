'use strict';
/* CROSS-1 (REL-01): through the real server entry. An account one day behind never sends the page back, and a card that falls silent keeps
 * the purchases it showed earlier in the pay period, once. Invented household: pay period 08-14 to 08-27, card minimum 60.
 */
const assert = require('node:assert/strict');
const S = require('./lib/one-bad-item-server');

let checks = 0;
const eq = (actual, expected, label) => { assert.deepStrictEqual(actual, expected, label); checks++; console.log('  PASS  ' + label); };
const CARD = 2001, NEXT = '2026-08-21', LATER = '2026-08-22';
const bought = (id, amount) => p => p.transactions.push({ ...structuredClone(S.row(p, 92003)), id, date: '2026-08-18', amount, account_id: CARD,
  payee: 'Invented shop', original_name: 'Invented shop' });
const silent = p => { delete S.account(p, CARD).last_fetch; };
const page = (day, ...edits) => S.reading(day, p => {
  for (const a of p.accounts) a.last_fetch = day + 'T17:50:00.000Z';
  for (const edit of edits) edit(p);
});
const BEHIND = { bills: 1001, weekly: 1002, savings: 1003, card: CARD };
const behind = id => p => { const a = S.account(p, id); a.updated_at = a.balance_last_update = S.YESTERDAY + 'T17:55:00.000Z'; a.last_fetch = S.YESTERDAY + 'T17:50:00.000Z'; };
const plan = f => [f.surplus, f.credit, f.balance];

(async () => {
  const good = page(S.YESTERDAY, bought(93001, 300)), first = await S.served(good), none = await S.served(page(S.YESTERDAY));
  eq(first.surplus, none.surplus - 240, 'control: 300 bought takes the place of the 60 minimum');

  const today = await S.served(good, page(S.TODAY, bought(93001, 300)));
  eq([today.day, today.kept, ...plan(today)], [S.TODAY, false, ...plan(first)], 'control: the next day, every feed working');
  for (const [name, id] of Object.entries(BEHIND)) {
    const f = await S.served(good, page(S.TODAY, bought(93001, 300), behind(id)));
    eq([f.day, f.kept, f.surplus, f.credit], [S.TODAY, false, today.surplus, today.credit], name + ' one day behind: today\'s page, the same Surplus and Credit');
  }

  const kept = [S.TODAY, false, ...plan(first)], read = f => [f.day, f.kept, ...plan(f)];
  eq(read(await S.served(good, page(S.TODAY, bought(93001, 300), silent))), kept, 'silent, its purchase still listed');
  eq(read(await S.served(good, page(S.TODAY, silent))), kept, 'silent, its purchase no longer listed: still counted, on today\'s page');
  eq(read(await S.served(good, page(S.TODAY, bought(93001, 300), silent), page(NEXT, silent), page(LATER, silent))), [LATER, false, ...plan(first)],
    'gone only on the second silent day, and still on the third');
  eq(read(await S.served(good, page(S.TODAY, bought(93002, 120), bought(93003, 180), silent))), [S.TODAY, false, first.surplus - 300, first.credit,
    Math.round((first.balance - 300) * 100) / 100], 'two new rows of together as much prove nothing: both stand, low by 300, never high');
  eq((await S.served(good, page(S.TODAY, bought(93002, 12), silent))).surplus, first.surplus - 12, 'a smaller new row does not stand for it');
  eq(read(await S.served(good, page(S.TODAY))), [S.YESTERDAY, true, ...plan(first)], 'a working feed that lost it: judged as before, yesterday\'s page');
  eq(read(await S.served(page(S.YESTERDAY, bought(93001, 300), silent), page(S.TODAY, silent))), [S.YESTERDAY, true, ...plan(first)],
    'a card that never had a feed: judged as before');
  console.log(`\n${checks} checks passed`);
})().catch(error => { console.error(error); process.exit(1); });
