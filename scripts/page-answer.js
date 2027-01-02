'use strict';

// Forecast's answer for the Budget page, worked out here before the phone asks, so the phone does not run the calculator
// again. Forecast stays the only calculator: a worker puts the page's own question (public/stack-shell.js
// StackBlocks.question) to Forecast.recommend on the exact document the page is served, and /data.json carries the answer
// beside it, named by a fingerprint of that question. The page uses an answer only for the very question it would ask itself,
// from the same build; in every other case it calculates as before. Display only: nothing here is saved or read back.
// Nobody waits for it: a new picture is published as soon as it is there, and its answer serves the next opening. A refresh or a
// save that starts ends this worker at once (period-history-session-gate.js), and the work begins again after it.
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const SessionGate = require('./period-history-session-gate');
const Widget = require('./widget');
const PUBLIC = path.join(__dirname, '..', 'public');
const PERIODS = path.join(PUBLIC, 'periods.json');
const KIND = 'atlas-page-answer';
const KEPT = 6; // the newest pictures' answers: as current, as an older picture, and what a payday adds to each
const LIMIT_MS = 180000;
const QUIET_MS = 7000;
// Parts of the answer no page script reads (test/test-page-answer.js holds the page to that): four fifths of its size.
const UNREAD = ['simOptions', 'planOptions', 'pastPeriodViews', 'savingsFunding', 'defaultView', 'sim', 'zero', 'weekViews'];
// An answer waits packed, a small part of its text, so that it does not stand beside a save (512 MiB for everything). The worker packs it;
// it is opened only for a page that gets it.
const pack = text => zlib.deflateRawSync(text, { level: 1 });
// A document with `parts` (text or bytes) in place of its last brace, as the bytes that are sent. Never as one text more: that is the
// whole document again, and twice its size as soon as one character of an answer is not Latin-1.
function joined(text, parts) {
  const rest = parts.map(part => (typeof part === 'string' ? Buffer.from(part) : part)), size = Buffer.byteLength(text) - 1;
  const whole = Buffer.allocUnsafeSlow(size + rest.reduce((sum, part) => sum + part.length, 0));
  let at = whole.write(text) - 1;
  for (const part of rest) at += part.copy(whole, at);
  return whole;
}
const digest = text => crypto.createHash('sha256').update(text).digest('hex');

// The page's own rules, for whoever has to follow them without a page (also assistant-packet.js).
function pageRules() {
  const host = { window: {}, Forecast: require('../public/forecast') };
  require('node:vm').runInNewContext(fs.readFileSync(path.join(PUBLIC, 'stack-shell.js'), 'utf8'), host);
  return host.window.StackBlocks;
}
// What the page gets for the saved periods file: its contents, or nothing.
function periodsIn(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}
// Every reading the page may ask of one document (stack-shell.js prepare): the document's own; on a payday the finished period's too;
// for an older picture whose last try fell in a later pay period, the plan alone, and the reading as that period's first day has it; and while
// an account's own list is still of the finished period, that period as it ran (stack-shell.js asItRan).
function readings(Forecast, data, asItRan) {
  const overlay = data.liveOverlay, seenOn = paydayViewAsOf => ({ ...data, liveOverlay: { ...overlay, paydayViewAsOf } });
  if (overlay.paydayViewAsOf) return [data, seenOn(undefined)];
  const tried = overlay.retainedRefresh?.attempt?.attemptedAt, day = tried ? Forecast.financialDate(tried) : null;
  const shown = Forecast.spendingCycle(data.plan, data.meta.asOf), now = day && Forecast.spendingCycle(data.plan, day);
  const ran = asItRan(Forecast, data), all = ran ? [data, ran] : [data];
  if (!shown || !now || now.start < shown.nextPayday) return all;
  const { liveOverlay, ...rest } = data, planOnly = { ...rest, meta: { ...data.meta, asOf: day } };
  return now.start === shown.nextPayday && data.meta.asOf === shown.end ? [seenOn(now.start), data, planOnly] : [...all, planOnly];
}
// The time of the bank reading in a question, and a digest of everything else in it. That time stands in two places: as the read time,
// and beside what this same reading saw of the periods already finished.
function apartFromClock(data, inputs) {
  const at = data.liveOverlay?.fetchedAt ?? null, apart = time => (at && time === at ? ['this reading'] : time);
  const { paydayTransferReadAt, closedPeriods } = inputs, rest = { ...inputs };
  if (paydayTransferReadAt) rest.paydayTransferReadAt = apart(paydayTransferReadAt);
  if (Array.isArray(closedPeriods?.reads)) rest.closedPeriods = { ...closedPeriods, reads: closedPeriods.reads.map(row => (Array.isArray(row?.list)
    ? { ...row, list: row.list.map(read => ({ ...read, at: apart(read?.at) })) } : row)) };
  return { at, rest: digest(JSON.stringify([data.plan, data.meta.asOf, rest])) };
}

// In a worker: the calculator that stays loaded (refresh-engine.js), or one started for this. `held`: what the server has already.
// `reads`: which files that calculator has read so far.
// `widget`: which document the page shows now ({ at, own, id }), for the few figures of the phone's widget (widget.js). `own`: it is here
// for the widget alone, and no answer of it is kept. `id`: the question of the figures the widget has already.
function answer({ documents, held = [], periodsFile = PERIODS, keepDisplay = false, widget = null }, port, reads = null) {
  const Forecast = require('../public/forecast');
  const { question, asItRan } = pageRules(), periods = periodsIn(periodsFile), done = new Set(held);
  for (const [at, text] of documents.entries()) {
    const shown = widget?.at === at, all = readings(Forecast, JSON.parse(text), asItRan);
    for (const data of shown && widget.own ? all.slice(0, 1) : all) {
      const { key, inputs } = question(Forecast, data, periods);
      const id = shown && data === all[0] ? Widget.idOf(data, key) : null, forWidget = id !== null && id !== widget.id;
      const known = done.has(key) || shown && widget.own;
      if (known && !forWidget) continue;
      const clock = apartFromClock(data, inputs);
      const advice = { ...Forecast.recommend(data.plan, data.meta.asOf, inputs) };
      if (forWidget) port.postMessage({ widget: { id, ...Widget.read(Forecast, data, advice) } });
      if (known) continue;
      done.add(key);
      for (const name of UNREAD) delete advice[name];
      const display = keepDisplay && !data.liveOverlay?.paydayViewAsOf
        ? require('./last-display-store').displayFromAnswer(data, advice) : null;
      port.postMessage({ key, ...clock, advice: pack(JSON.stringify(advice)),
        ...(display ? { display, sourceDigest: digest(JSON.stringify(data)) } : {}) });
    }
  }
  port.postMessage({ finished: true, ...(reads ? { reads: reads() } : {}) });
}
if (!isMainThread && workerData?.kind === KIND) parentPort.on('message', message => answer(message, parentPort));

// `views`: the documents the page may be given next. `lend`: the calculator that stays loaded, when it is free.
function create({ build, views = () => [], periodsFile = PERIODS, gate = SessionGate.shared, lend = () => null, offerDisplay = null, shown = null }) {
  const Forecast = require('../public/forecast');
  const rules = pageRules(), { question, asItRan } = rules, periods = periodsIn(periodsFile);
  let held = [], asked = null, wanted = false, waiting = false, cancel = null;
  let requests = 0, quiet = null;
  // The phone never reports when it finishes calculating. Give it a quiet interval
  // after the last response, including later assets and refresh polls.
  function requestStarted() {
    requests++;
    clearTimeout(quiet);
    quiet = null;
    cancel?.();
    let done = false;
    return () => {
      if (done) return;
      done = true;
      if (--requests) return;
      quiet = setTimeout(() => {
        quiet = null;
        if (wanted || asked) prepare();
      }, QUIET_MS);
      quiet.unref();
    };
  }
  let forWidget = null; // the widget's few figures (`shown`: the document the page shows now; without it there are none)
  let complete = false; // everything the page may be given after the newest reading has its answer
  let unchanged = []; // the times of the newest reading: the server confirmed that nothing but the time differs between them
  let turn = 0; // counts what can change which answers are found
  const known = []; // the last documents sent, by digest, with the keys of their questions: a page asks for the same one again and again
  // Keep scoped receipt text in its one live list. Duplicating it in advice would also
  // let it survive a projection that strips that list for a saved or withheld picture.
  const answerable = data => data?.liveOverlay?.applied === true && !!data.plan && !!data.meta
    && !data.liveOverlay.otherIncomeReceipts?.length;
  const byKey = key => held.find(entry => entry.keys.has(key));
  let publishedDisplay = null;
  function deliverDisplay(entry) {
    if (!offerDisplay || !publishedDisplay || !entry?.display || entry.sourceDigest !== publishedDisplay.sourceDigest
      || entry.display.at !== publishedDisplay.at) return;
    const binding = publishedDisplay.binding;
    publishedDisplay = null;
    try { offerDisplay(binding, entry.display); } catch (_) { /* display only */ }
  }

  // The server has confirmed that a later reading found nothing changed, and nothing but its time differs in the question. Forecast only
  // compares that time with those in the saved periods: when every one of them is before both readings, the answer is the same.
  function sameReading(data, inputs, key) {
    const { at, rest } = apartFromClock(data, inputs);
    if (!at || !unchanged.includes(at)) return;
    const entry = held.find(one => one.rest === rest && unchanged.includes(one.at));
    if (!entry) return;
    const first = Math.min(Date.parse(at), Date.parse(entry.at));
    if ((data.periodHistory || []).every(row => [row.capturedAt, row.content?.publication?.paydayTransferReadAt,
      row.content?.publication?.budgetCloseReadAt].every((time, i) => (i && time == null) || Date.parse(time) < first))) entry.keys.add(key);
  }
  function keysOf(data, text) {
    const id = digest(text), before = known.find(one => one.id === id);
    if (before && (before.turn === turn || before.keys.every(byKey))) return before.keys;
    const keys = readings(Forecast, data, asItRan).map(reading => {
      const { key, inputs } = question(Forecast, reading, periods);
      if (!byKey(key)) sameReading(reading, inputs, key);
      return key;
    });
    known.unshift({ id, keys, turn });
    known.length = Math.min(known.length, 3);
    return keys;
  }
  // The document's JSON as it is sent (bytes when it has answers beside everything else in it), or null: a page without figures. An ordinary
  // opening without an answer asks for it, for the next. A reading that nobody has worked on yet costs no fingerprint.
  function body(data, { start = false, displayBinding = null, afterSend = null } = {}) {
    if (!answerable(data)) return null;
    const text = JSON.stringify(data);
    if (offerDisplay && displayBinding && typeof afterSend === 'function') {
      const published = { binding: displayBinding, sourceDigest: digest(text), at: data.liveOverlay.fetchedAt };
      afterSend(() => {
        if (!publishedDisplay || Date.parse(published.at) >= Date.parse(publishedDisplay.at)) {
          publishedDisplay = published;
          const match = held.find(entry => entry.sourceDigest === published.sourceDigest);
          if (match) deliverDisplay(match);
        }
      });
    }
    try {
      const at = data.liveOverlay.fetchedAt ?? null, times = unchanged.includes(at) ? unchanged : [at];
      const keys = held.some(entry => times.includes(entry.at)) ? keysOf(data, text) : [], found = keys.filter(byKey);
      if (start && (!found.length || found.length < keys.length)) {
        if (gate.saving?.()) wanted = true; else asked = text;
        if (!requests) requestStarted()(); // direct delivery outside the HTTP middleware
      }
      if (!found.length) return text;
      return joined(text, [`,"forecastAnswers":{"build":${JSON.stringify(build)},"answers":[`,
        ...found.flatMap((key, i) => [`${i ? ',' : ''}{"key":"${key}","advice":`, zlib.inflateRawSync(byKey(key).advice), '}']), ']}}']);
    } catch (_) { return text; }
  }
  // A save needs the memory: the document of the last opening is given up. The work after the save reads the pictures anew.
  const giveUp = () => { if (asked) { asked = null; wanted = true; } };
  gate.onSave?.(giveUp);
  // A page's refresh is over. With an unchanged reading the answer that is held already serves the new one too, and nothing is calculated.
  // `worker`: that refresh's own, where no calculator stays loaded. It is lent, and ended here.
  function refreshed({ worker = null, unchangedFrom = null, at = null }) {
    turn++;
    if (!unchangedFrom) { unchanged = []; complete = false; asked = null; }
    else unchanged = [...(unchanged.includes(unchangedFrom) ? unchanged : [unchangedFrom]), at].slice(-50);
    if (unchangedFrom && forWidget) setImmediate(() => {
      // The same figures. Their time is what the page prints now: a reading of the day before keeps the bank's.
      try {
        const now = shown(), same = one => unchanged.includes(one);
        if (now && forWidget && same(forWidget.reading) && same(Widget.readAt(now))) forWidget = { ...forWidget, at: Widget.shownAt(rules, now) };
      } catch (_) { /* the older time stays */ }
    });
    if (!complete || !held.some(entry => unchanged.includes(entry.at))) prepare(worker);
  }
  // Works out what is missing, once neither a refresh nor a save needs the processor and the memory.
  function prepare(lent = null) {
    let worker = lent, loan = null, timer = null, over = false, batch = null;
    if (requests || quiet) { wanted = true; lent?.terminate(); return; }
    const stop = () => { wanted = true; end(); };
    const free = cancel ? null : gate.spare(stop, !!lent);
    const failedWorker = () => end(true);
    const end = (failed, reads = null) => {
      if (over) return;
      over = true;
      batch = null;
      clearTimeout(timer);
      worker?.off?.('exit', failedWorker);
      if (failed) { asked = null; wanted = false; } // the page calculates; the next refresh or opening asks again
      let released = false;
      const release = () => { if (released) return; released = true; free(); cancel = null; if (wanted || asked) later(); };
      if (loan && reads) { loan.giveBack(reads); return release(); }
      if (!worker || worker.threadId === -1) return release();
      worker.once('exit', release);
      try { Promise.resolve(loan ? loan.stop() : worker.terminate()).then(release, () => {}); } catch { /* Keep turn until exit. */ }
    };
    if (!free) { wanted = true; lent?.terminate(); return later(); }
    cancel = stop; wanted = false;
    function watch() {
      worker.once('error', failedWorker);
      worker.once('exit', failedWorker);
    }
    // A lent worker is already running. Observe its exit before yielding even once.
    if (lent) {
      if (lent.threadId === -1) return end(true);
      watch();
    }
    // After what is going on now: the finished refresh is published first.
    setImmediate(() => {
      if (over) return;
      try {
        const documents = [...new Set([...views().filter(answerable).map(data => JSON.stringify(data)), ...(asked ? [asked] : [])])];
        const now = shown?.(), text = now?.liveOverlay?.applied === true && now.plan && now.meta ? JSON.stringify(now) : null;
        if (text === null) forWidget = null; // the page shows none, so neither does the widget
        const own = text !== null && !documents.includes(text);
        if (own) documents.push(text);
        if (!documents.length) return end();
        if (!worker) {
          loan = lend();
          worker = loan?.worker || new Worker(__filename, { workerData: { kind: KIND } });
          watch();
        }
        batch = held;
        worker.on('message', message => {
          if (over) return;
          if (message.finished) { held = batch; asked = null; turn++; complete = true; for (const entry of held) deliverDisplay(entry); return end(false, message.reads); }
          if (message.widget) { forWidget = message.widget; return; }
          if (!message.key) return;
          batch = [...batch.filter(entry => !entry.keys.has(message.key)),
            { keys: new Set([message.key]), rest: message.rest, at: message.at, advice: message.advice, ...(message.display ? {display:message.display,sourceDigest:message.sourceDigest} : {}) }].slice(-KEPT);
        });
        worker.unref();
        worker.postMessage({ documents, held: held.flatMap(entry => [...entry.keys]), periodsFile, ...(offerDisplay ? {keepDisplay:true} : {}),
          ...(text !== null ? { widget: { at: documents.indexOf(text), own, id: forWidget?.id } } : {}) });
        timer = setTimeout(() => end(true), LIMIT_MS);
        timer.unref();
      } catch (_) { end(true); }
    });
  }
  function later() {
    if (waiting || cancel || requests || quiet) return;
    waiting = true;
    void gate.afterWork().then(() => { waiting = false; if (!cancel && (wanted || asked)) prepare(); });
  }
  return Object.freeze({ body, prepare, refreshed, requestStarted, widget: () => forWidget });
}

module.exports = { create, answer, pageRules, UNREAD };
