'use strict';

// Invented observer -> served packet witness for #2459: the observer never
// restores the source bank description for an unproved native group credit
// header (no member rows returned), whatever its posting state or header
// shape. A header whose members are present keeps the existing rule.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const { loadRefundPeriod } = require('../lib/stack-refund-period');
const SENTINEL = 'INVENTED HEADER SENTINEL 40817';
const purchase = (amount, raw = {}, extra = {}) => H.lm({
  date: '2026-10-10', amount, category: 'Restaurants', payee: 'Invented diner',
  account: 'chequing-a', raw, ...extra,
});
const credit = (amount, raw = {}, extra = {}) => H.lm({
  date: '2026-10-12', amount: -amount, category: 'Restaurants', payee: '',
  account: 'chequing-a', raw: { original_name: SENTINEL, ...raw }, ...extra,
});
async function read(rows) {
  const w = H.baseWorld();
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll',
    account: 'chequing-a', payee: 'Invented employer' }), ...rows];
  H.resetCaptures();
  const r = H.dataOf(w);
  assert.equal(r.error, null);
  return { ...await loadRefundPeriod(r.data), packet: r.packet };
}
async function proveGroupHeaderCreditBankText() {
  const shapes = [
    { is_group: true },
    { is_group_parent: true },
    { is_group_parent: true, children: [{ id: 880302, group_parent_id: 880301 }] },
    { is_group: true, children: [{ id: 880302, group_parent_id: 880301 }] },
  ];
  for (const raw of shapes) {
    for (const pending of [false, true]) {
      const s = await read([purchase(60), credit(25, { id: 880301, ...raw }, { pending })]);
      const header = s.packet.transactions.find(row => row.isLedgerGroup && row.amount === -25);
      assert.ok(header, 'the native negative header is in the served packet');
      assert.ok(!Object.hasOwn(header, 'bankDescription'), 'no source text on the served header');
      assert.ok(!JSON.stringify(s.packet).includes(SENTINEL), 'no source text anywhere in the serialized packet');
      assert.ok(!JSON.stringify(s.period).includes(SENTINEL), 'no source text in the served period or its unmatched detail');
      if (!pending) {
        const [row] = s.period.unlinkedRefunds.recon;
        assert.equal(row.amount, -25);
        assert.ok(!row.bankDescription);
      }
    }
  }
  // Control: a header whose members are present, and its named credit, keep the
  // existing authorized text path.
  for (const pending of [false]) {
    const s = await read([
      purchase(35, { id: 880401, is_group_parent: true }, { pending }),
      purchase(60, { id: 880402, group_parent_id: 880401 }, { pending }),
      credit(25, { id: 880403, group_parent_id: 880401 }, { pending }),
    ]);
    const named = s.packet.transactions.find(row => row.id && row.amount === -25);
    assert.ok(named, 'the member credit is served');
    assert.equal(named.bankDescription, SENTINEL, 'an existing authorized named credit keeps its text');
  }
  // A header that names itself as its own parent has no distinct member row: it is no evidence for itself.
  for (const flag of ['is_group', 'is_group_parent']) {
    for (const pending of [false, true]) {
      const s = await read([purchase(60), credit(25, { id: 880701, [flag]: true, group_parent_id: 880701 }, { pending })]);
      const header = s.packet.transactions.find(row => row.isLedgerGroup && row.amount === -25);
      assert.ok(header, 'the self-referencing header is in the served packet');
      assert.ok(!Object.hasOwn(header, 'bankDescription'), 'no source text on a self-referencing header');
      assert.ok(!JSON.stringify(s.packet).includes(SENTINEL));
      assert.ok(!JSON.stringify(s.period).includes(SENTINEL));
    }
  }
  // Control: the legacy split-parent path (has_children, not a native group) is unchanged: its credit keeps the existing
  // text rule with or without member rows, so the redaction is native-only.
  for (const pending of [false, true]) {
    const legacy = await read([purchase(60), credit(25, { id: 880801, has_children: true }, { pending })]);
    const parent = legacy.packet.transactions.find(row => row.isGroup === true && row.amount === -25);
    assert.ok(parent && !parent.isLedgerGroup, 'the legacy split parent is not a native ledger group');
    assert.equal(parent.bankDescription, SENTINEL, 'the legacy split-parent path keeps its existing text rule');
  }
  // Control: a negative header whose member rows are present keeps the existing rule (its text is authorized there).
  const withMembers = await read([
    purchase(60, { id: 880601, group_parent_id: 880602 }),
    credit(25, { id: 880602, is_group_parent: true }),
  ]);
  const members = withMembers.packet.transactions.find(row => row.isLedgerGroup && row.amount === -25);
  assert.ok(members && members.bankDescription === SENTINEL, 'a header with member rows present keeps its existing text');
  // Control: a standalone credit is not a linked category refund and never had text.
  const standalone = await read([purchase(60), credit(25, { id: 880501 })]);
  assert.ok(!JSON.stringify(standalone.packet).includes(SENTINEL));
}
module.exports = { proveGroupHeaderCreditBankText };
if (require.main === module) proveGroupHeaderCreditBankText().then(
  () => console.log('PASS group header credit bank text'),
  error => { console.error(error); process.exitCode = 1; },
);
