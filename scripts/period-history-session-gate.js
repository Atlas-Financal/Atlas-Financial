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
function createGate() {
  let held = null;
  return Object.freeze({
    currentRelease() { return held; },
    // Returns a release function, or null when the session is already in use.
    tryAcquire() {
      if (held) return null;
      const { promise, resolve } = Promise.withResolvers();
      held = promise;
      return () => {
        if (held !== promise) return;
        held = null;
        resolve();
      };
    },
  });
}

module.exports = { create: createGate, shared: createGate() };
