'use strict';
// Shorter caller budget for synthetic HTTP cleanup proofs; never raises the cap.
if (require('node:worker_threads').isMainThread) {
  const Refresh = require('../../scripts/server-live-refresh');
  for (const entry of ['serve', 'servePage']) {
    const original = Refresh[entry];
    Refresh[entry] = (canonical, env, options) => original(canonical, env, { ...options, timeoutMs: 1500 });
  }
}
