'use strict';
// #1798: an invented yearly bill or reserve has one native tag tally and one expense.
// A proved Savings transfer and exactly one tagged household debit must not also consume household income.
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
if (!process.argv[2]) {
  for (const route of ['refresh', 'timer']) {
    const child = spawnSync(process.execPath, [...process.execArgv, __filename, route], { cwd: root, stdio: 'inherit' });
    assert.equal(child.status, 0, `${route}: ${child.error || child.signal || 'failed'}`);
  }
} else {
  const timer = process.argv[2] === 'timer';
  assert.ok(timer || process.argv[2] === 'refresh');
  const START = '2026-12-18', END = '2026-12-31', NEXT = '2027-01-01', PAY = '2026-12-22';
  process.env.REFRESH_HOUSEHOLD_START = START;
  const { H, identity } = require('./lib/refresh-household/scenario');
  const stamp = (date, hour = 8) => Date.parse(`${date}T${String(hour).padStart(2, '0')}:00:00-08:00`);
  let id = 900000;
  const row = (date, cents, acct, payee, cat = 'Misc', extra = {}) => ({ id: ++id, date, cents, acct, payee, cat, from: stamp(date), ...extra });
  const base = [row(START, -200000, 'chequing-a', 'Invented Employer', 'Payroll'), row(START, 15000, 'chequing-b', 'Invented Grocer', 'Groceries'), row(NEXT, -200000, 'chequing-a', 'Invented Employer', 'Payroll')];
  function move(date, amount, account, source = 'savings', ref = 'AB321') {
    return [row(date, amount, source, ref + ' TFR-TO ACCT', 'Transfer'), row(date, -amount, account, ref + ' TFR-FR ACCT', 'Transfer')];
  }
  const cases = [];
  for (const kind of ['yearly-bill', 'budget-reserve', 'commitment']) {
    const cost = kind === 'budget-reserve' ? 90000 : 60000;
    const charge = (acct, amount = cost, tag = true, date = PAY) => row(date, amount, acct, 'Invented tagged expense', kind === 'yearly-bill' ? 'Insurance' : 'Misc', tag ? { tag: 801 } : {});
    const add = (name, rows, householdExtra = 0, opts = {}) => cases.push({ kind, cost, name: `${kind} ${name}`, rows, householdExtra, ...opts });
    add('control', []);
    add('direct', [charge('savings')]);
    for (const account of ['chequing-a', 'chequing-b']) add(`routed ${account}`, [...move('2026-12-21', cost, account), charge(account)]);
    add('no move', [charge('chequing-a')], kind === 'commitment' ? 0 : cost);
    if (kind === 'commitment') continue; // the established exact-tag commitment rule is intentionally unchanged
    add('move day after', [charge('chequing-a'), ...move('2026-12-23', cost, 'chequing-a')], 0, { after: true });
    add('untagged', [...move('2026-12-21', cost, 'chequing-a'), charge('chequing-a', cost, false)], cost);
    add('partial movement', [...move('2026-12-21', cost / 2, 'chequing-a'), charge('chequing-a')], cost);
    add('wrong destination', [...move('2026-12-21', cost, 'chequing-b'), charge('chequing-a')], cost);
    add('extra 40 from the same proved pot', [...move('2026-12-21', cost + 4000, 'chequing-a'), charge('chequing-a', cost + 4000)]);
    add('two matching debits', [...move('2026-12-21', cost, 'chequing-a'), charge('chequing-a'), charge('chequing-a', cost, true, '2026-12-23')], 2 * cost);
    add('two competing movements', [...move('2026-12-21', cost, 'chequing-a'), ...move('2026-12-21', cost, 'chequing-a', 'savings', 'AB322'), charge('chequing-a')], cost);
    add('wrong pool', [...move('2026-12-21', cost, 'chequing-a', 'savings-dont-touch'), charge('chequing-a')], cost);
  }
  Object.assign(H.OPEN, { 'chequing-a': 5000, 'chequing-b': 3000, savings: 5000, 'savings-dont-touch': 2500 });
  require('../scripts/scoped-card-admission');
  const driver = require('./lib/refresh-household/driver')(root, { identity });
  function canonical(c) {
    const data = H.canonical(), p = data.plan;
    p.income = [{ ...p.income[0], anchor: START, amount: 2000 }];
    p.bills = c.kind === 'yearly-bill' ? [{ id: 'native', label: 'Invented cover', amount: c.cost / 100, frequency: 'yearly', month: 12, day: 22, firstDue: PAY, jointCash: false, confidence: 'confirmed' }] : [];
    p.obligations = [];
    p.budget.categories = [{ ...p.budget.categories[0], plannedPayday: 400 }, ...(c.kind === 'budget-reserve' ? [{ id: 'native', label: 'Invented reserve', class: 'reserve', plannedAmount: c.cost / 100, planningDate: PAY, confidence: 'confirmed', from: [] }] : [])];
    p.commitments = c.kind === 'commitment' ? [{ id: 'native', label: 'Invented goal', date: PAY, amount: c.cost / 100, confidence: 'confirmed', sinkingFund: true }] : [];
    p.savingsEarmarks.pools[0].goalRefs = [{ kind: c.kind, id: 'native' }];
    return data;
  }
  function bank(c, t) {
    const picture = H.snapshot([...base, ...c.rows], t);
    for (const a of picture.accounts) if ([1001, 1002, 1003].includes(a.id)) a.mask = ({ 1001: '5274', 1002: '7782', 1003: '8391' })[a.id];
    return picture;
  }
  const cents = value => typeof value === 'number' ? Math.round(value * 100) : null;
  (async () => {
    await driver.ready;
    for (const c of cases.filter(x => !process.argv[3] || new RegExp(process.argv[3]).test(x.name))) {
      const data = canonical(c), map = structuredClone(H.accountMap);
      map.savingsLinks.links = [{ tagId: 801, goalRef: { kind: c.kind, id: 'native' }, occurrenceDate: PAY, effectiveFrom: START, effectiveThrough: '2027-01-05' }];
      driver.setMap(map);
      const warm = driver.session(); warm.saving = false;
      await warm.refresh(data, H.iso(stamp(START, 12)), bank(c, stamp(START, 11)), 'ok', false);
      const session = driver.session();
      const expectedRunning = 200000 - Math.max(40000, 15000 + c.householdExtra);
      const expectedClose = 185000 - c.householdExtra;
      for (const day of [START, PAY, '2026-12-23', END, NEXT, '2027-01-02']) {
        const t = stamp(day, 21), picture = bank(c, t - 600000);
        if (timer && day >= NEXT) await session.timed(data, H.iso(t), picture, { start: START, end: END });
        const read = await session.refresh(data, H.iso(t), picture, 'ok', !timer || day === START);
        const advice = driver.advise(read.data), view = advice.payPeriodViews.find(v => v.start === START);
        if (day === END) assert.equal(cents(view.stackSummary.surplus.amount), expectedRunning, `${c.name}: running`);
        if (day === PAY && c.after) assert.equal(cents(view.stackSummary.surplus.amount), 185000 - c.cost, `${c.name}: no release before the move is seen`);
        if (day === PAY && c.kind !== 'commitment') {
          const rows = driver.F.savingsFundingPublication(advice.savingsFunding, { asOf: day, advice }).rows;
          const tally = rows.find(r => r.key === c.kind + ':native')?.commitmentCost?.taggedSpend;
          const tagged = c.rows.filter(r => r.date === PAY && r.tag === 801).reduce((sum, r) => sum + r.cents, 0);
          assert.equal(cents(tally?.amount), tagged, `${c.name}: native pot tally unchanged`);
        }
      }
      const closing = session.rows.map(r => JSON.parse(r.record).content).filter(r => r.kind === 'closing' && r.period.start === START);
      assert.equal(closing.length, 1, `${c.name}: one saved close`);
      assert.equal(cents(closing[0].publication.closeStackSurplus.amount), expectedClose, `${c.name}: saved`);
      console.log(`PASS ${c.name}, ${process.argv[2]}`);
    }
  })().catch(error => { console.error(error.stack); process.exitCode = 1; }).finally(() => driver.close());
}
