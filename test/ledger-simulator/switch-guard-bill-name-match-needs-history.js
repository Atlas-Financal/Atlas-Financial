'use strict';
const { assert, money, serve, world, bill, debit, text } = require('./switch-guard-lib');

// The owner's rule 2. No category or recurring identity on the power rule.
async function proveBillNameMatchNeedsHistory() {
  // Only the ledger payee may contain the pattern. Prior payees are full names.
  const short = 'Invented power', full = 'Invented power company';
  for (const [pattern, payee, prior, paid, other] of [
    [full, full, 40, 40, 0],
    [short, full, 40, 40, 0],
    [full, short, 40, 0, 40],
    [full, full, 50, 40, 0],
    [full, full, 20, 0, null],
    // Round 6: priors inside the lower part of the 26.67 to 60 band still establish history.
    [full, full, 27, 40, 0],
    [full, full, 30, 40, 0],
  ]) {
    const power = bill('power', 40, 14, { rule: { lunchMoneyItemNames: [short], payeePattern: pattern } });
    const w = world({ asOf: '2026-10-17', bills: [power],
      txs: [debit('power', 40, '2026-10-14', { payee })] });
    w.amountHistory = { transactions: ['08', '09'].map(m => debit('power', prior, '2026-' + m + '-14')) };
    const { page } = await serve(w);
    const card = text(page.blockHtml('cards'));
    const figures = [money(card.match(/Bills (\S+) \/ /)?.[1]), money(card.match(/Other spending (\S+)/)?.[1])];
    assert.equal(figures[0], paid, 'paid amount for ' + pattern + ' against ' + payee + ', prior ' + prior);
    if (other != null) assert.equal(figures[1], other, 'Other spending after name match');
    assert.ok(card.includes(paid ? 'Invented power Paid Oct 14 $40 \u2713' : 'Invented power Due Oct 14 $40'));
  }

  for (const [history, notes, paid] of [
    [false, null, false],
    [true, null, true],
    ['foreign', null, false],
    [true, 'bill paid: Invented net', false],
    [false, 'bill paid: Invented power', true],
  ]) {
    const power = bill('power', 40, 14, { rule: { lunchMoneyItemNames: ['Invented power'] } });
    const w = world({ bills: [power, bill('net', 40, 14)],
      txs: [debit('power', 40, '2026-10-14', { notes })] });
    if (history) w.amountHistory = { transactions: ['08', '09'].map(m => debit('power', 40, '2026-' + m + '-14',
      history === 'foreign' ? { payee: 'Invented stranger' } : {})) };
    const { page } = await serve(w);
    const card = text(page.blockHtml('cards')).split('Budget spent')[0];
    for (const [name, tick] of [['power', paid], ['net', notes === 'bill paid: Invented net']]) {
      const row = 'Invented ' + name + (tick ? ' Paid Oct 14 $40 \u2713' : ' Due Oct 14 $40');
      assert.ok(card.includes(row), 'history=' + history + ', note=' + notes + ', expected ' + row);
      assert.equal(card.split('Invented ' + name + ' ').length, 2, 'one row per bill');
    }
  }
  // Vary one piece of evidence at a time. An unrelated transaction cannot
  // establish a pattern, even when its date and amount look plausible.
  const history = (amount = 40, extra = {}) => ['08', '09'].map(m =>
    debit('power', amount, '2026-' + m + '-14', extra));
  for (const [reason, priors, current = {}, day = 14, net = bill('net', 40, 14)] of [
    ['different account', history(40, { account: 'chequing-b' })],
    ['refund history', history(-40)],
    ['early name alone', [], {}, 12],
    ['payment note names later bill', history(), { notes: 'bill paid: Invented net' }, 14,
      bill('net', 40, 20, { rule: { lunchMoneyItemNames: ['Invented net'] } })],
    ['small prior', history(5)],
    ['large prior', history(200)],
    ['different bill', ['08', '09'].map(m => debit('net', 40, '2026-' + m + '-20'))],
    ['same occurrence', [debit('power', 40, '2026-10-10')]],
    ['different current merchant', history(), { payee: 'Invented stranger' }, 12],
    ['note assigns another item', history(), { notes: 'item: Invented net' }, 14, bill('net', 99, 20)],
    ['pending history', history(40, { pending: true })],
  ]) {
    const power = bill('power', 40, 14, { rule: { lunchMoneyItemNames: ['Invented power'] } });
    const w = world({ asOf: '2026-10-17', bills: [power, net],
      txs: [debit('power', 40, '2026-10-' + day, current)] });
    w.amountHistory = { transactions: priors };
    const { page } = await serve(w);
    const card = text(page.blockHtml('cards')).split('Budget spent')[0];
    assert.ok(card.includes('Invented power Due Oct 14 $40'), reason);
    assert.equal(card.split('Invented power ').length, 2, 'one power row');
  }
  // Case is immaterial. With a shared merchant the exact bill wins once.
  for (const shared of [false, true]) {
    const payee = shared ? 'Invented utility' : 'Invented power company';
    const power = bill('power', 40, 14, { payee, rule: { lunchMoneyItemNames: ['Invented power'] } });
    const net = bill('net', 50, 14, { payee, rule: { lunchMoneyItemNames: ['Invented net'] } });
    const w = world({ asOf: '2026-10-17', bills: shared ? [power, net] : [power],
      txs: [debit('power', 40, '2026-10-14', { payee: shared ? payee : payee.toUpperCase() })] });
    w.amountHistory = { transactions: history(40, { payee }) };
    const { page } = await serve(w);
    const card = text(page.blockHtml('cards'));
    assert.ok(card.includes('Invented power Paid Oct 14 $40 \u2713'), shared ? 'exact sibling' : 'payee case');
    if (shared) assert.ok(card.includes('Invented net Due Oct 14 $50'), 'other sibling remains due');
    assert.ok(card.includes('Other spending $0 '), 'settled bill counted once');
  }
}
module.exports = { proveBillNameMatchNeedsHistory };
