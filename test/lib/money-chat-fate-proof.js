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
  vm.runInContext(slice('function hasRetryProof(m)', 'function suggestions()') + slice('function decide(n,', "document.addEventListener('visibilitychange'"), stub);
  const a = 'a'.repeat(16) + '.0', b = 'b'.repeat(16) + '.0';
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
  assert.equal(m.state, 'failed', 'an unchanged established list proves no message was added');
  assert.equal(stub.canAgain(m), true);
  m = attempt(a, a.replace('.0', '.2'));
  assert.equal(m.state, 'maybe', 'a changed list could have forgotten the original');
  assert.equal(stub.canAgain(m), false);
  m = attempt(a, b, { known: 'maybe', id: 'msg-'+'1'.repeat(32), retryMark: a });
  assert.equal(stub.canAgain(m), false, 'known id from old process cannot be offered as repeat');
  const current = { who: 'dale', text: 'Invented note', remote: true, nonce: 'a'.repeat(32), state: 'maybe', attemptMark: '', going: false, unsure: 1 };
  stub.chat = [current]; stub.seenMark = '';
  stub.take({ mark: b, messages: [{ id: 'msg-'+'2'.repeat(32), who: 'dale', text: current.text, nonce: current.nonce, state: 'maybe', ago: 0 }] });
  stub.decide(1, '');
  assert.equal(current.state, 'maybe');
  assert.equal(stub.canAgain(current), true, 'same nonce on the actual list is safe to repeat by id');
}
if (require.main === module) { prove(); console.log('Money chat fate: all six controls passed'); }
module.exports = prove;
