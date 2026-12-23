'use strict';

// The real Atlas on the invented household of household.js: the real refresh and its saver, the real timed saver, the real
// archive projection (scripts/private-period-history-postgres.js project()) over rows kept in memory, and the real Budget page.
const path = require('node:path');
const { EventEmitter } = require('node:events');
const H = require('./household');
const Atlas = require('../release-replay/atlas');
const { readPage } = require('../release-replay/page');

const { World } = Atlas, { ROOT } = World;
const at = name => path.join(ROOT, 'scripts', name + '.js');
const Helpers = require(path.join(ROOT, 'test', 'test-server-observation-memory.js'));
const History = require(at('private-period-history')), Pg = require(at('private-period-history-postgres'));
const Capture = require(at('period-history-refresh-capture')), Auto = require(at('period-history-auto-capture'));
const PRELOAD = path.join(__dirname, 'household.js').replaceAll('\\', '/');

// The archive as PostgreSQL keeps it: each row is what project() lets through, written as text and read back from it.
function archive({ project = Pg.project } = {}) {
  const rows = [], claims = new Set();
  const parsed = () => rows.map(text => JSON.parse(text));
  return { rows: parsed, texts: rows, projection: project,
    async read(query) { return query ? parsed().find(row => row.revisionId === query.revisionId) : parsed().map(History.metadata); },
    async append({ candidate }) {
      const decision = History.contract.planAppend(parsed(), candidate);
      if (decision.status === 'duplicate') return { status: 'duplicate' };
      rows.push(JSON.stringify({ ...this.projection(candidate), ...decision.chain, revisionId: String(rows.length + 1) }));
      return { status: 'appended' };
    },
    onLoss() { return () => {}; },
    async claimWindow({ windowStart }) { const free = !claims.has(windowStart); claims.add(windowStart); return free; },
    async retire() {} };
}

const environment = (base, day, hour, on) => ({ ...Helpers.environment(base), ATLAS_LIVE_OVERLAY_NOW: day + hour, ATLAS_REPLAY_ROOT: ROOT,
  ATLAS_PERIOD_HISTORY_CAPTURE: on ? 'on' : 'off', ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify(World.ACCOUNT_MAP), NODE_OPTIONS: `--require "${PRELOAD}"` });

// One running server. A new one has lost whatever picture the last one kept.
function server(base, store) {
  for (const name of ['server-live-refresh', 'server-observation-memory', 'period-history-read', 'private-period-history-session-gate']) delete require.cache[at(name)];
  let captured = () => {}, loaded = () => {};
  const create = Capture.create;
  Capture.create = (options = {}) => create({ ...options, log(line) { captured(line); },
    spawn(data, env) {
      const worker = new EventEmitter();
      worker.terminate = async () => {}; worker.unref = () => {};
      Capture.runWorker({ ...data, env, open: async () => store, now: () => new Date() }).then(message => worker.emit('message', message));
      return worker;
    } });
  const Refresh = require(at('server-live-refresh'));
  Capture.create = create;
  const reader = require(at('period-history-read')).create({ env: { ATLAS_PERIOD_HISTORY_CAPTURE: 'on' }, openStore: async () => store, log: line => loaded(line) });
  const within = (start, ms) => new Promise(resolve => { const timer = setTimeout(() => resolve(null), ms); start(value => { clearTimeout(timer); resolve(value); }); });
  return {
    // A person opens Atlas that evening. `save`: whether the refresh saver is on.
    async open(day, { save = true, hour = 'T22:00:00.000Z', canonical = World.canonical(day) } = {}) {
      Atlas.clock.set(day + hour);
      const done = save ? within(resolve => { captured = resolve; }, 15000) : null;
      let data = await Refresh.serve(canonical, environment(base, day, hour, save), { forceRefresh: true });
      const capture = done && data?.liveOverlay?.observedAsOf === day ? JSON.parse(await done) : null;
      const seen = within(resolve => { loaded = resolve; }, 5000);
      reader.withHistory(data);
      await seen;
      data = reader.withHistory(data);
      return { data, capture };
    },
    // The timed saver, on its own reading of the bank: nobody opens the page.
    async timed(day, period, { hour = 'T21:00:00.000Z', shared = null, canonical = World.canonical(day) } = {}) {
      Atlas.clock.set(day + hour);
      const env = environment(base, day, hour, true);
      return Auto.runOnce({ canonical, env, period: { start: period.start, end: period.end }, windowStart: day + hour,
        known: Refresh.closeKnown(canonical, env, period.end), readShared: async () => shared, openStore: async () => store, now: () => new Date() });
    },
  };
}

// What the finished period's page prints, in cents. A dash is null. A card whose sheet has no Spent line at all was not used: 0.
async function finished(data, start) {
  const page = await Atlas.loadStackPage({ data });
  if (page.selectPeriod(start) !== start) throw new Error(start + ' cannot be opened');
  const p = readPage(page), id = name => World.ACCOUNT[name].id;
  return { surplus: p.lines.surplus, total: p.lines.total, main: p.lines.dale ?? null, second: p.lines.amanda ?? null, other: p.lines.other ?? null,
    credit: p.lines.credit ?? null, savings: p.heads.savings?.a ?? null, budgetSpent: p.heads.budget?.a ?? null, target: p.heads.budget?.b ?? null,
    cards: Object.fromEntries([...H.OWED].map(name => [name, [p.cards[id(name)]?.spent === undefined ? 0 : p.cards[id(name)].spent, p.cards[id(name)]?.a ?? null]])), page: p };
}

// One finished period against its hand figures, every difference by name. A card's head and the Savings and Budget heads print whole dollars.
function differences(shown, hand) {
  const out = [], near = (a, b) => a === b || (a !== null && b !== null && Math.abs(a - b) <= 50);
  for (const [name, cents] of Object.entries(hand)) {
    if (name !== 'cards') { if (!(['savings', 'budgetSpent', 'target'].includes(name) ? near : Object.is)(shown[name], cents)) out.push(`${name}: hand ${cents}, page ${shown[name]}`); continue; }
    for (const [card, [spent, paid]] of Object.entries(cents)) {
      if (!near(shown.cards[card][0], spent)) out.push(`${card} spent: hand ${spent}, page ${shown.cards[card][0]}`);
      if (!near(shown.cards[card][1], paid)) out.push(`${card} paid back: hand ${paid}, page ${shown.cards[card][1]}`);
    }
  }
  return out;
}
// What a record of the code before this change lacks. What project() of that code writes is exactly the rest (old-code.js proves it).
function withoutDetails(candidate) {
  const { closeDetails, ...content } = Pg.project(candidate).content;
  return { ...Pg.project(candidate), content };
}

module.exports = { H, World, History, Pg, Capture, Auto, archive, server, finished, differences, withoutDetails, Forecast: require(path.join(ROOT, 'public', 'forecast')) };
