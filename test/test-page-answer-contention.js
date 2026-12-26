'use strict';
// A timer inside the spinning process cannot enforce this deadline.
const assert = require('node:assert/strict');
if (process.argv[2] !== 'contend') {
  const child = require('node:child_process').spawnSync(process.execPath, [__filename, 'contend'],
    { timeout: 8000, windowsHide: true, encoding: 'utf8' });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout.trim(), 'both released');
} else {
  const gate = require('../scripts/period-history-session-gate').create();
  const PageAnswer = require('../scripts/page-answer');
  const turns = [];
  const start = id => PageAnswer.create({ gate, periodsFile: null, views() { turns.push(id); return []; } }).prepare();
  start(1);
  start(2);
  setImmediate(() => setImmediate(() => {
    assert.deepEqual(turns, [1, 2]);
    assert.ok(gate.spare(() => {}));
    console.log('both released');
  }));
}
