'use strict';
// The phone's small widget (owner decision, Dale, 2027-01-01: "Widget 6, everything in brief"): the server's half. The phone's half and how
// to set it up are in docs/widget/.
//
// One address, PATH, answers a few figures of the running pay period to a key that opens nothing else. No setting (NAMES), no address. Without
// the right key it is an unknown address, answered by the session gate behind it. It reads no cookie, starts no reading, writes nothing and
// logs nothing; the only thing it notes is a wrong key, with the counter the sign-in has.
//
// The figures are the page's own. Where the server works out the page's answer (page-answer.js), `read` takes the running period from it, as
// Forecast gave it, and asks the page's own code (public/stack-cards.js, stack-shell.js) what its Budget and Bills cards have left. Nothing is
// worked out when the phone asks: the answer is what was kept then, with the time of its reading.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const PATH = '/widget.json';
const NAMES = Object.freeze(['ATLAS_WIDGET_KEY_1', 'ATLAS_WIDGET_KEY_2']); // one for each phone
const PUBLIC = path.join(__dirname, '..', 'public');
const amount = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);

// ------------------------------------------------------------ beside the page's answer, in its worker
// The page's rules and its cards, without a page.
function pageCards(Forecast) {
  const host = vm.createContext({ window: {}, module: { exports: {} }, Forecast });
  for (const file of ['stack-shell.js', 'stack-cards.js']) vm.runInContext(fs.readFileSync(path.join(PUBLIC, file), 'utf8'), host, { filename: file });
  return { rules: host.window.StackBlocks, cards: host.module.exports };
}
// When the reading on the page was made.
const readAt = data => (data.liveOverlay.retainedRefresh ? data.liveOverlay.retainedRefresh.observedAt : data.liveOverlay.fetchedAt) ?? null;
// The question, and what else decides what the page shows of its answer: that time, and whether the saved periods are there.
const idOf = (data, key) => [key, readAt(data), !!data.periodHistory, data.periodHistoryStatus?.status, data.periodHistoryStatus?.reason].join(' ');

// The running period of `advice` as the page prints it; null for a dash.
function read(Forecast, data, advice) {
  const at = readAt(data), none = { start: null, end: null, nextPayday: null, surplus: null, budgetLeft: null, billsLeft: null, at: null };
  try {
    const view = advice.payPeriodViews.find(row => row?.role === 'active');
    if (!view || !Number.isFinite(Date.parse(at))) return none; // the page shows no picture it cannot date
    const { rules, cards } = pageCards(Forecast), taps = {};
    // What a tap on a card's two amounts turns them to.
    rules.headAmounts = (card, html, tap) => { taps[card] = tap; return html; };
    cards.buildCardsHTML({ data, plan: data.plan, recommendation: advice, selectedPeriodKey: view.start, Forecast });
    const left = tap => {
      const rest = tap && !tap.partial ? rules.leftOf(tap) : null;
      return rest ? amount(rest.word === 'over' ? -rest.amount : rest.amount) : null;
    };
    const surplus = view.stackSummary?.surplus, figure = surplus?.planningEstimate || surplus; // as stack-waterfall.js
    return { start: view.start, end: view.end, nextPayday: Forecast.spendingCycle(data.plan, view.start).nextPayday,
      surplus: rules.unshown(data, [view]).length ? null : amount(figure?.amount), budgetLeft: left(taps.budget), billsLeft: left(taps.bills), at };
  } catch (_) { return none; }
}

// ------------------------------------------------------------ the door
// Long, printable, without spaces, not a few characters repeated, and not the value of any other setting (the other phone's included).
function usable(env, name) {
  const value = env[name];
  return typeof value === 'string' && value.length >= 32 && value.length <= 512 && /^[\x21-\x7e]+$/.test(value) && new Set(value).size >= 10
    && !Object.entries(env).some(([other, held]) => other !== name && held === value);
}
const digest = value => crypto.createHash('sha256').update(value).digest();
// Every key is compared, in constant time and at one length whatever was sent.
function rightKey(header, keys) {
  const match = /^Bearer (\S{1,512})$/.exec(header), sent = digest(match ? match[1] : '');
  let right = false;
  for (const key of keys) right = crypto.timingSafeEqual(sent, key) || right;
  return right && !!match;
}

function create({ env, plan, figures, tooManyAttempts, noteAttempt }) {
  const keys = NAMES.filter(name => usable(env, name)).map(name => digest(env[name]));
  for (const name of NAMES) if (env[name] && !usable(env, name)) console.error('widget: ' + name + ' is not usable and counts as not set');

  // The running period is the one of the household's day now. A period that is over gives it no figure: dashes.
  function answer() {
    const Forecast = require('../public/forecast'), today = Forecast.financialDate(new Date(Date.now()).toISOString());
    const kept = figures();
    if (kept?.start && kept.start <= today && today <= kept.end) {
      const { start, end, surplus, budgetLeft, billsLeft, nextPayday, at } = kept;
      return { start, end, surplus, budgetLeft, billsLeft, nextPayday, at };
    }
    const { start, end, nextPayday } = Forecast.spendingCycle(plan(), today);
    return { start, end, surplus: null, budgetLeft: null, billsLeft: null, nextPayday, at: null };
  }
  function mount(app) {
    if (!keys.length) return;
    app.use((req, res, next) => {
      // This address exactly as it is written: with anything behind it, a key for example, it is an unknown one.
      if (req.originalUrl !== PATH || req.method !== 'GET') return next();
      const sent = req.rawHeaders.filter((name, i) => i % 2 === 0 && name.toLowerCase() === 'authorization').length;
      if (!sent) return next();
      // Counted apart from the sign-in: a phone with a withdrawn key locks nobody out of the page.
      const who = 'widget ' + (req.ip || 'unknown');
      if (tooManyAttempts(who)) return next();
      if (sent !== 1 || !rightKey(req.get('authorization') || '', keys)) { noteAttempt(who); return next(); }
      let body = null;
      try { body = JSON.stringify(answer()); } catch (_) { /* no figure at all, and nothing said of it */ }
      // Written out by hand: no ETag, so never an empty 304.
      return res.status(body ? 200 : 503).set('Cache-Control', 'no-store').type('application/json').end(body || '{}');
    });
  }
  return Object.freeze({ on: keys.length > 0, mount });
}

module.exports = { create, read, idOf, PATH, NAMES };
