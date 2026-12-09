'use strict';
// Test double for scripts/retained-picture-validation-worker.js: the same job, but only after a deliberate delay, so a
// validation that takes longer than a bound can be exercised on invented data without waiting for a real picture.
const { parentPort, workerData } = require('node:worker_threads');
const { encode, decode } = require('../../scripts/retained-picture-store');

const { operation, input } = workerData;
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600);
parentPort.postMessage(operation === 'encode' ? encode(input) : operation === 'decode' ? decode(input) : null);
