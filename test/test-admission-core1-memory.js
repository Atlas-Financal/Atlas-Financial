'use strict';
// CORE1 integration checks (W\CORE1-r4\PLAN-ADMISSION.md I-4 and finding 7; TL rulings s22 3, 4 and 7). Uses lane B's
// invented household (test/lib/test-admission-b-world.js): income 1,400, one Budget row planned 400, card B spends 410;
// the 'prior' reading also carries a 60 bakery purchase on card A. Hand rule (W\AMENDMENTS-EXPORT.md): Surplus = income -
// max(total budgeted, total spent) (Amendment 3.7, line 313); a missing source keeps its last known value and must not
// artificially inflate Surplus (lines 118-119).
const { day, at, sample, worker, controller, view, cases, R } = require('./lib/test-admission-b-world');
const Store = R('scripts/retained-picture-store');
const T = t => day + 'T' + t + '.000Z';
const now = T('18:00:00'), later = T('18:01:00');
const { check, done } = cases();
const run = async (kind, opts = {}) => { const o = sample(kind, opts); const r = await worker(o); return { o, r }; };
const warm = async x => { at(x.r.check.checkedAt); const c = controller(x.o); const p = await c.page(x.r); return { c, p }; };
const S = (income, budgeted, spent) => income - Math.max(budgeted, spent);

(async () => {
  const prior = await run('prior', { time: now });
  // I-4: a NEWER reading that both lost the 60 purchase and carries a changed plan (planned 420). The plan change does
  // not open the door: a purchase already observed this period still counts, and the loss is not installed (s22 r3),
  // whatever the plan or replay keys say (s22 r4).
  {
    const { c } = await warm(prior);
    const loss = await run('missing', { time: later, plan: 420 });
    at(later); const p = await c.page(loss.r, loss.o.canonical);
    check('I-4 lost purchase + plan change at 18:01: Surplus', view(p.data).amount, S(1400, 400, 410 + 60), 's22 r3, r4; :118-119, :313');
    check('I-4 the loss is not installed', p.admission, 'rejected-before-display', 's22 r3');
    check('I-4 page never blank: the retained 18:00 picture serves', [view(p.data).retained, c.mem.readDisplay(prior.o.context)?.checkedAt], [true, now], 's22 r3');
  }
  // Finding 7 (TL s22 r7: tolerant; no product change): the release's retained-picture validator (byte-identical to main
  // 38dc949bb, sha256 bb3c43e5...) accepts a saved picture with the planFingerprint field, without it, and with a
  // malformed numeric one, so a revert to main reads every picture this release saves.
  {
    const pic = (await warm(prior)).c.mem.exportClear();
    const encoded = Store.encode(pic);
    const valid = JSON.parse(encoded);
    const decodes = picture => !!Store.decode(JSON.stringify({ ...valid, picture }));
    const { planFingerprint, ...without } = valid.picture;
    check('F7 planFingerprint present / absent / malformed numeric 123: decoded',
      [typeof planFingerprint, decodes(valid.picture), decodes(without), decodes({ ...valid.picture, planFingerprint: 123 })],
      ['string', true, true, true], 's22 r7; Astra results.txt:83');
  }
  done();
})().catch(error => { console.error(error); process.exitCode = 1; });
