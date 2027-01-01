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
// James stands in when Money does not answer (owner go, Dale, 2026-12-30: "Yes, build it"; docs/MONEY_CHAT_STAND_IN.md). One more
// setting (JAMES_NAME); without it nothing of him exists. He cannot be called: he fetches what waits for him (JAMES_WAITING_PATH;
// a script of his can ask every minute how many there are, JAMES_COUNT_PATH)
// and answers (JAMES_ANSWER_PATH), with a key of his own. Every message has one owner. A yes or no belongs to whoever asked and is
// never handed on, and a yes to one of them ends what the other had asked before (over, below). Both assistants must claim before writing and
// report a confirmed completion; an unanswered or uncertain claim cannot be replaced by another edit authority.
//
// The conversation is held in this process's memory only (MAX_MESSAGES, MAX_AGE_MS) and is gone after a restart.
// Nothing in this file logs, returns or throws a key, an address or a word of a message.
const crypto = require('node:crypto');
const express = require('express');
const { rateCap } = require('./client-timing.js');

const NAMES = Object.freeze({ url: 'MONEY_WEBHOOK_URL', key: 'MONEY_WEBHOOK_KEY', reply: 'MONEY_REPLY_KEY' });
const JAMES_NAME = 'JAMES_CHAT_KEY';
const ANSWER_PATH = '/money/answer';
const CLAIM_PATH = '/money/claim', JAMES_CLAIM_PATH = '/james/claim';
const JAMES_WAITING_PATH = '/james/waiting';
const JAMES_COUNT_PATH = '/james/count';
const JAMES_ANSWER_PATH = '/james/answer';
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
const MONEY_SILENT_MS = 3 * 60 * 1000;   // accepted by Money and nothing came back: from here on it is James's
const JAMES_FIRST_MS = 30 * 60 * 1000;   // so long new messages go to James at once; then Money is tried again
const JAMES_AGAIN_MS = 10 * 60 * 1000;   // fetched and not answered for so long: it is counted as waiting again
const JAMES_LIMIT_MS = 30 * 60 * 1000;   // so long one waits for James to come, and from then so long for his answer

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
// James's key, or null without him. One that cannot be used is no key: Money's chat goes on alone.
function readJames(env) {
  if (typeof env[JAMES_NAME] !== 'string' || !env[JAMES_NAME]) return null;
  if (usableKey(env, JAMES_NAME, 32)) return env[JAMES_NAME];
  console.error('money chat: the stand-in is off: its setting is not usable');
  return null;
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
  if (!record(body) || !onlyKeys(body, ['id', 'text', 'completed']) || typeof body.id !== 'string'
    || (body.completed !== undefined && typeof body.completed !== 'boolean')) return null;
  const text = plain(body.text);
  return text && text.length <= MAX_ANSWER ? { id: body.id, text, ...(body.completed === true && { completed: true }) } : null;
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
function createConversation(clock, standIn = false) {
  const run = crypto.randomBytes(8).toString('hex'); // another run is another conversation: the page then stops waiting
  let list = [], version = 0, pruned = 0;
  // One edit authority for this running conversation. A lost reply or uncertain write does not free it.
  let activeClaim = null;
  // A question is grounded in what its assistant could read when it received
  // the request. After a claimed outcome, that reading is no longer a fresh
  // basis for an edit. Use an epoch, not the possibly equal wall-clock times.
  let claimEpoch = 0;
  function nextClaimEpoch() {
    claimEpoch += 1;
    // Do not deliver (or keep a queue waiting behind) named approvals of an
    // earlier reading after an edit's outcome. Neither wording nor amount
    // is a reliable identity for a change; a new question is required.
    for (const m of list) if (m.yes && m.asked && !m.claimed
      && (WAITS.has(m.state) || m.state === 'held')) {
      m.state = 'changed'; version += 1;
    }
  }
  let silentUntil = -Infinity, heard = -Infinity; // Money: how long it counts as silent, and when it last said anything
  const prune = () => {
    if (standIn) look();
    const oldest = clock() - MAX_AGE_MS;
    // Expiry is the existing conversation age, not the answer/hand-over timeout.
    if (activeClaim && activeClaim.at <= oldest) { activeClaim = null; nextClaimEpoch(); version += 1; }
    // A yes without an answer is not forgotten for the number of messages after it: over() needs it.
    const kept = list.filter(message => message === activeClaim || message.at > oldest).filter((m, i, all) => m === activeClaim || i >= all.length - MAX_MESSAGES || (standIn && m.yes && WAITS.has(m.state)));
    if (kept.length !== list.length) { list = kept; version += 1; pruned += 1; }
  };
  const add = message => { list.push(message); version += 1; prune(); return message; };
  const id = () => 'msg-' + crypto.randomBytes(16).toString('hex');
  const shown = m => (m.who === 'money' ? { id: m.id, who: m.who, to: m.to, text: m.text, ago: clock() - (m.claimOutcomeAt ?? m.at), ...(m.by === 'james' && { by: m.by }), ...(over(m) && { over: true }), ...(m.claimOutcome && { claimOutcome: true }) }
    : { id: m.id, who: m.who, text: m.text, picks: m.picks.map(pick => pick.name), line: m.line, decides: m.decides, state: m.state, nonce: m.nonce, ago: clock() - m.sentAt, ...(m.owner === 'james' && { by: m.owner }), ...(m.overdue && { overdue: true }), ...(m === activeClaim && { claimPending: true }) });
  // Never a yes James has fetched: he could act on it twice.
  const again = m => !m.claimed && (AGAIN.has(m.state) || (m.owner !== 'james' && m.decides && m.state === 'sent' && clock() - m.sentAt >= ASK_AGAIN_MS));
  const underWay = m => m.decides && WAITS.has(m.state) && (m.owner === 'james' ? !m.overdue : clock() - m.sentAt < HOLD_MS);
  const undecided = except => list.some(m => m !== except && m !== activeClaim && m.owner !== 'james' && underWay(m)); // what Money waits for; James takes what comes, in its order
  // Money's questions without an answer: its newest line on a message, and nobody said yes or no to it (line: named, closes: meant).
  const answers = (m, id) => (m.line === id || m.closes === id) && m.state !== 'failed';
  // A Yes that could still be claimed, and so can still be taken back: any one, or the one under this question.
  const revocable = (m, id = null) => standIn && m.yes && !m.claimed && (WAITS.has(m.state) || m.state === 'held') && (id === null || answers(m, id));
  const newest = to => list.findLast(x => x.to === to && !x.late);
  const unanswered = () => list.filter(m => m.who === 'money' && ASKS.test(m.text) && newest(m.to) === m && !over(m) && !list.some(x => answers(x, m.id)));
  const lineOf = id => list.find(m => m.id === id && m.who === 'money');

  // ---- two assistants (standIn); with Money alone nothing below changes anything
  // Late receipts remain visible as text only. Questions previously visible can still become inert.
  // Otherwise: the other assistant has, or may have, a yes that was not done with when this one's writer got the message. That yes can be
  // about the same change, and nobody here can tell. Whoever still wants it asks again, and is asked about the ledger as it is then.
  // A yes that Money had already left unanswered when James got the message does not count (tech lead, 2026-12-30): James has looked at the
  // ledger since, asks for a yes of his own, claims, and looks again before he writes (docs/MONEY_CHAT_STAND_IN.md).
  const leftBy = (y, at) => y.owner === 'money' && y.state !== 'sending' && y.acceptedAt + MONEY_SILENT_MS <= at;
  const over = q => standIn && q.who === 'money' && (!!q.late || q.claimEpoch !== claimEpoch
    || list.some(y => y.yes && y.owner !== q.by && (y.state === 'answered' || WAITS.has(y.state)) && !(y.answeredAt <= q.from) && !leftBy(y, q.from)));
  const lastLine = () => list.findLast(m => m.who === 'money' && !m.late);
  const owners = () => new Set(unanswered().map(q => q.by));
  // Who a yes or no without a named question is for: null when it is none, 'both' when that cannot be told.
  function meantFor(text) {
    const says = SAYS.test(text), stop = STOP.test(text), bare = WORD.test(text), last = lastLine();
    if (!last || !(says || stop)) return null;
    const yes = stop && list.findLast(underWay); // a no after a yes is for whoever has the yes
    if (yes) return yes.owner;
    // Nobody can tell which question it is for, but it is never turned away while an older Yes can still be claimed: it stops that one.
    const unclear = () => (stop && list.findLast(m => revocable(m))?.owner) || 'both';
    if (bare && !stop && over(last)) return 'both'; // it can be meant for a line that no longer counts
    const open = owners();
    if (open.size) return open.size > 1 ? unclear() : [...open][0];
    return bare ? (over(last) ? unclear() : last.by) : null;
  }
  function toJames(m, at = clock()) {
    if (m.state === 'answered') return;
    Object.assign(m, { owner: 'james', queuedAt: at, takenAt: null, overdue: false, state: 'sent' });
    version += 1;
  }
  const forJames = m => m.owner === 'james' && m.state === 'sent' && !m.overdue && (m.takenAt === null || !m.pinned);
  const silent = from => { silentUntil = Math.max(silentUntil, from + JAMES_FIRST_MS); };
  // What time alone has changed. Asked before anything is read or decided, so no timer is needed and none can come too late.
  function look() {
    const now = clock();
    for (const m of list) {
      if (m.who === 'money' || m.owner === 'james' || (m.state !== 'sent' && m.state !== 'maybe') || now - m.acceptedAt < MONEY_SILENT_MS) continue;
      const at = m.acceptedAt + MONEY_SILENT_MS;
      if (heard <= m.acceptedAt) silent(at);
      if (!m.pinned) toJames(m, at);
    }
    for (const m of list) {
      // Held behind a yes that Money does not answer, and never sent to anyone.
      if (now < silentUntil && m.state === 'held' && !m.pinned) toJames(m);
      if (m.owner !== 'james' || m.state !== 'sent' || m.overdue || now - (m.takenAt ?? m.queuedAt) < JAMES_LIMIT_MS) continue;
      // Not fetched: he does not get it any more, so a yes can safely be sent again. Fetched: nobody knows, and he does not get it twice.
      // His rule is not to act on a yes after this time (docs/MONEY_CHAT_STAND_IN.md): what Money asks from here on can be answered.
      if (!m.decides) m.state = 'gone'; else if (m.takenAt === null) m.state = 'failed'; else Object.assign(m, { overdue: true, answeredAt: m.takenAt + JAMES_LIMIT_MS });
      version += 1;
    }
  }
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
      const sent = list.find(m => m.nonce === nonce);
      // A No under a question whose Yes is not claimed yet comes in time, whatever else has happened to that question.
      if (!sent && named !== null && STOP.test(text) && list.some(m => revocable(m, named))) return false;
      if ((!sent || sent.state === 'held') && activeClaim && SAYS.test(text) && (named !== null || unanswered().length)) return true;
      if (standIn && !sent && named === null && meantFor(text) === 'both') return true;
      const line = named ?? sent?.line ?? (sent && WORD.test(sent.text) ? sent.closes : null); // a bare ok sent again, too
      // A typed yes when the only question already has its yes or no, and Money is still at it: the second one, like a second tap.
      if (!sent && line === null && WORD.test(text) && !STOP.test(text) && !unanswered().length && list.some(underWay)) return true;
      if (line === null) return false;
      if (sent && !again(sent) && sent.state !== 'held') return false; // the same tap once more: say() hands back what became of it
      const asked = lineOf(line);
      return !asked || newest(asked.to) !== asked || over(asked)
        || list.some(m => m !== sent && answers(m, line) && !(standIn && STOP.test(text) && m.yes && m.state === 'changed')); // a Yes taken back does not stand in the way of its No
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
      // Whose it is. A yes or no stays with whoever asked (pinned), everything else goes to Money, and to James while Money is silent.
      const meant = standIn ? (line !== null ? lineOf(line).by : meantFor(text)) : null, pinned = meant !== null;
      const owner = meant || (standIn && clock() < silentUntil ? 'james' : 'money');
      const yes = pinned && !STOP.test(text) && (line !== null || asked.length > 0); // an ok to "Done." is none
      // From a yes to James on, what Money was told before and left unanswered is void here: it is not offered or sent to Money again.
      if (yes && owner === 'james') for (const m of list) if (m.yes && m.owner === 'money' && WAITS.has(m.state)) this.settle(m, 'changed');
      // A No takes back an unclaimed Yes even if either assistant already has
      // its message: a tapped one the Yes under its own question, a typed one
      // that names no question every open Yes. This and claim() are
      // synchronous. A permit already claimed cannot be revoked here; keep
      // its lock until outcome.
      if (STOP.test(text)) for (const m of list) if (revocable(m, line)) this.settle(m, 'changed');
      return { message: add({ id: id(), who, text, picks, nonce, line, closes, decides, owner, pinned, yes, sentAt: clock(), asked: line && { to: lineOf(line).to, text: lineOf(line).text, claimEpoch: lineOf(line).claimEpoch }, state: 'sending', at: clock() }), known: false };
    },
    again, toJames,
    // Money surely does not have it: James does, unless it is a yes or no.
    refused(message) {
      if (!standIn || message.state === 'answered') return;
      silent(clock());
      if (!message.pinned) toJames(message);
    },
    // What James fetches. A yes or no he gets once, whatever becomes of the reply. Anything else he gets until he has answered it: he
    // can only ask about it, and only his newest question on it counts.
    waiting() {
      prune();
      const now = list.filter(forJames);
      for (const m of now) {
        if (m.takenAt == null) { m.takenAt = clock(); m.takenClaimEpoch = claimEpoch; }
        m.givenAt = clock();
      }
      return now;
    },
    // How many of them are worth a visit. Not those he has just fetched: he would be started again while he works on them. Takes nothing.
    count() {
      prune();
      return list.filter(m => forJames(m) && (m.takenAt === null || clock() - m.givenAt >= JAMES_AGAIN_MS)).length;
    },
    // Has this new message to wait? Behind a yes or no without an answer, and behind everything that waits already.
    behind: message => undecided(message) || list.some(m => m !== message && m.state === 'held'),
    sending(message) {
      if (message.sentClaimEpoch == null || message.state === 'failed') message.sentClaimEpoch = claimEpoch;
      message.sentAt = clock(); this.settle(message, 'sending');
    },
    // The first message that waits, once nothing stands before it any more.
    nextHeld() { prune(); return undecided() ? undefined : list.find(m => m.state === 'held'); },
    settle(message, state) {
      if (message.state === 'answered' || (standIn && message.state === 'changed')) return;
      message.state = state;
      // From the first time Money took it, for a yes from the last: that one can be asked again.
      if (state === 'sent' || state === 'maybe') message.acceptedAt = message.pinned ? clock() : message.acceptedAt ?? clock();
      version += 1;
    },
    // A named, affirmative, delivered Yes grants at most one edit. No await between checking and claiming.
    claim(to, by) {
      prune();
      const m = list.find(x => x.id === to && x.who !== 'money');
      if (!standIn || activeClaim || !m || m.claimed || m.owner !== by || !m.asked || !ASKS.test(m.asked.text)
        || m.asked.claimEpoch !== claimEpoch
        || !WORD.test(m.text) || !SAYS.test(m.text) || !WAITS.has(m.state) || m.overdue
        || (by === 'money' ? !m.wasSent : m.takenAt == null)) return false;
      m.claimed = true;
      activeClaim = m;
      version += 1;
      return true;
    },
    // True when the answer is taken (also when the very same one came before), false when there is nothing it can answer.
    // James answers only what he has fetched, Money only what was sent to it.
    answer({ id: to, text, completed }, by = 'money') {
      prune();
      const asked = list.find(m => m.id === to && m.who !== 'money');
      // Money alone has exactly main's ordinary answer contract, no claim fields.
      if (!standIn) {
        if (!asked || completed || by !== 'money') return false;
        const earlier = list.filter(m => m.to === to);
        if (earlier.some(m => m.text === text)) return true;
        if (earlier.length >= MAX_ANSWERS_EACH) return false;
        asked.state = 'answered';
        add({ id: id(), who: 'money', to, text, at: clock() });
        return true;
      }
      if (!asked || (by === 'james' ? asked.owner !== by || typeof asked.takenAt !== 'number' : asked.owner !== by && !asked.wasSent)) return false;
      const finishing = completed && activeClaim === asked && asked.owner === by;
      if (completed) {
        if (finishing) { activeClaim = null; asked.claimDone = true; nextClaimEpoch(); version += 1; }
        else if (!asked.claimDone || asked.owner !== by) return false;
      }
      const earlier = list.filter(m => m.to === to && m.by === by);
      const repeated = earlier.find(m => m.text === text);
      if (repeated) {
        if (finishing) { asked.state = 'answered'; asked.overdue = false; asked.answeredAt ??= clock(); repeated.claimOutcome = true; repeated.claimOutcomeAt = clock(); }
        return true;
      }
      // Ordinary parts retain the existing limit. A definite claimed outcome must
      // still be visible if the progress limit was reached. A replay cannot add more.
      if (earlier.length >= MAX_ANSWERS_EACH && !finishing) return completed === true;
      // Text can arrive late or after the previous question was answered. It can
      // never replace a live question or grant another Yes on the same request.
      const late = asked.owner !== by || asked.state === 'gone' || asked.state === 'changed' || asked.overdue;
      const inert = late || (standIn && (asked.claimed || earlier.some(q => !q.late && list.some(m => answers(m, q.id)))));
      if (by === 'money') heard = clock();
      if (!late || (asked.owner === by && asked.state !== 'changed' && (finishing || asked.overdue || asked.state === 'gone'))) {
        if (!standIn || asked.answeredAt == null || asked.overdue) asked.answeredAt = clock(); asked.state = 'answered'; asked.overdue = false;
      }
      add({ id: id(), who: 'money', by, late: inert, ...(finishing && { claimOutcome: true }), from: by === 'james' ? asked.takenAt : asked.at,
        claimEpoch: by === 'james' ? asked.takenClaimEpoch : asked.sentClaimEpoch, to, text, at: clock() });
      return true;
    },
    read(seen) {
      prune();
      const mark = run + '.' + version + '.' + pruned;
      return seen === mark ? null : { mark, messages: list.map(shown), ...(activeClaim && { claimOpen: true }) };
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
async function send(settings, message, claimRequired) {
  try { const status = await deliver(settings, message, claimRequired); return status === 200 ? 'sent' : REFUSED.has(status) ? 'failed' : 'maybe'; } catch (error) { return NO_CONNECTION.test(error?.cause?.code) ? 'failed' : 'maybe'; }
}
// What an assistant is told of a message, Money and James alike.
const told = (message, claimRequired) => ({ id: message.id, from: PEOPLE[message.who], text: message.text, answering: message.asked ? message.asked.to : null, question: message.asked ? message.asked.text : null, selected: message.picks, ...(claimRequired && { claimRequired: true }) });
async function deliver(settings, message, claimRequired) {
  const response = await globalThis.fetch(settings.url, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    headers: { authorization: 'Bearer ' + settings.key, 'content-type': 'application/json' },
    body: JSON.stringify(told(message, claimRequired)),
  });
  try { response.body?.cancel().catch(() => {}); } catch { /* nothing to read */ }
  return response.status;
}

function create({ env, clock = Date.now } = {}) {
  const settings = readSettings(env || {});
  const on = settings.status === 'on';
  if (settings.status === 'unusable') console.error('money chat is off: its settings are not usable');
  const james = on ? readJames(env) : null;
  const conversation = on ? createConversation(clock, !!james) : null;
  // One message to Money and what became of it. A worse outcome of a second try says nothing about the first one.
  async function go(message) {
    if (message.owner === 'james') { message.sentAt = clock(); return conversation.toJames(message); }
    const before = message.state;
    message.wasSent = true;
    conversation.sending(message);
    let state = await send(settings, message, !!james);
    if (state !== 'sent') { try { console.log(JSON.stringify({ type: 'money-chat', outcome: 'not-delivered', surely: state === 'failed' })); } catch { /* diagnostics only */ } }
    if (before === 'sent' || (before === 'maybe' && state === 'failed')) state = before;
    conversation.settle(message, state);
    if (state === 'failed') conversation.refused(message);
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
    takeAnswers(app, ANSWER_PATH, settings.reply, 'money');
    if (!james) return;
    takeClaims(app, CLAIM_PATH, settings.reply, 'money');
    takeAnswers(app, JAMES_ANSWER_PATH, james, 'james');
    takeClaims(app, JAMES_CLAIM_PATH, james, 'james');
    const expected = digest(james);
    // Each with an allowance of its own: counting never uses up the fetching.
    for (const [path, read] of [[JAMES_WAITING_PATH, () => ({ messages: conversation.waiting().map(m => told(m, true)) })], [JAMES_COUNT_PATH, conversation.count]]) {
      const allow = rateCap({ limit: 600, windowMs: WINDOW_MS, clock });
      app.get(path, (req, res, next) => {
        // Express answers a HEAD here as well, without the body: a yes would count as fetched and nobody would have it.
        if (req.method !== 'GET' || !rightKey(req, expected)) return next();
        if (!allow('james')) return refuse(res);
        // Written out by hand: no ETag, so never an empty 304 in place of a message.
        return res.status(200).set('Cache-Control', 'no-store').type('application/json').end(JSON.stringify(read()));
      });
    }
  }
  function takeClaims(app, path, key, by) {
    const expected = digest(key);
    const allow = rateCap({ limit: 600, windowMs: WINDOW_MS, clock });
    app.post(path, (req, res, next) => {
      if (!rightKey(req, expected)) return next();
      if (!allow(by)) return refuse(res);
      return withBody(req, res, body => {
        if (!record(body) || Object.keys(body).length !== 1 || typeof body.id !== 'string' || !MESSAGE_ID.test(body.id)) return refuse(res);
        if (!conversation.claim(body.id, by)) return refuse(res);
        void release();
        return res.json({ status: 'ok' });
      });
    });
  }
  function takeAnswers(app, path, key, by) {
    const expected = digest(key);
    const allow = rateCap({ limit: 600, windowMs: WINDOW_MS, clock });
    app.post(path, (req, res, next) => {
      if (!rightKey(req, expected)) return next();
      if (!allow(by)) return refuse(res);
      return withBody(req, res, body => {
        const answer = readAnswer(body);
        if (!james && body && Object.hasOwn(body, 'completed')) return refuse(res);
        if (!answer || !conversation.answer(answer, by)) return refuse(res);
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
      if (message.owner !== 'james' && (!known || message.state === 'failed') && (message.line !== null || !STOP.test(message.text)) && (releasing || conversation.behind(message))) {
        conversation.settle(message, 'held');
        if (STOP.test(message.text)) void release(); // it can have taken back the very Yes that the others waited for
      }
      else if (!known || conversation.again(message)) await go(message);
      if (!res.destroyed) res.json({ message: conversation.shown(message), mark: conversation.mark() });
    }));
  }

  // public/index.html names the script (so every page guard reads it); without the settings the household is never sent it.
  const page = html => (on ? html.replace('</head>', ON_MARK + '\n</head>') : html.replace(SCRIPT_LINE, ''));

  return Object.freeze({ on, mountAnswer, mountPage, page });
}

module.exports = { create, readSettings, readMessage, readAnswer, NAMES, JAMES_NAME, ANSWER_PATH, CLAIM_PATH, JAMES_CLAIM_PATH, JAMES_WAITING_PATH, JAMES_COUNT_PATH, JAMES_ANSWER_PATH, MESSAGES_PATH, SCRIPT_LINE, ON_MARK,
  MAX_MESSAGES, MAX_AGE_MS, MAX_TEXT, MAX_ANSWER, MAX_ANSWERS_EACH, MAX_PICKS, SEND_TIMEOUT_MS, ASK_AGAIN_MS, HOLD_MS,
  MONEY_SILENT_MS, JAMES_FIRST_MS, JAMES_AGAIN_MS, JAMES_LIMIT_MS };
