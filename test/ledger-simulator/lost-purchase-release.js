'use strict';
// TL D104/D107 (F1). A card hold that vanished for good froze the page for the rest of the pay period: every later reading
// was refused for having lost it. The suite holds the real refresh controller in its own process, because its invented
// provider replaces this process's modules. Journal: hold 50, then 200 bought once the hold is released.
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function proveLostPurchaseRelease() {
  const run = spawnSync(process.execPath, [path.join(__dirname, '..', 'test-lost-purchase-release.js')], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout.split('\n').filter(line => line.startsWith('FAIL')).join('\n') || 'the suite did not finish');
}

module.exports = { proveLostPurchaseRelease };
