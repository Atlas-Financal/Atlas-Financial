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
  let saves = 0, archiveSaves = 0, stopSpare = null, idle = null, readings = 0;
  const savers = []; // told when a save begins, before it takes any memory
  let room = null;
  // Spare work goes first, before a refresh or a save has begun.
  function begin() {
    const stop = stopSpare;
    stopSpare = null;
    if (stop) stop();
  }
  function end() {
    if (refreshes || saves || stopSpare || !idle) return;
    idle.resolve(); idle = null;
  }
  // `kind`: 'picture' for the one kept picture (retained-picture-store.js); every other save writes to the archive.
  function saveStarted(kind = 'archive') {
    const archive = kind === 'picture' ? 0 : 1;
    saves++; archiveSaves += archive;
    begin();
    // One that keeps a worker loaded answers with that worker's end: an archive save starts its own worker only then.
    const leaving = savers.map(tell => tell(kind)).filter(gone => typeof gone?.then === 'function');
    if (archive) room = leaving.length ? Promise.allSettled(leaving) : null;
    let ended = false;
    return () => {
      if (ended) return;
      ended = true; saves--; archiveSaves -= archive;
      end();
    };
  }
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
      const saved = stop ? saveStarted() : null;
      return (yielded = false, wrote = false) => {
        if (held !== promise) return;
        if (stop) stopped = yielded === true;
        held = stopSave = null; finishing = false;
        resolve();
        saved?.();
        if (wrote) for (const reread of readers) reread();
      };
    },
    // The end of a save that may not be stopped any more; null when none runs. No refresh starts before it.
    finishingSave() { return finishing ? held : null; },
    // A refresh has the processor to itself: it stops a running save (once,
    // above), whose write is one transaction, and none starts before the last
    // refresh has ended. Returns that refresh's own end.
    refreshStarted() {
      readings++;
      if (!refreshes++) quiet = Promise.withResolvers();
      begin();
      if (stopSave && !finishing) stopSave();
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        if (!--refreshes) { quiet.resolve(); quiet = null; }
        end();
      };
    },
    // Resolves when no refresh runs any more; null when none runs now.
    afterRefresh() { return quiet && quiet.promise; },
    // A save that has its own worker before it needs the archive session (retained-picture-store.js). Returns its end.
    saveStarted,
    saving() { return saves > 0; },
    archiveSaving() { return archiveSaves > 0; },
    // Resolves when what had to leave for the archive save that has begun is gone; null when nothing had to.
    roomForSave() { return room; },
    // `tell` runs at the start of every save: spare work gives up what it keeps for its next turn (page-answer.js).
    onSave(tell) { savers.push(tell); },
    // Spare work, which nobody waits for (page-answer.js), has its turn only while no refresh and no save runs. One that starts
    // calls `stop` at once. Returns the work's own end, or null when it is not its turn; afterWork() then says when to ask again.
    spare(stop) {
      if (refreshes || saves || stopSpare) return null;
      stopSpare = stop;
      // Another application can share this gate while our worker is still finishing.
      // Wake it on release. Retrying an already resolved promise would starve worker events.
      return () => {
        if (stopSpare !== stop) return;
        stopSpare = null;
        end();
      };
    },
    // The assistant's packet (assistant-packet-worker.js): somebody waits for it, so it takes the turn from spare work. Never from a
    // refresh or a save: then null, and one that starts calls `stop` at once. Returns the turn's end, as spare() does.
    ask(stop) {
      if (refreshes || saves) return null;
      const other = stopSpare;
      stopSpare = stop;
      try { other?.(); } catch { /* Its turn is over all the same. */ }
      return () => {
        if (stopSpare !== stop) return;
        stopSpare = null;
        end();
      };
    },
    // How many refreshes have begun: an answer worked out at the same count is of the newest reading.
    readings() { return readings; },
    afterWork() {
      if (!refreshes && !saves && !stopSpare) return Promise.resolve();
      idle ||= Promise.withResolvers();
      return idle.promise;
    },
  });
}

module.exports = { SAVE_LIMIT_MS, create: createGate, shared: createGate() };
