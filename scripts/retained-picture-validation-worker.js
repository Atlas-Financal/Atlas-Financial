'use strict';
// Pure validation only. This worker never opens an archive or reads provider data.
const { parentPort, workerData } = require('node:worker_threads');
const { encode, decode, WORKER_TIMING_MESSAGE } = require('./retained-picture-store');

const { operation, input, diagnostics } = workerData;
let timing = null;
const onTiming = diagnostics === true ? value => { timing = value; } : undefined;
const result = operation === 'encode' ? encode(input, onTiming) : operation === 'decode' ? decode(input, onTiming) : null;
if (diagnostics === true && timing) {
  try { parentPort.postMessage({ type: WORKER_TIMING_MESSAGE, ...timing }); } catch (_) { /* Diagnostics only. */ }
}
parentPort.postMessage(result);
