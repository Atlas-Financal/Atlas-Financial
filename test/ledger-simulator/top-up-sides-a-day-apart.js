'use strict';
// A transfer from Bills to the household's own spending account whose two sides the bank dates a day apart. Moving money between
// the household's own accounts is not spending, so it must leave Budget and Surplus alone. Before the repair the pair was read only
// when both sides carried one date: a pair a day apart stayed held for good, and it taught nothing, so every later top-up was
// counted as spending until its second side arrived, and after it as well.
// The bank posts nothing on a weekend or a bank holiday, so the second side may also carry the next business day: Friday and Monday,
// or Friday October 9 and Tuesday October 13 across Thanksgiving (#2622). A Friday and Tuesday pair in an ordinary week stays counted.
//
// Invented household (switch-guard-lib): pay 1,400, Budget targets 300 + 100 = 400, no bills, no card activity. Hand arithmetic:
//   neutral transfer:                       1,400 - 400 = 1,000, Budget 400
//   the 400 Budget already fully spent, and 60 that nothing proves is the household's own:
//                                           1,400 - 400 - 60 = 940, Budget 460 (two such debits: 880, Budget 520)
// The unproved cases use the fully spent Budget on purpose: there an outside payment must lower the Surplus by its whole amount.
const L = require('./switch-guard-lib');
const { assert, H, serve, world, money, waterfallRows } = L;

const KEY = '2026-10-09';
const row = (date, amount, account, name, extra = {}) => H.lm({ date, amount, category: 'Transfer', account, payee: name, originalName: name, ...extra });
const sent = (date, amount = 60, ref = 'AA101', to = 'INV-WEEK-5274') => row(date, amount, 'chequing-a', ref + ' TFR-TO ' + to);
const got = (date, amount = 60, ref = 'AA101', account = 'chequing-b') => row(date, -amount, account, ref + ' TFR-FR INV-BILLS-1063');
// The bank's own shape: a reference, the direction, then the seven-digit number of the other account (both invented here).
const topUp = (date, amount, ref) => [row(date, amount, 'chequing-a', ref + ' TFR-TO 7000001'), row(date, -amount, 'chequing-b', ref + ' TFR-FR 7000002')];
const earlierTopUps = () => [...topUp('2026-09-28', 41, 'AB121'), ...topUp('2026-10-10', 35, 'AB122'), ...topUp('2026-10-13', 52, 'AB123')];
const spentBudget = () => [
  H.lm({ date: '2026-10-10', amount: 300, category: 'Groceries', account: 'chequing-a', payee: 'Invented market' }),
  H.lm({ date: '2026-10-10', amount: 100, category: 'Restaurants', account: 'chequing-a', payee: 'Invented diner' }),
];

async function read(txs, asOf) {
  const { page } = await serve(world({ txs, ...(asOf ? { asOf } : {}) }));
  const printed = waterfallRows(page, KEY);
  const card = /Budget spent \/ budget (\S+) \/ (\S+)/.exec(L.text(page.blockHtml('cards')));
  assert.ok(card, 'the Budget card prints what is spent and what is budgeted');
  return { income: money(printed.income), budget: money(printed.budget), surplus: money(printed.surplus),
    cardSpent: money(card[1]), cardBudget: money(card[2]) };
}
const NEUTRAL = { income: 1400, budget: 400, surplus: 1000, cardSpent: 0, cardBudget: 400 };
const NEUTRAL_SPENT = { ...NEUTRAL, cardSpent: 400 };
const counted = amount => ({ income: 1400, budget: 400 + amount, surplus: 1000 - amount, cardSpent: 400 + amount, cardBudget: 400 });

async function proveTopUpSidesADayApart() {
  const cases = [
    // Both sides posted.
    ['both sides on one day', [sent('2026-10-13'), got('2026-10-13')], NEUTRAL],
    ['the sending side dated a day earlier', [sent('2026-10-13'), got('2026-10-14')], NEUTRAL],
    ['the receiving side dated a day earlier', [got('2026-10-13'), sent('2026-10-14')], NEUTRAL],
    ['a day apart beside a fully spent Budget', [...spentBudget(), sent('2026-10-13'), got('2026-10-14')], NEUTRAL_SPENT],
    // One side posted, after an earlier transfer of 41 proved where that bank ending leads.
    ['only the sending side, proved by an earlier pair a day apart', [sent('2026-09-14', 41), got('2026-09-15', 41), sent('2026-10-13')], NEUTRAL],
    ['a proved sending side beside an unrelated receipt a day later', [sent('2026-09-14', 41), got('2026-09-14', 41), sent('2026-10-13'), got('2026-10-14', 61)], NEUTRAL],
    ['only the receiving side', [got('2026-10-13')], NEUTRAL],
    ['only the sending side on its own day, to a seven-digit number several top-ups proved',
      [...spentBudget(), ...earlierTopUps(), row('2026-10-14', 60, 'chequing-a', 'AB124 TFR-TO 7000001')], NEUTRAL_SPENT, '2026-10-14'],
    ['the same, to a seven-digit number no top-up proved',
      [...spentBudget(), ...earlierTopUps(), row('2026-10-14', 60, 'chequing-a', 'AB124 TFR-TO 7000003')], counted(60), '2026-10-14'],
    // One side posted and nothing proves the other account: counted once, in full.
    ['only the sending side, never seen before', [...spentBudget(), sent('2026-10-13')], counted(60)],
    ['the receiving side never arrives', [...spentBudget(), sent('2026-10-13')], counted(60), '2026-10-20'],
    ['a bank transfer to an ending that was never proved',
      [...spentBudget(), sent('2026-09-14', 41), got('2026-09-15', 41), sent('2026-10-13', 60, 'AA102', 'INV-OTHER-9999')], counted(60)],
    // A real payment to someone else stays spending, even with a transfer of the same amount arriving the next day.
    ['an outside e-transfer of the same amount', [...spentBudget(), row('2026-10-13', 60, 'chequing-a', 'SEND E-TFR ***abc'), got('2026-10-14')], counted(60)],
    // Two equal transfers and one receipt: the receipt settles the one whose reference it carries, and no more.
    ['two equal transfers, one receipt', [...spentBudget(), sent('2026-10-13', 60, 'AA102'), sent('2026-10-13', 60, 'AA103'), got('2026-10-14', 60, 'AA103')], counted(60)],
    ['two equal transfers under one reference, one receipt', [...spentBudget(), sent('2026-10-12'), sent('2026-10-13'), got('2026-10-14')], counted(120)],
    // Look-alikes that prove nothing.
    ['two receipts could each be the other side', [...spentBudget(), sent('2026-10-13'), got('2026-10-14'), got('2026-10-14', 60, 'AA101', 'savings')], counted(60)],
    ['a receipt a day before and another a day after', [...spentBudget(), sent('2026-10-12'), got('2026-10-11'), got('2026-10-13')], counted(60)],
    ['a receipt between two transfers of one reference', [...spentBudget(), sent('2026-10-11'), got('2026-10-12'), sent('2026-10-13')], counted(120)],
    ['the receipt has another reference', [...spentBudget(), sent('2026-10-13'), got('2026-10-14', 60, 'AA102')], counted(60)],
    ['the receipt has another amount', [...spentBudget(), sent('2026-10-13'), got('2026-10-14', 61)], counted(60)],
    ['the receipt is two days away', [...spentBudget(), sent('2026-10-12'), got('2026-10-14')], counted(60)],
    // Across a weekend: October 16 is a Friday and October 19 a Monday.
    ['sent on Friday, received on Monday', [...spentBudget(), sent('2026-10-16'), got('2026-10-19')], NEUTRAL_SPENT, '2026-10-20'],
    ['received on Friday, sent on Monday', [...spentBudget(), got('2026-10-16'), sent('2026-10-19')], NEUTRAL_SPENT, '2026-10-20'],
    ['sent on Friday, the weekend before the other side posts', [...spentBudget(), sent('2026-10-16')], counted(60), '2026-10-18'],
    ['only the sending side, proved by an earlier Friday and Monday pair',
      [...spentBudget(), sent('2026-09-11', 41), got('2026-09-14', 41), sent('2026-10-16')], NEUTRAL_SPENT, '2026-10-17'],
    ['sent on Friday, received on Tuesday after a holiday Monday', [...spentBudget(), sent('2026-10-09'), got('2026-10-13')], NEUTRAL_SPENT],
    ['the same, with a second receipt that could be the other side', [...spentBudget(), sent('2026-10-09'), got('2026-10-13'), got('2026-10-13', 60, 'AA101', 'savings')], counted(60)],
    ['an outside e-transfer on Friday, the same amount received after the holiday Monday',
      [...spentBudget(), row('2026-10-09', 60, 'chequing-a', 'SEND E-TFR ***abc'), got('2026-10-13')], counted(60)],
    ['sent on Friday, received on an ordinary Tuesday', [...spentBudget(), sent('2026-10-16'), got('2026-10-20')], counted(60), '2026-10-21'],
    ['sent on Thursday, dated Saturday on the other side', [...spentBudget(), sent('2026-10-15'), got('2026-10-17')], counted(60), '2026-10-20'],
    ['Friday and Monday with two receipts that could each be the other side',
      [...spentBudget(), sent('2026-10-16'), got('2026-10-17'), got('2026-10-19')], counted(60), '2026-10-20'],
    ['two sent on Friday and Sunday, one received on Monday',
      [...spentBudget(), sent('2026-10-16'), sent('2026-10-18'), got('2026-10-19')], counted(120), '2026-10-20'],
    ['Friday and Monday under different references', [...spentBudget(), sent('2026-10-16'), got('2026-10-19', 60, 'AA102')], counted(60), '2026-10-20'],
    ['Friday and Monday for different amounts', [...spentBudget(), sent('2026-10-16'), got('2026-10-19', 61)], counted(60), '2026-10-20'],
    ['an outside e-transfer on Friday, the same amount received on Monday',
      [...spentBudget(), row('2026-10-16', 60, 'chequing-a', 'SEND E-TFR ***abc'), got('2026-10-19')], counted(60), '2026-10-20'],
  ];
  const wrong = [];
  for (const [name, txs, want, asOf] of cases) {
    const seen = await read(txs, asOf);
    try { assert.deepEqual(seen, want); } catch { wrong.push(name + '\n    want ' + JSON.stringify(want) + '\n    page ' + JSON.stringify(seen)); }
  }
  assert.equal(wrong.length, 0, wrong.length + ' of ' + cases.length + ' cases read wrong:\n  ' + wrong.join('\n  '));
}

module.exports = { proveTopUpSidesADayApart };
if (require.main === module) proveTopUpSidesADayApart()
  .then(() => console.log('PASS a transfer between own accounts is neutral when its sides are a day or a weekend apart'))
  .catch(error => { console.error(error.message); process.exitCode = 1; });
