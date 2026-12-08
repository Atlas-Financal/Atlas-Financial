'use strict';
// Pure validation only. This worker never opens an archive or reads provider data.
const { parentPort, workerData } = require('node:worker_threads');
const { encode, decode } = require('./retained-picture-store');

const { operation, input } = workerData;
parentPort.postMessage(operation === 'encode' ? encode(input) : operation === 'decode' ? decode(input) : null);
