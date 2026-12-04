'use strict';

const assert = require('node:assert/strict');
const { build, generate } = require('./habits');
const { date, terms } = require('./household');
const { replay } = require('./replay');
const { evaluate, inspectReading } = require('./witness');

async function proveScheduledPaymentEvidence() {
  const seed = 73;
  const day = 3;
  const full = generate(seed, 7, {}).filter((event) => event.start <= day);
  const held = build(seed, 'etransfer-out-noted', day);
  for (const fault of [null, 'thin-card']) {
    for (const events of [[held], full]) {
      const reading = await evaluate({ seed, day, firstDay: 0, fault }, events);
      assert.equal(reading.adviceDiagnostic?.status, 'independent-scheduled-payment', 'paired transfer removal');
      assert.equal(reading.adviceDiagnostic.moves[0].id, 'kiln');
      assert.equal(reading.adviceDiagnostic.moves[0].date, date(day));
      assert.ok(!reading.failures.some((item) => item.check === 'no-move'));
    }

    // The sending row now names the scheduled bill and matches its amount.
    // An instruction using that unresolved debit has a plausible link. Model
    // a bad publication by carrying the full payment through despite the link.
    const ambiguous = build(seed, 'etransfer-out-noted', day);
    const [row] = ambiguous.rows;
    row.cents = ambiguous.entries[0].cents = terms(seed).bill;
    row.notes = 'Invented kiln';
    const { view } = await replay(seed, day, [ambiguous], fault);
    assert.ok([...view.heldRows, ...view.unassignedCashRows].some((entry) => entry.id === row.id));
    const candidate = { ...view, moves: [
      { kind: 'pay', id: 'kiln', date: date(day), cents: row.cents },
      { kind: 'moneyMovementRequired' },
    ] };
    const result = await inspectReading({ seed, day, firstDay: day, events: [ambiguous], fault, view: candidate });
    assert.equal(result.adviceDiagnostic?.status, 'dependency-unresolved');
    assert.ok(result.failures.some((item) => item.cause === 'advice/unresolved'));
  }
}

module.exports = { proveScheduledPaymentEvidence };

if (require.main === module) {
  proveScheduledPaymentEvidence().then(
    () => console.log('Scheduled-payment dependency controls passed.'),
    (error) => { console.error(error); process.exitCode = 1; }
  );
}
