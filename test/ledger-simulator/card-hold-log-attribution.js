'use strict';

const assert = require('node:assert/strict');
const { displayHoldDetail, displayHold } = require('../../scripts/coverage-diagnostics');

function proveCardHoldLogAttribution() {
  const replacement = 'coverage-replacement-ambiguous';
  const destination = 'coverage-payment-destination-unconfirmed';
  const activity = 'coverage-pay-down-card-activity-unexpected';
  const holdKind = 'card-purchase-coverage-unconfirmed';
  const detail = displayHoldDetail({
    issues: [
      { code: destination, ref: 'INVENTED_PRIVATE_REF' },
      { code: replacement },
    ],
    unconfirmedCards: [
      { cardId: 'mbna', codes: [activity, activity, 'INVENTED_REASON'] },
      { cardId: 'arbitrary-account-number', codes: [destination] },
      { cardId: 'CASHBACK', codes: [destination] },
    ],
    refreshHoldCards: [
      { cardId: 'triangle', label: 'INVENTED_NAME', asOf: 'INVENTED_DATE', amount: 765432 },
      { cardId: 'triangle' },
      { cardId: 'arbitrary-account-number' },
    ],
  });
  const log = displayHold([holdKind], {
    ...detail,
    cardHolds: [
      ...(detail.cardHolds || []),
      { cardCode: 'INVENTED_WORKER_ID', kind: destination },
      { cardCode: 'card-01', kind: 'INVENTED_WORKER_REASON' },
    ],
  }, true);
  assert.deepEqual(log.cardHolds, [
    { cardCode: 'card-03', kind: activity },
    { cardCode: 'card-05', kind: replacement },
  ], 'only separately attributable cards and closed reasons appear');
  assert.deepEqual(log.cardKinds, [destination, replacement],
    'the shared destination remains in the aggregate, not attached to any card');
  assert.doesNotMatch(JSON.stringify(log), /INVENTED|765432|triangle|mbna|arbitrary-account-number|CASHBACK/);
  const shared = displayHold([holdKind], displayHoldDetail({ issues: [{ code: destination }, { code: replacement }] }), false);
  assert.deepEqual(shared.cardHolds, [], 'a whole hold with neither identity proved must not name any card');
  assert.deepEqual(shared.cardKinds, [destination, replacement]);
}

module.exports = { proveCardHoldLogAttribution };
