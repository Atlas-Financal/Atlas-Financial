'use strict';

const { test } = require('node:test');
const { checkOwnPayers, checkFinishedOwnPayers, checkAcrossPaydays, checkDecemberClose,
  checkRetainedLinePayments } = require('./ledger-simulator/line-payment-without-a-note');

test('Own-account HELOC proofs, returns and cash deductions on the running page', checkOwnPayers);
test('Finished HELOC cases through both saves and after restart', checkFinishedOwnPayers);
test('HELOC paid in parts across paydays', checkAcrossPaydays);
test('The first December HELOC close through refresh or timer and after restart', checkDecemberClose);
test('HELOC payment evidence survives a live refresh and retention replay', checkRetainedLinePayments);
