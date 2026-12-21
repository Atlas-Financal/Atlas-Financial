'use strict';
/* The acceptance harness serves every world through production's opening
 * shape, so a bill posted between the canonical opening and the live day is
 * deducted once, as on the real page, not twice.
 *
 * Production's canonical document is dated at its last write and carries no
 * priorAsOf; scripts/live-plan.js advances it to the live day and writes
 * priorAsOf and the matched postings itself. A harness that dated the
 * canonical opening on the live day (with priorAsOf preset and no matched
 * postings) made Forecast deduct bills already inside the observed balance
 * again.
 *
 * Invented world, no browser: as-of Oct 14, opening cash 2,500. Hydro 90
 * posted Oct 12, already inside the observed balance; with no spending the
 * Oct 14 walk balance is 2,500, not 2,410. The twin with hydro unpaid still
 * owes it and deducts it once: 2,410. Hand-derived; nothing read back from
 * Forecast.
 */
const H = require('./acceptance/harness.js');
const F = require('../public/forecast.js');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`);
};

function world(paid) {
  const w = H.baseWorld('2026-10-14');
  w.bills = [
    { id: 'hydro', label: 'Invented hydro', amount: 90, frequency: 'monthly', day: 12, confidence: 'confirmed', payee: 'Invented hydro' },
    { id: 'net', label: 'Invented internet', amount: 60, frequency: 'monthly', day: 28, confidence: 'confirmed', payee: 'Invented net co' },
  ];
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })];
  if (paid) w.transactions.push(H.lm({ date: '2026-10-12', amount: 90, category: 'Utilities', account: 'chequing-a', payee: 'Invented hydro' }));
  return w;
}

console.log('=== served through production\'s opening (no opt-in call) ===');
{
  const r = H.observe(world(true));
  ok(!r.error, 'the live overlay is admitted', r.error && r.error.message);
  const o = r.plan.opening;
  ok(o.asOf === '2026-10-14' && o.priorAsOf === '2026-10-09', 'live-plan advanced the opening Oct 9 -> Oct 14 and wrote priorAsOf', `${o.asOf} / ${o.priorAsOf}`);
  // RP-PLAN re-point, owner rule 2 (owner name N1 2026-12-16: a name alone never settles; an ordinary recurring bill settles only
  // with a qualifying prior payment). This world has no earlier hydro payment, so the Oct 12 debit matched by payee alone
  // is NOT a matched posting (was: represented). It is still counted once: it is the bill payment already inside the
  // observed opening, so the opening does not rely on the bill again (notReliedUponEvents), and the hand walk below stays
  // 2,500 (2,500 opening, nothing deducted again); the unpaid twin carries neither entry and owes the 90 (2,410).
  ok(!(o.representedEvents || []).some(e => e.id === 'hydro'),
    'rule 2: the posted Oct 12 hydro, matched by its name alone with no prior payment, is not a matched posting', JSON.stringify(o.representedEvents));
  ok((o.notReliedUponEvents || []).filter(e => e.id === 'hydro').length === 1
    && (o.notReliedUponEvents || []).some(e => e.id === 'hydro' && e.date === '2026-10-12' && e.reason === 'bill-payment-in-opening'),
    'counted once: the Oct 12 hydro payment is inside the opening, so the opening does not rely on that bill again', JSON.stringify(o.notReliedUponEvents));
  const sim = F.simulate(r.plan, o.asOf, { weeklyVariable: 0 });
  ok(sim.daily[0].date === '2026-10-14' && sim.daily[0].balance === 2500,
    'zero-spend Oct 14 balance is 2,500: the posted hydro is deducted once (never again)', JSON.stringify(sim.daily[0]));
}

console.log('\n=== twin: hydro unpaid ===');
{
  const r = H.observe(world(false));
  ok(!(r.plan.opening.representedEvents || []).some(e => e.id === 'hydro') && !(r.plan.opening.notReliedUponEvents || []).some(e => e.id === 'hydro'),
    'the unpaid twin has no hydro payment: neither matched nor inside the opening', JSON.stringify(r.plan.opening));
  const sim = F.simulate(r.plan, r.plan.opening.asOf, { weeklyVariable: 0 });
  ok(sim.daily[0].balance === 2410, 'an unpaid Oct 12 hydro is still owed and deducted once: 2,500 - 90 = 2,410', JSON.stringify(sim.daily[0]));
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nacceptance harness opening checks pass');
process.exit(failures ? 1 : 0);
