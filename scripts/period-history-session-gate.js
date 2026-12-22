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

// The longest a save may hold the session. On the host a save needs several minutes; a refresh never waits for it (below).
const SAVE_LIMIT_MS = 480000;
function createGate() {
  let held = null, stopSave = null, refreshes = 0, quiet = null;
  return Object.freeze({
    currentRelease() { return held; },
    // Returns a release function, or null when the session is already in use.
    // A save says how to stop it; a reader does not.
    tryAcquire(stop = null) {
      if (held) return null;
      const { promise, resolve } = Promise.withResolvers();
      held = promise; stopSave = stop;
      return () => {
        if (held !== promise) return;
        held = stopSave = null;
        resolve();
      };
    },
    // A refresh has the processor to itself: it stops a running save, whose
    // write is one transaction, and none starts before the last refresh has
    // ended. Returns that refresh's own end.
    refreshStarted() {
      if (!refreshes++) quiet = Promise.withResolvers();
      if (stopSave) stopSave();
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
