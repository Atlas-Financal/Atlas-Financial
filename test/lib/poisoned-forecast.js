'use strict';
// A Forecast whose published plain text is hostile (stored-XSS proofs).
//
// Every object a page-facing Forecast function returns is walked and every
// non-empty string gets PAYLOAD appended, except under keys that name an
// identity, a date, a trust tag or a structural discriminator (SKIP_SOURCE:
// `id`, `debtId`, `incomeTrust`, `dueDate`, `source`, `currency`, ...) and
// values that are ISO dates (`asOf`, `start`, `end`). Numbers and booleans
// are left alone.
// Poisoning every other string, enums included, also proves the page never
// prints a Forecast code string as markup. Forecast's own
// internal calls are not wrapped, so the figures are the real ones. Only
// what the page reads is poisoned: a renderer that writes one of those
// strings into markup without escaping it is caught.
//
// One source for node and the browser: `install` is self-contained and is
// passed to Playwright's addInitScript as-is.
const PAYLOAD = '<img src=z data-poisoned-forecast onerror=alert(9)>';
// Keys left clean (case-insensitive suffix match): identities, dates and
// trust tags, plus the structural discriminators renderers branch on or
// validate (a poisoned `source` or `currency` makes the Credit cards strip
// reject its publication and print nothing, which would hide its escaping).
const SKIP_SOURCE = '(id|kind|status|date|trust|source|schema|currency|role|mode|policy|provenance|verdict'
  + '|structure|direction|completeness|type|state|code|scope|frequency|confidence|class|tone|unit|coverage|settlement)$';
const ISO_DATE = '^\\d{4}-\\d{2}-\\d{2}(T[\\d:.]+Z?)?$';

function wrap(real, payload, skipSource, isoSource, maxDepth) {
  const deepest = Number.isInteger(maxDepth) ? maxDepth : 6;
  const skip = new RegExp(skipSource, 'i');
  const iso = new RegExp(isoSource);
  const poison = (value, depth, seen) => {
    if (!value || typeof value !== 'object' || depth > deepest || seen.has(value)) return value;
    seen.add(value);
    for (const key of Object.keys(value)) {
      const x = value[key];
      if (typeof x === 'string' && x && !skip.test(key) && !iso.test(x)) value[key] = x + payload;
      else if (x && typeof x === 'object') poison(x, depth + 1, seen);
    }
    return value;
  };
  const poisonedFn = (f, self) => function poisoned(...args) {
    const out = f.apply(self === undefined ? this : self, args);
    return out && typeof out === 'object' ? poison(out, 0, new WeakSet()) : out;
  };
  return new Proxy(real, { get(target, prop) {
    const f = target[prop];
    if (typeof f !== 'function') return f;
    const out = poisonedFn(f);
    // A method Forecast hangs on one of its functions (savingsLinkTarget.displaySpend) is page-facing too: keep it,
    // poisoned the same way and called on its real owner, so the page reaches it exactly as it reaches the real one.
    for (const key of Object.keys(f)) out[key] = typeof f[key] === 'function' ? poisonedFn(f[key], f) : f[key];
    return out;
  } });
}

// Browser: replace window.Forecast with the poisoned wrapper as forecast.js
// publishes it. Self-contained (no closure) so addInitScript can serialise it.
function install({ payload, skipSource, isoSource, wrapSource, maxDepth }) {
  const wrapFn = new Function(`return (${wrapSource})`)();
  let current;
  Object.defineProperty(window, 'Forecast', { configurable: true,
    get: () => current, set: real => { current = wrapFn(real, payload, skipSource, isoSource, maxDepth); } });
}

module.exports = {
  PAYLOAD, SKIP_SOURCE, ISO_DATE,
  // skipExtra: more key-name suffixes left clean (a pipe-separated alternation), for a page whose renderers branch on a
  // discriminator the default list does not name (the Stack page's stackBillPart, stackBillPaymentEvidence).
  poisonedForecast: (real, skipExtra) => wrap(real, PAYLOAD,
    skipExtra ? SKIP_SOURCE.replace(/\)\$$/, '|' + skipExtra + ')$') : SKIP_SOURCE, ISO_DATE),
  browserInit: [install, { payload: PAYLOAD, skipSource: SKIP_SOURCE, isoSource: ISO_DATE, wrapSource: wrap.toString() }],
  // The same, with more key-name suffixes left clean (see poisonedForecast's skipExtra), and optionally a deeper reach: the
  // Stack page reads its Credit lines from each view's published stackSummary.credit (desk ruling (E), #1573), deeper in
  // recommend's result than the default six levels.
  browserInitWith: (skipExtra, maxDepth) => [install, { payload: PAYLOAD, skipSource: SKIP_SOURCE.replace(/\)\$$/, '|' + skipExtra + ')$'),
    isoSource: ISO_DATE, wrapSource: wrap.toString(), maxDepth }],
};
