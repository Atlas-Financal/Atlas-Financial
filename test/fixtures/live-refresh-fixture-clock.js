'use strict';

// Child-only clock for the loopback transport test. Its pinned observation
// and the real browser admission/replay clock must share a household day.
// Keep elapsed time moving so this does not suppress controller deadlines.
const fixtureNow = Date.parse(process.env.ATLAS_LIVE_OVERLAY_NOW);
if (!Number.isFinite(fixtureNow)) throw new Error('Missing invented refresh clock');
const realNow = Date.now.bind(Date);
const started = realNow();
Date.now = () => fixtureNow + realNow() - started;
