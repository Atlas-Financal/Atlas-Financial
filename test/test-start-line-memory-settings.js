'use strict';
// The host has little memory: the start line carries two settings that hold the
// peak down. It also has half a processor: a third one leaves out the engine's
// second optimizing compiler, which costs more there than its faster code gives
// back. One helper thread less (--v8-pool-size=1) would be faster still, but it
// makes a save's peak higher, and the host has killed the server for memory.
// This pins where all three stand and that the server's own trust refusal
// lets the process start with them. Text reads only; nothing is started.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const ARENA = 'MALLOC_ARENA_MAX=2';
// The engine's own tidying borrows up to 100 MB for a moment. These two give it back to the host at once; without them it stays taken.
const RETURNED = ['MALLOC_TRIM_THRESHOLD_=65536', 'MALLOC_MMAP_THRESHOLD_=32768'];
const SEMI = '--max-semi-space-size=8';
const ENGINE = ['--no-turbofan'];

// 1. All settings are in the line the host runs, each where it takes effect:
//    the variable before `node`, the flags between `node` and `server.js`.
const start = JSON.parse(read('package.json')).scripts.start;
const words = start.split(/\s+/);
const node = words.indexOf('node'), entry = words.indexOf('server.js');
assert.ok(node >= 0 && entry > node, 'the start line runs node server.js: ' + start);
for (const setting of [ARENA, ...RETURNED]) assert.ok(words.slice(0, node).includes(setting), setting + ' stands before node in the start line');
for (const flag of [SEMI, ...ENGINE]) {
  assert.ok(words.slice(node + 1, entry).includes(flag), flag + ' stands between node and server.js');
}
const render = read('render.yaml');
assert.match(render, /^\s*startCommand: npm start\s*$/m, 'the host runs the package start line');

// 2. No setting travels through NODE_OPTIONS (which the server refuses) or
//    the service blueprint.
assert.doesNotMatch(start, /NODE_OPTIONS/i);
assert.doesNotMatch(render, /NODE_OPTIONS|MALLOC_ARENA|semi[-_]space|turbofan|pool[-_]size/i);

// 3. The refusal lists, as written in the sources, refuse none of them.
const assigned = words.slice(0, node).map(word => word.split('=')[0]);
for (const [file, name] of [
  ['server.js', 'COMPOSITION_TRUST'],
  ['scripts/settlement-evidence-authorization-connection.js', 'TRUST'],
  ['scripts/settlement-evidence-cross-witness-connection.js', 'TRUST'],
  ['scripts/settlement-evidence-postgres-connection.js', 'TRUST'],
]) {
  const found = read(file).match(new RegExp('^const ' + name + '\\s*=\\s*/(.+)/([a-z]*);\\r?$', 'm'));
  assert.ok(found, file + ' declares its refusal list');
  const refused = new RegExp(found[1], found[2]);
  assert.ok(refused.test('NODE_OPTIONS'), file + ' still refuses NODE_OPTIONS');
  for (const setting of [...assigned, 'MALLOC_ARENA_MAX', SEMI, ...ENGINE]) {
    assert.ok(!refused.test(setting), file + ' refuses ' + setting);
  }
}
console.log('start line memory and engine settings: checks passed');
