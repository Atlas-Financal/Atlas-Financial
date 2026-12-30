'use strict';
// Both assistant routes use this one queue. It keeps the last packet: whoever asks with exactly the same inputs gets it again, with a
// receipt of their own, never by an account or date alone.
// One heavy job at a time (#2805; 512 MiB for everything): no packet is worked out while a refresh or a save runs, and one that starts
// ends the packet's worker at once (period-history-session-gate.js). Whoever asks meanwhile waits, WAIT_MS at most. Then the last packet
// is the answer, with its own time and marked as dated, or, when there is none yet, "busy, try again".
const { Worker, parentPort, workerData } = require('node:worker_threads');
const { serialize, deserialize } = require('node:v8');
const crypto = require('node:crypto');
const files = require('node:fs/promises');
const Assistant = require('./assistant-packet');
const SessionGate = require('./period-history-session-gate');

function calculate({ bytes, periodsText, questionsText }) {
  const options = deserialize(bytes);
  if (periodsText !== undefined) options.periods = JSON.parse(periodsText);
  if (questionsText !== undefined) options.questionsMarkdown = questionsText;
  return Assistant.buildPacket({ ...options, env: {} });
}

if (require.main === module && parentPort) {
  function run(input) {
    let packet;
    try {
      packet = calculate(input);
    } catch {
      parentPort.postMessage(null);
      return false;
    }
    parentPort.postMessage(packet);
    return true;
  }
  // A second, different queued picture can reuse the loaded modules. It
  // still gets a fresh input, calculation and deadline. Then retire.
  if (run(workerData)) parentPort.once('message', next => { if (next) run(next); });
}

const MiB = 1024 * 1024;
const limit = 512 * MiB;
const workerReserve = 128 * MiB; // 96 old + 8 young, plus native allocations
const maxSnapshot = 16 * MiB;
const maxBuffered = 3 * maxSnapshot;
const WAIT_MS = 45000; // a program that asks often gives up after a minute
function unavailable() { return new Error('assistant packet unavailable'); }
function occupied() {
  return Object.assign(new Error('Atlas is busy with a reading or a save. Try again in a minute.'), { code: 'live-refresh-busy' });
}

// A retained display repeats the request's attempt time in two places. It
// is only printed in the receipt. Keep the original for finishPacket. Never
// omit the observed time, evidence, hold reason, qualification or trust.
function calculationData(data) {
  const overlay = data?.liveOverlay, trust = data?.refreshTrust;
  const kept = overlay?.retainedRefresh, mirror = trust?.retainedRefresh;
  const time = kept?.attempt?.attemptedAt;
  if (typeof time !== 'string' || mirror?.attempt?.attemptedAt !== time) return data;
  const withoutTime = value => ({ ...value, attempt: { ...value.attempt, attemptedAt: null } });
  return { ...data, liveOverlay: { ...overlay, retainedRefresh: withoutTime(kept) },
    refreshTrust: { ...trust, retainedRefresh: withoutTime(mirror) } };
}

// The same data, to the last bit: order, missing vs undefined, negative zero and repeated references included. V8 can encode equal
// numbers or arrays differently after a clone, so its bytes do not say it. Null for anything but plain data: that is never shared.
function fingerprint(value) {
  const hash = crypto.createHash('sha256'), seen = new Map();
  let text = '';
  function put(part) {
    text += part;
    if (text.length > 65536) { hash.update(text); text = ''; }
  }
  function walk(item) {
    if (typeof item === 'string') return put(JSON.stringify(item) + ',');
    if (typeof item === 'number') return put('#' + (Object.is(item, -0) ? '-0' : item) + ',');
    if (item === null || item === undefined || typeof item === 'boolean') return put(item + ',');
    if (typeof item !== 'object') throw unavailable();
    if (seen.has(item)) return put('@' + seen.get(item) + ',');
    seen.set(item, seen.size);
    const list = Array.isArray(item);
    if (Object.getPrototypeOf(item) !== (list ? Array : Object).prototype) throw unavailable();
    put(list ? '[' + item.length + ':' : '{');
    for (const key of Object.keys(item)) { put(JSON.stringify(key) + ':'); walk(item[key]); }
    put('}');
  }
  try { walk(value); return hash.update(text).digest('hex'); }
  catch { return null; }
}

async function textOr(file, missing, signal) {
  try { return await files.readFile(file, { encoding: 'utf8', signal }); }
  catch (error) { if (error.code === 'ENOENT') return missing; throw error; }
}

function createBuilder({ workerFile = __filename, timeoutMs = 60000, rss = process.memoryUsage.rss, gate = SessionGate.shared,
  waitMs = WAIT_MS } = {}) {
  const jobs = [], snapshots = new Map();
  let busy = false, buffered = 0, waiting = false;
  let last = null; // the last packet: its inputs, the receipt it was last given with, and the refresh it belongs to

  // Count each distinct snapshot once, including outstanding file reads.
  function retain(bytes, print) {
    for (const [key, held] of snapshots) {
      if (print === null || held.print !== print) continue;
      held.count++;
      return key;
    }
    if (bytes.length > maxSnapshot || buffered + bytes.length > maxBuffered) throw unavailable();
    snapshots.set(bytes, { print, count: 1 });
    buffered += bytes.length;
    return bytes;
  }

  function release(key) {
    if (--snapshots.get(key).count) return;
    snapshots.delete(key);
    buffered -= key.length;
  }

  const same = (one, input) => one.print !== null && one.print === input.print
    && one.periodsText === input.periodsText && one.questionsText === input.questionsText;

  function drop(job) {
    clearTimeout(job.timer);
    jobs.splice(jobs.indexOf(job), 1);
    buffered -= job.size - job.input.bytes.length;
    release(job.input.bytes);
  }

  function finish(job, packet) {
    drop(job);
    if (packet?.schema !== Assistant.SCHEMA) return job.reject(unavailable());
    const { print, periodsText, questionsText } = job.input;
    last = { print, periodsText, questionsText, packet, reading: job.reading };
    job.resolve(last);
  }

  // It waited long enough for its turn.
  function late(job) {
    drop(job);
    job.reject(occupied());
  }

  // Not its turn: a refresh or a save runs. Look again when the last of them has ended.
  function later() {
    if (waiting) return;
    waiting = true;
    void gate.afterWork().then(() => { waiting = false; pump(); });
  }

  function runInline(job, done) {
    let packet;
    try { packet = calculate(job.input); }
    catch { packet = null; }
    // Give other routes a turn before attaching the waiting readers' receipts
    // or starting another distinct calculation on the main thread.
    setImmediate(() => {
      finish(job, packet);
      done();
      busy = false;
      setImmediate(pump);
    });
  }

  function pump(allowPressureRetry = true) {
    if (busy || !jobs.length) return;
    let job = jobs[0], worker = null, stopped = false;
    const done = gate.ask(() => {
      stopped = true;
      void worker?.terminate().catch(() => {});
    });
    if (!done) return later();
    busy = true;
    if (rss() + workerReserve + job.size > limit) {
      // One turn lets equal readers join and transient pressure clear.
      // Persistent pressure takes the synchronous path without polling RSS.
      if (!allowPressureRetry) return runInline(job, done);
      setImmediate(() => { done(); busy = false; pump(false); });
      return;
    }
    job.running = true;
    try {
      worker = new Worker(workerFile, {
        workerData: job.input, env: {}, execArgv: [],
        resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 8 },
      });
    } catch {
      return runInline(job, done);
    }
    let result, failed = false, second = false;
    const expire = () => {
      failed = true;
      void worker.terminate().catch(() => {});
    };
    let timer = setTimeout(expire, timeoutMs);
    worker.on('message', packet => {
      if (failed) return;
      result = packet;
      if (workerFile !== __filename || second || packet?.schema !== Assistant.SCHEMA) return;
      if (jobs.length === 1 || stopped
        || rss() + jobs[1].size + 32 * MiB > limit) {
        try { worker.postMessage(null); } catch { expire(); }
        return;
      }
      clearTimeout(timer);
      finish(job, packet);
      result = undefined;
      job = jobs[0];
      job.running = true;
      second = true;
      timer = setTimeout(expire, timeoutMs);
      try { worker.postMessage(job.input); } catch { expire(); }
    });
    worker.once('error', () => { failed = true; });
    worker.once('exit', code => {
      clearTimeout(timer);
      // A clean null is the calculator's error signal. A missing response,
      // failed worker or deadline only says the worker could not do the job.
      const answered = !failed && code === 0 && result !== undefined;
      if (!answered && !stopped) return runInline(job, done);
      job.running = false;
      if (answered) finish(job, result);
      // A refresh or a save took its turn. It starts again after it, if its readers have time left.
      else if (performance.now() >= job.waitUntil) late(job);
      done();
      busy = false;
      pump();
    });
  }

  function enqueue(input) {
    const { bytes, periodsText, questionsText } = input;
    if (last && same(last, input)) {
      release(bytes);
      last.reading = gate.readings();
      return last;
    }
    const match = jobs.find(job => job.input.bytes === bytes
      && job.input.periodsText === periodsText && job.input.questionsText === questionsText);
    if (match) {
      release(bytes);
      return match.promise;
    }
    const size = bytes.length + 2 * ((periodsText?.length || 0) + (questionsText?.length || 0));
    if (size > maxSnapshot || buffered + size - bytes.length > maxBuffered) {
      release(bytes);
      throw unavailable();
    }
    const { promise, resolve, reject } = Promise.withResolvers();
    const job = { input, size, promise, resolve, reject, reading: gate.readings(), waitUntil: performance.now() + waitMs };
    job.timer = setTimeout(() => { if (!job.running) late(job); }, waitMs);
    jobs.push(job);
    buffered += size - bytes.length;
    pump();
    return promise;
  }

  // Capture mutable data before awaiting anything. The version is public,
  // and neither the environment nor request objects ever enter the worker.
  function snapshot({ data, periods, questionsMarkdown }) {
    const inputs = { data: calculationData(data), periods, questionsMarkdown };
    const print = fingerprint(inputs), bytes = retain(serialize(inputs), print);
    if (periods !== undefined && questionsMarkdown !== undefined) return enqueue({ bytes, print });

    // Each request observes both files independently. A later reader must
    // not inherit a period read before a file changed while the other file
    // was still loading. Only equal contents can share the calculation.
    const signal = AbortSignal.timeout(timeoutMs);
    return Promise.all([
      periods === undefined ? textOr(Assistant.DEFAULT_PERIODS, 'null', signal) : undefined,
      questionsMarkdown === undefined ? textOr(Assistant.DEFAULT_QUESTIONS, '', signal) : undefined,
    ]).then(([periodsText, questionsText]) => enqueue({ bytes, print, periodsText, questionsText }),
      () => { release(bytes); throw unavailable(); });
  }

  // The last packet with its own time. A refresh or a save is in the way, so this one says that it is dated, and why, in the words the
  // page's dated picture has for it (live-plan.js withLatestCompleteRefresh).
  function dated() {
    const { packet, receipt } = last, told = Assistant.finishPacket(structuredClone(packet), receipt);
    const attemptedAt = new Date().toISOString();
    return Assistant.datePacket(told, { source: null, qualified: false, checkedAt: null, attemptedAt, reason: 'live-refresh-busy' });
  }

  // Before a question looks at the bank's rows: while a save runs it begins nothing. Null: go on.
  async function duringSave() {
    if (!gate.saving()) return null;
    if (!last?.receipt || last.reading !== gate.readings()) {
      let timer;
      const bound = new Promise(resolve => { timer = setTimeout(resolve, waitMs, true); });
      while (gate.saving() && !await Promise.race([gate.afterWork(), bound]));
      clearTimeout(timer);
      if (!gate.saving()) return null;
    }
    if (!last?.receipt) throw occupied();
    return dated();
  }

  async function build(options) {
    try {
      const receipt = structuredClone({ now: options.now || new Date().toISOString(),
        version: Assistant.versionIdentifier(options.env), sourceCheck: options.sourceCheck,
        retainedRefresh: options.data?.liveOverlay?.retainedRefresh });
      const answer = await snapshot(options), packet = Assistant.finishPacket(structuredClone(answer.packet), receipt);
      answer.receipt = receipt;
      return packet;
    } catch (error) {
      if (error.code !== 'live-refresh-busy') throw unavailable();
      if (last?.receipt) return dated();
      throw error;
    }
  }
  return Object.assign(build, { duringSave });
}

const build = createBuilder();
module.exports = { build, duringSave: build.duringSave, createBuilder };
