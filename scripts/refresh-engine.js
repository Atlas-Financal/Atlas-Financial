'use strict';
// One calculator that stays loaded between refreshes. A refresh worker spends its first second reading 4 MB of program and works at two
// thirds of its later speed until V8 knows it, and it was thrown away each time. The one that finished the last refresh now waits here, and
// is lent to whoever needs Forecast next: a refresh, the two figures the memory keeps, the check of the picture to save, the page's answer.
// It keeps the program only. No reading, answer or household row is handed from one piece of work to the next: each is worked out in full
// from what it is given. It is lent again only with the same settings, and only while every file it has ever read is unchanged.
// It ends when anything goes wrong in it, when its work is stopped, and when a save to the archive begins, which needs the memory.
// ATLAS_CALCULATOR_STAYS=off: every worker ends with its refresh, as before.
const EVENTS = ['message', 'messageerror', 'error', 'online']; // whoever listens for the exit stops listening itself
function create({ gate, current, stays = () => process.env.ATLAS_CALCULATOR_STAYS !== 'off' }) {
  let idle = null, lent = null;
  const leaving = new Set(); // stopped workers that have not ended yet
  const coming = new Set(); // workers whose refresh is over, that are kept once they have stopped fetching
  const quiet = worker => { for (const name of EVENTS) worker.removeAllListeners(name); };
  function stop(worker) {
    quiet(worker);
    worker.on('error', () => {});
    const retired = gate.retiringWorker?.();
    const { promise: gone, resolve } = Promise.withResolvers();
    let ended = false;
    const release = () => { if (ended) return; ended = true; worker.off('exit', release); leaving.delete(gone); retired?.(); resolve(); };
    leaving.add(gone);
    if (worker.threadId === -1) release();
    else {
      worker.once('exit', release);
      try { Promise.resolve(worker.terminate()).then(release, () => { if (worker.threadId === -1) release(); }); }
      catch { if (worker.threadId === -1) release(); }
    }
    return gone;
  }
  function end() {
    const had = idle;
    idle = null;
    if (!had) return;
    had.worker.off('exit', had.gone);
    return stop(had.worker);
  }
  // It will be kept, but has not said yet that it is free: a save that begins now ends it as well.
  function expect(worker) {
    coming.add(worker);
    worker.once('exit', () => { coming.delete(worker); });
  }
  // `reads`: every file the worker has read since it began, each at the revision it had then (server-live-refresh.js recordDiskReads).
  function keep(worker, settings, reads) {
    coming.delete(worker);
    quiet(worker);
    if (idle || !stays() || worker.threadId === -1 || !Array.isArray(reads) || gate.archiveSaving()) return stop(worker);
    const gone = () => { if (idle === mine) idle = null; };
    const mine = idle = { worker, settings, reads, gone };
    worker.on('error', gone);
    worker.on('exit', gone);
    worker.unref?.();
  }
  // Null: none waits, or this one may not be used. `settings` left out: the work reads no setting.
  function take(settings) {
    const had = idle;
    idle = null;
    if (!had) return null;
    had.worker.off('exit', had.gone);
    if (had.worker.threadId === -1 || (settings !== undefined && settings !== had.settings) || !current(had.reads)) {
      stop(had.worker);
      return null;
    }
    return loanOf(had.worker, had.settings);
  }
  function loanOf(worker, settings) {
    quiet(worker);
    let over = false;
    const once = act => (...given) => { if (!over) { over = true; if (lent === loan) lent = null; return act(...given); } };
    const loan = { worker, settings, giveBack: once(reads => keep(worker, settings, reads)), stop: once(() => stop(worker)) };
    return loan;
  }
  // Asks the waiting worker one thing and waits for `done(message)` to name its answer. Null when there is none to ask, or it failed.
  // `begin`: { settings, worker() }, for a question worth a worker of its own when none waits. That one stays then, like any other.
  function ask(message, done, limitMs, begin = null) {
    const loan = take() || (begin && stays() && !leaving.size && !coming.size && !gate.archiveSaving() ? loanOf(begin.worker(), begin.settings) : null);
    if (!loan) return Promise.resolve(null);
    lent = loan;
    const { promise: over, resolve } = Promise.withResolvers();
    {
      const { worker } = loan;
      const finish = (answer, reads) => {
        clearTimeout(timer);
        worker.off('exit', failed);
        if (answer) loan.giveBack(reads); else loan.stop();
        resolve(answer);
      };
      const failed = () => finish(null);
      const timer = setTimeout(failed, limitMs);
      timer.unref();
      loan.stopped = failed;
      loan.over = over;
      worker.on('error', failed);
      worker.on('exit', failed);
      worker.on('message', value => { if (done(value)) finish(value, value.reads); });
      worker.unref?.();
      worker.postMessage(message);
    }
    return over;
  }
  // A refresh does not wait for work that nobody waits for.
  function interrupt() { lent?.stopped?.(); }
  // An archive save waits for the end of the worker, and of what it was being asked: never two at work in the server's memory.
  gate.onSave(kind => {
    if (kind === 'picture') return null;
    end();
    for (const worker of [...coming]) { coming.delete(worker); stop(worker); }
    if (!lent && !leaving.size) return null;
    return (async () => { await lent?.over; while (leaving.size) await Promise.all(leaving); })();
  });
  function beforeNew() {
    end();
    for (const worker of [...coming]) { coming.delete(worker); stop(worker); }
    return leaving.size ? Promise.allSettled([...leaving]) : null;
  }
  return Object.freeze({ stays, expect, keep, take, ask, interrupt, end, beforeNew });
}
module.exports = { create };
