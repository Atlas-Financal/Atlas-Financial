'use strict';
// INT3 registration shim. The CORE1-r4 R46 test (schedule-trust sole exact-amount debit binds its bill) is copied
// unchanged into test/r46/, where its relative requires resolve; this top-level file registers it with the manifest.
require('./r46/test-r46-schedule-trust-sole-debit.js');
