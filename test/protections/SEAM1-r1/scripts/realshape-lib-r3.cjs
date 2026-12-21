'use strict';
// SEAM1-r3: invented "real-shape" worlds (a)-(f), copied from REALSHAPE-packet/run-realshape.cjs (element definitions,
// variants and third-account modes unchanged; all amounts, payees and dates invented). Instead of the staging worker
// (not in this tree), each world is observed through the same live-plan observation in process (Live.fromObservation),
// then read on both paths: U (as observed) and S (liveOverlay.scopedCardRefresh = true).
// Usage: require('./realshape-lib-r3.cjs')(TREE) -> { V, SEALED, observe(name) -> data, view(data, mode) -> {data, advice, view, asOf} }
const path = require('node:path');
module.exports = function createRealShape(TREE) {
  const L = require('./acc2-world-lib.cjs')(TREE);
  const { H, Live, F } = L;
  const clone = x => JSON.parse(JSON.stringify(x));
  const P = '2026-10-23', Q = '2026-10-24', ASOF = '2026-10-25';
  const T = 'travelvisa', C = 'tdcc', E = 'cashback';
  const NOTE_T = 'Card payment: Travel Visa', NOTE_C = 'Card payment: TD Personal Credit Card';
  const pay = (account, amount, date, notes, extra = {}) => ({ account, amount, date, payee: 'Invented card payment', category: 111, originalName: 'AA123 TFR-TO C/C', ...(notes ? { notes } : {}), ...extra });
  const recv = (card, amount, date) => ({ account: card, amount: -amount, date, payee: 'Payment thank you', category: 111, originalName: 'PAYMENT - THANK YOU' });
  const A = () => [pay('chequing-a', 30, Q, NOTE_T), recv(T, 30, Q), pay('savings', 25, Q, NOTE_C), recv(C, 25, Q),
    pay('chequing-a', 20, Q, NOTE_T), recv(T, 20, Q), pay('savings', 15, P, NOTE_T), recv(T, 15, P)];
  const B = (note = null) => [pay('savings', 40, Q, note), pay('chequing-a', 40, Q, note), recv(T, 40, Q), recv(T, 40, Q)];
  const Ctx = (note = null) => [{ ...pay('chequing-d', 35, Q, note), providerAccountId: 9006 }];
  const D = () => [{ account: E, amount: -0.47, date: Q, payee: 'Invented grocer refund', category: 'Groceries' }];
  const Ee = () => [{ account: T, amount: 18, date: ASOF, payee: 'Invented shop', category: null, pending: true }];
  const Ff = () => [{ account: 'chequing-b', amount: 43, date: P, payee: 'Invented grocer', category: 'Groceries' },
    { account: T, amount: 60, date: P, payee: 'Invented grocer', category: 'Groceries' },
    { account: T, amount: 22, date: Q, payee: 'Invented cafe', category: 'Restaurants' },
    { account: C, amount: 50, date: Q, payee: 'Invented cafe', category: 'Restaurants' }];
  function build(parts, thirdMode) {
    const txs = [], third = [];
    for (const p of parts) for (const t of p) (t.account === 'chequing-d' ? third : txs).push(t);
    if (thirdMode === 'spending') { for (const t of third) { const { providerAccountId, ...rest } = t; txs.push({ ...rest, account: 'chequing-b' }); } third.length = 0; }
    const w = L.buildWorld({ txs });
    if (thirdMode !== 'spending') {
      w.accounts.push({ id: 'chequing-d', providerId: 9006, role: 'household-cash', collection: 'cash', label: 'Invented debt and payments', value: 300, balanceDate: ASOF,
        raw: { plaid_last_successful_update: ASOF + 'T12:00:00.000Z', status: 'active' }, ...(thirdMode === 'unmapped' ? { unmappedProbe: true } : {}) });
      for (const t of third) w.transactions.push(H.lm({ ...t, providerAccountId: 9006 }));
    }
    w.thirdMode = thirdMode;
    return w;
  }
  // Packet variants; the packet's default third-account treatment after tuning is 'spending' (PART-E s.2).
  const V = {
    REAL: [[A(), B(), Ctx(), D(), Ee(), Ff()], 'spending'],
    'REAL-minus-b': [[A(), Ctx(), D(), Ee(), Ff()], 'spending'],
    'REAL-minus-c': [[A(), B(), D(), Ee(), Ff()], 'spending'],
    'REAL-minus-d': [[A(), B(), Ctx(), Ee(), Ff()], 'spending'],
    'REAL-minus-e': [[A(), B(), Ctx(), D(), Ff()], 'spending'],
    'REAL-minus-b+c': [[A(), D(), Ee(), Ff()], 'spending'],
    CLEAN: [[A(), Ff()], 'spending'],
    'CLEAN-plus-b': [[A(), B(), Ff()], 'spending'],
    'CLEAN-plus-c': [[A(), Ctx(), Ff()], 'spending'],
    'CLEAN-plus-d': [[A(), D(), Ff()], 'spending'],
    'CLEAN-plus-e': [[A(), Ee(), Ff()], 'spending'],
    'FIX1-b-noted-T': [[A(), B(NOTE_T), Ctx(), D(), Ee(), Ff()], 'spending'],
    'FIX2-b+c-noted-T': [[A(), B(NOTE_T), Ctx(NOTE_T), D(), Ee(), Ff()], 'spending'],
    'PROBE-REAL-c-mapped': [[A(), B(), Ctx(), D(), Ee(), Ff()], 'mapped'],
    'PROBE-REAL-c-unmapped': [[A(), B(), Ctx(), D(), Ee(), Ff()], 'unmapped'],
    'PROBE-REAL-c-on-spending': [[A(), B(), Ctx(), D(), Ee(), Ff()], 'spending'],
    'PROBE-CLEAN-plus-c-mapped': [[A(), Ctx(), Ff()], 'mapped'],
    'PROBE-FIX2-c-mapped': [[A(), B(NOTE_T), Ctx(NOTE_T), D(), Ee(), Ff()], 'mapped'],
  };
  // The five sealed acceptance worlds of SEAM1 fix round 2 (brief items i-v).
  const SEALED = { i: 'REAL', ii: 'FIX1-b-noted-T', iii: 'FIX2-b+c-noted-T', iv: 'CLEAN-plus-e', v: 'PROBE-CLEAN-plus-c-mapped' };
  function observe(name) {
    const [parts, mode] = V[name];
    const w = build(parts, mode);
    H.productionOpening(w);
    const plan = H.planOf(w);
    const map = H.accountMapOf(w);
    if (mode === 'unmapped') map.mappings = map.mappings.filter(m => m.providerAccountId !== '9006');
    const result = Live.fromObservation({ data: H.canonicalOf(w, plan), payload: H.rawPayload(w), accountMap: map, identity: H.identityOf(w) });
    return clone(result.data);
  }
  function view(base, mode) {
    const data = clone(base);
    if (mode === 'S') data.liveOverlay = { ...(data.liveOverlay || {}), scopedCardRefresh: true };
    const asOf = F.budgetAsOf(data);
    const advice = F.recommend(data.plan, asOf, F.budgetRecommendInputs(data));
    const v = advice.payPeriodViews.find(x => x.timelineRole === 'current');
    return { data, advice, view: v, asOf };
  }
  return { V, SEALED, observe, view, F, H, TREE };
};
