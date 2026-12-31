'use strict';
// #2530. The fingerprint of a saved period is taken piece by piece. It must stay, byte for byte, the fingerprint of the one canonical
// text: every record saved before carries it, and a single other byte would make the whole archive unreadable. Invented values only.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { contract } = require('../scripts/private-period-history');
// Written out here on purpose, as every record so far was made: not the module's own text.
const text = value => Array.isArray(value) ? '[' + value.map(text).join(',') + ']'
  : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + text(value[key])).join(',') + '}'
    : JSON.stringify(value);
const whole = value => crypto.createHash('sha256').update(text(value)).digest('hex');
const same = (value, name) => assert.equal(contract.digest(value), whole(value), name);

test('two fingerprints known by heart', () => {
  // sha256 of the texts {} and {"a":[1,null],"b":"é"}, worked out with sha256sum.
  assert.equal(contract.digest({}), '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a');
  assert.equal(contract.digest({ b: 'é', a: [1, null] }), 'e03c3c1ebb5fccd76e3bd35b9a86169f35e6f1b069645d48ac278175f54c4208');
});
test('every kind of value, also what JSON leaves out', () => {
  const sparse = [1, , 3]; // eslint-disable-line no-sparse-arrays
  for (const value of [{}, [], [[]], [{}], { a: {} }, { a: undefined }, [undefined], [undefined, undefined], sparse, { f() {} }, [() => {}], { a: null }, [null],
    { 1: 'x', 10: 'y', 2: 'z' }, { 'é"\\\n': ' \u2028' }, { a: -0, b: 1e21, c: 0.1 + 0.2, d: NaN, e: Infinity }, [true, false], 'text', 0, 7, null, true, '',
    new Date(0), { at: new Date(0) }, { emoji: '😀', lone: '\ud83d' }]) same(value, text(value));
});
test('long texts around the size of a piece, also with characters of several bytes', () => {
  for (const size of [65530, 65534, 65535, 65536, 65537, 200000]) for (const mark of ['a', 'é', '😀']) {
    same({ a: mark.repeat(size), b: [mark, mark.repeat(3)] }, size + ' ' + mark);
    same(Array.from({ length: 40 }, (_, i) => mark.repeat(1638 + i)), size + ' in parts ' + mark);
  }
});
test('three thousand random values', () => {
  let seed = 11;
  const next = n => (seed = (seed * 48271) % 2147483647) % n;
  const make = depth => {
    const kind = next(depth > 5 ? 6 : 9);
    if (kind === 0) return null;
    if (kind === 1) return next(2) === 1;
    if (kind === 2) return next(1e6) / 100 - 5000;
    if (kind === 3) return undefined;
    if (kind < 6) return Array.from({ length: next(12) }, () => String.fromCodePoint([65, 233, 8232, 34, 92, 10, 128512][next(7)])).join('');
    if (kind === 6) return Array.from({ length: next(6) }, () => make(depth + 1));
    return Object.fromEntries(Array.from({ length: next(6) }, () => ['k' + String.fromCodePoint(97 + next(26), [97, 233, 128512][next(3)]), make(depth + 1)]));
  };
  for (let i = 0; i < 3000; i++) { const value = [make(0)]; same(value, text(value)); }
});
test('a large record is never written out as one text', t => {
  const real = crypto.createHash, sizes = [];
  t.after(() => { crypto.createHash = real; });
  crypto.createHash = name => { const hash = real(name); return { update(piece) { sizes.push(piece.length); hash.update(piece); return this; }, digest: form => hash.digest(form) }; };
  const rows = Array.from({ length: 20000 }, (_, i) => ({ id: i, payee: 'Invented shop ' + i, amount: i / 100 }));
  const got = contract.digest({ rows });
  crypto.createHash = real;
  assert.equal(got, whole({ rows }));
  assert.ok(sizes.length > 10 && Math.max(...sizes) < 70000, 'the largest piece was ' + Math.max(...sizes));
});
