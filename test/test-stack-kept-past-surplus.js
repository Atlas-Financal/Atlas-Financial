'use strict';

const { test } = require('node:test');
const { proveKeptPastSurplus } = require('./ledger-simulator/past-surplus-history-failure');

test('An unreadable archive keeps a past surplus a posted payday transfer proves, and blanks a reconstruction',
  proveKeptPastSurplus);
