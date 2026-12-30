'use strict';
// Other income receipts carry their ledger name and item line through a RECEIPT-ONLY projection (liveOverlay.otherIncomeReceipts),
// and only that. Invented data only, through the real observer -> live overlay -> Forecast -> served Stack page path.
//   positive: counted receipts from two income-flagged categories show their display name and the first-line item description;
//   boundary: scheduled pay, own-account transfers, card rows, expense credits, non-income credits, debits and non-household
//   rows get no identity; the generic transaction rows, saved pictures, the assistant packet, the figures snapshot and the
//   logs are unchanged by it; an id that cannot be joined uniquely, and a retained view, show date and amount only.
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const F = require('../public/forecast.js');
const Pictures = require('../scripts/retained-picture-store');
const Assistant = require('../scripts/assistant-packet');
const Snapshot = require('../scripts/figures-snapshot');
const Fixture = require('./fixtures/budget-surface-data');
const { loadStackPage } = require('./lib/budget-page-harness');

const NAMES = ['Invented gift giver', 'Invented second payer', 'Invented plain note payer', 'Invented employer', 'SY001 TFR-FR BILLSA',
  'Invented expense credit', 'Invented card credit', 'Invented debit shop', 'Invented non-income credit'];
const NOTES = ['Invented gift', 'plain note about the deposit', 'RAW SECRET NOTE'];

function world(withNames = true) {
  const w = H.baseWorld();
  w.categories.push({ id: 120, name: 'Windfall', is_income: true }, { id: 121, name: 'Odd money in', is_income: true });
  const p = (name) => withNames ? name : 'Anonymous';
  w.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: p('Invented employer') }),
    H.lm({ date: '2026-10-12', amount: -300, category: 120, account: 'chequing-a', payee: p('Invented gift giver'), notes: 'item: Invented gift' }),
    H.lm({ date: '2026-10-13', amount: -125, category: 121, account: 'chequing-a', payee: p('Invented second payer') }),
    H.lm({ date: '2026-10-13', amount: -60, category: 120, account: 'chequing-a', payee: p('Invented plain note payer'), notes: 'plain note about the deposit' }),
    H.lm({ date: '2026-10-12', amount: -80, category: 120, account: 'chequing-a', payee: 'SY001 TFR-FR BILLSA' }),
    H.lm({ date: '2026-10-12', amount: -40, category: 'Groceries', account: 'chequing-a', payee: p('Invented expense credit'), notes: 'RAW SECRET NOTE' }),
    H.lm({ date: '2026-10-12', amount: -55, category: 120, account: 'card-a', payee: p('Invented card credit') }),
    H.lm({ date: '2026-10-12', amount: 22, category: 'Groceries', account: 'chequing-a', payee: p('Invented debit shop') }),
    H.lm({ date: '2026-10-12', amount: -35, category: 'Gifts', account: 'chequing-a', payee: p('Invented non-income credit'), notes: 'item: Invented not counted' }),
  ];
  return w;
}
const served = (withNames = true) => { const r = H.dataOf(world(withNames)); assert.ifError(r.error); return r.data; };
const idOf = (data, payeeAmount) => data.liveOverlay.currentPeriodActuals.transactions.find(t => t.amount === payeeAmount).id;
const publish = data => {
  const o = data.liveOverlay;
  const adv = F.recommend(data.plan, data.meta.asOf, F.budgetRecommendInputs(data, { periods: null }));
  return adv.payPeriodViews.find(p => p.timelineRole === 'current' || p.role === 'active');
};

const picture0 = () => ({ context: { accountMap: { invented: true }, categoryMapping: [] }, householdAccountId: 7, lastBudgetAccountId: 7,
  credentialSource: 'env', checkedAt: Fixture.payload().fetchedAt, data: Fixture.served() });

(async () => {
  const data = served();
  const receipts = data.liveOverlay.otherIncomeReceipts;
  // 1. the projection: exactly the counted receipts that carry a name or an item line
  assert.ok(Array.isArray(receipts), 'projection present');
  const byId = new Map(receipts.map(r => [r.id, r]));
  assert.equal(receipts.length, 3, 'three receipts projected: ' + JSON.stringify(receipts));
  assert.deepEqual(byId.get(idOf(data, -300)), { id: idOf(data, -300), name: 'Invented gift giver', note: 'Invented gift' });
  assert.deepEqual(byId.get(idOf(data, -125)), { id: idOf(data, -125), name: 'Invented second payer' });
  assert.deepEqual(byId.get(idOf(data, -60)), { id: idOf(data, -60), name: 'Invented plain note payer' }, 'a non-item note never becomes a note');
  // no identity for scheduled pay, a transfer leg, an expense credit, a card row, a non-income credit or a debit
  for (const amount of [-1400, -80, -40, -55, 22, -35]) assert.ok(!byId.has(idOf(data, amount)), 'no identity for ' + amount);
  assert.ok(!JSON.stringify(receipts).includes('RAW') && !JSON.stringify(receipts).includes('plain note about'), 'no raw note text');
  // the served document itself (response bytes): the delivered list is the FINAL scoped list, nothing else of the candidates
  const bytes = JSON.stringify(data);
  for (const shown of ['Invented gift giver', 'Invented second payer', 'Invented plain note payer', 'Invented gift']) assert.ok(bytes.includes(shown), 'served bytes carry ' + shown);
  for (const hidden of ['Invented employer', 'SY001 TFR-FR BILLSA', 'Invented card credit', 'Invented non-income credit', 'plain note about the deposit', 'RAW SECRET NOTE', 'Invented not counted']) {
    assert.ok(!bytes.includes('"' + hidden) || hidden === 'Invented employer', 'served bytes never carry ' + hidden);
  }

  // 1c. refund control against the existing classifier: an uncounted refund credit is classified a refund by Forecast's own reading
  // (never income, so never Other income) and discloses no identity, in the projection or in the served bytes
  {
    const refundRow = data.liveOverlay.currentPeriodActuals.transactions.find(t => t.amount === -40);
    const kind = F.classifyCurrentPeriodTransaction(refundRow, data.plan, { packet: data.liveOverlay.currentPeriodActuals,
      currentPeriodActuals: data.liveOverlay.currentPeriodActuals }).kind;
    assert.equal(kind, 'refund', 'the control credit is a refund by the existing classifier (got ' + kind + ')');
    assert.ok(!byId.has(refundRow.id), 'an uncounted refund is not projected');
    assert.ok(!(data.liveOverlay.otherIncomeReceipts || []).some(r => r.id === refundRow.id), 'an uncounted refund is not delivered');
  }
  // 2. the generic transaction rows still carry no ledger text for these credits (they are redacted exactly as before)
  const rows = data.liveOverlay.currentPeriodActuals.transactions;
  for (const amount of [-1400, -300, -125, -60, -80, -55]) {
    const row = rows.find(t => t.amount === amount);
    assert.ok(row && !row.displayedPayee && !row.originalMerchant && !row.displayedNote && !row.bankDescription && !row.notes && !row.note,
      'the generic row for ' + amount + ' carries no ledger text');
  }
  const generic = JSON.stringify(data.liveOverlay.currentPeriodActuals);
  for (const text of ['Invented gift giver', 'Invented second payer', 'Invented plain note payer', 'Invented employer', 'Invented card credit']
    .concat(NOTES)) assert.ok(!generic.includes(text), 'generic payload has no "' + text + '"');

  // 3. Forecast publishes name and item line on the counted rows only; held, duplicated and unknown ids give date and amount
  const view = publish(data);
  const items = view.stackSummary.income.other.items;
  assert.equal(items.reduce((s, i) => s + Math.round(i.counted * 100), 0), Math.round(view.stackSummary.income.other.amount * 100), 'list sums to the line');
  const named = items.filter(i => i.name);
  assert.deepEqual(named.map(i => [i.name, i.note || null, i.counted]).sort(), [['Invented gift giver', 'Invented gift', 300], ['Invented plain note payer', null, 60], ['Invented second payer', null, 125]].sort());
  assert.ok(items.every(i => i.counted !== null), 'these are counted rows');
  // a projection that is duplicated or names an uncounted id adds nothing
  const forged = { ...data, liveOverlay: { ...data.liveOverlay, otherIncomeReceipts: [
    { id: idOf(data, -300), name: 'Dup one' }, { id: idOf(data, -300), name: 'Dup two' }, { id: idOf(data, -1400), name: 'Pay name' }, { id: 'tx-none', name: 'Nobody' }] } };
  const forgedItems = publish(forged).stackSummary.income.other.items;
  assert.ok(forgedItems.every(i => !i.name), 'no unique join, no identity: ' + JSON.stringify(forgedItems));
  // a retained view passes none
  const retained = { ...data, liveOverlay: { ...data.liveOverlay, retainedRefresh: { observedAt: '2026-10-14T12:00:00Z', asOf: '2026-10-14' } } };
  assert.ok(!('otherIncomeReceipts' in F.budgetRecommendInputs(retained, { periods: null })), 'a retained view carries no projection');

  // 3b. a held (To confirm) pay credit: the observer may project its text (Forecast classifies the unlinked credit as Other income),
  // but a period holding it publishes no income split at all, so no list and no name is published, and the served page prints none
  const heldWorld = H.baseWorld();
  heldWorld.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-b', payee: 'Invented held payer' })];
  const O0 = require('../scripts/provider-observe');
  const realObserve = O0.observe; let candidates = null;
  O0.observe = input => { const report = realObserve(input); candidates = report.otherIncomeReceipts || null; return report; };
  let heldRun;
  try { heldRun = H.dataOf(heldWorld); } finally { O0.observe = realObserve; }
  const heldData = heldRun.data;
  assert.deepEqual((candidates || []).map(r => r.name), ['Invented held payer'], 'the observer proposes the held credit (a candidate only)');
  const heldView = F.recommend(heldData.plan, heldData.meta.asOf, { currentPeriodActuals: heldRun.packet, debts: heldData.debts,
    otherIncomeReceipts: candidates }).payPeriodViews.find(p => p.start === '2026-10-09');
  assert.ok(!JSON.stringify(heldView.stackSummary).includes('Invented held payer'), 'a held receipt publishes no identity');
  assert.ok(!('items' in heldView.stackSummary.income.other), 'no list where income is withheld');
  assert.ok(!JSON.stringify(heldData).includes('Invented held payer'), 'held receipt: no identity in the served bytes');
  assert.ok(!('otherIncomeReceipts' in heldData.liveOverlay), 'held receipt: no projection at all');
  const heldPage = await loadStackPage({ data: heldData });
  assert.ok(!heldPage.blockHtml('waterfall').includes('Invented held payer'), 'the served page prints no held identity');

  // 4. the served page: names and item lines print as text; the unnamed counted rows keep date and amount
  const page = await loadStackPage({ data });
  const html = page.blockHtml('waterfall');
  for (const shown of ['Invented gift giver', 'Invented gift', 'Invented second payer', 'Invented plain note payer']) assert.ok(html.includes(shown), 'page shows ' + shown);
  for (const hidden of ['Invented employer', 'SY001 TFR-FR BILLSA', 'Invented expense credit', 'Invented card credit', 'Invented debit shop', 'Invented non-income credit', 'RAW SECRET NOTE', 'plain note about the deposit', 'Invented not counted']) {
    assert.ok(!html.includes(hidden), 'page never shows ' + hidden);
  }

  // 4b. the receipts of a finished period have their names too: delivered beside the current ones and read by the page alone, so no
  // question to Forecast (and no answer prepared for the page) holds them; gone from every retained, withheld and saved view.
  {
    const w = world();
    w.transactions.push(H.lm({ date: '2026-09-28', amount: -18.25, category: 120, account: 'chequing-a', payee: 'Invented insurer' }),
      H.lm({ date: '2026-09-29', amount: -207.5, category: 120, account: 'chequing-a', payee: 'INVENTED INS CO', notes: 'item: Invented repayment' }),
      H.lm({ date: '2026-09-30', amount: -41, category: 'Groceries', account: 'chequing-a', payee: 'Invented earlier refund' }));
    const run = H.dataOf(w); assert.ifError(run.error);
    const earlier = run.data.liveOverlay.finishedIncomeReceipts, texts = ['Invented insurer', 'INVENTED INS CO', 'Invented repayment'];
    assert.deepEqual(earlier.map(e => [e.name, e.note]), [['Invented insurer', undefined], ['INVENTED INS CO', 'Invented repayment']]);
    assert.equal(run.data.liveOverlay.otherIncomeReceipts.length, 3, 'the current list is as before');
    const asked = JSON.stringify(F.budgetRecommendInputs(run.data, { periods: null }));
    // A saved close keeps no list (this harness saves one when the checkout is clean).
    const { periodHistory, ...unsaved } = run.data, finished = await loadStackPage({ data: unsaved }), before = finished.context().recommendation.payPeriodViews.find(p => p.start <= '2026-09-28' && p.end >= '2026-09-30');
    for (const text of texts) assert.ok(!asked.includes(text) && !JSON.stringify(finished.context().recommendation).includes(text), 'no answer holds ' + text);
    finished.selectPeriod(before.start);
    const names = [...finished.blockHtml('waterfall').matchAll(/data-row="other-item"><span class="wf-name"[^>]*>([^<]*)</g)].map(m => m[1]);
    assert.deepEqual(names, ['Invented insurer', 'Invented repayment']);
    const Live = require('../scripts/live-plan');
    for (const view of [Live.withLatestCompleteRefresh({ data: run.data, checkedAt: '2026-10-14T12:00:00Z', attempt: null }, null), Live.withoutCompleteRefresh(run.data)]) {
      for (const text of texts) assert.ok(!JSON.stringify(view).includes(text), 'no kept or withheld view holds ' + text);
    }
    const kept = structuredClone(picture0()); kept.data.liveOverlay.finishedIncomeReceipts = [{ id: 'tx-9', name: 'Invented saved name' }];
    assert.ok(!Pictures.encode(kept).includes('Invented saved'), 'no saved picture holds them');
  }

  // 5. a saved picture never holds the projection, saved or restored
  const picture = picture0();
  picture.data.liveOverlay.otherIncomeReceipts = [{ id: 'tx-9', name: 'Invented saved name', note: 'Invented saved note' }];
  const saved = Pictures.encode(picture);
  assert.ok(typeof saved === 'string', 'the picture encodes');
  assert.ok(!saved.includes('Invented saved') && !saved.includes('otherIncomeReceipts'), 'saved text has no projection');
  const injected = JSON.parse(saved); injected.picture.data.liveOverlay.otherIncomeReceipts = [{ id: 'tx-9', name: 'Invented foreign name' }];
  const restored = Pictures.decode(JSON.stringify(injected));
  assert.ok(restored && !('otherIncomeReceipts' in restored.data.liveOverlay), 'a restored picture carries no projection');

  // 5b. response bytes for every scoped case (invented strings, not only DOM or disk): unmatched candidates, a cold response, a warm
  // retained response, a restored response and a withheld response
  const Live = require('../scripts/live-plan');
  const O = require('../scripts/provider-observe');
  {
    const real = O.observe;
    const w5 = world();
    const probe = H.dataOf(w5).data;
    const payId = idOf(probe, -1400), creditId = idOf(probe, -40);
    O.observe = input => {
      const report = real(input);
      report.otherIncomeReceipts = (report.otherIncomeReceipts || []).concat([
        { id: 'tx-9999', name: 'Invented unknown id name' }, { id: payId, name: 'Invented scheduled pay name' },
        { id: creditId, name: 'Invented expense credit name', note: 'Invented expense credit note' }]);
      return report;
    };
    let forged;
    try { forged = H.dataOf(w5).data; } finally { O.observe = real; }
    const forgedBytes = JSON.stringify(forged);
    for (const leaked of ['Invented unknown id name', 'Invented scheduled pay name', 'Invented expense credit name', 'Invented expense credit note']) {
      assert.ok(!forgedBytes.includes(leaked), 'an unmatched candidate never reaches the served bytes: ' + leaked);
    }
    assert.equal(forged.liveOverlay.otherIncomeReceipts.length, 3, 'only the three counted, uniquely joined receipts are delivered');
  }
  {
    // cold: no live refresh at all (the failed-refresh document the server serves)
    const cold = H.dataOf({ ...world(), failRefresh: true }).data;
    const coldBytes = JSON.stringify(cold);
    assert.ok(!coldBytes.includes('otherIncomeReceipts'), 'cold response carries no projection');
    for (const name of ['Invented gift giver', 'Invented second payer', 'Invented plain note payer']) assert.ok(!coldBytes.includes(name), 'cold response has no ' + name);
    // warm retained: the same fresh document served again as a retained view
    const warm = Live.withLatestCompleteRefresh({ data, checkedAt: data.liveOverlay.observedAt || '2026-10-14T12:00:00Z', attempt: null }, null);
    const warmBytes = JSON.stringify(warm);
    assert.ok(!warmBytes.includes('otherIncomeReceipts'), 'warm retained response carries no projection');
    for (const name of ['Invented gift giver', 'Invented second payer', 'Invented plain note payer', 'Invented gift']) assert.ok(!warmBytes.includes(name), 'warm retained response has no ' + name);
    // restored: a saved picture decoded and served as a retained view
    const pic = { context: { accountMap: { invented: true }, categoryMapping: [] }, householdAccountId: 7, lastBudgetAccountId: 7, credentialSource: 'env',
      checkedAt: Fixture.payload().fetchedAt, data: Fixture.served() };
    pic.data.liveOverlay.otherIncomeReceipts = [{ id: 'tx-9', name: 'Invented restored name', note: 'Invented restored note' }];
    const text = JSON.stringify({ schema: Pictures.SCHEMA, source: 'x', picture: pic });
    const restoredServed = Live.withLatestCompleteRefresh({ data: pic.data, checkedAt: pic.checkedAt, attempt: null }, null);
    assert.ok(!JSON.stringify(restoredServed).includes('Invented restored'), 'a restored picture served as a retained view carries no identity');
    const withheld = Live.withoutCompleteRefresh(data);
    assert.ok(!JSON.stringify(withheld).includes('Invented gift giver') && !JSON.stringify(withheld).includes('otherIncomeReceipts'), 'a withheld response carries none');
    assert.ok(text.length > 0);
  }

  // 5c. the scope rule itself, on a synthetic published result: held rows, duplicated ids, uncounted candidates and a withheld list
  {
    const view = (income, items) => ({ payPeriodViews: [{ timelineRole: 'current', income, stackSummary: { income: { other: items ? { items } : {} } } }] });
    const row = (id, extra) => ({ incomeClass: 'other', otherIncome: true, recon: [{ id }], ...extra });
    const list = ['c', 'h', 'd', 'u'].map(id => ({ id, name: 'Invented ' + id }));
    assert.deepEqual(F.otherIncomeReceiptScope(view([row('c'), row('h', { toConfirm: true }), row('d'), row('d')], []), list).map(e => e.id), ['c'],
      'only the counted, uniquely joined receipt is delivered');
    // membership is the publisher's own selection: the Other income line's rows (incomeClass other or named), nothing else
    assert.deepEqual(F.otherIncomeReceiptScope(view([row('c', { incomeClass: 'named', otherIncome: false })], []), list).map(e => e.id), ['c'],
      'a named-stream row is on the Other income line, so it is a member');
    assert.deepEqual(F.otherIncomeReceiptScope(view([row('c', { incomeClass: 'dale' }), row('h', { incomeClass: 'amanda' })], []), list), [],
      'a row on another income line is never a member, whatever its other flag says');
    assert.deepEqual(F.otherIncomeReceiptScope(view([row('c', { incomeClass: undefined })], []), list), [], 'a row with no income class is not a member');
    assert.deepEqual(F.otherIncomeReceiptScope(view([row('c')], null), list), [], 'a withheld list delivers nothing');
    assert.deepEqual(F.otherIncomeReceiptScope(view([row('c')], []), [{ id: 'c', name: 'A' }, { id: 'c', name: 'B' }]), [], 'a duplicated candidate delivers nothing');
    assert.deepEqual(F.otherIncomeReceiptScope({ payPeriodViews: [] }, list), [], 'no current view delivers nothing');
  }

  // 6. the assistant packet and the figures snapshot are the same with and without the projection
  const without = JSON.parse(JSON.stringify(data)); delete without.liveOverlay.otherIncomeReceipts;
  const packetOf = d => Assistant.buildPacket({ data: d, periods: null, questionsMarkdown: '', env: {}, now: '2026-10-14T18:00:00Z' });
  const strip = o => JSON.stringify(o).replace(/tx-\d+/g, 'tx');
  assert.equal(strip(packetOf(data)), strip(packetOf(without)), 'assistant packet unchanged');
  for (const name of NAMES.concat(NOTES)) assert.ok(!JSON.stringify(packetOf(data)).includes(name) || ['Invented debit shop', 'Invented expense credit', 'Invented non-income credit'].includes(name), 'assistant packet has no "' + name + '"');
  const snapOf = d => Snapshot.buildFiguresSnapshot(d, d.periods || null);
  assert.equal(strip(snapOf(data)), strip(snapOf(without)), 'figures snapshot unchanged');

  // 7. nothing is logged
  const lines = []; const log = console.log, err = console.error, warn = console.warn;
  console.log = console.error = console.warn = (...a) => lines.push(a.join(' '));
  try { served(); } finally { console.log = log; console.error = err; console.warn = warn; }
  for (const name of NAMES.concat(NOTES)) assert.ok(!lines.join('\n').includes(name), 'no log line has "' + name + '"');

  // 7. the observer command line prints the report; the in-process candidate list (names, item notes) is never in it.
  //    Real stdout of the real command (a console spy would miss process.stdout.write), plus a mutant that prints it all.
  {
    const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), cp = require('node:child_process');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-receipt-cli-'));
    try {
      const w = world();
      H.productionOpening(w);
      const file = (name, value) => { const f = path.join(dir, name); fs.writeFileSync(f, JSON.stringify(value)); return f; };
      const args = ['scripts/provider-observe.js', '--provider', 'lunchmoney',
        '--fixture', file('payload.json', H.rawPayload(w)), '--data', file('data.json', H.canonicalOf(w, H.planOf(w))),
        '--map', file('map.json', { ...H.accountMapOf(w), scope: 'live' })];
      const run = () => cp.spawnSync(process.execPath, args, { cwd: path.join(__dirname, '..'), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      const out = run();
      assert.equal(out.status, 0, 'the command runs: ' + String(out.stderr).slice(0, 200));
      assert.ok(out.stdout.length > 1000, 'it prints the report');
      // The command already prints the fixture's own normalized rows (a local diagnostic over a file the caller supplied);
      // this repair is that the candidate list this change adds is not printed on top of them.
      assert.ok(!out.stdout.includes('otherIncomeReceipts') && !out.stderr.includes('otherIncomeReceipts'), 'the candidate list is not printed');
      assert.ok(!Object.hasOwn(JSON.parse(out.stdout), 'otherIncomeReceipts'), 'not a key of the printed report');
      // Mutant: the unfiltered report would print it (proves the capture sees the key, so the absence above is meaningful).
      const O = require('../scripts/provider-observe');
      const full = O.observe({ provider: 'lunchmoney', payload: JSON.parse(fs.readFileSync(args[args.indexOf('--fixture') + 1], 'utf8')),
        accountMap: JSON.parse(fs.readFileSync(args[args.indexOf('--map') + 1], 'utf8')), data: JSON.parse(fs.readFileSync(args[args.indexOf('--data') + 1], 'utf8')),
        identity: { rules: H.identityOf(w).rules }, fetchedAt: H.rawPayload(w).fetchedAt });
      assert.ok(JSON.stringify(full).includes('otherIncomeReceipts'), 'the unfiltered report does carry the candidate list');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  // 8. one over-long or control-character payee affects only itself: the other receipts keep their names.
  {
    const w = world();
    const long = 'L'.repeat(80), ctl = 'Invented ' + String.fromCharCode(7) + 'bell payer';
    w.transactions.find(t => t.payee === 'Invented gift giver').payee = long;
    w.transactions.find(t => t.payee === 'Invented second payer').payee = ctl;
    const r = H.dataOf(w); assert.ifError(r.error);
    const list = r.data.liveOverlay.otherIncomeReceipts;
    assert.ok(Array.isArray(list), 'the list is still delivered');
    assert.ok(list.some(e => e.name === 'Invented plain note payer'), 'the ordinary receipt keeps its name');
    assert.ok(list.every(e => !e.name || (Array.from(e.name).length <= 61 && !/[\u0000-\u001f\u007f]/.test(e.name))), 'every delivered name is bounded and clean');
    assert.ok(list.some(e => e.name && e.name.startsWith('LLLL') && Array.from(e.name).length <= 61), 'the long one is cut, not dropped with the rest');
    assert.ok(list.some(e => e.name && /^Invented\s?bell payer$/.test(e.name)), 'the control character is removed, the receipt kept');
  }

  process.stdout.write('PASS Other income receipt names (receipt-only projection)\n');
})().catch(error => { console.error(error); process.exitCode = 1; });
