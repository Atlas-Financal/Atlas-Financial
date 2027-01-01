'use strict';
// Pure validation only. This worker never opens an archive or reads provider data.
const { parentPort, workerData } = require('node:worker_threads');
require('./retained-picture-store').answer(workerData, parentPort);
