'use strict';
// Browser conversation reconciliation, executed without DOM or production data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
function prove() {
  const source = fs.readFileSync(path.join(__dirname, '../../public/money-bot.js'), 'utf8');
  const slice = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  const stub = { Date, chat: [], seenMark: '', open: m => m.remote && ['sending', 'sent', 'held'].includes(m.state),
    drawComp() {}, seen() {}, trim() {}, arrive(m) { stub.chat.push(m); }, Bot: { mood() {} },
    el: { log: { replaceChildren() {} } }, ui: { comp: false }, mine: {}, SAYS: /^(yes|no)$/i };
  vm.createContext(stub);
  vm.runInContext(slice('function sameWindow(before, after)', 'function suggestions()') + slice('function decide(n)', "document.addEventListener('visibilitychange'"), stub);
  const a = 'a'.repeat(16) + '.0.0', b = 'b'.repeat(16) + '.0.0';
  const attempt = (before, after, extra = {}) => {
    const m = { who: 'dale', text: 'Invented note', remote: true, nonce: 'a'.repeat(32), state: 'maybe',
      attemptMark: before, going: false, unsure: 1, ...extra };
    stub.chat = [m]; stub.seenMark = before; stub.take({ mark: after, messages: [] }); stub.decide(1, before.split('.')[0]); return m;
  };
  let m = attempt('', b);
  assert.equal(m.state, 'maybe', 'an unknown first run cannot establish absence');
  assert.equal(stub.canAgain(m), false, 'an unknown run cannot offer a safe repeat');
  m = attempt(a, b);
  assert.equal(m.state, 'maybe', 'another run cannot establish absence');
  assert.equal(stub.canAgain(m), false);
  m = attempt(a, a);
  assert.equal(m.state, 'maybe', 'a still-travelling POST may arrive after an unchanged GET');
  assert.equal(stub.canAgain(m), true);
  m = attempt(a, a.replace('.0.0', '.2.0'));
  assert.equal(m.state, 'maybe', 'unrelated changes are not evidence of delivery');
  assert.equal(stub.canAgain(m), true, 'unrelated insert without pruning retains the nonce proof');
  m = attempt(a, a.replace('.0.0', '.2.1'));
  assert.equal(stub.canAgain(m), false, 'pruning could have removed the nonce');
  m = attempt(a, b, { known: 'maybe', id: 'msg-'+'1'.repeat(32), retryMark: a });
  assert.equal(stub.canAgain(m), false, 'known id from old process cannot be offered as repeat');
  m = attempt('', b, { firstRefused: true, state: 'busy' });
  assert.equal(stub.canAgain(m), true, 'first 429 is safe with no prior marker');
  const current = { who: 'dale', text: 'Invented note', remote: true, nonce: 'a'.repeat(32), state: 'maybe', attemptMark: '', going: false, unsure: 1 };
  stub.chat = [current]; stub.seenMark = '';
  stub.take({ mark: b, messages: [{ id: 'msg-'+'2'.repeat(32), who: 'dale', text: current.text, nonce: current.nonce, state: 'maybe', ago: 0 }] });
  stub.decide(1, '');
  assert.equal(current.state, 'maybe');
  assert.equal(stub.canAgain(current), true, 'same nonce on the actual list is safe to repeat by id');
  let called = null, target = null;
  Object.assign(stub, { PLAIN: /^(yes|no)$/i, meant: () => target, picks: [], atEnd: false,
    mine: { who: 'dale' }, crypto: require('node:crypto').webcrypto, questions: () => [],
    quickAnswer() { return null; }, deliver(m) { called = m; } });
  vm.runInContext(slice('function say(text,', '// Money has answered a yes'), stub);
  const failures = [];
  const fresh = (label, text, before, after, state, line, next, gap = 0) => {
    const old = { who: 'dale', text, remote: true, nonce: 'a'.repeat(32), state,
      about: [], picks: [], line, attemptMark: before, since: Date.now() - gap };
    stub.chat = [old]; stub.seenMark = after; target = next; called = null;
    stub.say(text);
    try {
    assert.equal(stub.chat.length, 2, label + ': typed words create a new message');
    assert.equal(called, stub.chat[1], label + ': delivers only the new message');
    assert.notEqual(called.nonce, old.nonce, label + ': fresh nonce');
    assert.equal(called.line, next && next.id, label + ': current question only');
    assert.equal(old.state, state, label + ': old message unchanged');
    } catch (error) { failures.push(error.message); }
  };
  fresh('new ordinary hose question', 'yes', b, b, 'maybe', 'garage', null);
  fresh('new explicit hose question', 'yes', b, b, 'maybe', 'garage', {id: 'hose'});
  fresh('two newer questions, no unique answer', 'yes', b, b, 'maybe', 'garage', null);
  fresh('typed no', 'no', b, b, 'maybe', 'garage', null);
  fresh('after restart', 'Invented note', a, b, 'maybe', null, null);
  fresh('before first list', 'Invented note', '', '', 'maybe', null, null);
  fresh('after prune', 'Invented note', a, a.replace('.0.0', '.2.1'), 'maybe', null, null);
  fresh('first still sending', 'Invented note', a, a, 'sending', null, null);
  fresh('long afterwards', 'Invented note', a, a, 'maybe', null, null, 86400000);
  assert.equal(failures.length, 0, failures.join('\n'));
}
if (require.main === module) { prove(); console.log('Money chat fate: all seventeen controls passed'); }
module.exports = prove;
