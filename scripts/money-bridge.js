'use strict';
// The chat with Money (owner go, Dale, 2026-12-29: "Yes, build it"): the server's half.
//
//   out   the signed-in page posts a message here, and this server hands it to Money's webhook;
//   back  Money posts its answer to ANSWER_PATH with a key of its own;
//   page  the signed-in page asks for the conversation (MESSAGES_PATH).
//
// Three settings, from the environment only (NAMES). If one is missing, or one cannot be used, the feature does not exist:
// no address is mounted and the page is sent without its script. server.js holds the only hooks (create, mountAnswer
// before the session gate, mountPage behind it, page).
//
// What leaves Atlas: the message id, who writes, the text; with a tapped Yes or No the line of Money's it answers, word for
// word, and the id of the message that line belonged to (both null for everything typed); and for each picked thing only what the page shows of it (name,
// date, amount, budget row) with the page's own row reference. No reading, balance or session goes out, and nothing here can
// ask for one: this module is handed the environment and the session's opaque name, never the data.
//
// What comes in is an answer to a message this process knows, as plain text, and nothing else. It can read nothing back.
// Atlas writes nothing to Lunch Money here: Money keeps the ledger and asks for its own yes, which is the next message.
//
// The conversation is held in this process's memory only (MAX_MESSAGES, MAX_AGE_MS) and is gone after a restart.
// Nothing in this file logs, returns or throws a key, an address or a word of a message.
const crypto = require('node:crypto');
const express = require('express');
const { rateCap } = require('./client-timing.js');

const NAMES = Object.freeze({ url: 'MONEY_WEBHOOK_URL', key: 'MONEY_WEBHOOK_KEY', reply: 'MONEY_REPLY_KEY' });
const ANSWER_PATH = '/money/answer';
const MESSAGES_PATH = '/money/messages';
const SCRIPT_LINE = /<script src="\/money-bot\.js"><\/script>\r?\n/;
const ON_MARK = '<meta name="atlas-money" content="on">';

const MAX_MESSAGES = 60;
const MAX_AGE_MS = 48 * 3600 * 1000;
const MAX_TEXT = 500;            // what a person types
const MAX_ANSWER = 3000;         // what Money answers
const MAX_ANSWERS_EACH = 5;      // Money may answer one message in a few parts, never without end
const MAX_PICKS = 12;
const SEND_TIMEOUT_MS = 8000;
const BODY_LIMIT = '16kb';
const WINDOW_MS = 10 * 60 * 1000;

const PEOPLE = Object.freeze({ dale: 'Dale', amanda: 'Amanda' });
// The printed fields a picked thing may carry, each with its longest length.
const PICK_FIELDS = Object.freeze({ name: 80, date: 40, amount: 40, row: 80 });
const PICK_KINDS = new Set(['purchase', 'budget row', 'bill', 'mortgage', 'savings goal', 'credit card', 'card', 'line']);
const MESSAGE_ID = /^msg-[0-9a-f]{32}$/;
const PICK_REF = /^(?:bill|mortgage|budget|savings|card):[\w@:.-]{1,100}$/;

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.getPrototypeOf(value) === Object.prototype;
const onlyKeys = (value, allowed) => Object.keys(value).every(key => allowed.includes(key));
// Plain text: line breaks stay, every other control character and the invisible direction marks go.
const plain = value => (typeof value === 'string'
  ? value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').trim() : null);
const oneLine = value => { const text = plain(value); return text === null ? null : text.replace(/\s+/g, ' '); };

// ------------------------------------------------------------ settings
// A key is long, printable, without spaces, not one repeated character, and not any other setting's value.
function usableKey(env, name, minimum) {
  const value = env[name];
  return typeof value === 'string' && value.length >= minimum && value.length <= 512 && /^[\x21-\x7e]+$/.test(value)
    && new Set(value).size >= 10
    && !Object.entries(env).some(([other, held]) => other !== name && held === value);
}
function usableUrl(value) {
  if (typeof value !== 'string' || value !== value.trim()) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash;
  } catch { return false; }
}
// 'off': nothing set (or not all of them). 'unusable': all three set, but one cannot be used. 'on'.
function readSettings(env) {
  if (!Object.values(NAMES).every(name => typeof env[name] === 'string' && env[name])) return { status: 'off' };
  if (!usableUrl(env[NAMES.url]) || !usableKey(env, NAMES.key, 16) || !usableKey(env, NAMES.reply, 32)) return { status: 'unusable' };
  return { status: 'on', url: env[NAMES.url], key: env[NAMES.key], reply: env[NAMES.reply] };
}

// Constant time, and of one length whatever was sent.
const digest = value => crypto.createHash('sha256').update(value).digest();
function rightKey(req, expected) {
  const match = /^Bearer\s+(\S+)$/.exec(req.get('authorization') || '');
  return crypto.timingSafeEqual(digest(match ? match[1] : ''), expected) && !!match;
}

// ------------------------------------------------------------ what a page may send
function readPick(value) {
  if (!record(value) || !onlyKeys(value, ['kind', 'ref', ...Object.keys(PICK_FIELDS)]) || !PICK_KINDS.has(value.kind)) return null;
  const pick = { kind: value.kind };
  for (const [field, longest] of Object.entries(PICK_FIELDS)) {
    if (value[field] === undefined) continue;
    const text = oneLine(value[field]);
    if (!text || text.length > longest) return null;
    pick[field] = text;
  }
  if (!pick.name) return null;
  if (value.ref !== undefined) {
    if (typeof value.ref !== 'string' || !PICK_REF.test(value.ref)) return null;
    pick.ref = value.ref;
  }
  return pick;
}
function readMessage(body) {
  if (!record(body) || !onlyKeys(body, ['who', 'text', 'picks', 'nonce', 'line', 'retryMark', 'retryId'])) return null;
  if (!Object.hasOwn(PEOPLE, body.who) || typeof body.nonce !== 'string' || !/^[0-9a-f]{32}$/.test(body.nonce)) return null;
  const text = plain(body.text);
  if (!text || text.length > MAX_TEXT) return null;
  if (!Array.isArray(body.picks) || body.picks.length > MAX_PICKS) return null;
  const line = body.line ?? null; // Money's own line a tapped Yes or No stands under
  if (line !== null && (typeof line !== 'string' || !MESSAGE_ID.test(line))) return null;
  const retryMark = body.retryMark ?? null, retryId = body.retryId ?? null;
  if (retryMark !== null && (typeof retryMark !== 'string' || !/^[0-9a-f]{16}\.\d{1,15}(?:\.\d{1,15})?$/.test(retryMark))) return null;
  if (retryId !== null && (!retryMark || typeof retryId !== 'string' || !MESSAGE_ID.test(retryId))) return null;
  const picks = body.picks.map(readPick);
  return picks.includes(null) ? null : { who: body.who, text, picks, nonce: body.nonce, line, retryMark, retryId };
}
function readAnswer(body) {
  if (!record(body) || Object.keys(body).length !== 2 || typeof body.id !== 'string') return null;
  const text = plain(body.text);
  return text && text.length <= MAX_ANSWER ? { id: body.id, text } : null;
}

// ------------------------------------------------------------ the conversation, in memory
const AGAIN = new Set(['failed', 'maybe']); // what may be sent once more, as the same message with the same id
const ASK_AGAIN_MS = 60 * 1000;  // so may a delivered yes or no that has had no answer for this long
// Money works on one message at a time and lets go of a yes when the next message comes in (seen live, 2026-12-29). So while a
// yes or a no is unanswered, what is written after it, on any phone, waits here and goes out in its order when the answer has come,
// when the yes surely failed, or after HOLD_MS.
const HOLD_MS = 5 * 60 * 1000;
const WAITS = new Set(['sending', 'sent', 'maybe']);
const WORD = /^(?:y|yes|yep|yeah|yup|ok|okay|sure|do it|go ahead|please do|no|nope|nah)[\s.!]*$/i;
const STOP = /^(?:no|nope|nah|not that one|stop|cancel|leave it|wait|hold on|dont|don['\u2019]t)\b/i; // a typed no after a yes is meant to overtake it
// How a typed yes or no begins (the page's SAYS): it closes the one question that is open, whatever follows.
const SAYS = /^(?:y|yes|yep|yeah|yup|ok|okay|sure|do it|go ahead|please do)\b/i;
const ASKS = /(?:^|\s)OK\?$/;
function createConversation(clock) {
  const run = crypto.randomBytes(8).toString('hex'); // another run is another conversation: the page then stops waiting
  let list = [], version = 0, pruned = 0;
  const prune = () => {
    const oldest = clock() - MAX_AGE_MS;
    const kept = list.filter(message => message.at > oldest).slice(-MAX_MESSAGES);
    if (kept.length !== list.length) { list = kept; version += 1; pruned += 1; }
  };
  const add = message => { list.push(message); version += 1; prune(); return message; };
  const id = () => 'msg-' + crypto.randomBytes(16).toString('hex');
  const shown = m => (m.who === 'money' ? { id: m.id, who: m.who, to: m.to, text: m.text, ago: clock() - m.at }
    : { id: m.id, who: m.who, text: m.text, picks: m.picks.map(pick => pick.name), line: m.line, decides: m.decides, state: m.state, nonce: m.nonce, ago: clock() - m.sentAt });
  const again = m => AGAIN.has(m.state) || (m.decides && m.state === 'sent' && clock() - m.sentAt >= ASK_AGAIN_MS);
  const undecided = except => list.some(m => m !== except && m.decides && WAITS.has(m.state) && clock() - m.sentAt < HOLD_MS);
  // Money's questions without an answer: its newest line on a message, and nobody said yes or no to it (line: named, closes: meant).
  const answers = (m, id) => (m.line === id || m.closes === id) && m.state !== 'failed';
  const unanswered = () => list.filter(m => m.who === 'money' && ASKS.test(m.text) && list.findLast(x => x.to === m.to) === m && !list.some(x => answers(x, m.id)));
  const lineOf = id => list.find(m => m.id === id && m.who === 'money');
  return {
    mark() { prune(); return run + '.' + version + '.' + pruned; },
    // A retained nonce always identifies the same message. If it has not
    // appeared yet, only this same, unpruned conversation can admit it safely.
    retryValid({ retryMark, retryId, nonce }) {
      if (retryMark === null) return true; // a first send
      this.mark();
      const [priorRun, priorVersion, priorPruned] = retryMark.split('.');
      if (priorRun !== run || Number(priorVersion) > version) return false;
      const known = list.find(m => m.nonce === nonce);
      if (retryId !== null) return known?.id === retryId;
      return !!known || priorPruned !== undefined && Number(priorPruned) === pruned;
    },
    // The one place that decides whether a tapped Yes or No still counts, for every phone: the line has to be here, it has to be
    // Money's newest word on that message, and no other answer to it may be delivered, perhaps delivered or on its way. Only one
    // that surely failed does not count.
    // Nothing is awaited between this and say(), so of two answers at once exactly one passes.
    outdated({ line: named, nonce, text }) {
      prune();
      const sent = list.find(m => m.nonce === nonce), line = named ?? sent?.line ?? (sent && WORD.test(sent.text) ? sent.closes : null); // a bare ok sent again, too
      // A typed yes when the only question already has its yes or no, and Money is still at it: the second one, like a second tap.
      if (!sent && line === null && WORD.test(text) && !STOP.test(text) && !unanswered().length && undecided()) return true;
      if (line === null) return false;
      if (sent && !again(sent) && sent.state !== 'held') return false; // the same tap once more: say() hands back what became of it
      const asked = lineOf(line);
      return !asked || list.findLast(m => m.to === asked.to) !== asked || list.some(m => m !== sent && answers(m, line));
    },
    say({ who, text, picks, nonce, line }) {
      prune();
      // The same message sent again (a phone that lost the reply): the one that is here, never a second one.
      const known = list.find(m => m.nonce === nonce);
      if (known) return { message: known, known: true };
      // Only the page names the question a yes or no answers (line), for only the page knows what its writer had in sight: an "ok" can be
      // meant for something this server never heard of. Without a name a typed one is an ordinary message; it does close the one
      // question that is open, so that a yes from the other phone comes second.
      const asked = unanswered(), only = asked.length === 1 ? asked[0] : null, word = WORD.test(text);
      const closes = line === null && only && (word || STOP.test(text) || SAYS.test(text)) ? only.id : null;
      const decides = line !== null || (word && asked.length > 0);
      return { message: add({ id: id(), who, text, picks, nonce, line, closes, decides, sentAt: clock(), asked: line && { to: lineOf(line).to, text: lineOf(line).text }, state: 'sending', at: clock() }), known: false };
    },
    again,
    // Has this new message to wait? Behind a yes or no without an answer, and behind everything that waits already.
    behind: message => undecided(message) || list.some(m => m !== message && m.state === 'held'),
    sending(message) { message.sentAt = clock(); this.settle(message, 'sending'); },
    // The first message that waits, once nothing stands before it any more.
    nextHeld() { prune(); return undecided() ? undefined : list.find(m => m.state === 'held'); },
    settle(message, state) {
      if (message.state === 'answered') return;
      message.state = state;
      version += 1;
    },
    // True when the answer is taken (also when the very same one came before), false when there is nothing it can answer.
    answer({ id: to, text }) {
      prune();
      const asked = list.find(m => m.id === to && m.who !== 'money');
      if (!asked) return false;
      const earlier = list.filter(m => m.to === to);
      if (earlier.some(m => m.text === text)) return true;
      if (earlier.length >= MAX_ANSWERS_EACH) return false;
      asked.state = 'answered';
      add({ id: id(), who: 'money', to, text, at: clock() });
      return true;
    },
    read(seen) {
      prune();
      const mark = run + '.' + version + '.' + pruned;
      return seen === mark ? null : { mark, messages: list.map(shown) };
    },
    shown,
  };
}

// ------------------------------------------------------------ out: Money's webhook
// 'sent' only for a 200. 'failed' only when Money surely does not have it: a reply that turns the message away unread (REFUSED), or no
// connection at all. Anything else is 'maybe', because Money can have it and act on it: no reply in time, a connection lost on the
// way, a 202, a redirect, an error of the server behind it.
// The address is https (readSettings), a redirect is not followed, the reply's body is never read.
const NO_CONNECTION = /^(?:ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|UND_ERR_CONNECT_TIMEOUT|CERT_\w+|ERR_TLS_CERT_\w+|DEPTH_ZERO_\w+|SELF_SIGNED_\w+|UNABLE_TO_\w+)$/;
const REFUSED = new Set([401, 403, 404]);
async function send(settings, message) {
  try { const status = await deliver(settings, message); return status === 200 ? 'sent' : REFUSED.has(status) ? 'failed' : 'maybe'; } catch (error) { return NO_CONNECTION.test(error?.cause?.code) ? 'failed' : 'maybe'; }
}
async function deliver(settings, message) {
  const response = await globalThis.fetch(settings.url, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    headers: { authorization: 'Bearer ' + settings.key, 'content-type': 'application/json' },
    body: JSON.stringify({ id: message.id, from: PEOPLE[message.who], text: message.text, answering: message.asked ? message.asked.to : null, question: message.asked ? message.asked.text : null, selected: message.picks }),
  });
  try { response.body?.cancel().catch(() => {}); } catch { /* nothing to read */ }
  return response.status;
}

function create({ env, clock = Date.now } = {}) {
  const settings = readSettings(env || {});
  const on = settings.status === 'on';
  if (settings.status === 'unusable') console.error('money chat is off: its settings are not usable');
  const conversation = on ? createConversation(clock) : null;
  // One message to Money and what became of it. A worse outcome of a second try says nothing about the first one.
  async function go(message) {
    const before = message.state;
    conversation.sending(message);
    let state = await send(settings, message);
    if (state !== 'sent') { try { console.log(JSON.stringify({ type: 'money-chat', outcome: 'not-delivered', surely: state === 'failed' })); } catch { /* diagnostics only */ } }
    if (before === 'sent' || (before === 'maybe' && state === 'failed')) state = before;
    conversation.settle(message, state);
    if (message.decides) { if (state === 'failed') void release(); else setTimeout(release, HOLD_MS + 50).unref(); }
  }
  // What waited goes out one after the other, up to the next yes or no. A held yes whose question has changed meanwhile stays here.
  let releasing = false;
  async function release() {
    if (releasing) return; // the one that runs looks again after each message
    releasing = true;
    try {
      for (let next = conversation.nextHeld(); next; next = conversation.nextHeld()) {
        if (conversation.outdated(next)) conversation.settle(next, 'changed'); else await go(next);
      }
    } finally { releasing = false; }
  }
  const refuse = res => res.status(400).json({ status: 'refused' });
  const json = express.json({ limit: BODY_LIMIT, type: 'application/json', inflate: false, strict: true });
  // The body, or null for anything that is not a small JSON object sent as JSON.
  const withBody = (req, res, use) => json(req, res, error => use(!error && req.is('application/json') ? req.body : null));

  // Before the session gate. Money has no session, so its own key is the whole admission. Anything without that key is
  // handed on untouched and meets exactly what an unknown address meets (the gate's redirect, or the 404 behind it).
  // A wrong key is not counted against its sender: the answer never differs, so there is nothing to learn from trying, and a
  // stranger on the same outgoing address as Money must not be able to lock Money out. The key is at least 32 characters.
  function mountAnswer(app) {
    if (!on) return;
    const expected = digest(settings.reply);
    const allow = rateCap({ limit: 600, windowMs: WINDOW_MS, clock });
    app.post(ANSWER_PATH, (req, res, next) => {
      if (!rightKey(req, expected)) return next();
      if (!allow('money')) return refuse(res);
      return withBody(req, res, body => {
        const answer = readAnswer(body);
        if (!answer || !conversation.answer(answer)) return refuse(res);
        void release();
        return res.json({ status: 'ok' });
      });
    });
  }

  // Behind the session gate. The same-origin rule is the one of scripts/settlement-evidence-http.js: a header of our own
  // (another site's page cannot add it without a CORS grant, and Atlas gives none), the browser's Sec-Fetch-Site, JSON only.
  function mountPage(app, { sessionActor, exclude }) {
    if (!on) return;
    const allowSend = rateCap({ limit: 30, windowMs: WINDOW_MS, clock }), allowAll = rateCap({ limit: 60, windowMs: WINDOW_MS, clock });
    const allowRead = rateCap({ limit: 600, windowMs: WINDOW_MS, clock });
    const actor = req => sessionActor(req) || 'session-legacy';
    const guard = (req, res, next) => {
      exclude(req); // no timing line for a page that asks every few seconds
      if (req.get('X-Atlas-Money') !== 'same-origin'
        || req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin') return res.status(403).json({ status: 'refused' });
      return next();
    };
    app.get(MESSAGES_PATH, guard, (req, res) => {
      if (!allowRead(actor(req))) return res.status(429).json({ status: 'refused' });
      const seen = typeof req.query.seen === 'string' ? req.query.seen : '';
      const news = conversation.read(seen);
      return news ? res.json(news) : res.status(204).end();
    });
    app.post(MESSAGES_PATH, guard, (req, res) => withBody(req, res, async body => {
      const input = readMessage(body);
      if (!input) return refuse(res);
      if (!conversation.retryValid(input)) return res.status(409).json({ status: 'unknown' });
      if (conversation.outdated(input)) return res.status(409).json({ status: 'outdated' });
      if (!allowSend(actor(req)) || !allowAll('all')) return res.status(429).json({ status: 'refused' });
      const { message, known } = conversation.say(input);
      // While what waited is on its way, a new message waits as well: it would reach Money before the one it was written after.
      // A message that surely failed is, sent again, a new one in this.
      if ((!known || message.state === 'failed') && (message.line !== null || !STOP.test(message.text)) && (releasing || conversation.behind(message))) {
        conversation.settle(message, 'held');
      }
      else if (!known || conversation.again(message)) await go(message);
      if (!res.destroyed) res.json({ message: conversation.shown(message), mark: conversation.mark() });
    }));
  }

  // public/index.html names the script (so every page guard reads it); without the settings the household is never sent it.
  const page = html => (on ? html.replace('</head>', ON_MARK + '\n</head>') : html.replace(SCRIPT_LINE, ''));

  return Object.freeze({ on, mountAnswer, mountPage, page });
}

module.exports = { create, readSettings, readMessage, readAnswer, NAMES, ANSWER_PATH, MESSAGES_PATH, SCRIPT_LINE, ON_MARK,
  MAX_MESSAGES, MAX_AGE_MS, MAX_TEXT, MAX_ANSWER, MAX_ANSWERS_EACH, MAX_PICKS, SEND_TIMEOUT_MS, ASK_AGAIN_MS, HOLD_MS };
