'use strict';
/* #1760: a budget row lists the purchases the ledger files under that row's category.
 *
 * `node test/test-shopping-row-ledger-category.js`
 *
 * Owner decision (Dale, #821, 2026-11-30: "both"): the ledger's category decides the budget row, and an owner tag or
 * note also counts the purchase toward that person's guilt-free allowance. Neither overrides the other. Atlas only
 * reads the ledger's category, tag and note (rule 17); it sorts nothing of its own.
 *
 * The proof is the simulator case test/ledger-simulator/shopping-row-ledger-category.js (invented ledger, the
 * production reader, Forecast, and the real Stack page scripts). This file adds:
 *   - the classifier, one purchase at a time (no tag, tag, note, both names, a Groceries purchase, an excluded row);
 *   - two mutation checks. Each runs the same case in a child process whose copy of the ledger-reading module has
 *     one line put back as it was, and the case must then fail: a case that cannot fail proves nothing.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PUBLIC = path.join(__dirname, '..', 'public');
// Each mutant puts one source line back as it was (or drops it) in one module, and the case must then fail.
// Anchors are written with LF line endings and matched against the module text normalised to LF, so the same
// mutant runs on an LF and a CRLF checkout.
const MUTANTS = {
  // The purchase with no owner evidence goes back to Other spending (the incumbent personal-unassigned answer).
  'no owner evidence goes back to Other spending': ['forecast-ledger-reading.js',
    "return spendResult(PERSONAL_SHOPPING_ID, 'category:shopping');",
    "return confirmationResult('personal-unassigned', 'personal-unassigned');"],
  // A tagged Shopping purchase stops being listed in the Shopping row (the incumbent: it vanishes from Shopping).
  'a tagged Shopping purchase is no longer listed in the Shopping row': ['forecast-ledger-reading.js',
    "{ alsoListedIn: PERSONAL_SHOPPING_ID });\n      }\n      if (owner === 'amanda')",
    "{});\n      }\n      if (owner === 'amanda')"],
  // An owner tag on a budgeted purchase stops counting toward the person (the incumbent: Groceries only).
  'a tag on a budgeted purchase does not count toward the allowance': ['forecast.js',
    "return { ...cls, alsoListedIn: tag === 'dale' ? 'dale-guilt-free' : 'amanda-guilt-free' };",
    'return cls;'],
  // Groceries is never guilt-free (Dale, #821, 2026-12-01): a tag on a Groceries purchase counts it toward the person again.
  'a Groceries purchase is listed in the guilt-free row': ['forecast.js',
    "row !== SHOPPING_ROW_ID && row !== 'groceries' && CALENDAR",
    'row !== SHOPPING_ROW_ID && CALENDAR'],
  // A row's Spent stops including what another row counts (the Shopping row reads zero, as Terra found).
  'the row Spent leaves out the purchases another row counts': ['forecast-period-waterfall.js',
    'spent: roundCent(ownSpent + alsoSpent), spentCountedElsewhere: alsoSpent',
    'spent: ownSpent, spentCountedElsewhere: alsoSpent'],
  // The household sum stops excluding what another row counts: a tagged purchase is counted twice.
  'the household actual no longer excludes what another row counts': ['forecast-recommend.js',
    'amount = roundCent(amount + householdRowSpent(row));',
    'amount = roundCent(amount + row.spent);'],
  // The row's Left is worked from its shown Spent instead of what it counts itself (a row would read the purchase as spent twice).
  'the row Left counts the purchases another row counts': ['forecast-period-waterfall.js',
    ': (spent != null ? budgetRowRemaining({ planned, spent, hold }) : planned);',
    ': (spent != null ? budgetRowRemaining({ planned, spent: spent + spentFromRecon(also), hold }) : planned);'],
};

if (process.env.SHOPPING_ROW_MUTANT) {
  // Child mode: load one module from a copy with one line changed, then run the case.
  const [file, from, to] = MUTANTS[process.env.SHOPPING_ROW_MUTANT];
  const target = path.join(PUBLIC, file);
  const Module = require('node:module');
  const original = Module._extensions['.js'];
  Module._extensions['.js'] = function (module, filename) {
    if (path.resolve(filename) === target) {
      const source = fs.readFileSync(filename, 'utf8').replace(/\r\n/g, '\n');
      if (!source.includes(from)) throw new Error('mutation anchor not found');
      return module._compile(source.replace(from, () => to), filename);
    }
    return original(module, filename);
  };
}

const F = require('../public/forecast.js');
const { proveShoppingRowLedgerCategory } = require('./ledger-simulator/shopping-row-ledger-category');

let passed = 0;
function check(name, fn) { return Promise.resolve(fn()).then(() => { passed += 1; console.log('  ok ' + name); }); }

const plan = {
  budget: {
    categories: [
      { id: 'shopping', label: 'Shopping', class: 'discretionary', from: ['Shopping', 'Personal'] },
      { id: 'dale-guilt-free', label: 'Dale guilt-free spending', class: 'discretionary', plannedPayday: 150, from: ['Dale'] },
      { id: 'amanda-guilt-free', label: 'Amanda guilt-free spending', class: 'discretionary', plannedPayday: 150, from: ['Amanda'] },
    ],
    excluded: [],
  },
};
const tx = extra => Object.assign({ id: 'tx', date: '2026-10-12', amount: 20, pending: false, categoryLabel: 'Shopping',
  accountRole: 'household-cash', displayedPayee: 'Invented shop', originalMerchant: 'Invented shop' }, extra || {});
const classify = row => F.classifyCurrentPeriodTransaction(row, plan);

// The helper is read from the module source so a mutated copy can be tried the same way.
function helperFrom(source) {
  const m = /function householdRowSpent\(row\) \{[\s\S]*?\n  \}/.exec(source.replace(/\r\n/g, '\n'));
  assert.ok(m, 'householdRowSpent is found');
  return new Function(m[0] + '; return householdRowSpent;')();
}
function assertHelper(helper) {
  assert.equal(helper({ spent: 46, spentCountedElsewhere: 17 }), 29, 'two known numbers are subtracted');
  assert.equal(helper({ spent: 46 }), 46, 'nothing counted elsewhere');
  assert.equal(helper({ spent: null, spentCountedElsewhere: 17 }), null, 'Unknown (withheld, lookback, not ready) stays null, never 0');
  assert.equal(helper({ spentCountedElsewhere: 17 }), undefined, 'an absent Spent stays absent');
  assert.equal(helper({ spent: 46, spentCountedElsewhere: null }), 46, 'an unknown counted-elsewhere subtracts nothing');
}

async function main() {
  if (process.env.SHOPPING_ROW_MUTANT) {
    await proveShoppingRowLedgerCategory();
    console.log('MUTANT SURVIVED');
    return;
  }
  console.log('=== #1760: the Shopping row follows the ledger category ===');
  await check('the simulator case: Shopping row, allowances, counted once, and the page', proveShoppingRowLedgerCategory);

  await check('classifier: no owner evidence is the Shopping row, not a confirmation', () => {
    const cls = classify(tx());
    assert.equal(cls.kind, 'spend');
    assert.equal(cls.categoryId, 'shopping');
    assert.equal(cls.needsConfirmation, false);
    assert.equal(cls.alsoListedIn, undefined);
  });
  await check('classifier: an owner tag or note counts toward the person and is also listed in Shopping', () => {
    const dale = classify(tx({ tags: [{ name: 'Dale' }] }));
    assert.equal(dale.categoryId, 'dale-guilt-free');
    assert.equal(dale.alsoListedIn, 'shopping');
    const amanda = classify(tx({ note: 'Amanda' }));
    assert.equal(amanda.categoryId, 'amanda-guilt-free');
    assert.equal(amanda.alsoListedIn, 'shopping');
  });
  await check('classifier: two names name no one; a tag keeps a Household purchase in Household and also counts it toward the person', () => {
    const both = classify(tx({ note: 'Dale and Amanda' }));
    assert.equal(both.categoryId, 'shopping', 'two names name no one: the category stands');
    const groceryPlan = { budget: { categories: [{ id: 'household', label: 'Household', from: ['Household'] },
      ...plan.budget.categories], excluded: [] } };
    const grocery = extra => F.classifyCurrentPeriodTransaction(tx(Object.assign({ categoryLabel: 'Household' }, extra)), groceryPlan);
    const groceryTag = grocery({ tags: [{ name: 'Dale' }] });
    assert.equal(groceryTag.categoryId, 'household', 'a tag never moves a purchase the ledger files under Household');
    assert.equal(groceryTag.alsoListedIn, 'dale-guilt-free', 'the tag also counts it toward Dale');
    assert.equal(grocery({ note: 'Amanda' }).alsoListedIn, 'amanda-guilt-free');
    assert.equal(grocery({ ownerTag: 'amanda' }).alsoListedIn, 'amanda-guilt-free', 'the served packet carries the tag as ownerTag');
    assert.equal(grocery({ note: 'Dale and Amanda' }).alsoListedIn, undefined, 'two names name no one');
    assert.equal(grocery().alsoListedIn, undefined, 'no tag, no second fact');
    assert.equal(grocery({ personalOwner: 'dale' }).alsoListedIn, undefined, 'a merchant or account rule is not an owner tag');
  });
  await check('classifier: Groceries is never guilt-free, whatever its tag, note or served ownerTag', () => {
    const groceryPlan = { budget: { categories: [{ id: 'groceries', label: 'Groceries', from: ['Groceries'] }, ...plan.budget.categories], excluded: [] } };
    const grocery = extra => F.classifyCurrentPeriodTransaction(tx(Object.assign({ categoryLabel: 'Groceries',
      displayedPayee: 'Save-On-Foods', originalMerchant: 'Save-On-Foods' }, extra)), groceryPlan);
    for (const extra of [{ tags: [{ name: 'Dale' }] }, { note: 'Amanda' }, { ownerTag: 'dale' }]) {
      const cls = grocery(extra);
      assert.equal(cls.categoryId, 'groceries');
      assert.equal(cls.alsoListedIn, undefined, 'a Groceries purchase counts toward no guilt-free row');
    }
  });
  await check('household row Spent: an Unknown Spent stays Unknown; two known numbers are subtracted', () => {
    assertHelper(helperFrom(fs.readFileSync(path.join(PUBLIC, 'forecast-ledger-reading.js'), 'utf8')));
  });
  await check('every read of spentCountedElsewhere goes through that one helper', () => {
    const text = file => fs.readFileSync(path.join(PUBLIC, file), 'utf8').replace(/\r\n/g, '\n');
    // The helper lives in forecast-ledger-reading.js and the waterfall publishes the field; nothing else reads it.
    for (const file of fs.readdirSync(PUBLIC).filter(name => /^forecast.*\.js$/.test(name))) {
      if (file === 'forecast-ledger-reading.js' || file === 'forecast-period-waterfall.js') continue;
      assert.ok(!/spentCountedElsewhere/.test(text(file)), file + ' reads spentCountedElsewhere itself instead of using householdRowSpent');
    }
    assert.ok(!/\.spent\s*-\s*\(?\s*Number\(/.test(text('forecast-period-waterfall.js')), 'the waterfall subtracts through the helper');
  });
  await check('classifier: a Shopping category the plan excludes as Business stays out of every row', () => {
    const excludedPlan = { budget: { ...plan.budget, excluded: [{ from: 'Shopping' }] } };
    assert.equal(F.classifyCurrentPeriodTransaction(tx(), excludedPlan).kind, 'business');
  });

  for (const name of Object.keys(MUTANTS)) {
    await check('mutation: ' + name + ' -> the case fails', () => {
      const run = spawnSync(process.execPath, [__filename], { env: { ...process.env, SHOPPING_ROW_MUTANT: name }, encoding: 'utf8' });
      assert.notEqual(run.status, 0, 'the mutated module must fail the case: ' + (run.stdout || '').slice(-200));
      assert.ok(!/MUTANT SURVIVED/.test(run.stdout || ''), 'the mutant survived');
      assert.ok(/AssertionError/.test(run.stderr || ''), 'the failure is an assertion, not a crash: ' + (run.stderr || '').slice(0, 300));
    });
  }
  await check('mutation: the helper turns Unknown into 0 -> the unit check fails', () => {
    const source = fs.readFileSync(path.join(PUBLIC, 'forecast-ledger-reading.js'), 'utf8').replace(/\r\n/g, '\n');
    const from = "if (typeof spent !== 'number' || !Number.isFinite(spent)) return spent;";
    assert.ok(source.includes(from), 'mutation anchor not found');
    assert.throws(() => assertHelper(helperFrom(source.replace(from, () => "if (typeof spent !== 'number' || !Number.isFinite(spent)) return Number(spent) || 0;"))), assert.AssertionError);
  });
  await check('mutation: a site that subtracts for itself is caught by the one-helper check', () => {
    const source = fs.readFileSync(path.join(PUBLIC, 'forecast-savings.js'), 'utf8').replace(/\r\n/g, '\n');
    const mutant = source.replace('householdRowSpent(row)', 'row.spent - (Number(row.spentCountedElsewhere) || 0)');
    assert.ok(mutant !== source, 'mutation anchor not found');
    assert.ok(/spentCountedElsewhere/.test(mutant) && !/spentCountedElsewhere/.test(source), 'the check would see the mutant');
  });
  console.log(`  ${passed} checks passed`);
}

main().catch(error => { console.error(error.stack); process.exitCode = 1; });
