'use strict';
// LANE-B (cut L-D), TL s22 ruling 6: what was not good enough to display is not good enough to save. A source that
// was refused for display as incomplete (Astra admission review section 4, table rows 2 and 3; results.txt:79-80)
// must not offer a period close or opening. Red first: on the base tree both rows offered and appended a
// provisional close. Hand value: zero offers, so nothing reaches the capture worker (rule: W\AMENDMENTS-EXPORT.md
// line 77, "Saved history is immutable", so a first write that should not exist cannot be taken back).
const { at, sample, worker, controller, capture, cases } = require('./lib/test-admission-b-world');
const later = '2026-10-14T18:01:00.000Z', now = '2026-10-14T18:00:00.000Z';
const { check, done } = cases();
(async () => {
  {
    // Incomplete coverage (a foreign-currency card purchase) with a numeric Surplus: the peer proof fails, the page refuses it.
    const o = sample('peerNumeric', { time: later }), r = await worker(o);
    at(r.check.checkedAt); const c = controller(o); const p = await c.page(r);
    check('R6 incomplete source refused for display: capture offers', [p.admission, c.offers.length], ['rejected-before-display', 0],
      'Astra results.txt:79 appended a provisional close');
  }
  {
    // A proved peer whose household identity is absent on both sides: the parent peer route fails, the page refuses it.
    const o = sample('peer', { time: later }), r = await worker(o, false);
    at(later); const c = controller(o); const p = await c.page(r, o.canonical, null);
    check('R6 peer proof without household identity: capture offers', [p.admission, c.offers.length], ['rejected-before-display', 0],
      'Astra results.txt:80 appended a provisional close');
  }
  // Controls that must stay: a reading admitted for display still offers, and the write path is unchanged.
  {
    const o = sample('distinct', { time: now }), r = await worker(o);
    at(now); const c = controller(o); const p = await c.page(r);
    check('R6 control: scoped reading admitted for display offers once', [p.admission, c.offers.length], ['eligible-for-display', 1]);
    const written = c.offers[0] ? await capture(c.offers[0], o) : null;
    check('R6 control: its close is appended complete at capture', written && [written.closing, written.readBack[0]],
      ['appended', ['closing', '2026-09-25', 'complete-at-capture']], 'Astra results.txt:78');
  }
  {
    const o = sample('clear', { time: now }), r = await worker(o);
    at(now); const c = controller(o); const p = await c.page(r);
    check('R6 control: clear complete reading offers once', [p.admission, c.offers.length], ['eligible-for-display', 1]);
  }
  done();
})().catch(error => { console.error(error); process.exitCode = 1; });
