'use strict';
// The calculator that stays loaded between refreshes (scripts/refresh-engine.js): lent again only while nothing it stands on has changed,
// and gone the moment anything goes wrong in it or an archive save needs the room. Invented workers; no household data.
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { create } = require('../scripts/refresh-engine');
class Worker extends EventEmitter {
  constructor() { super(); this.threadId = 7; this.asked = []; }
  postMessage(message) { this.asked.push(message); }
  unref() {}
  async terminate() { this.ended = true; this.threadId = -1; this.emit('exit', 1); }
}
function setUp(stays = true) {
  const now = { current: true, saving: false, onSave: null };
  const gate = { onSave(tell) { now.onSave = tell; }, archiveSaving: () => now.saving };
  return { now, worker: new Worker(), engine: create({ gate, current: reads => now.current && reads.length === 1, stays: () => stays }) };
}
const READS = [['invented.js', 1]];
let checks = 0;
const check = (value, wanted, what) => { assert.deepEqual(value, wanted, what); checks++; };
(async () => {
  { const { engine, worker } = setUp();
    engine.keep(worker, 'A', READS);
    const loan = engine.take('A');
    check(loan.worker === worker && !worker.ended, true, 'the same settings: the same worker again');
    check(engine.take('A'), null, 'lent to one at a time');
    loan.giveBack(READS); loan.giveBack(READS); loan.stop();
    check(engine.take('A').worker === worker && !worker.ended, true, 'given back once; what comes after that counts for nothing'); }
  for (const [what, change, settings] of [
    ['other settings', () => {}, 'B'],
    ['a file it read has changed', ({ now }) => { now.current = false; }, 'A'],
    ['an archive save has begun', ({ now }) => now.onSave('archive'), 'A'],
    ['it failed while it waited', ({ worker }) => { worker.emit('error', new Error('invented')); worker.threadId = -1; }, 'A'],
    ['it ended while it waited', ({ worker }) => worker.terminate(), 'A'],
  ]) {
    const all = setUp();
    all.engine.keep(all.worker, 'A', READS);
    change(all);
    check(all.engine.take(settings), null, what + ': it is not lent');
    if (all.worker.threadId !== -1) check(all.worker.ended, true, what + ': and it is ended');
  }
  { const { engine, worker, now } = setUp();
    engine.keep(worker, 'A', READS); now.onSave('picture');
    check(engine.take('A')?.worker === worker, true, 'saving the last picture leaves it loaded'); }
  { const { engine, worker, now } = setUp();
    now.saving = true; engine.keep(worker, 'A', READS);
    check([worker.ended, engine.take('A')], [true, null], 'none is kept beside an archive save'); }
  { const { engine, worker } = setUp();
    engine.keep(worker, 'A', null);
    check([worker.ended, engine.take('A')], [true, null], 'none is kept without the list of the files it read'); }
  { const { engine, worker } = setUp(false);
    engine.keep(worker, 'A', READS);
    check([worker.ended, engine.take('A')], [true, null], 'switched off: every worker ends with its refresh'); }
  { const { engine, worker } = setUp(), second = new Worker();
    engine.keep(worker, 'A', READS); engine.keep(second, 'A', READS);
    check([worker.ended, second.ended], [undefined, true], 'never two that wait'); }
  { const { engine, worker } = setUp();
    engine.keep(worker, 'A', READS);
    const answer = engine.ask({ question: 1 }, message => message.done === true, 1000);
    check(engine.take('A'), null, 'it is not lent while it works');
    worker.emit('message', { type: 'other' }); worker.emit('message', { done: true, reads: READS, figure: 3 });
    check((await answer).figure, 3, 'its answer');
    check(engine.take('A')?.worker === worker, true, 'and it waits again'); }
  for (const [what, act, limit] of [['a refresh does not wait for it', ({ engine }) => engine.interrupt(), 1000],
    ['it fails', ({ worker }) => worker.emit('error', new Error('invented')), 1000],
    ['it ends', ({ worker }) => worker.terminate(), 1000], ['it takes too long', () => new Promise(resolve => setTimeout(resolve, 40)), 10]]) {
    const all = setUp();
    all.engine.keep(all.worker, 'A', READS);
    const answer = all.engine.ask({ question: 1 }, message => message.done === true, limit);
    await act(all);
    check([await answer, all.worker.ended, all.engine.take('A')], [null, true, null], what + ': no answer, and it is gone');
  }
  check(await setUp().engine.ask({}, () => true, 10), null, 'nobody to ask');
  { // a question worth a worker of its own: one starts only when none waits, and stays like any other
    const own = () => { const worker = new Worker(); return { begun: 0, settings: 'A', made: worker, worker() { this.begun++; return worker; } }; };
    const { engine, worker } = setUp(), begin = own();
    const asked = engine.ask({ last: 1 }, () => true, 1000, begin);
    begin.made.emit('message', { ready: [], reads: READS });
    check((await asked).ready, [], 'the new worker answers');
    check(engine.take('A').worker === begin.made, true, 'and waits for the next refresh');
    engine.keep(worker, 'A', READS);
    const second = own(), again = engine.ask({ last: 1 }, () => true, 1000, second);
    worker.emit('message', { ready: [], reads: READS });
    await again;
    check([second.begun, worker.asked.length], [0, 1], 'with one waiting no other starts');
    const saving = setUp(), third = own();
    saving.now.saving = true;
    check(await saving.engine.ask({}, () => true, 10, third), null, 'none starts beside an archive save');
    const off = setUp(false);
    check(await off.engine.ask({}, () => true, 10, third), null, 'none starts when the calculator does not stay');
    check(third.begun, 0, 'neither was begun'); }
  // An archive save starts its worker only when this one has ended, also when it is being asked something as the save begins.
  { const { engine, worker, now } = setUp(), exit = Promise.withResolvers();
    worker.terminate = () => { worker.ended = true; return exit.promise; };
    check(now.onSave('archive'), null, 'nothing loaded: the save waits for nothing');
    engine.keep(worker, 'A', READS);
    let room = false;
    const waits = now.onSave('archive').then(() => { room = true; });
    await new Promise(setImmediate);
    check([worker.ended, room], [true, false], 'told to end, but not gone yet: the save waits');
    exit.resolve(1); await waits;
    check(room, true, 'gone: the save starts'); }
  { const { engine, worker, now } = setUp(), exit = Promise.withResolvers();
    worker.terminate = () => { worker.ended = true; return exit.promise; };
    engine.expect(worker);
    let room = false;
    const waits = now.onSave('archive').then(() => { room = true; });
    await new Promise(setImmediate);
    check([worker.ended, room], [true, false], 'its refresh is over, but it has not said yet that it is free: it is ended, and the save waits');
    exit.resolve(1); await waits;
    check(room, true, 'gone: the save starts'); }
  { const { engine, worker, now } = setUp();
    engine.expect(worker); engine.keep(worker, 'A', READS);
    check(engine.take('A').worker === worker && !worker.ended, true, 'free after all: it is lent again');
    check(now.onSave('archive'), null, 'and no save waits for one that a refresh has'); }
  { const { engine, worker, now } = setUp();
    engine.keep(worker, 'A', READS);
    const answer = engine.ask({ question: 1 }, message => message.done === true, 1000);
    let room = false;
    now.saving = true;
    const waits = now.onSave('archive').then(() => { room = true; });
    await new Promise(setImmediate);
    check([worker.ended, room], [undefined, false], 'at work: the save waits for its answer');
    worker.emit('message', { done: true, reads: READS });
    check((await answer).done, true, 'the answer comes');
    await waits;
    check([worker.ended, room], [true, true], 'then it ends, and the save starts'); }
  console.log('PASS the calculator that stays loaded: ' + checks + ' checks');
})().catch(error => { console.error(error); process.exitCode = 1; });
