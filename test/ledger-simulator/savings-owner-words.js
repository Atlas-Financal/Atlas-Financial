'use strict';

const assert = require('node:assert/strict');
const { read, debit } = require('./savings-owner-reading');

async function proveMixedCaptionWords() {
  // Rule 6. Already over on posted spending, and exactly at plan only
  // with pending included. Only excess spending warrants a warning.
  for (const [posted, spent, left] of [[26000, '$265', 135], [24685, '$251.85', 148.15]]) {
    const result = await read({ day: 3, opening: 40000, event: debit(posted), edit(input) {
      const rows = input.payload.transactions;
      const tx = rows.find(row => row.tag_ids?.includes(72101));
      rows.push({ ...tx, id: 919270, amount: '5.00', payee: 'Invented extra', is_pending: true });
    } });
    const warning = posted === 26000 ? 'Over goal | ' : '';
    assert.equal(result.first.text, 'Invented kite | ' + warning + spent + ' spent of $251.85');
    assert.doesNotMatch(result.first.text, /Funded/);
    assert.ok(result.first.sheet.includes('Spent | ' + spent + ' | Remaining | $0'));
    assert.deepEqual([result.first.needed, result.first.saved, result.later.saved], [0, 0, left]);
  }
}

module.exports = { proveMixedCaptionWords };
