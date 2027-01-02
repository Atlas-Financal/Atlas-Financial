'use strict';
// Household financial dashboard — password-gated.
//
// Design notes:
//  * Fails closed. Without SITE_PASSWORD and SESSION_SECRET the server refuses
//    to start, so a misconfigured deploy can never serve the data publicly.
//  * The financial data is served only to an authenticated session. Nothing
//    sensitive sits in the static directory.
//  * Sessions are stateless: an HMAC-signed cookie, so a restart (Render free
//    tier sleeps) does not force a re-login mid-session.
//  * GET /assistant/current remains a dedicated static-Bearer consumer.
//    POST /assistant/mcp is separate again: an OAuth-protected MCP resource
//    exposing the same packet as one read-only tool. Browser, static
//    assistant, and OAuth credentials do not unlock one another.

// Select the demo at process entry, before loading any household composition.
if (require.main === module && process.env.ATLAS_DEMO === '1') {
  require('./scripts/demo-server').start(process.env);
  return;
}

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const SnapshotBalances = require('./scripts/snapshot-balances.js');
const LivePlan = require('./scripts/live-plan.js');
const OpenRows = require('./scripts/period-open-rows');
const ServerLiveRefresh = require('./scripts/server-live-refresh.js');
const LiveRefreshWarmup = require('./scripts/live-refresh-warmup.js');
const SettlementEvidenceServing = require('./scripts/settlement-evidence-serving.js');
// Default-inactive: constructed with NO dependency, so attach() returns
// the served object unchanged and adds no settlement fields.
// Browser-only opt-in composition is separate and application-local; this
// shared consumer path never reads settlement configuration or storage.
const settlementEvidenceServing = SettlementEvidenceServing.createSettlementEvidenceServing();
const Assistant = require('./scripts/assistant-packet.js');
const PacketWorker = require('./scripts/assistant-packet-worker.js');
const RunningBuild = require('./scripts/running-build.js');
const PageAnswer = require('./scripts/page-answer.js');
const LastDisplay = require('./scripts/last-display-store.js');
const Widget = require('./scripts/widget.js');
const AssistantMcp = require('./scripts/assistant-mcp.js');
const LunchMoneyAssistant = require('./scripts/assistant-lunchmoney.js');
const StandingRuntime = require('./scripts/assistant-standing-runtime.js');
const AssistantOAuth = require('./scripts/assistant-oauth.js');
const ResponseCompression = require('./scripts/response-compression.js');
const RequestTiming = require('./scripts/request-timing.js');
const ClientTiming = require('./scripts/client-timing.js');
const MoneyBridge = require('./scripts/money-bridge.js');

const PREACTIVATION_BOOT = Symbol('sealed-preactivation-boot');
const SESSION_REVOCATION = Symbol('composed-session-revocation');
// Boot warm-up (scripts/live-refresh-warmup.js): the application's one starter, called by startServer once listening.
const LIVE_REFRESH_WARMUP = Symbol('live-refresh-warmup');
let processWarmUpStarted = false;
function claimProcessWarmUp() { if (processWarmUpStarted) return false; processWarmUpStarted = true; return true; }
// General construction is history-unknown even without settlement dependencies.
function createApplication(options = {}) {
const environment = options.env || process.env;
const baseSource = options.baseSource;
// #818: captured period history for the browser's /data.json and the assistant's packet (#2810). Read whenever the archive is configured, also
// while ATLAS_PERIOD_HISTORY_CAPTURE holds every write; attach() never throws or waits on the store.
const periodHistoryRead = require('./scripts/period-history-read.js').create({ env: environment,
  onFirstRead() { pageAnswer.prepare(); } }); // an answer made without the saved periods is none to this page's question
const preactivationOnly = options[PREACTIVATION_BOOT] === true;
if (preactivationOnly && Object.hasOwn(options, 'settlement')) throw new TypeError('sealed preactivation rejects settlement dependencies');

const PASSWORD = environment.SITE_PASSWORD;
const SECRET = environment.SESSION_SECRET;
const ASSISTANT_TOKEN = environment.ATLAS_ASSISTANT_TOKEN || '';
const SESSION_HOURS = 24 * 14;
const MCP_OAUTH = AssistantOAuth.readConfig(environment);
const STANDING_CORRECTIONS = StandingRuntime.fromEnv({ resource: MCP_OAUTH.resource?.href });
const lunchMoneyService = LunchMoneyAssistant.createService({ standingCorrections: STANDING_CORRECTIONS });
const lunchMoneyAssistant = {
  ...lunchMoneyService,
  invoke(operation, ...args) {
    const invoke = () => lunchMoneyService.invoke(operation, ...args);
    // Existing writer, unchanged authority/arguments/outcome. Invalidate reads
    // around every attempt, including an ambiguous or rejected provider result.
    return operation === 'apply' || operation === 'applyStanding'
      ? ServerLiveRefresh.withProviderWrite(invoke) : invoke();
  },
};
// Tools, metadata and HTTP step-up share one validated default-off capability.
MCP_OAUTH.standingCorrectionsEnabled = lunchMoneyAssistant.standingEnabled === true;
const MCP_BEARER_AUTH = MCP_OAUTH.configured
  ? AssistantOAuth.createBearerMiddleware(MCP_OAUTH)
  : null;
const MCP_WRITE_STEP_UP = MCP_OAUTH.configured
  ? AssistantOAuth.createWriteStepUp(MCP_OAUTH)
  : null;

if (!PASSWORD || PASSWORD.length < 8) {
  console.error('FATAL: SITE_PASSWORD is not set, or is shorter than 8 characters.');
  process.exit(1);
}
if (!SECRET || SECRET.length < 16) {
  console.error('FATAL: SESSION_SECRET is not set, or is shorter than 16 characters.');
  process.exit(1);
}
function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}
if (ASSISTANT_TOKEN && ASSISTANT_TOKEN.length < Assistant.TOKEN_MIN_LENGTH) {
  console.error('FATAL: ATLAS_ASSISTANT_TOKEN is set but shorter than 32 characters.');
  process.exit(1);
}
if (ASSISTANT_TOKEN && sameSecret(ASSISTANT_TOKEN, PASSWORD)) {
  console.error('FATAL: ATLAS_ASSISTANT_TOKEN must not reuse SITE_PASSWORD.');
  process.exit(1);
}
if (ASSISTANT_TOKEN && sameSecret(ASSISTANT_TOKEN, SECRET)) {
  console.error('FATAL: ATLAS_ASSISTANT_TOKEN must not reuse SESSION_SECRET.');
  process.exit(1);
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // Render terminates TLS in front of us
// Per-request server timing (scripts/request-timing.js): starts every clock,
// logs one closed line only for requests marked authenticated below.
app.use(RequestTiming.start);
const formParser = express.urlencoded({ extended: false, limit: '8kb', inflate: false });
// Compressed request bodies are rejected before any parser runs: this surface
// accepts only uncompressed input, the same refusal the settlement router
// already makes. A malformed compressed stream otherwise reaches body-parser's
// inflater and surfaces through the default error handler as an HTML error
// page (with stack detail outside production) instead of one fixed refusal,
// and a well-formed compressed body is silently decompressed and accepted.
function rejectCompressed(req, res, next) {
  const encoding = req.get('Content-Encoding');
  if (encoding && encoding.trim().toLowerCase() !== 'identity') {
    return res.status(415).json({ status: 'invalid-request' });
  }
  return formParser(req, res, next);
}
app.use((req, res, next) => /^\/settlement(?:\/|$)/i.test(req.path) ? next() : rejectCompressed(req, res, next));

// ---------------------------------------------------------------- security
app.use((req, res, next) => {
  res.set({
    'X-Robots-Tag': 'noindex, nofollow, noarchive, nosnippet',
    'Cache-Control': 'no-store, max-age=0',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'Content-Security-Policy':
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
      "font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  });
  next();
});

app.get('/robots.txt', (_req, res) => res.type('text/plain').send('User-agent: *\nDisallow: /\n'));

// ---------------------------------------------------------------- sessions
function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  return `${body}.${mac}`;
}
function verify(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const expected = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (!payload.exp || Date.now() > payload.exp) return null;
    return payload;
  } catch { return null; }
}
function readCookie(req, name) {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() !== name) continue;
    // An undecodable value (for example `hfd_session=%`) is not a session:
    // fail closed to "no cookie" rather than throwing a 500 from the gate.
    try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return null; }
  }
  return null;
}
function authed(req) {
  return verify(readCookie(req, 'hfd_session')) !== null;
}
// FOUNDATION - NOT COMPLETION: available only from this signed login, never
// from a caller-supplied actor or an expiry-only legacy cookie. This is not
// person identity, settlement authorization, or permission to read old receipts.
// Every settlement consumer additionally requires the trusted household policy.
function sessionActor(req) {
  let token;
  try { token = readCookie(req, 'hfd_session'); } catch { return null; }
  if (typeof token !== 'string' || token.split('.').length !== 2) return null;
  const payload = verify(token);
  if (!payload || !Number.isSafeInteger(payload.exp)
      || typeof payload.sid !== 'string' || !/^[0-9a-f]{64}$/.test(payload.sid)) return null;
  return `session-${payload.sid}`;
}
// The recovery final authority's private session view: the same
// HMAC-verified payload sessionActor trusts, projected to exactly what
// the final decision may see — the session actor, the DIGEST of the
// session id (never the id itself), and the verified expiry. A legacy
// expiry-only cookie supplies no recovery authority here either. Built
// only inside this module; the settlement seam receives it as an opaque
// capability and the controller never sees it.
function sessionAuthority(req) {
  let token;
  try { token = readCookie(req, 'hfd_session'); } catch { return null; }
  if (typeof token !== 'string' || token.split('.').length !== 2) return null;
  const payload = verify(token);
  if (!payload || !Number.isSafeInteger(payload.exp)
      || typeof payload.sid !== 'string' || !/^[0-9a-f]{64}$/.test(payload.sid)) return null;
  return Object.freeze({ actorId: `session-${payload.sid}`,
    sidDigest: crypto.createHash('sha256').update(payload.sid).digest('hex'),
    expiresAt: payload.exp });
}
function assistantConfigured() {
  return Assistant.tokenConfigured({ ATLAS_ASSISTANT_TOKEN: ASSISTANT_TOKEN });
}
function readBearer(req) {
  const header = req.get('authorization') || '';
  const match = /^Bearer\s+(\S+)$/.exec(header);
  return match ? match[1] : null;
}
function assistantAuthed(req) {
  if (!assistantConfigured()) return false;
  const suppliedRaw = readBearer(req);
  if (typeof suppliedRaw !== 'string') return false;
  const supplied = Buffer.from(suppliedRaw);
  const actual = Buffer.from(ASSISTANT_TOKEN);
  if (supplied.length !== actual.length) return false;
  return crypto.timingSafeEqual(supplied, actual);
}
function assistantHttpGuard(req, res) {
  const ip = req.ip || 'unknown';
  if (!assistantConfigured()) {
    res.status(503).json({ error: 'assistant unavailable' });
    return true;
  }
  if (tooManyAttempts(ip)) {
    res.status(429).json({ error: 'too many attempts' });
    return true;
  }
  if (!assistantAuthed(req)) {
    noteAttempt(ip);
    assistantUnauthorized(res);
    return true;
  }
  return false;
}
async function buildCurrentAssistantPacket(req, res) {
  // One heavy job at a time (#2805): during a save the last packet answers, dated, and no reading begins.
  const kept = await PacketWorker.duringSave();
  if (kept) return kept;
  // Capture the serve lifecycle result so the packet can publish its bounded
  // source-check receipt (metadata.sourceCheck). attemptedAt is the serve
  // COMPLETION time — when this read's serve settled — never the provider
  // fetch start; the check's own checkedAt carries the evidence time. In
  // off/fixture modes no check ever fires and the receipt projects its
  // explicit unavailable form.
  let capturedCheck = null;
  // The saved pay periods, as the page gets them (#2810): both say the same Surplus. It starts no reading of the archive, which a save
  // may want now.
  const served = periodHistoryRead.withHistory(await servedAtlasData(req, res, {
    onCheck(check) { capturedCheck = check; },
  }), { deferRefresh: true });
  const packet = await PacketWorker.build({
    data: served,
    env: environment,
    now: new Date().toISOString(),
    sourceCheck: { check: capturedCheck, attemptedAt: capturedCheck?.retained ? capturedCheck.attemptedAt : new Date().toISOString() },
  });
  // Timing only (scripts/request-timing.js): the packet build ends here.
  RequestTiming.markPhase(req, 'packetBuild');
  return packet;
}
// Install the opted-in awaited append before the incumbent synchronous logout
// handler. A failed append still reaches that handler's cookie cleanup,
// with a bounded refusal instead of an acknowledged logout redirect.
if (options[SESSION_REVOCATION]) {
  const revokeSession = options[SESSION_REVOCATION];
  app.post('/logout', async (req, _res, next) => {
    const authority = sessionAuthority(req);
    if (authority) {
      try { await revokeSession(authority.sidDigest); }
      catch { req.settlementLogoutUnavailable = true; }
    }
    next();
  });
}
// Secure is mandatory in production (Render is always HTTPS) but must be
// omitted over plain http, or a local test session can never be sent back.
function secureFlag(req) {
  return (req.secure || req.get('x-forwarded-proto') === 'https') ? ' Secure;' : '';
}

// Simple in-memory throttle. Enough to stop guessing; resets on restart.
const attempts = new Map();
function tooManyAttempts(ip) {
  const rec = attempts.get(ip);
  if (!rec) return false;
  if (Date.now() - rec.first > 15 * 60 * 1000) { attempts.delete(ip); return false; }
  return rec.count >= 8;
}
function noteAttempt(ip) {
  const rec = attempts.get(ip);
  if (!rec || Date.now() - rec.first > 15 * 60 * 1000) attempts.set(ip, { count: 1, first: Date.now() });
  else rec.count++;
}

// ---------------------------------------------------------------- login
const LOGIN_HTML = (error) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Sign in</title><link rel="stylesheet" href="/styles.css"></head>
<body class="login-page"><main class="login-card">
<h1>Household finances</h1>
<p class="muted">This page is private. Enter the shared password to continue.</p>
${error ? `<p class="login-error" role="alert">${error}</p>` : ''}
<form method="POST" action="/login" autocomplete="on">
  <label for="password">Password</label>
  <input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
  <button type="submit">Sign in</button>
</form>
</main></body></html>`;

app.get('/login', (req, res) => {
  if (authed(req)) return res.redirect('/');
  res.type('html').send(LOGIN_HTML(null));
});

app.post('/login', (req, res) => {
  const ip = req.ip || 'unknown';
  if (tooManyAttempts(ip)) {
    return res.status(429).type('html').send(LOGIN_HTML('Too many attempts. Wait 15 minutes.'));
  }
  const supplied = Buffer.from(String(req.body.password || ''));
  const actual = Buffer.from(PASSWORD);
  const ok = supplied.length === actual.length && crypto.timingSafeEqual(supplied, actual);
  if (!ok) {
    noteAttempt(ip);
    return res.status(401).type('html').send(LOGIN_HTML('That password is not right.'));
  }
  attempts.delete(ip);
  const token = sign({
    exp: Date.now() + SESSION_HOURS * 3600 * 1000,
    sid: crypto.randomBytes(32).toString('hex'),
  });
  res.set('Set-Cookie',
    `hfd_session=${encodeURIComponent(token)}; HttpOnly;${secureFlag(req)} SameSite=Lax; Path=/; Max-Age=${SESSION_HOURS * 3600}`);
  res.redirect('/');
});

app.post('/logout', (req, res) => {
  ServerLiveRefresh.discardBrowserDisplay(sessionActor(req));
  res.set('Set-Cookie', `hfd_session=; HttpOnly;${secureFlag(req)} SameSite=Lax; Path=/; Max-Age=0`);
  if (req.settlementLogoutUnavailable === true) return res.status(503).json({ status: 'unavailable' });
  res.redirect('/login');
});

// The health check has to answer before the gate, not behind it. render.yaml
// declares /healthz as the health-check path, but sitting below the gate it
// only ever returned a 302 to the login page — a platform that requires a 2xx
// would mark the service unhealthy and restart it in a loop. It serves the
// literal string "ok" and reads nothing, so this widens no data surface.
app.get('/healthz', (_req, res) => res.type('text/plain').send('ok'));

// The server's private session authority rides along with any supplied
// settlement composition; it is never caller-supplied, so a composition
// cannot substitute its own view of the caller's session.
const settlementDependency = options.settlement === undefined ? undefined
  : Object.freeze({ ...options.settlement, sessionAuthority });
const settlementHttp = require('./scripts/settlement-evidence-http').mountSettlementHttp(app, sessionActor, settlementDependency, preactivationOnly);

// OAuth protected-resource discovery is public metadata. It contains no token,
// credential, or household data. The authorization server itself is external;
// Atlas remains only the read-only resource server.
function oauthMetadata(_req, res) {
  if (!MCP_OAUTH.configured) {
    return res.status(503).json({ error: 'assistant oauth unavailable' });
  }
  return res.json(AssistantOAuth.protectedResourceMetadata(MCP_OAUTH));
}
app.get(AssistantOAuth.METADATA_PATH, oauthMetadata);
app.get(`${AssistantOAuth.METADATA_PATH}/assistant/mcp`, oauthMetadata);

// ---------------------------------------------------------------- data cache
// Shared by the browser /data.json session route and the assistant packet.
// Overlay is on-demand GET-only; this never writes canonical state.
let cachedData = null;
let cachedAt = 0;
function loadCanonicalData() {
  const file = path.join(__dirname, 'data.json');
  const stat = fs.statSync(file);
  if (!cachedData || stat.mtimeMs > cachedAt) {
    cachedData = JSON.parse(fs.readFileSync(file, 'utf8'));
    cachedAt = stat.mtimeMs;
  }
  return cachedData;
}
// G2 (#725): the last served document whose live overlay applied with a
// Savings observation, held in this process's memory only (never browser
// storage or disk). A later failed refresh is served through
// LivePlan.withCarriedSavingsEvidence, which keeps that dated evidence and
// marks it carried; the logic lives there, not here.
let lastGoodServed = null;
const CARRIED_REFRESH_FAILURES = new Set(['live-refresh-unavailable', 'live-refresh-timeout']);
function withRetainedSavingsEvidence(served, datedView = false) {
  // Only complete Savings evidence becomes the last good one; an applied
  // overlay with missing Savings accounts never replaces it.
  // Nor does the page's kept dated view on a later opening: that adds nothing to what the assistant can get.
  if (!datedView && LivePlan.retainableSavingsEvidence(served)) lastGoodServed = served;
  return LivePlan.withCarriedSavingsEvidence(served, lastGoodServed);
}
async function servedAtlasData(req, res, options = {}) {
  const controller = new AbortController();
  const cancel = () => { if (!res || !res.writableEnded) controller.abort(); };
  req?.once('aborted', cancel);
  res?.once('close', cancel);
  if (req?.aborted || res?.destroyed) controller.abort();
  // Timing only (scripts/request-timing.js): the data phase and the closed
  // path that served it (named by ServerLiveRefresh.serve, not by the
  // browser-facing check metadata).
  const dataTiming = RequestTiming.dataStart(req);
  const onServedPath = served => RequestTiming.noteServed(req, served);
  try {
    let served, datedView = false;
    if (baseSource) { served = await baseSource(); onServedPath('canonical'); }
    else {
      const canonical = loadCanonicalData();
      try {
        const serve = options.browserPage ? ServerLiveRefresh.servePage : ServerLiveRefresh.serve;
        served = await serve(canonical, environment, { ...options, onServedPath, onDatedView() { datedView = true; }, signal: controller.signal });
      } catch (err) {
        // A failed refresh the controller rejects (Manual Refresh, timeout)
        // still keeps the dated Savings evidence when it is retained; with
        // nothing retained the incumbent 503 is unchanged.
        const carried = CARRIED_REFRESH_FAILURES.has(err && err.code)
          ? LivePlan.failedRefreshWithCarriedSavings(canonical, err.code, lastGoodServed) : null;
        if (!carried) throw err;
        served = carried;
        onServedPath('retained');
      }
    }
    RequestTiming.attachStart(req);
    return await settlementEvidenceServing.attach(withRetainedSavingsEvidence(served, datedView));
  } finally {
    RequestTiming.dataEnd(req, dataTiming);
    req?.removeListener('aborted', cancel);
    res?.removeListener('close', cancel);
  }
}

// ---------------------------------------------------------------- assistant (dedicated auth; not the browser session)
function assistantUnauthorized(res) {
  res.set('WWW-Authenticate', 'Bearer realm="atlas-assistant"');
  return res.status(401).json({ error: 'not authenticated' });
}
app.get('/assistant/current', async (req, res) => {
  if (assistantHttpGuard(req, res)) return;
  RequestTiming.markAuthed(req);
  if (req.query.view === 'retained-status') {
    // Opt-in diagnostic contract, never substituted for the current packet.
    // Same bearer guard, no source read, no Forecast call, no financial values.
    let status = null;
    try {
      if (!baseSource) status = ServerLiveRefresh.readRetainedStatus(loadCanonicalData(), environment);
    } catch (_) { /* unavailable */ }
    if (status) {
      RequestTiming.noteServed(req, 'retained');
      return res.json(status);
    }
    return res.status(503).json({ schema: 'atlas-assistant-retained-status/v1', status: 'unavailable', current: false });
  }
  try {
    res.json(await buildCurrentAssistantPacket(req, res));
  } catch (err) {
    console.error('assistant packet could not be built:', err.message);
    if (err.code === 'live-refresh-busy' && !res.destroyed) res.set('Retry-After', '60');
    if (!res.destroyed) res.status(err.code?.startsWith('live-refresh-') ? 503 : 500).json({ error: 'assistant unavailable' });
  }
});
app.all('/assistant/current', (_req, res) => {
  res.set('Allow', 'GET');
  return res.status(405).json({ error: 'method not allowed' });
});

function mcpOAuthGate(req, res, next) {
  if (!MCP_OAUTH.configured || !MCP_BEARER_AUTH) {
    return res.status(503).json({ error: 'assistant oauth unavailable' });
  }
  if (!AssistantMcp.originAllowed(req.get('origin'))) {
    return res.status(403).json({ error: 'origin not allowed' });
  }
  return MCP_BEARER_AUTH(req, res, next);
}
const mcpJson = express.json({ limit: '32kb', type: 'application/json', inflate: false });
app.post('/assistant/mcp', mcpOAuthGate, (req, res, next) => {
  RequestTiming.markAuthed(req);
  mcpJson(req, res, (err) => {
    if (!err) return next();
    return res.status(400).json({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'parse error' },
    });
  });
}, (req, res, next) => {
  // Lunch Money write tools without atlas.transactions.write get HTTP 403
  // insufficient_scope so MCP clients step up; every other request passes.
  if (!MCP_WRITE_STEP_UP) return res.status(503).json({ error: 'assistant oauth unavailable' });
  return MCP_WRITE_STEP_UP(req, res, next);
}, async (req, res) => {
  try {
    await AssistantMcp.handleHttp(req, res, {
      getPacket: () => buildCurrentAssistantPacket(req, res),
      markPhase: label => RequestTiming.markPhase(req, label),
      lunchMoney: lunchMoneyAssistant,
      auth: { principal: req.auth && req.auth.extra && req.auth.extra.subject,
        scopes: req.auth && req.auth.scopes || [] },
    });
  } catch (err) {
    console.error('assistant MCP request failed');
    if (!res.headersSent) {
      return res.status(500).json({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32603, message: 'internal error' },
      });
    }
  }
});
app.all('/assistant/mcp', mcpOAuthGate, (_req, res) => {
  res.set('Allow', 'POST');
  return res.status(405).json({ error: 'method not allowed' });
});

// The chat with Money (scripts/money-bridge.js; without its settings it does not exist). Its one answer address has a key
// of its own and is handled here, before the gate. The page's addresses are mounted behind the gate, below.
const moneyBridge = MoneyBridge.create({ env: environment });
moneyBridge.mountAnswer(app);
// The phone's small widget (scripts/widget.js; without a key of its own it does not exist). Handled here, before the gate, and by nothing else.
const widget = Widget.create({ env: environment, plan: () => loadCanonicalData().plan, figures: () => pageAnswer.widget(), tooManyAttempts, noteAttempt });
widget.mount(app);

// ---------------------------------------------------------------- gate
// styles.css is needed by the login page, so it stays public. Everything else
// requires a session. The assistant route has its own Bearer gate above and
// is not unlocked by a browser cookie. MCP has its own OAuth gate above.
app.use((req, res, next) => {
  if (req.path === '/login' || req.path === '/styles.css' || req.path === '/robots.txt') return next();
  if (req.path === '/assistant/current' || req.path === '/assistant/mcp') {
    return res.status(401).json({ error: 'not authenticated' });
  }
  if (authed(req)) return next();
  if (req.path === '/data.json' || req.path === '/balance-history.json' || req.path === '/last-display.json') {
    return res.status(401).json({ error: 'not authenticated' });
  }
  return res.redirect('/login');
});

// Past the gate: a session-authenticated request is timed (the gate itself
// is unchanged; its public exceptions are not marked).
app.use((req, _res, next) => { if (authed(req)) RequestTiming.markAuthed(req); next(); });

// Only a signed-in page or figure read takes priority. Health probes,
// login redirects and timing beacons must leave the quiet interval alone.
app.get(['/', '/index.html', '/data.json', '/periods.json', '/balance-history.json'], (_req, res, next) => {
  const done = pageAnswer.requestStarted();
  res.once('finish', done);
  res.once('close', done);
  next();
});

// Response compression for the allowlisted page and data responses only
// (scripts/response-compression.js). It runs after the gate, so the gate's
// 401 and redirect, and every route above, are never compressed.
app.use(ResponseCompression.compressAllowlisted);

// Browser-side page-load timing beacon (scripts/client-timing.js). Behind the
// session gate above (unchanged). JSON only, 1 kB, no inflation; a strict
// closed schema (another content type leaves no parsed body, so it is refused
// by the schema); a per-session cap. One closed log line; nothing echoed back.
const clientTimingJson = express.json({ limit: ClientTiming.BODY_LIMIT, type: 'application/json', inflate: false, strict: true });
const clientTimingAllow = ClientTiming.rateCap();
app.post('/client-timing', (req, res) => {
  // Its one closed line below is this route's only stdout write: no atlas-timing line, accepted or refused.
  RequestTiming.exclude(req);
  return clientTimingJson(req, res, error => {
    const record = error ? null : ClientTiming.parse(req.body);
    if (!record) return res.status(400).end();
    if (!clientTimingAllow(sessionActor(req) || 'session-legacy')) return res.status(429).end();
    try { console.log(JSON.stringify(record)); } catch (_) { /* diagnostics only */ }
    return res.status(204).end();
  });
});

moneyBridge.mountPage(app, { sessionActor, exclude: RequestTiming.exclude });

// ---------------------------------------------------------------- data
const FOLLOW_MS = 5000;
app.get('/data.json', async (req, res) => {
  // Only this session-authenticated browser route may prefer process memory.
  // Assistant/current and MCP retain the incumbent live-read preference.
  if (req.query.refresh !== undefined && !['force', 'status'].includes(req.query.refresh)) {
    return res.status(400).json({ error: 'invalid refresh option' });
  }
  try {
    // A page that shows figures and follows a refresh reads nothing of the picture it has already. It is told when the refresh is over, or
    // after a while that it still runs: under the page's own limit for one read (public/app.js, 8 s).
    if (req.query.refresh === 'status' && req.get('X-Atlas-Follow') === 'figures' && !baseSource
      && LivePlan.overlayModeFromEnv(environment) === 'live' && await ServerLiveRefresh.pageRefreshRuns(FOLLOW_MS)) {
      if (!res.destroyed) res.set({ 'X-Atlas-Refresh-State': 'running', 'X-Atlas-Follow': 'held' }).json({});
      return;
    }
    if (res.destroyed) return;
    // Dated openings stay on disk. An explicit overlay (ATLAS_LIVE_OVERLAY=
    // fixture|live) may replace posted/pending for today's live plan only.
    // Production read-only Lunch Money uses live mode plus owner-supplied
    // secrets. Default without that flag remains the canonical file.
    const forceRefresh = req.query.refresh === 'force';
    const browserPage = !baseSource && LivePlan.overlayModeFromEnv(environment) === 'live';
    const refreshStatusOnly = req.query.refresh === 'status';
    if (refreshStatusOnly && !browserPage) return res.status(400).json({ error: 'invalid refresh option' });
    let refreshing = false, displayWitness = null;
    let pageAdmission = null, pageAdmissionWitness = null, observationQualified = null, unchangedFrom = null;
    const browserActor = sessionActor(req);
    const displayUnavailable = () => res.status(503).json({ error: 'data unavailable' });
    await settlementHttp.browserData(req, async () => {
      const served = await servedAtlasData(req, res, {
        browserPage, preferObservation: true, forceRefresh,
        refreshStatusOnly, browserActor,
        onBackgroundRefresh() { refreshing = true; },
        onPageAdmission(admission, witness, previous) {
          pageAdmission = admission; pageAdmissionWitness = witness; unchangedFrom = previous;
        },
        onRefreshOver: pageAnswer.refreshed,
        onCheck(check) {
          observationQualified = check.qualified === true;
          if (['provider', 'memory'].includes(check.source)) res.set('X-Atlas-Observation-Source', check.source);
          res.set('X-Atlas-Observation-Qualified', check.qualified ? 'true' : 'false');
          if (typeof check.displayWitness === 'function') displayWitness = check.displayWitness;
          if (check.checkedAt) res.set('X-Atlas-Observation-Checked-At', check.checkedAt);
          if (check.retained && check.attemptedAt) res.set('X-Atlas-Observation-Attempted-At', check.attemptedAt);
        },
      });
      if (!res.destroyed && !browserPage) await periodHistoryRead.prepareBudgetHold(served);
      return served;
    }, served => {
      if (res.destroyed) return;
      if (displayWitness) {
        if (sessionActor(req) !== browserActor || !displayWitness()) return displayUnavailable();
        res.set('X-Atlas-Refresh-State', 'display-only');
      }
      if (refreshing) {
        res.set('X-Atlas-Refresh-State', 'running');
        if (forceRefresh) res.status(202);
      }
      if (refreshStatusOnly && !refreshing) {
        // Recheck the same signed actor and live receipt after the awaited
        // settlement boundary. Never log a session, time, or packet detail.
        const admission = browserActor && sessionActor(req) === browserActor && pageAdmissionWitness?.()
          && ['rejected-before-display', 'held-by-display', 'eligible-for-display'].includes(pageAdmission)
          ? pageAdmission : 'not-observed';
        res.set('X-Atlas-Refresh-Admission', admission);
        if (admission === 'eligible-for-display' && observationQualified && !displayWitness && unchangedFrom) {
          res.set('X-Atlas-Unchanged-From', unchangedFrom);
        }
        if (admission !== 'not-observed') {
          const reply = displayWitness ? 'display-only' : observationQualified === true ? 'qualified' : 'retained-or-unavailable';
          try { console.log(JSON.stringify({ type: 'live-refresh-page-admission', admission, reply })); }
          catch (_) { /* Diagnostics only. */ }
        }
      }
      const page = periodHistoryRead.withHistory(OpenRows.withoutPayeeSeals(served), { deferRefresh: browserPage && refreshing });
      const binding = browserPage && browserActor && !refreshing && !displayWitness && observationQualified && lastDisplayEnabled
        && (!refreshStatusOnly || pageAdmission === 'eligible-for-display' && pageAdmissionWitness?.())
        && !page.liveOverlay?.retainedRefresh && !page.liveOverlay?.scopedCardRefresh
        && page.periodHistoryStatus?.status !== 'unavailable'
        ? ServerLiveRefresh.lastDisplayBinding(loadCanonicalData(),environment,
          {at:page.liveOverlay?.fetchedAt}) : null;
      if (lastDisplayEnabled && browserPage && !refreshing && !displayWitness && page.liveOverlay?.applied === true
        && !page.liveOverlay.retainedRefresh) res.once('finish', lastDisplay.retireDisplay);
      const text = browserPage ? pageAnswer.body(page, { start: !refreshing, displayBinding: binding,
        ...(binding ? { afterSend: fn => res.once('finish', () => { if (sessionActor(req) === browserActor) fn(); }) } : {}) }) : null;
      if (text) res.type('json').send(text);
      else res.json(page);
    });
  } catch (err) {
    if (err.code === 'SETTLEMENT_RUNTIME_UNAVAILABLE' || err.code === 'SETTLEMENT_COMPOSITION_UNAVAILABLE') {
      if (!res.destroyed) res.status(503).json({ error: 'data unavailable' });
    } else if (err.code === 'settlement-browser-unavailable') {
      if (!res.destroyed) res.status(err.status === 401 ? 401 : 503)
        .json({ error: err.status === 401 ? 'not authenticated' : 'data unavailable' });
    } else {
      if (err.code !== 'live-refresh-cancelled') console.error('data.json could not be read:', err.code || 'data unavailable');
      if (!res.destroyed) res.status(err.code?.startsWith('live-refresh-') ? 503 : 500).json({ error: 'data unavailable' });
    }
  }
});

// Dated balance snapshots. Assembled at request time from snapshots/*.json
// so that folder remains the history authority. Not Forecast input and not
// a second current-state document.
let cachedHistory = null;
let cachedHistoryAt = 0;
function historyMtime(dir) {
  if (!fs.existsSync(dir)) return 0;
  return fs.readdirSync(dir).reduce((max, name) => {
    const st = fs.statSync(path.join(dir, name));
    return st.mtimeMs > max ? st.mtimeMs : max;
  }, 0);
}
app.get('/balance-history.json', (_req, res) => {
  try {
    const dir = SnapshotBalances.DEFAULT_OUT;
    const stamp = historyMtime(dir);
    if (!cachedHistory || stamp !== cachedHistoryAt) {
      cachedHistory = SnapshotBalances.loadHistory(dir);
      cachedHistoryAt = stamp;
    }
    res.json(cachedHistory);
  } catch (err) {
    console.error('balance history could not be read:', err.message);
    res.status(500).json({ error: 'history unavailable' });
  }
});

// Bind the label to this HTML response, not a later metadata fetch or GitHub
// main. An open tab keeps its own build identity across a deployment.
const runningBuildSha = Assistant.versionIdentifier(environment).gitSha;
const lastDisplayEnabled = !baseSource && LastDisplay.enabled(environment);
const lastDisplay = LastDisplay.create({env:environment});
const ordinaryBudgetHtml = moneyBridge.page(fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8'))
  .replace('Running build unavailable', RunningBuild.label(__dirname, runningBuildSha));
const budgetHtml = lastDisplayEnabled ? ordinaryBudgetHtml.replace('</head>', '<meta name="atlas-last-display" content="on"></head>') : ordinaryBudgetHtml;
const runningBuild = budgetHtml.match(/class="running-build"[^>]*>([^<]*)</)?.[1] || 'Running build unavailable';
// Forecast's answer goes to the page with the data, so the phone does not work it out again. No refresh and no save waits for it.
const pageAnswer = PageAnswer.create({ build: runningBuild, lend: ServerLiveRefresh.lendEngine, views: () => ServerLiveRefresh.pageViews(loadCanonicalData(), environment)
  .map(view => periodHistoryRead.withHistory(view, { deferRefresh: true })),
  ...(widget.on && !baseSource ? { shown() {
    const data = ServerLiveRefresh.pageShown(loadCanonicalData(), environment);
    return data && periodHistoryRead.withHistory(data, { deferRefresh: true });
  } } : {}),
  ...(lastDisplayEnabled ? { offerDisplay: lastDisplay.offer } : {}) });
app.get('/last-display.json', (req,res) => {
  res.set('Cache-Control','no-store');
  if (!lastDisplayEnabled || !sessionActor(req)) return res.status(204).end();
  try {
    const binding = ServerLiveRefresh.lastDisplayBinding(loadCanonicalData(),environment);
    const display = binding && lastDisplay.read(binding);
    if (display) return res.json(display);
  } catch (_) { /* fail closed, optional display only */ }
  return res.status(204).end();
});
app.get(['/', '/index.html'], (_req, res) => res.type('html').end(budgetHtml));
// Switched-off legacy pages (owner decisions: #787 6709716878, the household
// uses only the main app at /; #821 6786692208, modellers and plan spend go).
// Each path below answers an authenticated 302 to /, behind the existing
// session gate. The page files themselves are deleted (Dale, 2026-11-16);
// the paths stay so an old bookmark still lands on /. Entries must be
// lower-case canonical paths: the guard below compares canonical forms.
const SWITCHED_OFF_PATHS = new Set([
  '/planning.html', '/planning.js',
  '/bills.html', '/bills.js',
  '/subscriptions.html', '/subscriptions.js',
  '/credit.html', '/credit.js',
  '/records.html', '/records.js',
  '/deepdive.html', '/deepdive.js',
  '/modellers.html', '/modellers.js',
  '/plan-spend.html', '/plan-spend.js',
]);
app.get([...SWITCHED_OFF_PATHS], (_req, res) => res.redirect('/'));
// The literal routes above match each canonical path, including its plain
// case and trailing-slash forms (Express default matching). It does not
// match the percent-encoded or dot-segment forms, which express.static
// would decode and normalise back onto the same file — so switch those off
// here too: decode the path once, collapse duplicate slashes and resolve
// dot segments, and redirect only on an exact canonical match. The
// canonical form also folds the Windows-runtime aliases of the same file
// (Systems Review 5549092124): a backslash acts as a path separator, a
// trailing slash still names the file, and a trailing ::$DATA suffix
// names the file's default NTFS stream — none of those may fall through
// to express.static on that runtime.
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  let decoded;
  try { decoded = decodeURIComponent(req.path); } catch { return next(); }
  const slashed = decoded.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  let canonical = path.posix.normalize(slashed).toLowerCase();
  // Resolve dot segments first, then fold terminal filename dots/spaces
  // on both sides of the default-stream suffix, including exposed slashes.
  canonical = canonical.replace(/[. \/]+$/, '');
  canonical = canonical.replace(/::\$data$/, '').replace(/[. \/]+$/, '');
  if (SWITCHED_OFF_PATHS.has(canonical)) return res.redirect('/');
  return next();
});

// Page code, styles, fonts and images carry no household data, so the browser
// may keep them and revalidate (ETag, 304) instead of downloading them on every
// open (#2221). Everything else under public/ stays no-store with no validators:
// periods.json holds household aggregates, and /styles.css is served before
// login, so both keep exactly the headers they have today. Allowlist, not
// blocklist: a new file type in public/ is no-store until it is listed here, and
// any path that does not decode cleanly takes the private handler.
const PUBLIC_DIR = path.join(__dirname, 'public');
const REVALIDATED_ASSET = /\.(?:js|css|woff2|avif|jpg|png|svg)$/i;
const PRE_LOGIN_ASSETS = new Set(['/styles.css']);
function revalidatedAsset(urlPath) {
  let decoded;
  try { decoded = decodeURIComponent(urlPath); } catch { return false; }
  if (/[\\\0]|\/\.\.?(?:\/|$)|\/{2,}/.test(decoded)) return false;
  return REVALIDATED_ASSET.test(decoded) && !PRE_LOGIN_ASSETS.has(decoded.toLowerCase());
}
const revalidatedStatic = express.static(PUBLIC_DIR, {
  etag: true, lastModified: true, maxAge: 0,
  // Second check on the file actually resolved, not the URL: an unlisted file never gets the relaxed header.
  setHeaders: (res, filePath) => {
    const asset = '/' + path.relative(PUBLIC_DIR, filePath).split(path.sep).join('/');
    res.set('Cache-Control', revalidatedAsset(asset) ? 'private, no-cache' : 'no-store');
  },
});
const privateStatic = express.static(PUBLIC_DIR, {
  etag: false, lastModified: false, maxAge: 0,
  setHeaders: (res) => res.set('Cache-Control', 'no-store'),
});
app.use((req, res, next) => (revalidatedAsset(req.path) ? revalidatedStatic : privateStatic)(req, res, next));

app.use((_req, res) => res.status(404).type('text/plain').send('Not found'));

// Boot warm-up: one ordinary open's refresh through the incumbent path, retained as an open's result is. Off unless
// ATLAS_LIVE_REFRESH_WARMUP=on; an injected base reader (an active settlement composition) is never warmed.
// The saved periods are read before it, flag or no flag: Atlas's own archive, for the first page (#2557).
app[LIVE_REFRESH_WARMUP] = () => {
  periodHistoryRead.readAtStart();
  if (lastDisplayEnabled) void lastDisplay.loadOnce();
  return LiveRefreshWarmup.start({ env: environment, composition: baseSource ? 'active' : 'inactive',
    serve: options => ServerLiveRefresh.serve(loadCanonicalData(), environment, options),
    retain(served) { withRetainedSavingsEvidence(served); pageAnswer.prepare(); }, claim: claimProcessWarmUp });
};

return app;
}

// Trusted assertion for THIS never-activated release, not durable origin history.
// No later activation may occur until authority outside rollbackable binaries
// (or a permanently separate origin) prevents reissuing this after activation.
function createPreactivationApplication(options = {}) {
  if (!options || Object.getPrototypeOf(options) !== Object.prototype
    || Reflect.ownKeys(options).some(key => !['env', 'baseSource'].includes(key))) {
    throw new TypeError('sealed preactivation rejects settlement dependencies');
  }
  return createApplication({ ...options, [PREACTIVATION_BOOT]: true });
}

// ---------------------------------------------------------------------
// B4 recovery composition factories. Pure compositions over an injected
// authorization store: no environment, no provisioning, no wiring of
// their own in this slice — the production composition supplies the
// store and the clock. Both fail closed on any malformed input, unknown
// outcome, or store error.
const RECOVERY_HOUSEHOLD = /^household-[a-f0-9]{32}$/;
const RECOVERY_OPERATION = /^operation-[a-f0-9]{32}$/;
const RECOVERY_GENERATION = /^generation-[a-f0-9]{32}$/;
const RECOVERY_HASH = /^[a-f0-9]{64}$/;
const recoveryRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.getPrototypeOf(value) === Object.prototype;

// Adapts the controller's issuance call to the authorization store: the
// issuance is durable exactly when the store resolves issued or
// reissued-identical; every other outcome (refused, unknown, or a store
// rejection, which propagates) is a refusal the prepare path surfaces as
// prepare-unavailable with no preview installed.
function createRecoveryEligibilityIssuer(options) {
  if (!recoveryRecord(options) || !options.authorizationStore
    || typeof options.authorizationStore.issueEligibility !== 'function'
    || typeof options.now !== 'function')
    throw new TypeError('recovery eligibility issuer: incomplete composition');
  const { authorizationStore, now } = options;
  return async input => {
    if (!recoveryRecord(input) || !RECOVERY_HOUSEHOLD.test(input.householdId)
      || !RECOVERY_OPERATION.test(input.operationId) || !RECOVERY_GENERATION.test(input.generation)
      || !RECOVERY_HASH.test(input.confirmationDigest) || !RECOVERY_HASH.test(input.secretDigest))
      throw new TypeError('recovery eligibility issuer: invalid issuance input');
    const outcome = await authorizationStore.issueEligibility({ householdId: input.householdId,
      operationId: input.operationId, generation: input.generation,
      confirmationDigest: input.confirmationDigest, secretDigest: input.secretDigest,
      issuedAt: now() });
    if (!recoveryRecord(outcome)
      || (outcome.outcome !== 'issued' && outcome.outcome !== 'reissued-identical'))
      throw new Error('recovery eligibility issuance not durable');
  };
}

// The awaited final authority: ONE fresh authorization-store read
// supplies the eligibility record and both revocation tombstones for the
// exact operation/generation, judged against the retained server-derived
// input and the acquired proof view. Session expiry is judged before AND
// after the read, so an expiry landing during the store wait refuses.
// Nothing is cached and nothing is replayed: every call re-reads. A
// judgement failure returns false; only a store error propagates (the
// seam refuses either way).
function createRecoveryFinalAuthority(options) {
  if (!recoveryRecord(options) || !options.authorizationStore
    || typeof options.authorizationStore.readAuthorizationState !== 'function'
    || typeof options.now !== 'function')
    throw new TypeError('recovery final authority: incomplete composition');
  const { authorizationStore, now } = options;
  const digestEqual = (a, b) => {
    if (typeof a !== 'string' || typeof b !== 'string'
      || !RECOVERY_HASH.test(a) || !RECOVERY_HASH.test(b)) return false;
    const x = Buffer.from(a, 'hex'), y = Buffer.from(b, 'hex');
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  };
  return async (retained, view) => {
    if (!recoveryRecord(retained) || !recoveryRecord(view)
      || !RECOVERY_HOUSEHOLD.test(retained.householdId)
      || !RECOVERY_OPERATION.test(retained.operationId)
      || !RECOVERY_GENERATION.test(retained.generation)
      || !RECOVERY_HASH.test(retained.secretDigest) || !RECOVERY_HASH.test(retained.sidDigest)
      || !Number.isSafeInteger(retained.expiresAt)
      || typeof retained.actorId !== 'string' || retained.actorId.length === 0) return false;
    if (retained.expiresAt <= now()) return false;
    const state = await authorizationStore.readAuthorizationState({
      operationId: retained.operationId, generation: retained.generation,
      sidDigest: retained.sidDigest });
    if (retained.expiresAt <= now()) return false;
    if (!recoveryRecord(state) || state.state !== 'ok') return false;
    if (state.operationRevoked !== false || state.sessionRevoked !== false) return false;
    const eligibility = state.eligibility;
    if (!recoveryRecord(eligibility)) return false;
    // The trusted household comes from the retained composition input;
    // the eligibility record must agree with it, never substitute it.
    if (eligibility.householdId !== retained.householdId
      || eligibility.operationId !== retained.operationId
      || eligibility.generation !== retained.generation) return false;
    if (!digestEqual(eligibility.secretDigest, retained.secretDigest)) return false;
    if (view.status === 'committed') return digestEqual(eligibility.confirmationDigest, view.requestDigest);
    if (view.status === 'not-applied') return digestEqual(eligibility.confirmationDigest, view.confirmationDigest);
    return false;
  };
}

// ATLAS-083: the explicit, inactive-by-default startup consumer. This config is
// supplied by a trusted host, never request JSON or ambient database variables.
// It confers no activation, provisioning, driver/Linux or independent-custody
// qualification. Bootstrap/reconcile remain maintenance-owned OUTSIDE startup:
// neither is on the existing runtime surface, and neither may be invented here.
const COMPOSITION_TRUST = /^(?:PG.*|NODE_OPTIONS|NODE_TLS_REJECT_UNAUTHORIZED|NODE_EXTRA_CA_CERTS|NODE_USE_SYSTEM_CA|SSL_CERT_FILE|SSL_CERT_DIR|OPENSSL_.*)$/i;
function compositionError() {
  const error = new Error('settlement composition unavailable; interrupted outcomes remain unknown');
  error.code = 'SETTLEMENT_COMPOSITION_UNAVAILABLE'; return error;
}
function compositionRecord(value, allowed, required = allowed) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) throw compositionError();
  const fields = Object.getOwnPropertyDescriptors(value);
  if (!Reflect.ownKeys(fields).every(k => typeof k === 'string' && allowed.includes(k)
    && Object.hasOwn(fields[k], 'value')) || !required.every(k => Object.hasOwn(fields,k))) throw compositionError();
  return Object.freeze(Object.fromEntries(Object.entries(fields).map(([k,d]) => [k,d.value])));
}
function compositionConnection(value) {
  // The two factories intentionally have no exported validate-only API. Validate
  // BOTH closed profiles here before either factory can construct a client; each
  // factory still owns its TLS/catalog checks and bounded session lifecycle.
  const o = compositionRecord(value,['Client','config','schema','scope','timeouts'],['Client','config','schema','scope']);
  const c = compositionRecord(o.config,['host','port','database','user','password','ssl']);
  const ssl = compositionRecord(c.ssl,['rejectUnauthorized','servername']);
  if (typeof o.Client !== 'function' || typeof c.host !== 'string' || c.host.length > 253
    || !c.host.includes('.') || require('node:net').isIP(c.host) || c.host.includes('-pooler')
    || !c.host.split('.').every(x => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(x))
    || !Number.isInteger(c.port) || c.port < 1 || c.port > 65535
    || !['database','user'].every(k => typeof c[k] === 'string' && /^[a-z_][a-z0-9_]{0,62}$/.test(c[k]))
    || typeof c.password !== 'string' || !c.password.length || c.password.length > 1024 || c.password.includes('\0')
    || ssl.rejectUnauthorized !== true || ssl.servername !== c.host
    || typeof o.schema !== 'string' || !/^[a-z_][a-z0-9_]{0,62}$/.test(o.schema)
    || o.schema.startsWith('pg_') || o.schema === 'information_schema'
    || typeof o.scope !== 'string' || !/^[a-z0-9][a-z0-9-]{0,127}$/.test(o.scope)) throw compositionError();
  try { Reflect.construct(Object,[],o.Client); } catch { throw compositionError(); }
  const maxima = {connect:10000,preflight:10000,query:7000,close:2000};
  const timeouts = o.timeouts === undefined ? {} : compositionRecord(o.timeouts,Object.keys(maxima),[]);
  if (Object.entries(timeouts).some(([k,v]) => !Number.isInteger(v) || v <= 0 || v > maxima[k])) throw compositionError();
  return Object.freeze({...o,config:Object.freeze({...c,ssl}),timeouts});
}
// GAP-2 startup seam (issue #765; Atlas 6479329564, accepted dispatch
// 6480076295). The production host's preliminary recovery owner (P1)
// must read authorization state through THIS composition's own guarded
// read (authStore, inside startServer) — never through a separate
// host-owned authorization connection, which would be a second
// authorization lifetime outside this owner's observe / checkReady /
// retire / close ownership. The seam is a stable read-only facade
// keyed by the exact authorization profile object the host hands to
// startServer: the host creates the facade before composing, the
// composition binds it to the guarded read once the phase is ready,
// and retirement unbinds it before any close begins. The facade
// exposes readAuthorizationState only: no raw client or store escapes,
// no result is cached, no grant is minted here, and the final
// authority's store is never substituted. Unbound calls — before
// binding and after retirement — refuse at once, without touching the
// composition. The seam implements no reconnect; the owner/generation
// contract (6475054955) still governs recovery. Controller, preview
// and unknown-write state are the runtime's own and are untouched.
const authorizationReadFacades = new WeakMap();
function createSettlementAuthorizationReadFacade(authorizationProfile) {
  if (!authorizationProfile || typeof authorizationProfile !== 'object'
    || authorizationReadFacades.has(authorizationProfile)) throw compositionError();
  const cell = { bound: null };
  authorizationReadFacades.set(authorizationProfile, cell);
  return Object.freeze({
    readAuthorizationState: async input => {
      const bound = cell.bound;
      if (!bound) throw compositionError();
      return bound(input);
    },
  });
}
async function startServer(options = {}) {
  const o = compositionRecord(options,['env','host','port','baseSource','settlement'],[]);
  const environment = o.settlement === undefined ? o.env || process.env
    : compositionRecord(o.env,Object.keys(o.env || {}));
  if (o.settlement !== undefined && Object.values(environment).some(v => typeof v !== 'string')) throw compositionError();
  const port = o.port ?? environment.PORT ?? 3000;
  if (!(Number.isInteger(port) && port >= 0 && port <= 65535
    || typeof port === 'string' && /^\d{1,5}$/.test(port) && Number(port) <= 65535)
    || o.host !== undefined && (typeof o.host !== 'string' || !o.host.length)) throw compositionError();
  let phase = o.settlement === undefined ? 'inactive' : 'configuring';
  let runtime = null, authorization = null, authOpening = null, authFailure = null;
  let retirement = null, closing = null, reports = null, server = null, app;
  let recover = null, highWater = 0, previousContext = null, facadeCell = null, facadeBound = false;
  const seenClients = new WeakSet();
  const notOpened = () => Object.freeze({state:'retired',close:'not-opened',primary:null,closeDiagnostic:null});
  function retire() {
    if (retirement) return retirement;
    phase = 'retiring'; // Fence synchronously before any close or callback.
    // GAP-2: the facade refuses from the fence — but only the
    // composition that BOUND it may unbind it. A failed duplicate
    // startServer over the same record retires its own attempt; its
    // cleanup must not unbind the live composition's facade.
    if (facadeCell && facadeBound) { facadeCell.bound = null; facadeBound = false; }
    retirement = Promise.resolve().then(async () => {
      const financial = runtime ? runtime.retire() : Promise.resolve(notOpened());
      // The authorization factory owns any in-progress allocation and returns
      // its own close proof on failure. Never race it with another close.
      if (authOpening) { try { await authOpening; } catch { /* captured below */ } }
      const auth = authorization ? authorization.retire() : Promise.resolve(authFailure || notOpened());
      const [f,a] = await Promise.all([financial,auth]);
      reports = Object.freeze({financial:f,authorization:a});
      phase = [f,a].every(r => r.state === 'retired') ? 'retired' : 'lost';
      return reports;
    });
    return retirement;
  }
  function checkReady() {
    if (phase !== 'ready' || runtime.status().state !== 'ready' || authorization.status().state !== 'ready') {
      void retire(); throw compositionError();
    }
  }
  function observe(Client) {
    // Observe loss only; no client/session/query escapes either existing owner.
    return class ObservedClient {
      constructor(config) {
        const raw = new Client(config);
        if (!raw || seenClients.has(raw)) throw compositionError();
        seenClients.add(raw);
        if (typeof raw.on === 'function') {
          raw.on('error', () => { void retire(); });
          raw.on('end', () => { void retire(); });
        }
        return raw;
      }
    };
  }
  function close() {
    if (closing) return closing;
    const retired = retire();
    const stopped = new Promise(resolve => {
      if (!server?.listening) return resolve();
      server.close(resolve); server.closeIdleConnections();
    });
    closing = Promise.all([retired,stopped]).then(([result]) => result);
    return closing;
  }
  try {
    if (o.settlement === undefined) {
      app = createPreactivationApplication({env:environment,...(o.baseSource ? {baseSource:o.baseSource} : {})});
    } else {
      if (o.baseSource !== undefined || o.env === undefined
        || Object.keys(process.env).some(k => COMPOSITION_TRUST.test(k))) throw compositionError();
      const s = compositionRecord(o.settlement,['connection','authorization','custody','application']);
      facadeCell = authorizationReadFacades.get(s.authorization) || null;
      const financial = compositionConnection(s.connection), auth = compositionConnection(s.authorization);
      if (financial.config.host === auth.config.host && financial.config.database === auth.config.database
        && (financial.config.user === auth.config.user || financial.schema === auth.schema)) throw compositionError();
      const a = compositionRecord(s.application,['householdId','origin','authorize','authorizeRecovery','contextReader','now']);
      if (!RECOVERY_HOUSEHOLD.test(a.householdId) || ['authorize','authorizeRecovery','contextReader','now']
        .some(k => typeof a[k] !== 'function') || require('node:util').types.isAsyncFunction(a.authorize)) throw compositionError();
      const custody = compositionRecord(s.custody,['pinStore','backupStore','terminalHistory','exclusionDomain']);
      function context() {
        try {
        if (!['configuring','opening','ready'].includes(phase)) throw compositionError();
        const c = compositionRecord(a.contextReader(),['canonical','env','domain','contextRevision']);
        if (!c.canonical || Object.getPrototypeOf(c.canonical) !== Object.prototype
          || !c.env || Object.getPrototypeOf(c.env) !== Object.prototype
          || typeof c.domain !== 'string' || !c.domain.length || c.domain.length > 128
          || !Number.isSafeInteger(c.contextRevision) || c.contextRevision <= 0 || c.contextRevision < highWater)
          throw compositionError();
        const e = compositionRecord(c.env,Object.keys(c.env));
        if (Object.values(e).some(v => typeof v !== 'string')
          || e.SITE_PASSWORD !== environment.SITE_PASSWORD || e.SESSION_SECRET !== environment.SESSION_SECRET) throw compositionError();
        const captured = Object.freeze({...c,canonical:structuredClone(c.canonical),env:e});
        // Content equality is an extra misuse check, never a replacement for
        // the authority's revision. Unobserved ABA requires that trusted owner
        // to advance its revision; startup cannot manufacture rollback proof.
        if (previousContext && c.contextRevision === highWater
          && !require('node:util').isDeepStrictEqual(captured,previousContext)) throw compositionError();
        highWater = c.contextRevision; previousContext = captured; return captured;
        } catch { void retire(); throw compositionError(); }
      }
      context(); // Validate the full initial reader before either client.
      const sameContext = (before,after) => before.domain === after.domain && before.contextRevision === after.contextRevision;
      const now = () => { try {const tick=a.now();if(!Number.isSafeInteger(tick)||tick<=0)throw compositionError();return tick;}
        catch {void retire();throw compositionError();} };
      now();
      function authorize(input) {
        checkReady(); const before=context(), value=a.authorize(Object.freeze({...input}));
        // Ordinary household policy MUST be synchronous: the final SQL
        // authority rechecks it without adding another awaited authority.
        if (require('node:util').types.isPromise(value)) {
          Reflect.apply(Promise.prototype.then,value,[() => {},() => {}]); throw compositionError();
        }
        const result=compositionRecord(value,['householdId','actorId']);
        checkReady();
        if (result.householdId !== a.householdId || result.actorId !== input.actorId
          || !sameContext(before,context())) throw compositionError();
        return result;
      }
      const authStore = Object.freeze(Object.fromEntries(['issueEligibility','readAuthorizationState','appendSessionRevocation']
        .map(name => [name, async (...args) => {
          checkReady(); const value=await authorization.authorizationStore[name](...args);checkReady();return value;
        }])));
      const final = createRecoveryFinalAuthority({authorizationStore:authStore,now});
      const guardedCustody = (source,names) => Object.freeze(Object.fromEntries(names.map(name => {
        const methods=compositionRecord(source,names);
        if (typeof methods[name] !== 'function') throw compositionError();
        const method=methods[name].bind(source);
        return [name,async(...args) => {try {checkReady();const value=await method(...args);checkReady();return value;}
          catch {void retire();throw compositionError();}}];
      })));
      const nativeHistory = custody.terminalHistory && Object.hasOwn(custody.terminalHistory,'mode');
      const history = nativeHistory ? compositionRecord(custody.terminalHistory,['mode'])
        : guardedCustody(custody.terminalHistory,['readSnapshot','compareAndAppend']);
      // Keep the registry's visibility of the ACTUAL injected pin surface;
      // observation wrappers must not hide aliases under another domain.
      require('./scripts/settlement-evidence-terminal-certificate')
        .registerDomain(a.householdId,custody.exclusionDomain,true,[custody.pinStore]);
      // Constructing the real runtime validates store/domain/history rules with
      // no I/O. Readiness below means session/catalog readiness ONLY.
      runtime = require('./scripts/settlement-evidence-postgres-runtime').createSettlementEvidencePostgresRuntime({
        connection:{...financial,Client:observe(financial.Client)},
        custody:{pinStore:guardedCustody(custody.pinStore,['read','advance']),
          backupStore:guardedCustody(custody.backupStore,['put','get','list']),
          terminalHistory:history,exclusionDomain:custody.exclusionDomain},
        application:{householdId:a.householdId,origin:a.origin,authorize,now,
          contextReader:() => {checkReady();const c=context();return Object.freeze({domain:c.domain,contextRevision:c.contextRevision});},
          acquire:async() => {
            try {
            checkReady();const before=context();
            const paired=await ServerLiveRefresh.acquireSettlementWithWitness(before.canonical,before.env,{contextReader:context});
            checkReady();if(!sameContext(before,context()))throw compositionError();
            return {...paired.acquisition,witness:paired.witness};
            } catch {void retire();throw compositionError();}
          },
          readBase:async() => {try {checkReady();const before=context();const base=await ServerLiveRefresh.serve(before.canonical,before.env);
            checkReady();if(!sameContext(before,context()))throw compositionError();return base;}
            catch {void retire();throw compositionError();}}
        },
        recovery:{recoveryRead:true,issueRecoveryEligibility:createRecoveryEligibilityIssuer({authorizationStore:authStore,now}),
          authorizeRecovery:async input => {authorize({actorId:input.actorId});const before=context();
            const grant=await a.authorizeRecovery(input);authorize({actorId:input.actorId});
            if(!sameContext(before,context()))throw compositionError();return grant;},
          authorizeRecoveryFinal:async(retained,view) => {
            authorize({actorId:retained.actorId});const before=context();
            const admitted=await final(retained,view);
            // No await after the final snapshot: ordinary policy, household,
            // runtime and context checks are synchronous. The HTTP seam then
            // revalidates its private signed identity/expiry before serializing.
            authorize({actorId:retained.actorId});
            return admitted === true && retained.householdId === a.householdId && sameContext(before,context());
          }}
      });
      // Exactly one application/controller lifetime. M2: retain the PRIVATE
      // settled-uncertainty capability, never reset/recreate its controller or
      // discard a latch/marker/journal at startup. No public maintenance route.
      app = createApplication({env:environment,baseSource:runtime.settlement.readBase,
        settlement:{...runtime.settlement,registerRecovery:fn => {recover=fn;}},
        [SESSION_REVOCATION]:async sidDigest => {
          try {
            const result=await authStore.appendSessionRevocation({sidDigest,revokedAt:now()});
            if (!['appended','already-present'].includes(result?.outcome)) throw compositionError();
          } catch {void retire();throw compositionError();}
        }});
      phase='opening';await runtime.connect();
      if(phase!=='opening')throw compositionError();
      authOpening=require('./scripts/settlement-evidence-authorization-connection')
        .createSettlementEvidenceAuthorizationConnection({...auth,Client:observe(auth.Client)})
        .then(owner => {authorization=owner;return owner;},error => {
          authFailure=error.retirement || Object.freeze({state:'lost',close:'unconfirmed',primary:null,closeDiagnostic:null});
          throw compositionError();
        });
      await authOpening;if(phase!=='opening')throw compositionError();phase='ready';checkReady();
      // GAP-2: bind the host's read facade to this composition's own
      // guarded authorization read — after readiness, before listen,
      // so no request can observe an unbound or half-bound facade. A
      // facade already bound to a live composition refuses the bind
      // (and with it this composition) rather than being shared.
      if (facadeCell) {
        if (facadeCell.bound) throw compositionError();
        facadeCell.bound = input => authStore.readAuthorizationState(input);
        facadeBound = true;
      }
    }
    await new Promise((resolve,reject) => {
      server=app.listen({port:Number(port),...(o.host ? {host:o.host} : {})},resolve);
      server.once('error',reject);
    });
    if(o.settlement!==undefined)checkReady();
    // Once listening, start the warm-up (never awaited: the server serves while it runs). At most one refresh attempt per
    // process start: the claim is taken only immediately before an eligible serve, never by a skip.
    void app[LIVE_REFRESH_WARMUP]();
    return Object.freeze({app,server,close,status:() => Object.freeze({state:phase,
      ...(runtime ? {financial:runtime.status(),authorization:authorization?.status() || null} : {})}),
      recoverSettledUncertainty:async() => {checkReady();return recover ? recover() : Object.freeze({status:'blocked'});}});
  } catch {
    const error=compositionError();error.retirement=await close();throw error;
  }
}

// Entry shutdown coordination (used by the require.main signal
// handler below): both refusal fences fire synchronously — the
// composition's retire fence via owner.close(), and GAP-1's
// synchronous retired fence inside the host's retireCustody() — and
// the bounded custody retirement runs CONCURRENTLY with the HTTP
// drain, never chained behind it. A request stalled inside a custody
// operation can hold server.close's drain open, and that request is
// exactly what custody retirement must not wait for: custody
// operational calls are bounded at the host's session wrapper, so
// the stalled request fails as an unknown outcome (never replayed)
// and the drain can finish — but the terminal custody receipt is
// produced on retireCustody()'s own bound either way.
function initiateCompositionShutdown(owner, host) {
  const custodyReport = host.retireCustody();
  const drained = Promise.resolve(owner.close()).then(() => null, () => null);
  return Object.freeze({ custodyReport, drained });
}

module.exports = { createApplication, createPreactivationApplication,
  createRecoveryEligibilityIssuer, createRecoveryFinalAuthority, startServer,
  createSettlementAuthorizationReadFacade, initiateCompositionShutdown };
if (require.main === module) {
  // Production composition root (Plan #5 assembly): the host wires the
  // settlement composition from process.env values only. Inactive (no
  // settlement values) → startServer() exactly as before. A partial or
  // malformed settlement configuration throws the host's named error
  // here, before anything listens — a boot failure, never a degraded
  // composition. The host's canonical context adapter starts only once
  // the composed server is up, and closes with it.
  const host = require('./scripts/settlement-production-host')
    .createSettlementProductionHost(process.env);
  const starting = (async () => {
    // Assembly-owned custody discipline (PR #772 contracts): when a
    // custody profile is configured, prepare() opens the host's
    // custody construction gate before the composition exists; the
    // retained custody session is then qualified inside its own
    // connect, before any application query — a session that fails
    // qualification never serves one, and the composition fails
    // closed on the first custody operation.
    await host.prepare();
    return host.active
      ? startServer({ env: process.env, settlement: host.settlement })
      : startServer();
  })();
  starting.then(owner => {
    host.startContextAdapter();
    // Background, never awaited: pre-compute the best-level Brotli bodies of the static page files (scripts/response-compression.js).
    void ResponseCompression.warmStatic(path.join(__dirname, 'public'));
    console.log(`Household finance dashboard listening on ${owner.server.address().port}`);
    console.log(JSON.stringify(RequestTiming.startupRecord()));
    // Period-close capture at rollover (ARCHITECTURE.md "Period-close
    // capture"). Off unless both period-history switches are 'on'; it reads
    // data.json from disk and never touches what a page load is served.
    require('./scripts/period-history-auto-capture.js').start({ env: process.env, closeKnown: ServerLiveRefresh.closeKnown, noteOpenRows: ServerLiveRefresh.noteOpenRows,
      loadCanonical: () => JSON.parse(fs.readFileSync(path.join(__dirname, 'data.json'), 'utf8')) });
    for (const signal of ['SIGINT','SIGTERM']) process.once(signal,() => {
      // The composition root owns confirmed custody closure: GAP-1's
      // retire() is local fencing only, so the host's retireCustody()
      // report is the closure receipt — a failed or unconfirmed close
      // is surfaced, never silently assumed. The shutdown sequence
      // runs that retirement concurrently with the HTTP drain (see
      // initiateCompositionShutdown): it never waits for a request
      // that needs the retirement to finish.
      const { custodyReport } = initiateCompositionShutdown(owner, host);
      void custodyReport.then(report => {
        host.close();
        if (report && report.close !== 'confirmed' && report.close !== 'not-started') {
          console.error(`FATAL: custody connection closure ${report.close}.`);
          process.exitCode = 1;
        }
      }, () => host.close());
    });
  }).catch(() => {host.close();console.error('FATAL: server startup unavailable.');process.exitCode=1;});
}
