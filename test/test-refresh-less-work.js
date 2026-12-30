'use strict';
// One refresh asks the same about the same bank row over and over: which kind it is, which credits share a category's room, which
// rows belong to a parent, which rule a row can meet, what a card's payers sent in a period. Each of these is worked out once per
// question now. This runs a whole refresh of an invented household twice, in two processes: as it is, and with every shortcut taken
// out of the source. Served document, check, kept evidence and advice must be the same text; the work must not grow back.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');

// [file, text in the source, the same without the shortcut]
const SHORTCUTS = {
  'the plan copy of recommend() keeps its answers': ['public/forecast.js',
    'if (recommendationReads?.plans.has(plan)) recommendationReads.plans.set(own, planReads());', ''],
  'one question over a still packet keeps its answers': ['public/forecast.js',
    'recommendationReads = openRecommendationReads(plan, null, { currentPeriodActuals: packet });', 'recommendationReads = null;'],
  'the credits of one window are shared out once': ['public/forecast-ledger-reading.js',
    'function ownerCategoryCreditShare(tx, packet, plan, opts, from, to, shares) {',
    'function ownerCategoryCreditShare(tx, packet, plan, opts, from, to, shares) {\n    shares = undefined;'],
  'the parents of a packet are read once': ['public/forecast.js', 'if (packet !== scope?.packet) return txs.some(', 'return txs.some('],
  'the children of a parent are found once': ['scripts/provider-observe.js',
    '(childPlaces.get(row.id) || []).some(place => txs[place] !== row)',
    'txs.some(child => child && child !== row && child.parentId === row.id)'],
  'a rule known not to fit is not tried': ['scripts/provider-observe.js',
    'known ? rules.filter(rule => rule.earlyPayrollNote === true || known.get(rule) !== null) : rules', 'rules'],
  'the payers of a period are read once': ['public/forecast-bills.js', 'reads?.push(answer);', ''],
  'a pay period reads its own days': ['public/forecast-card-period.js',
    'if (primitives.date(tx.date) && (tx.date < start || tx.date > through)) continue;', ''],
  'what a shop sold is looked up among its rows': ['scripts/provider-observe.js',
    '[...shopPlaces.get(key) || []].map(place => txs[place]).reduce(', 'txs.reduce('],
  'a receipt is compared on its own account': ['public/forecast.js', 'if (candidate?.account !== account) continue;', ''],
  'the income already matched is listed once': ['public/forecast.js',
    'recommendationReads?.packet === packet ? recommendationReads.plans.get(plan)?.incomeIds : null', 'null'],
  'a card note is read once': ['public/forecast.js', 'noteReads = new Map();', 'noteReads = null;'],
};
// Where the work is counted: [file, text, counter, only if]
const COUNTED = [
  ['public/forecast-ledger-reading.js', 'function classifyCurrentPeriodTransactionCore(tx, plan, opts) {', 'classified'],
  ['public/forecast-ledger-reading.js', 'function creditWindowRows(packet, txs, from, to) {', 'creditScans'],
  ['public/forecast.js', 'function cardPeriodMovements(plan, debts, asOf, window, opts, captureHelocPayerDebits) {', 'payerReadings', 'opts?.currentPeriodActuals'],
  ['scripts/provider-observe.js', '      // E2: an opted-in card rule is let through only for its narrow LM case.', 'rulesTried'],
  ['public/forecast.js', 'function payingSidePayment(tx) {', 'payersAsked'],
  ['scripts/provider-observe.js', 'const linkedChargeKey = row => {', 'shopsRead'],
  ['public/forecast.js', 'function provedPayerReceiptMatches(tx) {', 'receiptsCompared'],
  ['public/forecast.js', 'function overlayChildBenefitPairing(plan, opts, alreadyRepresented, onlyId) {', 'incomeLists'],
  ['public/forecast.js', 'function cardNoteMentionScan(raw, names) {', 'notesRead'],
];

async function refreshes(off) {
  const work = globalThis.__work = Object.fromEntries(COUNTED.map(([, , name]) => [name, 0]));
  const read = fs.readFileSync;
  const once = (text, part, file) => assert.equal(text.split(part).length, 2, file + ' holds once: ' + part);
  fs.readFileSync = function (file, ...args) {
    const text = read.call(this, file, ...args);
    const name = typeof file === 'string' ? path.relative(root, path.resolve(file)).split(path.sep).join('/') : '';
    if (typeof text !== 'string' || !COUNTED.some(row => row[0] === name) && !Object.values(SHORTCUTS).some(row => row[0] === name)) return text;
    let source = text.replaceAll('\r\n', '\n');
    for (const label of off) {
      const [at, part, whole] = SHORTCUTS[label];
      if (at === name) { once(source, part, name); source = source.replace(part, () => whole); }
    }
    for (const [at, part, counter, when = 'true'] of COUNTED) {
      if (at === name) { once(source, part, name); source = source.replace(part, () => part + '\n if (' + when + ') globalThis.__work.' + counter + '++;'); }
    }
    return source;
  };
  process.env.REFRESH_HOUSEHOLD_START = '2026-09-18';
  const H = require('./lib/refresh-household/house'), G = require('./lib/refresh-household/gen');
  const driver = require('./lib/refresh-household/driver')(root, { identity: H.identity });
  driver.setMap(H.accountMap);
  await driver.ready;
  const answers = [], rows = G.generate(5, { mode: 'mess', buys: 4 }).events.flatMap(event => event.rows);
  // A returned purchase whose ledger names no purchase, one goal purchase, and one group with two members.
  const plain = (id, more) => ({ id, acct: 'chequing-b', date: '2026-10-20', cents: 4000, cat: 'Groceries', payee: 'Invented Groceries 2', from: 0, ...more });
  rows.push(plain(700001, { cents: -1500 }), plain(700002, { cents: -700, acct: 'travelvisa' }), plain(700003, { tag: 801, cat: 'Misc' }),
    plain(700004, { raw: { group_parent_id: 700006 } }), plain(700005, { cents: 900, raw: { group_parent_id: 700006 } }),
    plain(700006, { cents: 4900, nobal: true, raw: { is_group_parent: true, plaid_account_id: null, children: [700004, 700005].map(id => (
      { id, plaid_account_id: H.ACCT['chequing-b'], manual_account_id: null, group_parent_id: 700006 })) } }),
    // Goal purchases of several shops, money back that one of them could cover, money back of an ordinary shop, and card payments with notes.
    ...[1, 2, 3, 4, 5, 6].map(n => plain(700010 + n, { tag: 801 + n % 2, cat: 'Misc', date: '2026-10-1' + n, cents: 3000 + 500 * n, payee: 'Invented goal shop ' + n })),
    ...[1, 2, 3, 4, 5, 6].map(n => plain(700020 + n, { cents: -900 * n, date: '2026-10-2' + n, payee: n % 2 ? 'Invented return ' + n : 'Invented Groceries 2' })),
    ...['Travel Visa', 'Travel Visa - from Bills', 'TD Cash Back Visa (by amount)', 'HELOC', 'Travel Visa - not the MBNA', 'nobody'].map((card, n) => plain(700030 + n,
      { acct: 'chequing-a', cat: 'Transfer', date: '2026-10-1' + n, cents: 5100 + n, payee: 'TV1' + n + '0 TFR-TO C/C', notes: 'card payment: ' + card })));
  let count = 0;
  // In the running period by day, on the payday before the bank's first delivery, and in the new period with the last one finished.
  // Then the same day again in this same process with an owner setting, a rule and a plan option changed: no answer may outlive its reading.
  const DAY = ['2026-10-27', 14, ['2026-10-27', 13]], hydro = H.identity.rules.find(rule => rule.eventId === 'hydro'), pattern = hydro.payeePattern;
  const asked = [DAY, ['2026-10-30', 1, ['2026-10-29', 21]], ['2026-10-31', 14, ['2026-10-31', 13]],
    [...DAY, plan => { delete plan.savingsEarmarks.allocationPolicy; }], [...DAY, () => { hydro.payeePattern = 'Nobody'; }],
    [...DAY, plan => { hydro.payeePattern = pattern; plan.defaults.targetBuffer = 250; plan.budget.categories[0].plannedPayday += 60; }], DAY];
  for (const [date, hour, sync, change] of asked) {
    const canonical = H.canonical();
    change?.(canonical.plan);
    const at = (day, h) => G.at(H.day(day), h), shot = H.snapshot(rows, at(...sync));
    const ask = () => driver.session().refresh(structuredClone(canonical), H.iso(at(date, hour)), shot, 'ok', false);
    // In one process the first reading loads modules, which reads as a changed program: not counted.
    if (!answers.length) { await ask(); for (const name of Object.keys(work)) work[name] = 0; }
    count += shot.transactions.length;
    const got = await ask();
    assert.equal(got.data.liveOverlay.applied, true, date + ' is a live reading: ' + JSON.stringify(got.data.liveOverlay.reason));
    answers.push([got.data, got.check, got.adm, driver.advise(got.data)]);
  }
  driver.close();
  // Receipts proved earlier, against rows of the same and of other accounts, amounts and references.
  const pick = G.rng(7), one = list => list[Math.floor(pick() * list.length)], proofs = [], receipts = [];
  const ref = n => 'pc-' + String(n).repeat(24), account = () => one(['chequing-a', 'chequing-b', 'savings', 'nowhere']);
  for (let n = 0; n < 40; n++) proofs.push(one([null, { coverageRef: ref(n % 9), account: account(), amountCents: one([5100, 5200]), cardId: one(['travelvisa', 'mbna', 'heloc']), trust: 'calculated' }]));
  for (let n = 0; n < 400; n++) receipts.push(driver.F.carriedPayerReceipt({ coverageRef: ref(n % 9), accountRole: 'household-cash', atlasAccountId: account(),
    amount: one([51, 52]), currency: 'cad', categoryLabel: one(['Transfer', 'Groceries']), notes: one([null, 'card payment: Travel Visa']) }, proofs));
  assert.ok(receipts.filter(Boolean).length > 5 && receipts.includes(null), 'receipts that carry and receipts that do not');
  const [first, , , ...changed] = answers.map(([data, , , advice]) => JSON.stringify([data, advice]));
  assert.equal(changed.pop(), first, 'the first question again gets the first answer');
  assert.equal(new Set([first, ...changed]).size, 4, 'each changed setting shows');
  return { answers: JSON.stringify([answers, receipts]), work, rows: count };
}

if (process.argv[2] === '--child') {
  refreshes(JSON.parse(process.argv[3])).then(value => {
    const told = JSON.stringify({ ...value, answers: undefined });
    fs.writeFileSync(process.argv[4], value.answers);
    fs.writeSync(1, '\nWORK ' + told + '\n');
    process.exit(0);
  }, error => { console.error(error); process.exit(1); });
} else {
  const folder = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'less-work-'));
  const run = off => {
    const file = path.join(folder, 'answers.json');
    const out = execFileSync(process.execPath, [__filename, '--child', JSON.stringify(off), file], { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'pipe'] });
    return { ...JSON.parse(out.split('\nWORK ')[1]), answers: fs.readFileSync(file, 'utf8') };
  };
  // What one refresh may cost here: each limit is passed when a shortcut it counts is taken out (the two searches for parents and children are only compared).
  const within = ({ work, rows }) => Object.entries({ classified: 85 * rows, creditScans: 2000, payerReadings: 450, rulesTried: 4 * rows,
    payersAsked: 100 * rows, shopsRead: 4 * rows, receiptsCompared: 150 * rows, incomeLists: 6 * rows, notesRead: 1000 })
    .filter(([name, limit]) => work[name] > limit).map(([name]) => name);
  try {
    const now = run([]);
    assert.deepEqual(within(now), [], 'the work of a refresh stays small: ' + JSON.stringify(now.work) + ' for ' + now.rows + ' rows');
    const whole = run(Object.keys(SHORTCUTS));
    assert.ok(now.answers === whole.answers, 'the same text with and without the shortcuts');
    assert.deepEqual(within(whole).sort(), ['classified', 'creditScans', 'incomeLists', 'notesRead', 'payerReadings', 'payersAsked',
      'receiptsCompared', 'rulesTried', 'shopsRead'], 'and the limits see them missing: ' + JSON.stringify(whole.work));
    if (process.argv.includes('--each')) for (const label of Object.keys(SHORTCUTS)) {
      const without = run([label]);
      assert.ok(without.answers === now.answers, label);
      console.log(label, JSON.stringify(without.work), within(without).join() || 'inside the limits');
    }
    console.log('  PASS  A refresh asks once about each bank row and answers the same as the long way (' + JSON.stringify(now.work)
      + ' for ' + now.rows + ' rows, ' + JSON.stringify(whole.work) + ' the long way)');
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
}
