'use strict';
// The savings refund world (invented). The goal figures it publishes are asserted by test/test-savings-dated-balance-item-liability.js;
// the old Budget page's printed Saved row, which this file used to check directly, was deleted with that page (C1 S7).

const H = require('../acceptance/harness');

function refundWorld(state) {
  const w = H.baseWorld();
  const reserve = w.accounts.find(a => a.id === 'savings');
  reserve.value = 1000;
  reserve.balanceDate = '2026-10-10';
  w.savingsPool = {};
  w.commitments = [
    { id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 500, confidence: 'confirmed', sinkingFund: false },
    { id: 'gift', label: 'Invented gift', date: '2026-12-10', amount: 600, confidence: 'confirmed', sinkingFund: true },
  ];
  w.links = [{ categoryId: 106, goalRef: { kind: 'commitment', id: 'trip' }, occurrenceDate: '2026-11-20',
    effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' }];
  const linked = { category: 'Trip', account: 'savings', payee: 'Invented store' };
  w.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a' }),
    H.lm({ ...linked, date: '2026-10-12', amount: 500 }),
  ];
  if (state !== 'absent') {
    const refund = H.lm({ ...linked, date: '2026-10-13', amount: -200, pending: state === 'pending' });
    if (state === 'unknown') delete refund.is_pending;
    w.transactions.push(refund);
  }
  return w;
}

module.exports = { refundWorld };
