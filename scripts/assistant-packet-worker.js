'use strict';
// Both assistant routes use this one in-flight queue. It holds no completed
// answers. Join by exact serialized inputs, never by an account or date alone.
const { Worker, parentPort, workerData } = require('node:worker_threads');
const { serialize, deserialize } = require('node:v8');
const files = require('node:fs/promises');
const Assistant = require('./assistant-packet');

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
function unavailable() { return new Error('assistant packet unavailable'); }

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

// V8 can encode the same numbers or arrays differently after a clone.
// Fast path for identical bytes. On a miss, require exact ordered data,
// including missing vs undefined, negative zero and repeated references.
// A non-plain object or an unreadable graph simply gets its own calculation.
function sameSnapshot(left, right, rss) {
  if (left.equals(right)) return true;
  // Never expand two large graphs on the request thread under pressure.
  // An uncertain match gets separate work, never another reading's answer.
  const size = left.length + right.length;
  if (size > 8 * MiB || rss() + workerReserve + 8 * size > limit) return false;
  const seen = new WeakMap(), used = new WeakSet();
  function equal(a, b) {
    if (Object.is(a, b)) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    if (seen.has(a) || used.has(b)) return seen.get(a) === b;
    const proto = Object.getPrototypeOf(a);
    if (proto !== Object.getPrototypeOf(b) || (proto !== Object.prototype && proto !== Array.prototype)) return false;
    if (Array.isArray(a) && a.length !== b.length) return false;
    seen.set(a, b);
    used.add(b);
    const keys = Object.keys(a), other = Object.keys(b);
    return keys.length === other.length && keys.every((key, i) => key === other[i] && equal(a[key], b[key]));
  }
  try { return equal(deserialize(left), deserialize(right)); }
  catch { return false; }
}

async function textOr(file, missing, signal) {
  try { return await files.readFile(file, { encoding: 'utf8', signal }); }
  catch (error) { if (error.code === 'ENOENT') return missing; throw error; }
}

function createBuilder({ workerFile = __filename, timeoutMs = 60000, rss = process.memoryUsage.rss } = {}) {
  const jobs = [], snapshots = new Map();
  let busy = false, buffered = 0;

  // Count each distinct snapshot once, including outstanding file reads.
  function retain(bytes) {
    for (const [key, count] of snapshots) {
      if (!sameSnapshot(key, bytes, rss)) continue;
      snapshots.set(key, count + 1);
      return key;
    }
    if (bytes.length > maxSnapshot || buffered + bytes.length > maxBuffered) throw unavailable();
    snapshots.set(bytes, 1);
    buffered += bytes.length;
    return bytes;
  }

  function release(key) {
    const count = snapshots.get(key);
    if (count > 1) return snapshots.set(key, count - 1);
    snapshots.delete(key);
    buffered -= key.length;
  }

  function finish(job, packet) {
    jobs.splice(jobs.indexOf(job), 1);
    buffered -= job.size - job.input.bytes.length;
    release(job.input.bytes);
    if (packet?.schema === Assistant.SCHEMA) job.resolve(packet);
    else job.reject(unavailable());
  }

  function runInline(job) {
    let packet;
    try { packet = calculate(job.input); }
    catch { packet = null; }
    // Give other routes a turn before attaching the waiting readers' receipts
    // or starting another distinct calculation on the main thread.
    setImmediate(() => {
      finish(job, packet);
      busy = false;
      setImmediate(pump);
    });
  }

  function pump(allowPressureRetry = true) {
    if (busy || !jobs.length) return;
    let job = jobs[0];
    busy = true;
    if (performance.now() >= job.queueDeadline) return runInline(job);
    if (rss() + workerReserve + job.size > limit) {
      // One turn lets equal readers join and transient pressure clear.
      // Persistent pressure takes the synchronous path without polling RSS.
      if (!allowPressureRetry) return runInline(job);
      setImmediate(() => { busy = false; pump(false); });
      return;
    }
    let worker;
    try {
      worker = new Worker(workerFile, {
        workerData: job.input, env: {}, execArgv: [],
        resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 8 },
      });
    } catch {
      return runInline(job);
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
      if (jobs.length === 1 || performance.now() >= jobs[1].queueDeadline
        || rss() + jobs[1].size + 32 * MiB > limit) {
        try { worker.postMessage(null); } catch { expire(); }
        return;
      }
      clearTimeout(timer);
      finish(job, packet);
      result = undefined;
      job = jobs[0];
      second = true;
      timer = setTimeout(expire, timeoutMs);
      try { worker.postMessage(job.input); } catch { expire(); }
    });
    worker.once('error', () => { failed = true; });
    worker.once('exit', code => {
      clearTimeout(timer);
      // A clean null is the calculator's error signal. A missing response,
      // failed worker or deadline only says the worker could not do the job.
      if (failed || code !== 0 || result === undefined) return runInline(job);
      finish(job, result);
      busy = false;
      pump();
    });
  }

  function enqueue(input) {
    const { bytes, periodsText, questionsText } = input;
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
    // Once the worker queue budget is spent, use the request thread at the
    // head of the queue. Joined readers still share one calculation.
    const job = { input, size, promise, resolve, reject, queueDeadline: performance.now() + 2 * timeoutMs };
    jobs.push(job);
    buffered += size - bytes.length;
    pump();
    return promise;
  }

  // Capture mutable data before awaiting anything. The version is public,
  // and neither the environment nor request objects ever enter the worker.
  function snapshot({ data, periods, questionsMarkdown }) {
    const bytes = retain(serialize({ data: calculationData(data), periods, questionsMarkdown }));
    if (periods !== undefined && questionsMarkdown !== undefined) return enqueue({ bytes });

    // Each request observes both files independently. A later reader must
    // not inherit a period read before a file changed while the other file
    // was still loading. Only equal contents can share the calculation.
    const signal = AbortSignal.timeout(timeoutMs);
    return Promise.all([
      periods === undefined ? textOr(Assistant.DEFAULT_PERIODS, 'null', signal) : undefined,
      questionsMarkdown === undefined ? textOr(Assistant.DEFAULT_QUESTIONS, '', signal) : undefined,
    ]).then(([periodsText, questionsText]) => enqueue({ bytes, periodsText, questionsText }),
      () => { release(bytes); throw unavailable(); });
  }

  return async function build(options) {
    try {
      const receipt = structuredClone({ now: options.now || new Date().toISOString(),
        version: Assistant.versionIdentifier(options.env), sourceCheck: options.sourceCheck,
        retainedRefresh: options.data?.liveOverlay?.retainedRefresh });
      const packet = await snapshot(options);
      return Assistant.finishPacket(structuredClone(packet), receipt);
    } catch { throw unavailable(); }
  };
}

module.exports = { build: createBuilder(), createBuilder };
