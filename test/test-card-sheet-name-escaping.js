'use strict';
// The card sheet's one Transactions list (owner, 2026-12-10) prints each charge by its payee, which is household text. The earlier
// capture-world assertion for this ("a card sheet lists a transaction by its (hostile) payee", in test-forecast-text-escaping.js) read
// the card-side evidence list that the owner's layout removed; the poisoned capture worlds withhold both sides, so none prints a
// charge name now. This is its served equivalent (Dot's ruling on #2307, 7586728267): the real page, the existing invented hostile
// payee, a charge that really renders, and a raw-output mutant that must still fail.
//   1. Control: a benign charge name renders in the one list, so the row path is really reached.
//   2. The hostile payee prints escaped in that same kind of row, and no raw markup reaches the sheet.
//   3. Mutant: the renderer's escape replaced by String() lets the raw payload through, which step 2 rejects.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { render, rows: R } = require('./ledger-simulator/credit-card-activity');
const H = require('./fixtures/hostile-page-text');

const ESCAPED = '&quot;&gt;&lt;img src=x onerror=alert\\(1\\)&gt;';
let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' - ' + detail : '')); checks++; console.log('  PASS  ' + label); };

async function sheetWith(displayedPayee) {
  const page = await render([R.named, R.receipt, { ...R.purchase, displayedPayee }, R.interest]);
  return page.sheet('travelvisa');
}
const chargeRows = html => (html.match(/<li[\s\S]*?<\/li>/g) || []).filter(row => !/is-sent/.test(row));

async function verify() {
  const control = await sheetWith('Invented market');
  ok(chargeRows(control).some(row => /<span class="stack-sheet-txl">Invented market</.test(row)),
    'control: a benign charge name renders as a charge row in the one Transactions list');
  const hostile = await sheetWith(H.LABEL);
  ok(chargeRows(hostile).some(row => new RegExp(`<span class="stack-sheet-txl">${ESCAPED}`).test(row)),
    'the hostile payee renders in a charge row, escaped');
  ok(!/<img src=x/.test(hostile), 'no raw markup from the payee reaches the card sheet');
}

(async () => {
  await verify();
  // MUTANT: the charge name printed without escaping must be caught by the checks above.
  const file = path.join(__dirname, '..', 'public', 'stack-credit.js');
  const original = fs.readFileSync(file, 'utf8');
  const from = "${escape(payer ? 'Payment sent'";
  assert.equal(original.split(from).length, 2, 'the mutation has one target');
  const mutant = original.replace(from, "${String(payer ? 'Payment sent'");
  const read = fs.readFileSync;
  fs.readFileSync = function (target, ...rest) {
    return path.resolve(String(target)) === file ? mutant : read.call(this, target, ...rest);
  };
  try {
    await assert.rejects(verify(), /no raw markup|hostile payee renders/, 'a raw-printing renderer must fail the served escaping check');
    checks++;
    console.log('  PASS  MUTANT: a transaction name printed without escaping is caught');
  } finally { fs.readFileSync = read; }
  console.log(`\n${checks} checks passed`);
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
