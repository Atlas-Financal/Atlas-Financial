'use strict';

// Runs the real Atlas on the invented household: the real refresh (scripts/server-live-refresh.js) against a loopback
// feed, the real period archive kept in memory, and the real Budget page scripts. It works out no figure.
const path = require('node:path');
const { EventEmitter } = require('node:events');
const World = require('./world');

const clock = World.sandbox();
const { ROOT } = World;
const WORLD = path.join(__dirname, 'world.js').replaceAll('\\', '/');
const at = name => path.join(ROOT, 'scripts', name + '.js');
const say = line => process.stdout.write(line + '\n');
// Atlas logs each refresh; the replay prints only its own lines, through say().
const logged = [];
console.log = (...args) => { logged.push(args.join(' ')); };
console.error = (...args) => { logged.push(args.join(' ')); };

const Helpers = require(path.join(ROOT, 'test', 'test-server-observation-memory.js'));
const History = require(at('private-period-history'));
const Pg = require(at('private-period-history-postgres'));
const Capture = require(at('period-history-refresh-capture'));
const { loadStackPage } = require(path.join(ROOT, 'test', 'lib', 'budget-page-harness'));

function archive() {
  const rows = [];
  return { rows,
    async read(query) { return query?.revisionId ? rows.find(row => row.revisionId === query.revisionId) : rows.map(History.metadata); },
    async append({ candidate }) {
      const decision = History.contract.planAppend(rows, candidate);
      if (decision.status === 'duplicate') return { status: 'duplicate' };
      rows.push({ ...Pg.project(candidate), ...decision.chain, revisionId: String(rows.length + 1) });
      return { status: 'appended' };
    },
    async retire() {} };
}

// One running server: its own refresh memory and page-history reader, over an archive that outlives a restart.
function server(base, store) {
  for (const name of ['server-live-refresh', 'server-observation-memory', 'period-history-read', 'private-period-history-session-gate'])
    delete require.cache[at(name)];
  let captured = () => {}, loaded = () => {};
  const codes = [];
  const create = Capture.create;
  // The archive worker normally opens PostgreSQL. Same job, same code, in this process, over the archive in memory.
  Capture.create = (options = {}) => create({ ...options, log(line) { codes.push(line); captured(line); },
    spawn(data, env) {
      const worker = new EventEmitter();
      worker.terminate = async () => {}; worker.unref = () => {};
      Capture.runWorker({ ...data, env, open: async () => store, now: () => new Date() }).then(message => { worker.emit('message', message); worker.emit('exit', 0); });
      return worker;
    } });
  const Refresh = require(at('server-live-refresh'));
  Capture.create = create;
  const reader = require(at('period-history-read')).create({ env: { ATLAS_PERIOD_HISTORY_CAPTURE: 'on' }, openStore: async () => store,
    log: line => loaded(line) });
  const within = (start, ms) => new Promise(resolve => { const timer = setTimeout(() => resolve(null), ms); start(value => { clearTimeout(timer); resolve(value); }); });

  async function read(day, { hour = 'T22:00:00.000Z', history = true, archive = history, canonical = World.canonical(day) } = {}) {
    clock.set(day + hour);
    const env = { ...Helpers.environment(base), ATLAS_LIVE_OVERLAY_NOW: day + hour, ATLAS_REPLAY_ROOT: ROOT, ATLAS_PERIOD_HISTORY_CAPTURE: archive ? 'on' : 'off',
      ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify(World.ACCOUNT_MAP), NODE_OPTIONS: `--require "${WORLD}"` };
    let data = null, error = null, capture = null, archiveRead = null;
    const done = archive ? within(resolve => { captured = resolve; }, 15000) : null;
    try { data = await Refresh.serve(canonical, env, { forceRefresh: true }); } catch (e) { error = e; }
    // A served picture whose observation is this very day is a qualified refresh, and that is what Atlas archives.
    if (done && data?.liveOverlay?.applied === true && data.liveOverlay.observedAsOf === day && !data.liveOverlay.latestAttempt) capture = await done;
    if (history && data) {
      const seen = within(resolve => { loaded = resolve; }, 5000);
      reader.withHistory(data);
      archiveRead = await seen;
      data = reader.withHistory(data);
    }
    return { data, error, capture, archiveRead };
  }
  return { read, codes };
}

module.exports = { say, logged, clock, archive, server, loadStackPage, World };
