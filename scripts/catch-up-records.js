#!/usr/bin/env node
'use strict';
/* Builder-side catch-up: regenerate both generated record sets in one command.
 *
 *   node scripts/catch-up-records.js
 *
 * Runs the two existing writers in order, in this process, against the working
 * tree: `scripts/demo-asset-digests.js --write` (Forecast demo digests) and
 * `scripts/savings-guard-pins.js --write` (Savings guard pins). It holds no
 * second implementation of either. It is a local convenience for a builder who
 * has caught a branch up to main or edited pinned source; CI never runs it and
 * no workflow may (a record written by a job would change the reviewed head).
 * Running it does not discharge review: paste the printed diffs into the merge
 * card. Exits 0 only when both writers succeed.
 */
const Digests = require('./demo-asset-digests.js');
const Pins = require('./savings-guard-pins.js');

async function main(deps = {}, log = console.log) {
  const digests = deps.digests || Digests.main;
  const pins = deps.pins || Pins.main;
  const first = await digests(['--write'], deps.digestDeps || {}, log);
  if (first !== 0) { log('Catch-up stopped: demo asset digests failed; Savings guard pins not run.'); return first; }
  const second = await pins(['--write'], deps.pinDeps || {}, log);
  if (second !== 0) { log('Catch-up stopped: Savings guard pins failed.'); return second; }
  log('\nCatch-up complete. Review the diffs above, commit the regenerated records, push, and note it in the merge card.');
  return 0;
}

module.exports = { main };

if (require.main === module) {
  main().then(code => { process.exitCode = code; }, () => {
    console.error('Catch-up failed; diagnostic details withheld.'); process.exitCode = 2;
  });
}
