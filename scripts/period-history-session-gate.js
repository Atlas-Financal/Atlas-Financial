'use strict';
// One archive session at a time, per process.
//
// The hosted archive's writer role has CONNECTION LIMIT 1 (docs/
// PRIVATE_PERIOD_HISTORY.md), so a read and a capture that overlap refuse each
// other with SQLSTATE 53300 and the second one reports history-store-unavailable.
// The read refresh and the capture offer are both triggered by the same served
// refresh, a millisecond apart, so without this gate they collided every time.
// Acquiring never waits or queues. The cold Budget read can observe when the
// existing holder finishes, then try to acquire the session once.

// The longest a save may hold the session. On the host a save needs several minutes; a refresh waits for it once at most (below).
const SAVE_LIMIT_MS = 480000;
function createGate() {
  let held = null, stopSave = null, stopped = false, finishing = false, refreshes = 0, quiet = null;
  const readers = [];
  return Object.freeze({
    currentRelease() { return held; },
    // Calls `reread` whenever a save has ended that added a record (#2513).
    onRecord(reread) { readers.push(reread); },
    // Returns a release function, or null when the session is already in use.
    // A save says how to stop it; a reader does not. A save can be stopped
    // once: the next one, whichever writer it is, runs to its end. Its release
    // says whether it was stopped; anything else ends the count. It also says
    // whether the archive may hold a new record. The count
    // lives in this process only: after a restart a save can be stopped again.
    tryAcquire(stop = null) {
      if (held) return null;
      const { promise, resolve } = Promise.withResolvers();
      held = promise; stopSave = stop; finishing = !!stop && stopped;
      return (yielded = false, wrote = false) => {
        if (held !== promise) return;
        if (stop) stopped = yielded === true;
        held = stopSave = null; finishing = false;
        resolve();
        if (wrote) for (const reread of readers) reread();
      };
    },
    // The end of a save that may not be stopped any more; null when none runs. No refresh starts before it.
    finishingSave() { return finishing ? held : null; },
    // A refresh has the processor to itself: it stops a running save (once,
    // above), whose write is one transaction, and none starts before the last
    // refresh has ended. Returns that refresh's own end.
    refreshStarted() {
      if (!refreshes++) quiet = Promise.withResolvers();
      if (stopSave && !finishing) stopSave();
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        if (!--refreshes) { quiet.resolve(); quiet = null; }
      };
    },
    // Resolves when no refresh runs any more; null when none runs now.
    afterRefresh() { return quiet && quiet.promise; },
  });
}

module.exports = { SAVE_LIMIT_MS, create: createGate, shared: createGate() };
