'use strict';
/* CROSS-1 (P0): a purchase seen on 10-14 is missing from every later answer. If the card has not answered since, its silence proves nothing:
 * the purchase stays counted, once, on each day's own page, also after a restart with the saved picture. If the card has answered, the bank
 * dropped the hold: test-lost-purchase-release.js (F1) lets it go after 24 hours, unchanged.
 * Pay 1,000, no Budget, card minimum 25 due 10-16. By hand: 1,000 - 240 = 760; 1,000 - 440 = 560; without the purchase 1,000 - 25 = 975.
 * A pending purchase replaced by its posted row counts once when the bank links the two, also on a card that fell silent that day. Without that
 * link nothing proves they are one: on the silent card both count, 1,000 - 480 = 520, low and never high, until the card answers.
 * Invented figures; the real refresh controller, worker, memory and saved-picture text (test/lib/test-admission-b-world.js).
 */
const { A, R, id, at, world, tx, observe, worker, controller, view, cases } = require('./lib/test-admission-b-world');
const Store = R('scripts/retained-picture-store');
const { check, done } = cases();
const T = hours => new Date(Date.parse('2026-10-14T18:05:00.000Z') + hours * 36e5).toISOString();

// synced: the card's last sync day; null: the answer carries no sync field for it any more.
const readings = new Map();
async function read(amount, time, synced) {
  const key = JSON.stringify([amount, time, synced]);
  if (!readings.has(key)) readings.set(key, await make(amount, time, synced));
  return readings.get(key);
}
async function make(amount, time, synced) {
  const day = time.slice(0, 10), w = world({ date: day, cards: [A], bank: 1600 });
  w.budget = [];
  w.income[0].amount = 1000;
  for (const row of w.transactions) row.amount = '-1000.00';
  w.obligations = [{ id: 'travel-minimum', debtId: A, label: 'Invented minimum', amount: 25, date: '2026-10-16', frequency: 'once',
    effect: 'payment', payingAccount: 'chequing-a', confidence: 'confirmed' }];
  w.accounts.at(-1).raw = synced ? { plaid_last_successful_update: synced + 'T12:00:00.000Z', status: 'active' } : { status: 'active' };
  if (Array.isArray(amount)) tx(w, A, ...amount); else if (amount) tx(w, A, amount, {}, { id: 95501 });
  const o = observe(w, p => { p.fetchedAt = time; });
  return { o, r: await worker(o), time };
}
const show = async (c, x) => { at(x.time); const v = view((await c.page(x.r, x.o.canonical)).data); return [v.day, v.amount]; };
const open = async x => { at(x.time); const c = controller(x.o); await c.page(x.r); return c; };
const restart = (c, x) => { const saved = Store.decode(Store.encode(c.mem.exportClear())); const next = controller(x.o); next.mem.restoreClear(saved); return next; };
const HOURS = [0, 1, 23, 25, 72], dayAt = hours => T(hours).slice(0, 10);

(async () => {
  for (const [amount, hand] of [[240, 760], [440, 560]]) {
    const first = await read(amount, '2026-10-14T18:00:00.000Z', '2026-10-14');
    for (const [form, synced] of [['its last sync stays 10-14', '2026-10-14'], ['no sync field any more', null]].slice(0, amount === 240 ? 2 : 1)) {
      const gone = [];
      for (const h of HOURS) gone.push(await read(0, T(h), synced));
      const c = await open(first), seen = [];
      for (const x of gone) seen.push((await show(c, x))[1]);
      check(`${amount}, silent, ${form}: first, 1, 23, 25, 72 h`, seen, HOURS.map(() => hand));
      check(`${amount}, silent, ${form}: the page of 72 h is that day's`, view(c.status(gone[4].o.canonical).data).day, dayAt(72));
      for (const [n, h] of [[0, 'at once'], [3, 'at 25 h']]) {
        const again = restart(await open(first), first);
        check(`${amount}, silent, ${form}: restart with the saved picture, ${h}`, (await show(again, gone[n]))[1], hand);
        check(`${amount}, silent, ${form}: and 72 h after that restart`, await show(again, gone[4]), [dayAt(72), hand]);
      }
    }
    // The card answers without the row on 10-15: F1's own world.
    const c = await open(first), seen = [];
    for (const h of HOURS) seen.push((await show(c, await read(0, T(h), dayAt(h))))[1]);
    check(`${amount}, the card answers and the hold is gone: let go after 24 h, as before`, seen, [hand, hand, hand, 975, 975]);
    // Silent first, then it answers without the row: 24 hours from that answer.
    const late = await open(first);
    await show(late, await read(0, T(25), '2026-10-14'));
    check(`${amount}, silent, then answering without it: held, then let go`,
      [(await show(late, await read(0, T(72), dayAt(72))))[1], (await show(late, await read(0, T(97), dayAt(97))))[1]], [hand, 975]);
    // A day behind, but it has answered since the picture: judged as a working card.
    const behind = await open(first);
    check(`${amount}, a day behind but answered since: held, then let go`, [(await show(behind, await read(0, T(48), '2026-10-15')))[1],
      (await show(behind, await read(0, T(73), '2026-10-16')))[1]], [hand, 975]);
  }
  const pending = await read([240, { pending: true }, { id: 95601, plaidTransactionId: 'p1' }], '2026-10-14T18:00:00.000Z', '2026-10-14');
  for (const [linked, hand] of [[{ plaidPendingTransactionId: 'p1' }, 760], [{}, 520]]) for (const [form, synced, amount] of [['the card answers', '2026-10-15', 760], ['the card is silent', '2026-10-14', hand]]) {
    const posted = await read([240, {}, { id: 95602, plaidTransactionId: 's1', ...linked }], T(25), synced), name = `pending, then posted under a new id, ${hand === 760 ? 'linked by the bank' : 'no link'}, ${form}`;
    check(name, (await show(await open(pending), posted))[1], amount);
    check(name + ', restart with the saved picture', (await show(restart(await open(pending), pending), posted))[1], amount);
  }
  done();
})().catch(error => { console.error(error); process.exitCode = 1; });
