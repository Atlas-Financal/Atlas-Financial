'use strict';
// INT3 registration shim. The CORE1-r4 R46b test (the sole-debit binding never marks a bill Paid with a card payment,
// transfer or a debit that fits another bill) is copied unchanged into test/r46b/ with its worlds and pinned readings;
// this top-level file registers it with the manifest.
require('./r46b/test-r46b-schedule-trust-no-wrong-paid.js');
