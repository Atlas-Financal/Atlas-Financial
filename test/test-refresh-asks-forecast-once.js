'use strict';
const workerFree = require('./lib/worker-free');
// One refresh asks Forecast once. The trust packet asks about the document the worker is about to serve; the worker's displays
// (held cards, posted payday transfers, tagged Savings, card activity) used to ask the same thing again. Failure it catches: the
// second run coming back, and every way one answer could wrongly serve: another document, a document or an answer changed since,
// or a question that differs in something the displays read. The reference is the same worker made to forget the first answer.
// Invented inputs, localhost GETs and genuine workers; the private files are substituted in memory.
const fs = require('node:fs'), path = require('node:path'), threads = require('node:worker_threads');
const root = path.resolve(__dirname, '..');
const Fixture = require('./fixtures/budget-surface-data');
const PERIODS = { asOf: '2026-08-13', monthly: [{ month: '2026-07', categories: { Groceries: 912.5, Gas: 301.25 } }] };
const replacements = { [path.join(root, 'data.json')]: Fixture.canonical(), [path.join(root, 'public/periods.json')]: PERIODS,
  [path.join(root, 'docs/connectivity/transaction-identity.json')]: Fixture.identity };
function substitute() {
  const { readFileSync, existsSync } = fs, own = file => typeof file === 'string' && Object.hasOwn(replacements, path.resolve(file));
  fs.existsSync = file => own(file) || existsSync(file);
  fs.readFileSync = (file, ...args) => own(file) ? Buffer.from(JSON.stringify(replacements[path.resolve(file)])).toString(args[0]?.encoding || args[0] || 'utf8')
    : readFileSync(file, ...args);
}
substitute();
// The worker is told which household it reads: its clock and its identity rules.
const NOW = process.env.ATLAS_TEST_NOW || Fixture.payload().fetchedAt;
if (process.env.ATLAS_TEST_IDENTITY) replacements[path.join(root, 'docs/connectivity/transaction-identity.json')] = JSON.parse(process.env.ATLAS_TEST_IDENTITY);

if (!threads.isMainThread) {
  Date.now = () => Date.parse(NOW);
  process.env.ATLAS_PERIOD_HISTORY_CAPTURE = 'on'; // in the worker only: the displays as in production, and no save
  const Forecast = require('../public/forecast'), Operating = require('../scripts/operating-answer');
  const { recommend } = Forecast, { parentPort } = threads, post = parentPort.postMessage.bind(parentPort);
  let asked = 0;
  Forecast.recommend = (...args) => { asked++; return recommend(...args); };
  if (process.env.ATLAS_TEST_FORGETS === 'on') Operating.answerFor = () => null;
  parentPort.postMessage = message => post(message?.data ? { ...message, asked } : message);
} else {
  const test = require('node:test'), assert = require('node:assert/strict');
  const helper = require('./test-server-observation-memory');
  const Forecast = require('../public/forecast'), Operating = require('../scripts/operating-answer');

  // One refresh through a genuine worker: what it hands to the server.
  async function refresh({ data, payload, accountMap = Fixture.map, identity = Fixture.identity }, env = {}) {
    const mock = await helper.provider({ accountId: 424242 }), Real = threads.Worker, now = Date.now, exits = [];
    let handed = null;
    threads.Worker = class extends Real {
      constructor(file, options) {
        super(file, { ...options, execArgv: ['--require', __filename] });
        this.on('message', message => { if (message?.data) handed = message; });
        exits.push(workerFree(this));
      }
    };
    Date.now = () => Date.parse(payload.fetchedAt);
    delete require.cache[require.resolve('../scripts/server-live-refresh')];
    try {
      mock.payload(payload);
      await require('../scripts/server-live-refresh').serve(structuredClone(data), { ...helper.environment(mock.base), ATLAS_LIVE_OVERLAY_NOW: payload.fetchedAt,
        ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...accountMap, scope: 'live' }), ATLAS_TEST_NOW: payload.fetchedAt,
        ATLAS_TEST_IDENTITY: JSON.stringify(identity), ...env });
      await Promise.all(exits);
      return handed;
    } finally { threads.Worker = Real; Date.now = now; await mock.close(); }
  }
  const reading = (change = () => {}) => { const data = Fixture.canonical(); change(data.plan, data); return { data, payload: { ...Fixture.payload(), tags: [] } }; };
  // 200 moved from Bills to Savings on the payday that ends a period: its surplus, which the save is told about.
  const Saved = require('./fixtures/saved-history-household');
  substitute(); // the helpers above bring substitutes of their own
  const moved = Saved.household({ day: '2026-10-24', spend: [['2026-10-12', 50]], sweep: [Saved.PAYDAYS[1], 200] });

  for (const [name, household, once, before, transfers = []] of [
    ['an ordinary reading', reading(), 1, 2],
    ['a surplus moved on payday', moved, 1, 2, [200]],
    ['an extra debt payment in the plan', reading(plan => { plan.defaults.extraDebtMonthly = 350; }), 1, 2],
    // Forecast marks a source that is borrowing room with a private symbol, which no copy of the answer carries.
    ['a funding source that is an overdraft', reading((plan, data) => { data.revolvingExtra = [{ id: 'overdraft', cash: 'chequing-b', limit: 600, pending: 0 }];
      plan.funding = { options: [{ id: 'overdraft', label: 'Synthetic overdraft', cash: 'chequing-b' }, { id: 'cards', label: 'Synthetic cards', unusable: true }] }; }), 1, 2],
    ['categories without a target', reading(plan => { for (const row of plan.budget.categories) delete row.plannedPayday; }), 1, 2],
    ['a held card, whose scoped picture is a question of its own', reading(plan => { delete plan.cardPurchaseCoverage; }), 2, 3],
    ['a plan on another income scenario, which the first question does not name',
      reading(plan => { plan.defaults.scenario = 'low'; plan.income[1].scenarioMonthly = { expected: 1450, low: 900 }; }), 2, 2],
  ]) {
    test('one refresh, one question: ' + name, async () => {
      const got = await refresh(household), reference = await refresh(household, { ATLAS_TEST_FORGETS: 'on' });
      assert.equal(got.check.qualified, true);
      assert.deepEqual([got.asked, reference.asked], [once, before], 'Forecast runs in the worker');
      assert.equal(!!got.cardActivity, true, 'the displays are there');
      assert.deepEqual(got.transferPeriods.map(row => row.amount), transfers);
      assert.equal(got.data.liveOverlay.scopedCardRefresh === true, before === 3, 'only the held card is scoped');
      // Every source was read whole, so both readings carry the key an unchanged one is known by. It names its own server, another address each time.
      assert.ok(got.liveKey && reference.liveKey);
      assert.deepEqual({ ...got, asked: 0, liveKey: 0 }, { ...reference, asked: 0, liveKey: 0 }, 'everything handed to the server is what asking again gives');
    });
  }

  test('an answer serves only the document it was given for, as long as neither has changed', t => {
    const given = []; const { recommend } = Forecast;
    t.mock.method(Forecast, 'recommend', (...args) => { const advice = recommend(...args); given.push(advice); return advice; });
    // Compared by identity and told in words: printing the difference of two whole answers would take gigabytes.
    const serves = (data, answer, why) => assert.ok(Operating.answerFor(data) === answer, why);
    const judge = data => Operating.createRefreshEvaluation().fromRefreshedState(data, { mode: 'live-overlay' });
    const data = Fixture.served();
    judge(data);
    serves(data, given.at(-1), 'the answer itself: a copy would lose the private marks on its parts');
    serves(structuredClone(data), null, 'an equal copy is another document');
    serves(null, null, 'the answer serves its document');
    const { amount } = data.plan.bills[0];
    data.plan.bills[0].amount += 1;
    serves(data, null, 'the document changed');
    data.plan.bills[0].amount = amount;
    serves(data, given.at(-1), 'the answer serves its document');
    replacements[path.join(root, 'public/periods.json')] = { ...PERIODS, asOf: '2026-08-14' };
    serves(data, null, 'another statement history');
    replacements[path.join(root, 'public/periods.json')] = PERIODS;
    given.at(-1).payPeriodViews[0].start = '2000-01-01';
    serves(data, null, 'a reader changed the answer');
    const other = Fixture.served(), evaluation = Operating.createRefreshEvaluation(), before = given.length;
    evaluation.fromRefreshedState(data, { mode: 'live-overlay' });
    other.plan.bills[0].amount += 1;
    evaluation.fromRefreshedState(other, { mode: 'live-overlay' });
    serves(data, null, 'the evaluation has moved on to another document');
    serves(other, given.at(-1), 'the answer serves its document');
    assert.equal(given.length, before + 2, 'asking for a kept answer never runs Forecast');
  });
}
