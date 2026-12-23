'use strict';
/* KNOWN RED, one check, set apart from test/ledger-simulator/many-card-payments.js so that file can be required and green.
 * An extra payment to the line of credit (the HELOC) that is still pending does not count until it posts: Surplus reads 690, too high by
 * the 40 (OD-089 and amendment 3.11: money that has left the Bills account counts once, pending too). Every card but the line is right,
 * because the pending-payment count in forecast-card-purchase-matching.js admits only revolving cards. Invented data only.
 * By hand (as in many-card-payments.js): income 1,400 - Budget 400 - the other card's 160 = 840, less what Bills paid the line:
 * 840 - (50 + 100 + 40) = 650. Move the last check back into many-card-payments.js once the line counts a pending payment.
 */
const assert = require('node:assert/strict');
const { pay, surplus } = require('./ledger-simulator/many-card-payments');

const LINE = 'heloc', DAY = '2026-10-22', world = { card: LINE, payDown: false, minimum: 50 };

async function main() {
  // Green today, and first: the same three payments all posted read 650 on the line (840 - 190).
  assert.equal(await surplus([...pay(LINE, 50, 14), ...pay(LINE, 100, 19), ...pay(LINE, 40, 21)], DAY, world), 650, 'all posted: 840 - 190');
  // Green today: only the minimum pending. It pays no minimum before it posts (OD-088) and the card holds the larger of its purchases and
  // the minimum, so by hand 840 - 50 = 790, as when it posts.
  assert.equal(await surplus(pay(LINE, 50, 14, { pending: true }), DAY, world), 790, 'only the minimum pending: 840 - 50');
  // Red today (690): the 40 still pending leaves Bills too, 840 - 190 = 650.
  assert.equal(await surplus([...pay(LINE, 50, 14), ...pay(LINE, 100, 19), ...pay(LINE, 40, 21, { pending: true })], DAY, world), 650,
    'a pending extra payment to the line counts at once: 840 - 190');
}

if (require.main === module) main().then(() => console.log('PASS line pending extra payment'), error => { console.error(error); process.exitCode = 1; });
module.exports = { main };
