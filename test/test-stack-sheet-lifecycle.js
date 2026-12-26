'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loadStackPage } = require('./lib/budget-page-harness');
const { served } = require('./fixtures/budget-surface-data');

const KEY = 'card:invented';
const OFFSET = 187;
function data(amount = 73) {
  const fixture = served();
  fixture.liveOverlay.currentPeriodActuals.transactionCoverage = 'complete';
  return { ...fixture, sheetAmount: amount };
}

async function setup() {
  const page = await loadStackPage({ data: data() });
  assert.equal(page.status(), 'rendered', JSON.stringify(page.errors));
  const { document, sandbox } = page;
  const root = document.getElementById('stack-root');
  const sheet = root.querySelector('[data-stack-block="sheet"]');
  const classes = new Set(['stack-view']);
  const styles = new Map();
  const html = document.documentElement;
  html.classList = { add: cls => classes.add(cls), remove: cls => classes.delete(cls), contains: cls => classes.has(cls) };
  html.style = { setProperty: (key, value) => styles.set(key, value), removeProperty: key => styles.delete(key) };
  sandbox.pageYOffset = OFFSET;
  sandbox.scrollTo = ({ top }) => { sandbox.pageYOffset = top; };
  const body = document.body;
  document.activeElement = body;

  const focusable = () => ({
    isConnected: true,
    closest: () => null,
    focus(options) {
      assert.equal(this.isConnected, true);
      document.activeElement = this;
      if (!options?.preventScroll) sandbox.pageYOffset = 0;
    },
  });
  let row, closeButton, markup = '';
  Object.defineProperty(sheet, 'innerHTML', {
    get: () => markup,
    set(value) {
      if (document.activeElement === closeButton) document.activeElement = body;
      markup = value;
      closeButton = value ? focusable() : undefined;
    },
  });
  Object.defineProperty(sheet, 'firstChild', { get: () => closeButton });
  sheet.contains = el => !!closeButton && el === closeButton;
  sheet.querySelector = selector => selector === '[data-stack-sheet-close]' ? closeButton : null;
  document.querySelector = selector => selector === `#stack-root [data-stack-sheet="${KEY}"]` ? row : null;
  root.contains = el => !!row && el === row;

  sandbox.StackCredit.line = ctx => ctx.data.sheetAmount == null ? null : {
    id: 'invented', label: 'Invented card', observedCharges: { amount: ctx.data.sheetAmount },
  };
  const drawCredit = (_, ctx) => {
    if (row) row.isConnected = false;
    row = ctx.data.sheetAmount == null ? null : {
      ...focusable(),
      closest: selector => selector === '[data-stack-sheet]' ? row : null,
      getAttribute: () => KEY,
    };
  };
  const redraw = () => sandbox.StackBlocks.register('credit', drawCredit);
  const escape = () => document.listeners.keydown.forEach(fn => fn({ key: 'Escape' }));
  sandbox.StackBlocks.register('waterfall', () => {});
  redraw();
  document.listeners.click.forEach(fn => fn({ target: row }));
  assert.match(markup, /role="dialog"/);
  assert.match(markup, /\$73\b/);
  assert.equal(styles.get('--stack-lock-top'), '-187px');
  return {
    ...page, sheet, root, redraw, escape, row: () => row, focus: () => document.activeElement,
    scroll: () => sandbox.pageYOffset,
    assertClosed() {
      assert.equal(markup, '', 'dialog is gone');
      assert.equal(classes.has('stack-sheet-open'), false, 'page is unlocked');
      assert.equal(styles.has('--stack-lock-top'), false, 'lock offset is cleared');
    },
    assertOpen() {
      assert.match(markup, /role="dialog"/, 'same-period dialog stays open');
      assert.match(markup, /\$86\b/, 'dialog draws the refreshed figure');
      assert.doesNotMatch(markup, /\$73\b/);
      assert.equal(styles.get('--stack-lock-top'), '-187px', 'the original scroll lock survives');
      assert.equal(classes.has('stack-sheet-open'), true);
      assert.equal(document.activeElement, closeButton);
    },
  };
}

test('1. same period refresh and another redraw keep the updated sheet, lock and focus', async () => {
  const p = await setup();
  const first = p.row();
  assert.equal(await p.refreshInPlace(data(86)), true, JSON.stringify(p.errors));
  assert.equal(p.status(), 'rendered', p.errors.map(xs => xs.join(' ')).join(', '));
  p.assertOpen();
  assert.notEqual(p.row(), first);
  p.sandbox.innerWidth = 640;
  p.sandbox.innerHeight = 320;
  p.redraw();
  assert.equal(p.status(), 'rendered', p.errors.map(xs => xs.join(' ')).join(', '));
  p.assertOpen();
  p.escape();
  p.assertClosed();
  assert.equal(p.focus(), p.row());
  assert.equal(p.scroll(), OFFSET);
});

test('2. selecting another period closes even when the same line exists', async () => {
  const p = await setup(), original = p.selectedKey();
  const other = p.periodKeys().find(key => key !== original);
  assert.ok(other);
  assert.equal(p.selectPeriod(other), other);
  assert.ok(p.row(), 'the other period still has the same card');
  p.assertClosed();
  assert.equal(p.selectPeriod(original), original);
  p.assertClosed();
});

test('2. a line removed by refresh closes the sheet without reopening on its return', async () => {
  const p = await setup(), original = p.selectedKey();
  assert.equal(await p.refreshInPlace(data(null)), true);
  assert.equal(p.selectedKey(), original);
  assert.equal(p.row(), null);
  p.assertClosed();
  assert.equal(await p.refreshInPlace(data()), true);
  p.assertClosed();
});

test('3–4. refresh into a saved view and back clears the sheet, lock and old focus', async () => {
  const p = await setup(), original = p.selectedKey(), opener = p.row();
  p.sandbox.Forecast.savedBudgetCloseDisplay = d => d.sheetSaved ? { start: original } : null;
  assert.equal(await p.refreshInPlace({ ...data(), sheetSaved: true }), true);
  assert.equal(p.selectedKey(), original);
  p.assertClosed();
  assert.notEqual(p.focus(), opener, 'the saved view does not focus the old opener');
  assert.equal(await p.refreshInPlace(data()), true);
  assert.ok(p.row());
  p.assertClosed();
  p.escape();
  assert.notEqual(p.focus(), opener);
});

test('5. a failed sheet redraw unlocks the page', async () => {
  const p = await setup();
  const descriptor = Object.getOwnPropertyDescriptor(p.sheet, 'innerHTML');
  let fail = true;
  Object.defineProperty(p.sheet, 'innerHTML', {
    ...descriptor,
    set(value) {
      if (fail) {
        fail = false;
        throw new Error('invented sheet draw failure');
      }
      descriptor.set(value);
    },
  });
  p.redraw();
  assert.ok(p.errors.some(([message]) => String(message).includes('stack block sheet failed')));
  p.assertClosed();
});

test('5. a failed shell redraw unlocks the page', async () => {
  const p = await setup();
  const query = p.root.querySelector;
  p.root.querySelector = selector => {
    if (selector === '[data-stack-updated]') throw new Error('invented shell draw failure');
    return query(selector);
  };
  p.redraw();
  assert.match(p.root.innerHTML, /data-stack-retry-state/);
  p.assertClosed();
});

test('5. Escape unlocks even if the overlay was already emptied', async () => {
  const p = await setup();
  p.sheet.innerHTML = '';
  p.escape();
  p.assertClosed();
  assert.equal(p.scroll(), OFFSET);
});
