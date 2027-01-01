'use strict';
/* Read-only provider observation → B91 reconciliation.
 *
 *   node scripts/provider-observe.js --provider lunchmoney --fixture <file>
 *   node scripts/provider-observe.js --provider lunchmoney --live
 *   node scripts/provider-observe.js --provider lunchmoney --live --identity-proof
 *   node scripts/provider-observe.js --provider lunchmoney --fixture <file> --receipt
 *   node scripts/provider-observe.js --provider lunchmoney --fixture <file> --reconciliation-receipt
 *
 * Live mode resolves a Lunch Money token from LUNCHMONEY_ACCESS_TOKEN, or
 * on Windows from the local CurrentUser DPAPI store. It never
 * writes data.json. Unknown provider account IDs stay unmapped and cannot
 * authorize a precise current-period remaining figure. Deliberate
 * non-household accounts use atlasRole household-external. Synthetic
 * fixture mappings cannot authorize a live canonical mapping. Historical
 * represented-event candidates are not current-opening corrections.
 * A live current-state posted window stays 14 days unless that same GET
 * must reach either an unresolved once joint-cash posting date or the
 * previous Seaspan cycle start (at most 120 days back), a dated opening or
 * a goal's tag start (as far back as that day, #2531).
 * It is settlement lookup plus the two-cycle Road Ahead window, not a
 * historical store. Pending coverage is unchanged.
 * Account timestamps stay distinct: balance_as_of, balance_last_update,
 * updated_at, date_last_fetched. Posted evidence prefers semantic balance dates.
 */

const fs = require('fs');
const { isDeepStrictEqual } = require('node:util');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { performance } = require('perf_hooks');
const StageTiming = require('./refresh-stage-timing');
const R = require('./reconcile.js');
const Credentials = require('./local-credentials.js');
const SalaryDiagnostic = require('./salary-match-diagnostic.js');
const CoverageCauses = require('./transaction-coverage-causes.js');
const MinimumCategory = require('./card-minimum-category.js');
const CoverageDiagnostics = require('./coverage-diagnostics.js');

const ROOT = path.join(__dirname, '..');
const DEFAULT_MAP = path.join(ROOT, 'docs', 'connectivity', 'provider-account-map.json');
const LOCAL_MAP = path.join(ROOT, 'docs', 'connectivity', 'provider-account-map.local.json');
const FIXTURE_MAP = path.join(ROOT, 'docs', 'connectivity', 'fixtures', 'provider-account-map.json');
const DEFAULT_IDENTITY = path.join(ROOT, 'docs', 'connectivity', 'transaction-identity.json');
const DEFAULT_DATA = path.join(ROOT, 'data.json');
const LIVE_BASE = 'https://api.lunchmoney.dev/v2';
const TOKEN_ENV = 'LUNCHMONEY_ACCESS_TOKEN';
const PAYROLL_ITEM_NAME_ENV = 'ATLAS_LUNCHMONEY_PAYROLL_RECURRING_ITEM_NAME';
const MAP_JSON_ENV = 'ATLAS_PROVIDER_ACCOUNT_MAP_JSON';
const MAP_PATH_ENV = 'ATLAS_LIVE_OVERLAY_MAP';
const API_BASE_ENV = 'ATLAS_LUNCHMONEY_API_BASE';
const LIVE_MAP_SCHEMA = 'atlas-provider-account-map/v1';
const RECEIPT_SCHEMA = 'atlas-observation-receipt/v1';
const RECONCILIATION_RECEIPT_SCHEMA = 'atlas-obligation-reconciliation-receipt/v1';
const REQUEST_TIMEOUT_MS = 8000;
// The ledger's budgets over about 600 days and the payments of 200 days can take longer to begin. Every reading needs both, so a slow answer
// is waited for: this long without a byte, inside the deadline of the whole refresh.
const LONG_REQUEST_TIMEOUT_MS = 20000;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const CASH_ROLES = new Set(['household-cash']);
const CREDIT_ROLES = new Set(['revolving-credit']);
const EXTERNAL_LIVE_ROLE = 'household-external';
// Roles whose transactions feed household figures: a dropped row on one of them breaks coverage.
const COVERAGE_ACCOUNT_ROLES = new Set(['household-cash', 'household-reserve', 'revolving-credit', 'heloc', 'mortgage']);
const SUPPORTED_LIVE_ROLES = {
  'household-cash': 'cash',
  'household-reserve': 'cash',
  'revolving-credit': 'debts',
  heloc: 'debts',
  mortgage: 'debts',
};
const REQUIRED_LIVE_CASH_IDS = Object.freeze(['chequing-a', 'chequing-b', 'savings']);
const CURRENT_STATE_HISTORY_DAYS = 14;
const RECONCILE_HISTORY_DAYS = 120;
// What a dated opening or a goal's tag start needs is not a number of days:
// the read reaches back to that day, however long ago it is (#2206, #2531).
// This is only the end for a date that cannot be meant, three years. Past it
// the proof is withheld and the page says the opening is not recorded.
const OPENING_HISTORY_DAYS = 1096;
// The 200-day history read (owner decision #821, 2026-11-18): one separate,
// bounded GET of posted history. It feeds the bill sheet's payment history;
// the fixed-amount derivation names no bill from it (Rule 17, #1832: only a
// Dale-confirmed recurring item fixes a bill, and none exists).
const AMOUNT_HISTORY_DAYS = 200;
const BILL_PAYMENT_PENDING_DAYS = 90;
const PENDING_COVERAGE_BASIS = 'is_pending-unbounded';
const PENDING_QUERY_PAGE_LIMIT = 1000;
const PENDING_QUERY_MAX_PAGES = 20;
const PENDING_COVERAGE_REQUIRED_EVIDENCE =
  'GET /v2/transactions?is_pending=true with no start_date/end_date, paginated until has_more=false.';
const Forecast = require('../public/forecast.js');
const { savingsOccurrenceCutoff, savingsCommitmentId } =
  require('../public/forecast-savings.js')({ addDays: Forecast.addDays });
const ObservationMemory = require('./server-observation-memory.js');

function fail(message) {
  const err = new Error(message);
  err.code = 'observe-failed';
  throw err;
}

function parseArgs(argv) {
  const out = {
    provider: null, fixture: null, live: false, map: null,
    data: DEFAULT_DATA, mode: 'current-state', historyDays: null,
    identityProof: false,
    receipt: false,
    reconciliationReceipt: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--provider') out.provider = argv[++i];
    else if (a === '--fixture') out.fixture = argv[++i];
    else if (a === '--live') out.live = true;
    else if (a === '--map') out.map = argv[++i];
    else if (a === '--data') out.data = argv[++i];
    else if (a === '--mode') out.mode = argv[++i];
    else if (a === '--history-days') out.historyDays = Number(argv[++i]);
    else if (a === '--identity-proof') out.identityProof = true;
    else if (a === '--receipt') out.receipt = true;
    else if (a === '--reconciliation-receipt') out.reconciliationReceipt = true;
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

function historyDaysFromArgs(args) {
  if (args && args.historyDays != null && isFinite(args.historyDays)) {
    return Math.max(1, Math.floor(args.historyDays));
  }
  if (args && args.mode === 'reconcile') return RECONCILE_HISTORY_DAYS;
  return CURRENT_STATE_HISTORY_DAYS;
}

function resolveMapPath(args) {
  if (args.map) return args.map;
  if (args.live) {
    if (fs.existsSync(LOCAL_MAP)) return LOCAL_MAP;
    return DEFAULT_MAP;
  }
  return FIXTURE_MAP;
}

function isLoopbackHost(hostname) {
  return LOOPBACK_HOSTS.has(String(hostname || ''));
}

function lunchMoneyApiBase(env) {
  const source = env || process.env;
  const raw = source && source[API_BASE_ENV];
  if (raw == null || String(raw).trim() === '') return LIVE_BASE;
  let parsed;
  try {
    parsed = new URL(String(raw).trim());
  } catch (e) {
    fail('ATLAS_LUNCHMONEY_API_BASE is not a URL.');
  }
  if (!isLoopbackHost(parsed.hostname)) {
    fail('ATLAS_LUNCHMONEY_API_BASE may only point at a loopback host.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    fail('ATLAS_LUNCHMONEY_API_BASE must be http or https.');
  }
  return String(raw).trim().replace(/\/$/, '');
}

function requestLibFor(url) {
  return url.protocol === 'http:' ? http : https;
}

function knownCanonicalIdsByCollection(data) {
  const byCollection = {
    cash: new Set(),
    debts: new Set(),
  };
  const cash = (data && data.plan && data.plan.startingCash) || {};
  for (const row of [].concat(cash.breakdown || [], cash.heldElsewhere || [])) {
    if (row && row.id) byCollection.cash.add(String(row.id));
  }
  const configured = Forecast.savingsEarmarksState(data && data.plan, '9999-12-31');
  if (configured.status === 'ready') {
    for (const pool of configured.pools) byCollection.cash.add(pool.accountId);
  }
  for (const row of (data && data.debts) || []) {
    if (row && row.id) byCollection.debts.add(String(row.id));
  }
  return byCollection;
}

function assertLiveMap(mapDoc, opts) {
  if (!mapDoc || typeof mapDoc !== 'object' || Array.isArray(mapDoc)) {
    fail('live-account-map-invalid');
  }
  if (mapDoc.provider !== 'lunchmoney') fail('Account map is missing or is not a lunchmoney map.');
  if (mapDoc.scope === 'fixture') {
    fail('Fixture account map cannot authorize a live canonical mapping.');
  }
  if (mapDoc.schema !== LIVE_MAP_SCHEMA) fail('live-account-map-invalid');
  assertSavingsLinks(mapDoc);
  const mappings = mapDoc.mappings;
  if (!Array.isArray(mappings)) fail('live-account-map-invalid');
  const providerIds = new Set();
  const atlasKeys = new Set();
  const cashIds = new Set();
  const known = opts && opts.data ? knownCanonicalIdsByCollection(opts.data) : null;
  for (const mapping of mappings) {
    if (!mapping || mapping.providerAccountId == null || mapping.providerAccountId === '') {
      fail('live-account-map-invalid');
    }
    const providerId = String(mapping.providerAccountId);
    if (providerIds.has(providerId)) fail('duplicate-provider-account-id');
    providerIds.add(providerId);
    const role = mapping.atlasRole;
    const collection = mapping.canonical && mapping.canonical.collection;
    const atlasId = mapping.canonical && mapping.canonical.id;
    if (role === EXTERNAL_LIVE_ROLE) {
      if (collection || atlasId) fail('live-account-map-invalid');
      continue;
    }
    if (!role || !SUPPORTED_LIVE_ROLES[role]) fail('unsupported-atlas-role');
    if (!collection || !atlasId) fail('live-account-map-invalid');
    if (SUPPORTED_LIVE_ROLES[role] !== collection) fail('live-account-map-invalid');
    const pools = Forecast.savingsEarmarksState(opts && opts.data && opts.data.plan, '9999-12-31');
    const configuredReserve = collection === 'cash' && pools.status === 'ready' && pools.pools.some(p => p.accountId === atlasId);
    if (role === 'household-reserve' && !configuredReserve) fail('invalid-atlas-account-id');
    const purposeReserve = configuredReserve && pools.pools.some(p => p.accountId === atlasId && p.role === 'purpose-reserve');
    if (configuredReserve && (atlasId !== 'savings' || purposeReserve) && role !== 'household-reserve') fail('unsupported-atlas-role');
    const atlasKey = collection + ':' + String(atlasId);
    if (atlasKeys.has(atlasKey)) fail('live-account-map-invalid');
    atlasKeys.add(atlasKey);
    if (known) {
      const ids = known[collection];
      if (!ids || !ids.has(String(atlasId))) fail('invalid-atlas-account-id');
      if (role === 'household-reserve' && known.debts.has(String(atlasId))) fail('invalid-atlas-account-id');
    }
    if (role === 'household-cash' && collection === 'cash') cashIds.add(String(atlasId));
  }
  const required = Forecast.savingsEarmarksState(opts && opts.data && opts.data.plan, '9999-12-31').status !== 'setup-unknown'
    ? ['chequing-a', 'chequing-b'] : REQUIRED_LIVE_CASH_IDS;
  for (const id of required) {
    if (!cashIds.has(id)) fail('missing-required-cash-mapping');
  }
}

// Optional private-map extension only. No amounts, names, allocation policy or
// provider writes. Missing links preserve the incumbent packet byte shape.
const linkDates = new Map(); // pure: a text is a real day or it is not
function savingsLinkDate(value) {
  let known = linkDates.get(value);
  if (known === undefined) {
    known = readSavingsLinkDate(value);
    if (typeof value !== 'string' || value.length > 10) return known;
    if (linkDates.size >= 8192) linkDates.clear();
    linkDates.set(value, known);
  }
  return known;
}
function readSavingsLinkDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
function assertSavingsLinks(mapDoc) {
  const block = mapDoc?.savingsLinks;
  if (block == null) return;
  const keys = (row, allowed) => row && typeof row === 'object' && !Array.isArray(row)
    && Object.keys(row).every(key => allowed.includes(key));
  const identity = value => typeof value === 'string' && value.length > 0 && value === value.trim()
    || typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
  if (!keys(block, ['version', 'anchorRevision', 'links', 'paidByUsTagId'])
      || !Number.isSafeInteger(block.version) || block.version < 1
      || !Number.isSafeInteger(block.anchorRevision) || block.anchorRevision < 1
      || !Array.isArray(block.links)) fail('savings-links-invalid');
  for (const link of block.links) {
    if (!keys(link, ['categoryId', 'tagId', 'fromPayTagId', 'goalRef', 'occurrenceDate', 'effectiveFrom', 'effectiveThrough'])
        || Object.hasOwn(link, 'categoryId') === Object.hasOwn(link, 'tagId')
        || !identity(link.categoryId ?? link.tagId)
        || !keys(link.goalRef, ['kind', 'id'])
        || !['commitment', 'group', 'yearly-bill', 'budget-reserve'].includes(link.goalRef.kind)
        || typeof link.goalRef.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(link.goalRef.id)
        || !savingsLinkDate(link.occurrenceDate) || !savingsLinkDate(link.effectiveFrom) || !savingsLinkDate(link.effectiveThrough)
        || link.effectiveThrough < link.effectiveFrom) fail('savings-links-invalid');
  }
  // #2755: one planned goal (Christmas) may name a second tag beside its own, for its purchases that were paid from pay.
  const fromPay = block.links.filter(link => Object.hasOwn(link, 'fromPayTagId'));
  if (fromPay.length > 1 || fromPay.some(link => !identity(link.fromPayTagId) || link.goalRef.kind !== 'commitment' || !Object.hasOwn(link, 'tagId')
      || block.links.some(other => Object.hasOwn(other, 'tagId') && String(other.tagId) === String(link.fromPayTagId)))) fail('savings-links-invalid');
  // #2836: the shared marker is distinct from every item's own and legacy from-pay tag. It never names a goal itself.
  if (Object.hasOwn(block, 'paidByUsTagId') && (!identity(block.paidByUsTagId)
      || block.links.some(link => Object.hasOwn(link, 'tagId') && String(link.tagId) === String(block.paidByUsTagId)
        || Object.hasOwn(link, 'fromPayTagId') && String(link.fromPayTagId) === String(block.paidByUsTagId)))) fail('savings-links-invalid');
}

function parseAccountMapJson(raw) {
  let parsed;
  try {
    parsed = JSON.parse(String(raw));
  } catch (e) {
    fail('live-account-map-invalid');
  }
  return parsed;
}

function loadLiveAccountMap(env, data) {
  const source = env || process.env;
  const json = source && source[MAP_JSON_ENV];
  if (json != null && String(json).trim() !== '') {
    const mapDoc = parseAccountMapJson(json);
    assertLiveMap(mapDoc, { data });
    return mapDoc;
  }
  const mapPath = (source && source[MAP_PATH_ENV])
    || (fs.existsSync(LOCAL_MAP) ? LOCAL_MAP : null);
  if (!mapPath) fail('live-account-map-missing');
  let mapDoc;
  try {
    mapDoc = loadJson(mapPath);
  } catch (e) {
    fail('live-account-map-invalid');
  }
  assertLiveMap(mapDoc, { data });
  return mapDoc;
}

function loadJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function mappingFor(mapDoc, providerAccountId) {
  const id = String(providerAccountId);
  return (mapDoc.mappings || []).find(m => String(m.providerAccountId) === id) || null;
}

function dateOnly(value) {
  return Forecast.financialDate(value);
}

// A provider amount is a finite number or a numeric string. The first present
// candidate decides; a present value that is blank, boolean or non-numeric is
// unknown (null), never coerced to 0 or NaN.
function firstNumber(...values) {
  for (const value of values) {
    if (value == null) continue;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value !== 'string' || value.trim() === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

const LEDGER_NAME_MAX = 60;
function ledgerNameOf(raw) {
  for (const value of [raw.display_name, raw.name]) {
    if (typeof value !== 'string') continue;
    const name = value.replace(/\s+/g, ' ').trim();
    if (name) return name.slice(0, LEDGER_NAME_MAX);
  }
  return null;
}

function normalizeLunchMoneyAccount(raw) {
  if (!raw || raw.id == null) fail('Lunch Money account is missing a stable id.');
  return {
    provider: 'lunchmoney',
    providerAccountId: String(raw.id),
    displayName: raw.name || raw.display_name || null,
    // The name the household reads in Lunch Money (owner decision, Dale,
    // 2026-11-20; Grok Bot, rule 17): display_name first, which bank sync
    // never overwrites, else the provider's name. A label only, carried to the
    // page by provider account id; never used to match anything.
    ledgerName: ledgerNameOf(raw),
    institutionName: raw.institution_name || raw.institution || null,
    type: raw.type || null,
    subtype: raw.subtype || raw.type_name || null,
    currency: raw.currency || null,
    balance: firstNumber(raw.balance),
    available: firstNumber(raw.available_balance, raw.available),
    limit: firstNumber(raw.credit_limit, raw.limit),
    updatedAt: raw.updated_at || null,
    balanceAsOf: raw.balance_as_of || null,
    ...(Object.prototype.hasOwnProperty.call(raw, 'balance_last_update')
      ? { balanceLastUpdate: raw.balance_last_update } : {}),
    dateLastFetched: raw.date_last_fetched || null,
    ...(Object.prototype.hasOwnProperty.call(raw, 'last_fetch') ? { lastFetch: raw.last_fetch } : {}),
    ...(Object.prototype.hasOwnProperty.call(raw, 'plaid_last_successful_update')
      ? { lastSuccessfulUpdate: raw.plaid_last_successful_update } : {}),
    ...(Object.prototype.hasOwnProperty.call(raw, 'status') ? { syncStatus: raw.status } : {}),
  };
}

// Posted evidence keeps legacy balance_as_of precedence, then the v2
// semantic balance_last_update. An explicitly unknown/malformed v2 date withholds
// evidence instead of borrowing an object update or sync/fetch timestamp.
// Preserve absence separately for incumbent legacy timestamp compatibility.
// Household conversion remains Forecast.financialDate; UTC below only
// validates calendar identity so impossible dates cannot roll forward.
function postedBalanceEvidenceInstant(account) {
  if (!account || typeof account !== 'object') return null;
  if (account.balanceAsOf) return account.balanceAsOf;
  if (Object.prototype.hasOwnProperty.call(account, 'balanceLastUpdate')) {
    const value = account.balanceLastUpdate;
    if (typeof value !== 'string' || !dateOnly(value)) return null;
    const day = value.trim().slice(0, 10), instant = Date.parse(day + 'T00:00:00Z');
    if (!Number.isFinite(instant) || new Date(instant).toISOString().slice(0, 10) !== day) return null;
    return value;
  }
  return account.updatedAt || account.dateLastFetched || null;
}

// Other non-cash, non-credit roles keep the prior object-update dating so
// daily-refreshed accounts are not silently retimed by a leftover
// balance_as_of. This is not statement-cadence freshness.
function genericAccountEvidenceInstant(account) {
  if (!account || typeof account !== 'object') return null;
  // Incumbent order. A v2 account dated only by balance_last_update keeps a
  // validated semantic date instead of becoming undated (loans no longer
  // borrow the request time).
  return account.updatedAt || account.balanceAsOf || account.dateLastFetched
    || (Object.prototype.hasOwnProperty.call(account, 'balanceLastUpdate')
      ? postedBalanceEvidenceInstant({ balanceLastUpdate: account.balanceLastUpdate }) : null)
    || null;
}

// Mortgage / HELOC balances are dated by their own balance date only:
// legacy balance_as_of, then the validated v2 balance_last_update. An
// object update (updated_at) or a sync time (date_last_fetched) says when
// the record was touched, not when the balance was true, so a loan with no
// genuine balance date is undated (unknown), never current.
function loanBalanceEvidenceInstant(account) {
  if (!account || typeof account !== 'object') return null;
  if (account.balanceAsOf) return account.balanceAsOf;
  return Object.prototype.hasOwnProperty.call(account, 'balanceLastUpdate')
    ? postedBalanceEvidenceInstant({ balanceLastUpdate: account.balanceLastUpdate }) : null;
}

function normalizeLunchMoneyCategory(raw, parentGroupId) {
  if (!raw || raw.id == null) return null;
  // #1878 (rule 17): Lunch Money stores no group on a transaction; a category
  // belongs to a group, so a purchase follows its category when it moves.
  // The read carries a category's group only when the category object names
  // its group (`group_id`, present-but-null included) or is nested under a
  // group. A read that carries neither says nothing about membership, so
  // nothing is recorded and the incumbent label path stays in charge.
  const groupKnown = Object.prototype.hasOwnProperty.call(raw, 'group_id')
    || parentGroupId != null;
  return {
    id: String(raw.id),
    name: raw.name || raw.display_name || null,
    isIncome: raw.is_income === true,
    excludeFromTotals: raw.exclude_from_totals === true,
    excludeFromBudget: raw.exclude_from_budget === true,
    isGroup: raw.is_group === true || raw.is_group_parent === true,
    archived: raw.archived === true || raw.is_archived === true,
    ...(groupKnown
      ? { groupId: raw.group_id != null ? String(raw.group_id)
        : parentGroupId != null ? String(parentGroupId) : null }
      : {}),
  };
}

function categoryIndexFromPayload(payload) {
  const byId = new Map();
  const add = (raw, parentGroupId) => {
    const cat = normalizeLunchMoneyCategory(raw, parentGroupId);
    if (!cat) return;
    byId.set(cat.id, cat);
    const childParent = cat.isGroup ? cat.id : parentGroupId;
    for (const child of raw.children || []) add(child, childParent);
  };
  for (const raw of payload && payload.categories || []) add(raw, null);
  return byId;
}

function tagIndexFromPayload(payload) {
  const byId = new Map();
  const add = raw => {
    if (!raw || raw.id == null) return;
    byId.set(String(raw.id), {
      id: String(raw.id),
      name: raw.name || raw.label || null,
    });
  };
  for (const raw of (payload && payload.tags) || []) add(raw);
  return byId;
}

function resolveRawTags(raw, tagsById) {
  const index = tagsById || new Map();
  const fromObjects = [];
  if (Array.isArray(raw && raw.tags)) {
    for (const item of raw.tags) {
      if (item == null) continue;
      if (typeof item === 'object') {
        const id = item.id != null ? String(item.id) : null;
        const named = id && index.get(id);
        fromObjects.push({
          id,
          name: item.name || item.label || (named && named.name) || null,
        });
        continue;
      }
      if (typeof item === 'number' || (typeof item === 'string' && /^\d+$/.test(item))) {
        const id = String(item);
        const named = index.get(id);
        fromObjects.push({ id, name: (named && named.name) || null });
        continue;
      }
      if (typeof item === 'string') fromObjects.push({ id: null, name: item });
    }
  }
  if (fromObjects.length) return fromObjects;
  const ids = (raw && (raw.tag_ids || raw.tagIds)) || [];
  if (!Array.isArray(ids) || !ids.length) return raw && raw.tags ? raw.tags : null;
  return ids.map(id => {
    const key = String(id);
    const named = index.get(key);
    return { id: key, name: (named && named.name) || null };
  });
}

// A provider transaction ID is trustworthy only as a safe-integer number,
// or as a nonempty string exactly equal to its own trim() — trustworthy
// strings are opaque identities preserved verbatim (case and leading zeros
// are identity; identity remains the String() form, so number 123 and
// string '123' stay the same identity). Everything else — booleans,
// non-finite / non-integer / unsafe numbers, empty or whitespace-padded
// strings, arrays, objects, null/undefined — is untrustworthy:
// unmergeable at fetch (mergeTransactionsById) and rejected at
// normalization through the existing missing-id failure path.
function isTrustworthyTransactionId(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value);
  if (typeof value === 'string') return value.length > 0 && value === value.trim();
  return false;
}

// Lunch Money v2 (spec 2.11.2, POST /transactions/group example): a group
// parent carries plaid_account_id and manual_account_id null; only its
// children (returned with include_children) carry accounts. The parent takes
// the one account every child records, and nothing else: no child, a child
// with no account or with both, or children on different accounts leaves the
// parent without an account (unmapped, fail closed). Children are read for
// their account ids only; they never become rows of their own.
function groupParentAccountId(raw) {
  if (!(raw.is_group_parent === true || raw.is_group === true)) return null;
  const children = Array.isArray(raw.children) ? raw.children : [];
  if (!children.length) return null;
  const accounts = new Set();
  for (const child of children) {
    const plaid = child && child.plaid_account_id != null, manual = child && child.manual_account_id != null;
    if (plaid === manual) return null;
    accounts.add((plaid ? 'plaid:' : 'manual:') + String(plaid ? child.plaid_account_id : child.manual_account_id));
  }
  if (accounts.size !== 1) return null;
  const child = children[0];
  return child.plaid_account_id != null ? child.plaid_account_id : child.manual_account_id;
}

function lunchMoneyTransactionAccountId(raw) {
  return raw.account_id ?? raw.plaid_account_id ?? raw.manual_account_id ?? groupParentAccountId(raw);
}

// Private evidence: normalization may erase the distinction between missing
// and explicitly empty fields. Do not infer negative proof from that shape.
const savingsMarkerInput = Symbol('savings-marker-input');
function readSavingsMarkerInput(raw) {
  if (raw.is_pending !== false || raw.is_group === true || raw.is_group_parent === true
      || raw.has_children === true || (raw.children != null && (!Array.isArray(raw.children) || raw.children.length))
      || raw.pending_transaction_id != null || raw.pendingTransactionId != null) return null;
  const notes = ['notes', 'note'].filter(key => Object.hasOwn(raw, key)).map(key => raw[key]);
  const tagLists = ['tag_ids', 'tagIds', 'tags'].filter(key => Object.hasOwn(raw, key)).map(key => raw[key]);
  if (!notes.length || !notes.every(note => note === null || typeof note === 'string')
      || !tagLists.length || !tagLists.every(Array.isArray)) return null;
  const ids = tagLists.flat().map(tag => tag && typeof tag === 'object' ? tag.id : tag);
  if (!ids.every(isTrustworthyTransactionId)) return null;
  if (notes.some(note => typeof note === 'string' && (noteItemNames(note).length
      || note.split(/\r\n|\r|\n/).some(line => noteItemNames(line).length)))) return null;
  return new Set(ids.map(String));
}

const issuerFeeReversal = Symbol('issuerFeeReversal');
function normalizeLunchMoneyTransaction(raw, categoriesById, tagsById, opts) {
  if (!raw || !isTrustworthyTransactionId(raw.id)) fail('Lunch Money transaction is missing a stable id.');
  const accountId = lunchMoneyTransactionAccountId(raw);
  const categoryId = raw.category_id != null ? String(raw.category_id) : null;
  const fromIndex = categoryId && categoriesById ? categoriesById.get(categoryId) : null;
  const categoryName = raw.category_name || raw.categoryName
    || (fromIndex && fromIndex.name) || null;
  const isIncome = raw.is_income === true
    || (fromIndex && fromIndex.isIncome === true);
  const excludeFromTotals = raw.exclude_from_totals === true
    || (fromIndex && fromIndex.excludeFromTotals === true);
  const excludeFromBudget = raw.exclude_from_budget === true
    || (fromIndex && fromIndex.excludeFromBudget === true);
  const minimumCategoryDebt = fromIndex && categoryName === fromIndex.name && raw.is_pending === false
    ? MinimumCategory.categoryDebt(fromIndex) : null;
  const markerInput = opts?.savingsMarkerAccountIds?.has(String(accountId)) ? readSavingsMarkerInput(raw) : null;
  return {
    ...(markerInput ? { [savingsMarkerInput]: markerInput } : {}),
    // Never infer issuer text from an edited payee or a manual entry.
    ...(typeof raw.original_name === 'string' && /^ANNUAL FEE REVERSAL$/i.test(raw.original_name.trim())
      && raw.manual_account_id == null && (raw.source == null || raw.source === 'plaid')
      && raw.plaid_account_id != null && String(raw.plaid_account_id) === String(accountId)
      ? { [issuerFeeReversal]: true } : {}),
    provider: 'lunchmoney',
    providerTransactionId: String(raw.id),
    providerAccountId: accountId != null ? String(accountId) : null,
    date: raw.date || null,
    // When Lunch Money first listed the row. Internal; the served row carries it only after its pay period (firstListedAt).
    ...(typeof raw.created_at === 'string' && Number.isFinite(Date.parse(raw.created_at)) ? { createdAt: new Date(raw.created_at).toISOString() } : {}),
    amount: lunchMoneyDebitAmount(raw.amount),
    currency: typeof raw.currency === 'string' ? raw.currency.trim().toLowerCase() : null,
    payee: raw.payee || null,
    originalName: raw.original_name || raw.originalName || null,
    notes: raw.notes || raw.note || null,
    tags: resolveRawTags(raw, tagsById),
    // Resolve exact tag identity while it still exists. Names never substitute.
    // A4a: bare tag IDs (tags: [501]) resolve through resolveRawTags too.
    ...(opts?.savingsLinks ? { tagIds: [...new Set([...(Array.isArray(raw.tag_ids) ? raw.tag_ids : []),
      ...(Array.isArray(raw.tags) ? (resolveRawTags({ tags: raw.tags }, null) || []).map(tag => tag && tag.id) : [])]
      .filter(id => isTrustworthyTransactionId(id)).map(String))],
      // #2536: the tag ids of each member a group line carries inside it; null when they were not sent, or when the member's
      // category is income or kept out of totals or Budget, so it is no purchase or return.
      ...((raw.is_group_parent === true || raw.is_group === true) && Array.isArray(raw.children) ? { groupChildTagIds: raw.children.map(child => {
        const own = child && categoriesById?.get(String(child.category_id));
        return Array.isArray(child?.tag_ids) && !own?.isIncome && !own?.excludeFromTotals && !own?.excludeFromBudget ? child.tag_ids.map(String) : null;
      }) } : {}) } : {}),
    externalId: raw.external_id || raw.externalId || null,
    pendingTransactionId: raw.pending_transaction_id || raw.pendingTransactionId || null,
    plaidId: raw.plaid_id || raw.plaidId || null,
    plaidMetadata: raw.plaid_metadata || raw.plaidMetadata || null,
    plaidTransactionId: plaidTransactionIdFromRaw(raw),
    plaidPendingTransactionId: plaidPendingTransactionIdFromRaw(raw),
    isGroup: raw.is_group === true || raw.is_group_parent === true
      || raw.has_children === true,
    // isGroup also covers the older split-parent shape. These explicit
    // Lunch Money group fields qualify Budget's group-posting rule.
    ...(raw.is_group === true || raw.is_group_parent === true ? { isLedgerGroup: true } : {}),
    // v1 parent_id, or v2 group_parent_id (spec 2.11.2) for a row grouped
    // into a group parent.
    parentId: raw.parent_id != null ? String(raw.parent_id)
      : raw.group_parent_id != null ? String(raw.group_parent_id) : null,
    // v2 split identity (spec 2.11.2): a split piece carries split_parent_id
    // and a split parent is_split_parent. Read only by the dropped-row rule
    // (droppedRowCategory), as a v1 parent_id piece is there. Never parentId:
    // the group-parent rules keep group_parent_id / parent_id alone. Like the
    // U5 group child ids, it is present only on a v2 split row, so every other
    // row's shape is unchanged; the served packet rows never carry it.
    ...(raw.split_parent_id != null || raw.is_split_parent === true ? { splitIdentity: true } : {}),
    // U5: the provider ids of the children Lunch Money lists on a group parent,
    // so the coverage stamp can tell a complete cross-account group from a
    // partial one. Internal (never emitted); absent on every other row, so
    // their shape is unchanged.
    ...((raw.is_group_parent === true || raw.is_group === true) && Array.isArray(raw.children)
      ? { groupChildIds: raw.children.map(child => child && isTrustworthyTransactionId(child.id) ? String(child.id) : null) } : {}),
    // Lunch Money v2 transaction recurring_id: the recurring item this row
    // matched. Forecast reads it only to stamp the dogFood flags; it is not
    // published in the served packet.
    recurringId: raw.recurring_id != null ? String(raw.recurring_id) : null,
    pending: raw.is_pending === true,
    savingsPostingEvidence: Object.hasOwn(raw, 'is_pending') && raw.is_pending === false ? 'posted'
      : Object.hasOwn(raw, 'is_pending') && raw.is_pending === true ? 'pending' : 'unknown',
    status: raw.status || null,
    kind: minimumCategoryDebt ? 'card-payment' : raw.kind || null,
    mcc: raw.mcc || raw.plaid_mcc || null,
    categoryId,
    // Internal only, like categoryId: the Lunch Money group id never leaves
    // this module. The sanitized pass translates it to an Atlas row label.
    ...(fromIndex && Object.prototype.hasOwnProperty.call(fromIndex, 'groupId')
      ? { categoryGroupId: fromIndex.groupId } : {}),
    categoryLabel: categoryName,
    minimumCategoryDebt,
    // A pending debit in an exact card-minimum category: a Payment pending
    // label candidate only (card-minimum-category.js). Present only on such a
    // row, so every other row keeps its shape; kind and minimumCategoryDebt
    // stay posted-only.
    ...(fromIndex && categoryName === fromIndex.name && raw.is_pending === true && MinimumCategory.categoryDebt(fromIndex)
      ? { pendingMinimumCategoryDebt: MinimumCategory.categoryDebt(fromIndex) } : {}),
    isIncome,
    excludeFromTotals,
    excludeFromBudget,
    contradictoryEvidence: raw.contradictoryEvidence === true,
    confirmedSettlement: raw.confirmedSettlement === true,
  };
}

function collectLunchMoneyAccounts(payload) {
  if (!payload || typeof payload !== 'object') return [];
  if (Array.isArray(payload.accounts) && payload.accounts.length) return payload.accounts;
  return [].concat(
    Array.isArray(payload.plaid_accounts) ? payload.plaid_accounts : [],
    Array.isArray(payload.manual_accounts) ? payload.manual_accounts : [],
    Array.isArray(payload.assets) ? payload.assets : []
  );
}

function normalizeLunchMoneyPayload(payload, fetchedAt, opts) {
  if (!payload || typeof payload !== 'object') fail('Lunch Money payload is not an object.');
  const categoriesById = categoryIndexFromPayload(payload);
  const tagsById = tagIndexFromPayload(payload);
  // Mapping and transaction references share an untyped account ID. Keep
  // unique accounts usable, but neither copy of a repeated ID is evidence.
  const accounts = collectLunchMoneyAccounts(payload).map(normalizeLunchMoneyAccount);
  const seen = new Set(), ambiguousAccountIds = new Set();
  for (const { providerAccountId } of accounts) {
    if (seen.has(providerAccountId)) ambiguousAccountIds.add(providerAccountId);
    seen.add(providerAccountId);
  }
  const transactions = [], ambiguousAccountTransactions = [];
  for (const raw of payload.transactions || []) {
    const tx = normalizeLunchMoneyTransaction(raw, categoriesById, tagsById, opts);
    (ambiguousAccountIds.has(tx.providerAccountId) ? ambiguousAccountTransactions : transactions).push(tx);
  }
  const txWindow = payload.transactionWindow || payload.transaction_window || null;
  // Capture original declarations before any normalization or row inference.
  // Only literal query dates and an affirmative, noncontradictory completion
  // cross the Savings boundary; absence never earns source provenance.
  const declared = txWindow && typeof txWindow === 'object' && !Array.isArray(txWindow) ? txWindow : {};
  const declaredDate = keys => {
    const values = keys.filter(key => Object.hasOwn(declared, key)).map(key => declared[key]);
    return values.length && values.every(value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
      && value === values[0]) ? values[0] : null;
  };
  const savingsFetchCoverage = {
    complete: Object.hasOwn(declared, 'complete') && declared.complete === true
      && ['hasMore', 'has_more', 'truncated'].every(key => !Object.hasOwn(declared, key)
        || declared[key] == null || declared[key] === false),
    startDate: declaredDate(['startDate', 'start_date']),
    endDate: declaredDate(['endDate', 'end_date']),
  };
  return {
    provider: 'lunchmoney',
    fetchedAt: payload.fetchedAt || fetchedAt,
    acquiredAt: payload.acquiredAt || payload.fetchedAt || fetchedAt, // the fetch itself, also in a dated view
    accounts: accounts.filter(account => !ambiguousAccountIds.has(account.providerAccountId)),
    transactions,
    ambiguousAccountIds,
    ambiguousAccountTransactions,
    // A missing collection is not an empty one: only a delivered array is
    // evidence that there were no transactions (A1).
    transactionsPresent: Array.isArray(payload.transactions),
    pendingCoverage: classifyPendingCoverage(payload),
    transactionWindow: {
      savingsFetchCoverage,
      startDate: (txWindow && (txWindow.startDate || txWindow.start_date)) || null,
      endDate: (txWindow && (txWindow.endDate || txWindow.end_date)) || null,
      complete: txWindow && txWindow.complete === true
        ? true
        : txWindow && (txWindow.complete === false
          || txWindow.truncated === true
          || txWindow.hasMore === true
          || txWindow.has_more === true)
          ? false
          : null,
      hasMore: txWindow && (txWindow.hasMore === true || txWindow.has_more === true)
        ? true
        : txWindow && (txWindow.hasMore === false || txWindow.has_more === false)
          ? false
          : null,
      truncated: !!(txWindow && txWindow.truncated === true),
    },
  };
}

function httpsGetJson(url, token, options) {
  return new Promise((resolve, reject) => {
    const signal = options && options.signal;
    let req;
    const cancelled = () => {
      if (req && typeof req.destroy === 'function') req.destroy();
      done(new Error('Live refresh cancelled.'));
    };
    let settled = false;
    const done = (err, value) => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener('abort', cancelled);
      if (err) reject(err);
      else resolve(value);
    };
    const lib = requestLibFor(url);
    if (signal && signal.aborted) { cancelled(); return; }
    if (signal) signal.addEventListener('abort', cancelled, { once: true });
    req = lib.request(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('aborted', () => done(new Error('Lunch Money request failed.')));
      res.on('error', () => done(new Error('Lunch Money request failed.')));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode === 401 || res.statusCode === 403) {
          done(new Error('Lunch Money rejected the access token. Token value is not logged.'));
          return;
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          done(new Error(`Lunch Money GET ${url.pathname} failed with HTTP ${res.statusCode}.`));
          return;
        }
        try { done(null, JSON.parse(body || '{}')); }
        catch (e) { done(new Error('Lunch Money response was not JSON.')); }
      });
    });
    if (typeof req.setTimeout === 'function') {
      req.setTimeout((options && options.silenceMs) || REQUEST_TIMEOUT_MS, () => {
        if (typeof req.destroy === 'function') req.destroy();
        done(new Error('Lunch Money request timeout.'));
      });
    }
    req.on('error', () => {
      done(new Error('Lunch Money request failed.'));
    });
    req.end();
  });
}

async function tryGetJson(url, token, options) {
  try {
    return await httpsGetJson(url, token, options);
  } catch (err) {
    if (/HTTP 404/.test(err.message)) return null;
    throw err;
  }
}

function accountsFromLivePayloads(plaid, manuals) {
  return [].concat(
    (plaid && (plaid.plaid_accounts || plaid.accounts)) || [],
    (manuals && (manuals.manual_accounts || manuals.assets || manuals.accounts)) || []
  );
}

function lunchMoneyTransactionsUrl(now, historyDays, base) {
  const days = historyDays == null ? CURRENT_STATE_HISTORY_DAYS : Number(historyDays);
  const span = isFinite(days) && days > 0 ? Math.floor(days) : CURRENT_STATE_HISTORY_DAYS;
  const txUrl = new URL(`${base || LIVE_BASE}/transactions`);
  const end = dateOnly(now);
  if (!end) fail('Transaction history range needs a parseable fetch instant.');
  const startMs = Date.parse(now);
  const start = Number.isFinite(startMs)
    ? dateOnly(new Date(startMs - span * 86400000).toISOString())
    : Forecast.addDays(end, -span);
  if (!start) fail('Transaction history start date could not be derived.');
  txUrl.searchParams.set('start_date', start);
  txUrl.searchParams.set('end_date', end);
  txUrl.searchParams.set('include_pending', 'true');
  txUrl.searchParams.set('include_metadata', 'true');
  // v2 returns a group parent with no account of its own; its children
  // (only with include_children) carry the account (groupParentAccountId).
  txUrl.searchParams.set('include_children', 'true');
  txUrl.startDate = start;
  txUrl.endDate = end;
  return txUrl;
}

function lunchMoneyPendingUniverseUrl(base) {
  const txUrl = new URL(`${base || LIVE_BASE}/transactions`);
  txUrl.searchParams.set('is_pending', 'true');
  txUrl.searchParams.set('include_metadata', 'true');
  txUrl.searchParams.set('include_children', 'true');
  return txUrl;
}

function withPage(url, offset, limit) {
  const pageUrl = new URL(url.href);
  pageUrl.searchParams.set('limit', String(limit));
  pageUrl.searchParams.set('offset', String(offset));
  return pageUrl;
}

function coverageDate(value) {
  if (value == null || value === '') return null;
  return String(value);
}

function classifyPendingCoverage(raw) {
  const declared = raw && raw.pendingCoverage;
  if (!declared || typeof declared !== 'object') {
    return {
      complete: false,
      status: 'insufficient',
      basis: null,
      hasMore: null,
      startDate: null,
      endDate: null,
      reason: 'No pending-coverage metadata. A bounded include_pending window is not proof of zero pending.',
      requiredEvidence: PENDING_COVERAGE_REQUIRED_EVIDENCE,
    };
  }
  const startDate = coverageDate(declared.startDate || declared.start_date);
  const endDate = coverageDate(declared.endDate || declared.end_date);
  const basis = declared.basis == null ? null : String(declared.basis);
  const hasMore = declared.hasMore === true || declared.has_more === true
    ? true
    : declared.hasMore === false || declared.has_more === false
      ? false
      : null;
  const truncated = declared.truncated === true;
  const dated = !!(startDate || endDate);
  if (basis !== PENDING_COVERAGE_BASIS || dated) {
    return {
      complete: false,
      status: dated ? 'bounded-window' : 'insufficient',
      basis,
      hasMore,
      startDate,
      endDate,
      reason: dated
        ? 'Pending query is date-bounded. Absence inside that window is not proof of zero pending.'
        : 'Pending coverage basis is not the unbounded is_pending query.',
      requiredEvidence: PENDING_COVERAGE_REQUIRED_EVIDENCE,
    };
  }
  if (truncated || hasMore !== false || declared.complete !== true) {
    return {
      complete: false,
      status: 'insufficient',
      basis,
      hasMore,
      startDate,
      endDate,
      reason: truncated
        ? 'Pending query was truncated before has_more=false.'
        : 'Pending query did not complete with has_more=false.',
      requiredEvidence: PENDING_COVERAGE_REQUIRED_EVIDENCE,
    };
  }
  return {
    complete: true,
    status: 'complete',
    basis,
    hasMore: false,
    startDate: null,
    endDate: null,
    reason: 'Completed is_pending=true query with no date bound.',
    requiredEvidence: null,
  };
}

// Merge the paginated window with the pending universe. The same provider
// id legitimately appears in both (a pending row, or a pending/posted union
// across the two queries). A later copy is dropped when it is byte-identical
// to a kept copy or is pending behind an already posted row. Keep distinct
// pending copies for the same conflict checks as direct fixture input.
// A later distinct posted copy is always kept, whatever arrived
// first, so collapseByProviderTransactionId decides: a pending/posted pair
// becomes one posted row, and two different posted records for one id are a
// posted duplicate with incomplete coverage, exactly as for direct fixture
// input. Merging never decides which posted copy is true.
function rawPosted(tx) {
  return tx.is_pending !== true;
}

function mergeTransactionsById(primary, extra, pendingUniverseIdentified) {
  const out = [];
  const kept = new Map();
  const all = [].concat(primary || [], extra || []);
  for (const [index, raw] of all.entries()) {
    // A provider cannot assert absence or create a conflict with our
    // private acquisition stamp. Strip it before comparing either copy.
    let tx = raw;
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && Object.hasOwn(raw, 'atlasPendingAbsentAt')) {
      tx = { ...raw };
      delete tx.atlasPendingAbsentAt;
    }
    if (!tx || !isTrustworthyTransactionId(tx.id)) {
      out.push(tx);
      continue;
    }
    const id = String(tx.id);
    const copies = kept.get(id);
    if (!copies) {
      kept.set(id, [{ tx, text: JSON.stringify(tx), index: out.length }]);
      out.push(tx);
      continue;
    }
    const text = JSON.stringify(tx);
    if (copies.some(copy => copy.text === text)) continue;
    if (!rawPosted(tx) && copies.some(copy => rawPosted(copy.tx))) continue;
    // The complete pending query starts after the dated read finishes.
    // Only a revised amount for the same hold can supersede it. Within
    // one query, or if identity fields changed, order proves nothing.
    if (pendingUniverseIdentified && index >= (primary || []).length && copies.length === 1
        && !rawPosted(tx) && !rawPosted(copies[0].tx)
        && lunchMoneyDebitAmount(tx.amount) > 0 && lunchMoneyDebitAmount(copies[0].tx.amount) > 0
        && isDeepStrictEqual({ ...copies[0].tx, amount: tx.amount }, tx)) {
      out[copies[0].index] = tx;
      continue;
    }
    copies.push({ tx, text });
    out.push(tx);
  }
  return out;
}

// #2627, #2640: the ledger can hold one bank transaction under two of its own
// ids. The bank's transaction number proves it: another payment never carries
// it. One row stays (the lowest ledger id, so a copy that arrives later
// changes nothing), before any reader sees either, so page, replay and saves
// read the same rows. Every row with that number must be the same record; a
// split or grouped row shares its number rightly. Anything less stays as it
// is: equal amount, day and shop never prove a copy (rule 17).
function onePerBankTransaction(rows) {
  const byNumber = new Map();
  for (const tx of rows) {
    const number = isTrustworthyTransactionId(tx?.id) ? plaidTransactionIdFromRaw(tx) : null;
    if (number) byNumber.set(number, [...(byNumber.get(number) || []), tx]);
  }
  const record = ({ id, created_at, updated_at, ...rest }) => rest;
  const partOfAnother = tx => ['parent_id', 'group_parent_id', 'split_parent_id'].some(key => tx[key] != null)
    || ['is_group', 'is_group_parent', 'is_split_parent', 'has_children'].some(key => tx[key] === true)
    || tx.children?.length > 0;
  const copies = new Set();
  for (const list of byNumber.values()) {
    if (list.length < 2 || list.some(partOfAnother)
      || !list.every(tx => isDeepStrictEqual(record(tx), record(list[0])))) continue;
    const kept = list.reduce((first, tx) => (tx.id < first.id ? tx : first));
    for (const tx of list) if (tx !== kept) copies.add(tx);
  }
  return copies.size ? rows.filter(tx => !copies.has(tx)) : rows;
}

async function fetchLunchMoneyTransactionsPaged(url, token, opts) {
  const limit = (opts && opts.limit) || PENDING_QUERY_PAGE_LIMIT;
  const maxPages = (opts && opts.maxPages) || PENDING_QUERY_MAX_PAGES;
  const all = [];
  let offset = 0;
  let hasMore = null;
  let pages = 0;
  let truncated = false;
  const note = code => {
    try { opts?.onCoverageDiagnostic?.({ [code]: 1 }); } catch (_) { /* Diagnostics never affect the fetch. */ }
  };
  while (pages < maxPages) {
    const payload = await httpsGetJson(withPage(url, offset, limit), token, opts);
    if (!payload || !Array.isArray(payload.transactions)) {
      note('transactions-array-malformed');
      // A 200 page without a transactions array is malformed, not a genuine
      // empty window: fail closed exactly like the missing-has_more path.
      hasMore = null;
      truncated = true;
      break;
    }
    const txs = payload.transactions;
    all.push(...txs);
    pages += 1;
    if (payload && payload.has_more === true) {
      hasMore = true;
      if (txs.length === 0) {
        note('empty-page-with-more');
        truncated = true;
        break;
      }
      offset += limit;
      continue;
    }
    if (payload && payload.has_more === false) {
      hasMore = false;
      break;
    }
    hasMore = null;
    truncated = true;
    note(Object.hasOwn(payload, 'has_more') ? 'has-more-invalid' : 'has-more-missing');
    break;
  }
  if (hasMore === true && pages >= maxPages) {
    truncated = true;
    note('page-limit-reached');
  }
  return {
    transactions: all,
    hasMore,
    complete: hasMore === false && truncated !== true,
    truncated,
    pages,
  };
}

async function resolveLiveToken(options) {
  const resolved = await Credentials.resolveLunchMoneyAccessToken(options);
  return resolved.token;
}

async function resolveLiveCredential(options) {
  return Credentials.resolveLunchMoneyAccessToken(options);
}

// At most this many Lunch Money reads in flight at once for one observation.
// Four keeps one refresh's burst modest (the provider's documented limits are
// per token; one refresh issues about ten reads plus pages) while letting the
// slowest paged reads overlap with the small catalogue reads.
const LIVE_READ_CONCURRENCY = 4;
// Runs the named reads with at most LIVE_READ_CONCURRENCY in flight, in list
// order. Each read gets a signal that aborts when the outer signal aborts or
// when another read fails. Resolves to { name: value }. Rejects with the
// earliest-listed genuine failure (a read cancelled only because a sibling
// failed is not a genuine failure); after an outer abort, with the first
// failure seen. Per-read wall ms go to the stage timing line (timing only).
async function liveParallelReads(tasks, outerSignal) {
  const controller = new AbortController();
  const onOuter = () => controller.abort();
  if (outerSignal) {
    if (outerSignal.aborted) controller.abort();
    else outerSignal.addEventListener('abort', onOuter, { once: true });
  }
  const results = {}, failures = [];
  let next = 0;
  const runOne = async index => {
    const [name, run] = tasks[index];
    const started = performance.now();
    try { results[name] = await run(controller.signal); }
    catch (error) {
      // A cancellation (outer abort or a sibling's failure) is never a provider failure; any other error
      // (an HTTP failure, a timeout) is genuine and wins over cancellation, even after an outer abort.
      const cancelled = controller.signal.aborted && error && error.message === 'Live refresh cancelled.';
      if (!cancelled) failures.push({ index, error });
      controller.abort();
    } finally {
      StageTiming.providerRead(name, performance.now() - started);
    }
  };
  const worker = async () => {
    while (next < tasks.length && !controller.signal.aborted) await runOne(next++);
  };
  try {
    await Promise.all(Array.from({ length: Math.min(LIVE_READ_CONCURRENCY, tasks.length) }, worker));
  } finally {
    if (outerSignal) outerSignal.removeEventListener('abort', onOuter);
  }
  if (failures.length) throw failures.sort((x, y) => x.index - y.index)[0].error;
  if (controller.signal.aborted) throw new Error('Live refresh cancelled.');
  return results;
}

// #2622: a move the bank itself makes between two of the household's accounts carries no TFR reference. It names the other account by
// number on each side ("PTS TO: ...8391" out of the account ending 5274, "PTS FRM: ...5274" into the one ending 8391). A pair needs all
// of it: the bank's own two texts and no other, whole, each ending in the other account's last digits, on one day, for exactly opposite
// amounts, both posted, and no second row fits either side. Other words with the same endings can be two payments of their own.
// Known limit: the ledger knows only the last digits, so two outside accounts with the endings of both of ours would pass.
// Returns transaction id -> the id of its other side, for both rows. Whose accounts they are is asked where the pair is used.
const BANK_MOVE_TEXT_RE = /^PTS (TO|FRM):\s*(\d+)$/i;
function bankNamedMoves(accounts, transactions) {
  const endings = new Map(), moves = new Map(), legs = [];
  for (const account of accounts || []) {
    const ending = typeof account?.mask === 'string' ? account.mask.trim() : '';
    if (account?.id != null && /^\d{3,}$/.test(ending)) endings.set(String(account.id), ending);
  }
  for (const raw of transactions || []) {
    const text = typeof raw?.original_name === 'string' && BANK_MOVE_TEXT_RE.exec(raw.original_name.trim());
    if (!text || raw.id == null || raw.is_pending !== false || raw.is_group_parent === true || raw.is_group === true || raw.group_parent_id != null) continue;
    const named = [...endings].filter(([, ending]) => text[2].endsWith(ending));
    const cents = Math.round(lunchMoneyDebitAmount(raw.amount) * 100), from = raw.plaid_account_id ?? raw.manual_account_id;
    if (named.length !== 1 || from == null || !cents || (text[1].toUpperCase() === 'TO') !== cents > 0) continue;
    legs.push({ id: String(raw.id), account: String(from), other: named[0][0], date: raw.date, cents, currency: raw.currency });
  }
  const fits = (a, b) => a !== b && a.cents === -b.cents && a.date === b.date && a.currency === b.currency && a.account === b.other && b.account === a.other;
  for (const leg of legs) {
    const [other, second] = legs.filter(row => fits(leg, row));
    if (other && !second && legs.filter(row => fits(other, row)).length === 1) moves.set(leg.id, other.id);
  }
  return moves;
}
// The mark a bank read leaves on both rows. A kept reading holds no account digits, so it reads the move from there.
function markBankNamedMoves(accounts, transactions) {
  const moves = bankNamedMoves(accounts, transactions);
  return transactions.map(raw => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
    const { atlasNamedMove, ...row } = raw; // never the provider's own word
    return moves.has(String(raw.id)) ? { ...row, atlasNamedMove: moves.get(String(raw.id)) } : atlasNamedMove === undefined ? raw : row;
  });
}

async function fetchLunchMoneyLive(token, now, historyDays, options) {
  if (!token) fail('Live observation has no Lunch Money credential.');
  const env = options && options.env ? options.env : process.env;
  const base = lunchMoneyApiBase(env);
  const txUrl = lunchMoneyTransactionsUrl(now, historyDays, base);
  const me = await httpsGetJson(new URL(`${base}/me`), token, options);
  // Official v2 /me userObject.account_id identifies the budget account;
  // user id, names and email are NOT household identity. Keep this private
  // lifecycle attestation outside the financial source payload/receipts.
  if (Number.isSafeInteger(me?.account_id) && me.account_id >= 0) {
    options?.onHouseholdIdentity?.(String(me.account_id));
  }
  // Other than the ordered transaction reads below, the remaining reads run in
  // parallel under a small concurrency cap (LIVE_READ_CONCURRENCY). Each read
  // makes exactly the requests it made when run in sequence: pagination stays
  // sequential within a read, and manual_accounts still falls back to /assets
  // only after its own 404. Fail-closed is unchanged: the first required
  // read to fail aborts every read still in flight, and the fetch rejects with
  // the earliest-listed genuine failure. An outer abort cancels everything.
  let datedTransactionsRead;
  const reads = await liveParallelReads([
    ['plaidBalances', signal => tryGetJson(new URL(`${base}/plaid_accounts`), token, { ...options, signal })],
    ['manualBalances', async signal => {
      const sub = { ...options, signal };
      return (await tryGetJson(new URL(`${base}/manual_accounts`), token, sub))
        || tryGetJson(new URL(`${base}/assets`), token, sub);
    }],
    // Categories are fetched without tryGetJson's 404-to-null swallow: a
    // transaction whose raw row carries only a category_id takes its label
    // and income flag solely from this index, so a swallowed 404 would
    // silently degrade classification while the observation still qualified
    // as complete. A categories failure must reject the whole fetch, exactly
    // like a 503 already does through tryGetJson's rethrow (ATLAS-067 FR2).
    ['categories', signal => httpsGetJson(new URL(`${base}/categories`), token, { ...options, signal })],
    // Tags are fetched without tryGetJson's 404-to-null swallow either: tag
    // names are classification inputs (a tag named fuel/gas is explicit fuel
    // evidence, a tag named for a household member assigns the personal
    // owner), so a tags failure must reject the whole fetch (ATLAS-067 tags).
    ['tags', signal => httpsGetJson(new URL(`${base}/tags`), token, { ...options, signal })],
    ['transactions', signal => {
      datedTransactionsRead = fetchLunchMoneyTransactionsPaged(txUrl, token, { ...options, signal });
      return datedTransactionsRead;
    }],
    ['recurring', signal => fetchRecurringEvidence(token, txUrl, base, { ...options, signal })],
    ['budgets', signal => fetchBudgetEvidence(token, base, now, { ...options, signal })],
    ...(options && options.amountHistory === true
      ? [['amountHistory', signal => fetchAmountHistory(token, now, base, { ...options, signal })]] : []),
    ['pending', async signal => {
      // Rule 17, #1748: absence has to follow the dated view that still
      // contains the authorization. An overlapping read can miss a new row.
      await datedTransactionsRead;
      if (signal.aborted) fail('Live refresh cancelled.');
      return fetchLunchMoneyTransactionsPaged(lunchMoneyPendingUniverseUrl(base), token, { ...options, signal });
    }],
  ], options && options.signal);
  const plaid = reads.plaidBalances, manuals = reads.manualBalances;
  const categoriesPayload = reads.categories, tagsPayload = reads.tags;
  const txPage = reads.transactions, pendingPage = reads.pending;
  const recurringItems = reads.recurring, lunchMoneyBudgets = reads.budgets;
  // Resolve the owner's private item name at acquisition, before replay drops
  // descriptions. The selected ID is private source evidence, not a payday.
  const recurringRead = recurringItems?.status === 'read' ? recurringItems.read : null;
  const nameSetting = env[PAYROLL_ITEM_NAME_ENV];
  const payrollItemName = typeof nameSetting === 'string' ? nameSetting.trim() : '';
  const namedItems = payrollItemName && recurringRead?.complete === true
    && recurringRead.unexpectedPaginationEvidence === false
    ? recurringRead.items.filter(item => item.description === payrollItemName) : [];
  const payrollRecurringItemId = namedItems.length === 1 && namedItems[0].status === 'reviewed'
    ? namedItems[0].providerId : null;
  const amountHistory = reads.amountHistory;
  const activePendingIds = new Set();
  const activePlaidIds = new Set();
  const pendingUniverseIdentified = pendingPage.complete === true && pendingPage.transactions.every(tx => {
    if (tx?.is_pending !== true || !isTrustworthyTransactionId(tx.id) || activePendingIds.has(String(tx.id))) return false;
    activePendingIds.add(String(tx.id));
    const plaidId = plaidTransactionIdFromRaw(tx);
    if (plaidId) activePlaidIds.add(plaidId);
    return true;
  });
  const transactions = onePerBankTransaction(
    mergeTransactionsById(txPage.transactions, pendingPage.transactions, pendingUniverseIdentified)).map(tx => {
    if (!tx || typeof tx !== 'object' || Array.isArray(tx)) return tx;
    const absent = txPage.complete === true && pendingUniverseIdentified && tx.is_pending === true
      && isTrustworthyTransactionId(tx.id) && !activePendingIds.has(String(tx.id))
      && !activePlaidIds.has(plaidTransactionIdFromRaw(tx));
    return absent ? { ...tx, atlasPendingAbsentAt: now } : tx;
  });
  const accounts = accountsFromLivePayloads(plaid, manuals);
  return {
    provider: 'lunchmoney',
    fetchedAt: now,
    accounts,
    categories: (categoriesPayload && (categoriesPayload.categories || categoriesPayload)) || [],
    tags: (tagsPayload && (tagsPayload.tags || tagsPayload)) || [],
    transactions: markBankNamedMoves(accounts, transactions),
    transactionWindow: {
      startDate: txUrl.startDate,
      endDate: txUrl.endDate,
      complete: txPage.complete === true,
      hasMore: txPage.hasMore,
      truncated: txPage.truncated === true,
    },
    pendingCoverage: {
      complete: pendingPage.complete === true,
      basis: PENDING_COVERAGE_BASIS,
      hasMore: pendingPage.hasMore,
      startDate: null,
      endDate: null,
      truncated: pendingPage.truncated === true,
    },
    recurringItems,
    ...(payrollRecurringItemId ? { payrollRecurringItemId } : {}),
    lunchMoneyBudgets,
    ...(amountHistory ? { amountHistory } : {}),
  };
}

// Lunch Money budgets (owner decision, #821, 2026-11-18: budget amounts come
// from Lunch Money; lead rulings Q1-Q5). Two GET reads per observation:
// /budgets/settings (period granularity, quantity, anchor) and /summary with
// occurrences, over a window from budgetReadStart(today) to
// BUDGET_READ_LOOKAHEAD_DAYS after. A non-aligned range still returns every
// budget period it fully contains, each with its own dates and `budgeted`.
// Forecast takes a line's target from it (withLunchMoneyBudgets), so it is a
// needed source like the rows: without the whole answer the fetch fails, and the
// last complete picture stays. Before, the plan's own target stood in, and
// Surplus was too high wherever the ledger's budget is the larger one. A ledger
// with no budget set answers with none; that is a good answer. Cancellation
// still cancels.
// A budget set once carries forward for as long as nobody changes it, so its
// month must stay inside the window: one that falls out leaves the row with no
// ledger budget (#2531). 400 days back, and from February 6, 2027 on always
// from January 2026: a budget the read holds then is never lost, and one it
// does not hold never comes back. Only the small per-period budget fields grow.
const BUDGET_READ_LOOKBACK_DAYS = 400;
const BUDGET_READ_FROM = '2026-01-01';
const BUDGET_READ_LOOKAHEAD_DAYS = 200;
function budgetReadStart(day) {
  const start = Forecast.addDays(day, -BUDGET_READ_LOOKBACK_DAYS);
  return start > BUDGET_READ_FROM ? BUDGET_READ_FROM : start;
}
async function fetchBudgetEvidence(token, base, now, options) {
  let settings, summary, request;
  try {
    const day = dateOnly(now);
    if (!day) fail('No day to ask for.');
    settings = await httpsGetJson(new URL(`${base}/budgets/settings`), token, options);
    const url = new URL(`${base}/summary`);
    const startDate = budgetReadStart(day);
    const endDate = Forecast.addDays(day, BUDGET_READ_LOOKAHEAD_DAYS);
    url.searchParams.set('start_date', startDate);
    url.searchParams.set('end_date', endDate);
    url.searchParams.set('include_occurrences', 'true');
    summary = await httpsGetJson(url, token, { ...options, silenceMs: LONG_REQUEST_TIMEOUT_MS });
    // The exact query bounds, so a month no occurrence row names can be told from a month outside the read.
    request = { start_date: startDate, end_date: endDate };
  } catch (err) {
    if (options && options.signal && options.signal.aborted) throw err;
    throw new Error(`Lunch Money budgets request failed. ${err.message}`);
  }
  if (typeof (settings && settings.budget_period_granularity) !== 'string' || !Array.isArray(summary && summary.categories)) {
    fail('Lunch Money budgets request failed. The answer is not whole.');
  }
  return { status: 'read', settings, summary, request };
}

// The fixed-amount history read: GET /v2/transactions over AMOUNT_HISTORY_DAYS,
// paged. A bill can be proved paid by its earlier payments alone, so it is a needed source like the rows: without the
// whole history the fetch fails, and the last complete picture stays. Before, such a bill stayed due, and a finished
// period was saved too low by its amount.
async function fetchAmountHistory(token, now, base, options) {
  const url = lunchMoneyTransactionsUrl(now, AMOUNT_HISTORY_DAYS, base);
  const window = { startDate: url.startDate, endDate: url.endDate };
  try {
    // Coverage diagnostics describe the observation window only; the history
    // overlaps it, so its rows are never counted a second time.
    const { onCoverageDiagnostic, ...quiet } = options || {};
    const page = await fetchLunchMoneyTransactionsPaged(url, token, { ...quiet, silenceMs: LONG_REQUEST_TIMEOUT_MS });
    if (page.complete !== true) fail('The answer is not whole.');
    return { transactions: onePerBankTransaction(page.transactions), transactionWindow: { ...window,
      complete: true, hasMore: page.hasMore, truncated: page.truncated === true } };
  } catch (err) {
    if (options && options.signal && options.signal.aborted) throw err;
    throw new Error(`Lunch Money payment history request failed. ${err.message}`);
  }
}

// Lunch Money reviewed recurring items (owner, #821 6956651970): one GET of
// /recurring_items for the transaction window, through the restored
// fail-closed reader (scripts/provider-recurring-items.js), suggestions not
// requested. The bill matching reads it, so it is a needed source like the
// rows and balances (#2793): without the whole list the fetch fails, and the
// last complete picture stays. A list that is read and empty is a good answer.
// Cancellation still cancels. Required lazily: that module requires this one.
async function fetchRecurringEvidence(token, txUrl, base, options) {
  let read;
  try {
    read = await require('./provider-recurring-items.js').fetchRecurringItems({
      startDate: txUrl.startDate, endDate: Forecast.addDays(txUrl.endDate, RECURRING_READ_LOOKAHEAD_DAYS),
      includeSuggested: false, token, base,
      fetchOptions: { signal: options && options.signal },
    });
  } catch (err) {
    if (options && options.signal && options.signal.aborted) throw err;
    throw new Error(`Lunch Money recurring items request failed. ${err.message}`);
  }
  // Announced as one page of several: the rest is missing, and nobody can tell which bills are in it.
  if (read.unexpectedPaginationEvidence) fail('Lunch Money recurring items request failed. The list is not whole.');
  return { status: 'read', read };
}

function round2(v) {
  return Math.round(Number(v) * 100) / 100;
}

function parseIsoDate(value) {
  const d = dateOnly(value);
  if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  return d;
}

function calendarDaysBetween(from, to) {
  const a = parseIsoDate(from);
  const b = parseIsoDate(to);
  if (!a || !b) return null;
  const ms = Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z');
  if (!isFinite(ms)) return null;
  return Math.round(ms / 86400000);
}

// Lunch Money v2: positive amount = debit, negative amount = credit.
// That sign is fixed and does not follow the user's display preference.
function lunchMoneyDebitAmount(amount) {
  // Qualify the provider's scalar decimal before conversion. JavaScript's
  // Number coercion would invent zero/one from blanks, booleans or arrays.
  if (typeof amount === 'string') {
    const decimal = amount.trim();
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(decimal)) return null;
    amount = Number(decimal);
  }
  return typeof amount === 'number' && Number.isFinite(amount) ? amount : null;
}

function billPaymentPayees(plan, extra) {
  const labels = [];
  const push = value => {
    if (value == null || value === '') return;
    const s = String(value);
    if (!labels.some(x => x.toLowerCase() === s.toLowerCase())) labels.push(s);
  };
  for (const row of [].concat(
    extra || [],
    (plan && plan.bills) || [],
    (plan && plan.obligations) || [],
    (plan && plan.commitments) || []
  )) {
    if (typeof row === 'string') push(row);
    else if (row && row.label) push(row.label);
  }
  return labels;
}

function isBillOrPaymentTransaction(tx, plan, extraPayees) {
  if (!tx) return false;
  if (tx.kind === 'bill-payment' || tx.kind === 'payment') return true;
  const payee = tx.payee ? String(tx.payee).toLowerCase() : '';
  // The stamped bank descriptor (see stampIdentityDescriptors) survives a
  // Lunch Money payee rename. It is read forward only (descriptor contains
  // the label): a short raw descriptor never qualifies by being contained
  // in a longer bill label.
  const originals = (identityDescriptorFields(tx) || []).map(value => String(value).toLowerCase());
  if (!payee && !originals.length) return false;
  const billPay = /\b(bill payment|bill pay)\b/;
  if ((payee && billPay.test(payee)) || originals.some(value => billPay.test(value))) return true;
  return billPaymentPayees(plan, extraPayees).some((label) => {
    const l = String(label).toLowerCase();
    return (payee && (payee.includes(l) || l.includes(payee)))
      || originals.some(value => value.includes(l));
  });
}

function pendingForecastTreatment(tx, asOf, opts) {
  const historicalStatus = tx && tx.pending ? 'pending' : 'posted';
  if (!tx || !tx.pending) {
    return {
      treatment: 'confirmed-settled',
      historicalStatus,
      confidence: 'confirmed',
      conflict: false,
    };
  }
  if (tx.contradictoryEvidence === true || (opts && opts.contradictoryEvidence === true)) {
    return {
      treatment: 'unresolved',
      historicalStatus: 'pending',
      confidence: 'unresolved',
      conflict: true,
    };
  }
  if (tx.confirmedSettlement === true || (opts && opts.confirmedSettlement === true)) {
    return {
      treatment: 'confirmed-settled',
      historicalStatus: 'pending',
      confidence: 'confirmed',
      conflict: false,
    };
  }
  const age = calendarDaysBetween(tx.date, asOf);
  const billOrPayment = isBillOrPaymentTransaction(
    tx,
    opts && opts.plan,
    opts && opts.billPaymentPayees
  );
  if (billOrPayment && age != null && age > BILL_PAYMENT_PENDING_DAYS) {
    return {
      treatment: 'presumed-settled-for-current-forecast',
      historicalStatus: 'pending',
      confidence: 'inferred',
      conflict: false,
      ageDays: age,
    };
  }
  return {
    treatment: 'unresolved',
    historicalStatus: 'pending',
    confidence: 'unresolved',
    conflict: false,
    ageDays: age,
  };
}

function collapseByProviderTransactionId(transactions) {
  const byId = new Map();
  for (const tx of transactions || []) {
    const id = tx && tx.providerTransactionId;
    if (!id) continue;
    const list = byId.get(id) || [];
    list.push(tx);
    byId.set(id, list);
  }
  const collapsed = [];
  const identityEvidence = [];
  for (const [id, list] of byId) {
    const posted = list.filter(t => t.pending !== true);
    const pending = list.filter(t => t.pending === true);
    if (posted.length && pending.length && posted.length === 1) {
      const winner = posted[0];
      collapsed.push(Object.assign({}, winner, {
        pending: false,
        priorPending: true,
        identity: id,
      }));
      identityEvidence.push({
        providerTransactionId: id,
        transition: 'pending-to-posted',
        pendingCount: pending.length,
        postedCount: posted.length,
        ghostPending: false,
        doubleCounted: false,
      });
    } else if (posted.length > 1) {
      // Astra A3 (lead ruling (c)): one provider id delivered more than once
      // as posted is never resolved by picking a copy and never trusted as
      // complete. Matching the existing invariant that an exact duplicate
      // identity within one observation fails closed, every copy stays in
      // the shared list exactly as on main (other consumers' guards, and the
      // settlement crosswalk's ambiguity refusal, read the duplicate); the
      // actuals pass adds a dropped-row count, so transaction coverage is
      // incomplete and Forecast's coverage gate withholds dependent figures.
      const disagrees = POSTED_DUPLICATE_FIELDS.filter(field => {
        const first = postedDuplicateValue(posted[0], field);
        return posted.some(t => postedDuplicateValue(t, field) !== first);
      });
      // A pending copy beside two posted copies is the same transaction's
      // earlier state; only the posted copies are carried, as in the
      // pending-to-posted branch, so nothing counts as pending twice.
      collapsed.push(...posted);
      identityEvidence.push(Object.assign({
        providerTransactionId: id,
        transition: disagrees.length ? 'posted-duplicate-conflict' : 'posted-duplicate',
        pendingCount: pending.length,
        postedCount: posted.length,
        dropped: true,
        reason: disagrees.length ? 'posted-duplicate-disagrees' : 'posted-duplicate-identity',
      }, disagrees.length ? { disagreeingFields: disagrees } : {}));
    } else if (pending.length > 1) {
      // Upstream finding 3: refuse only the repeated pending identity rather
      // than letting both copies inflate exposure or emit duplicate local IDs.
      // One posted replacement still takes the pending-to-posted branch above.
      const disagrees = POSTED_DUPLICATE_FIELDS.filter(field => {
        const first = postedDuplicateValue(pending[0], field);
        return pending.some(t => postedDuplicateValue(t, field) !== first);
      });
      identityEvidence.push(Object.assign({
        providerTransactionId: id,
        transition: disagrees.length ? 'pending-duplicate-conflict' : 'pending-duplicate',
        pendingCount: pending.length,
        postedCount: 0,
        dropped: true,
        reason: disagrees.length ? 'pending-duplicate-disagrees' : 'pending-duplicate-identity',
      }, disagrees.length ? { disagreeingFields: disagrees } : {}));
    } else {
      collapsed.push(...list);
    }
  }
  return { transactions: collapsed, identityEvidence };
}

const POSTED_DUPLICATE_FIELDS = ['amount', 'date', 'account', 'currency'];

function postedDuplicateValue(tx, field) {
  if (field === 'amount') {
    const n = Number(tx.amount);
    return tx.amount == null || tx.amount === '' || !Number.isFinite(n) ? 'raw:' + String(tx.amount) : String(n);
  }
  if (field === 'date') return dateOnly(tx.date) || 'raw:' + String(tx.date);
  if (field === 'account') return String(tx.providerAccountId);
  return String(tx.currency);
}

// Accept the provider's explicit child roster, not a date/amount match.
// A grouped view cannot contribute both the parent and its child movements.
function pendingSplitProof(parent, transactions, asOf, opts) {
  if (parent.isGroup !== true || !isTrustworthyTransactionId(parent.providerTransactionId)) return 'standalone';
  const parentId = String(parent.providerTransactionId);
  const children = transactions.filter(tx => tx && tx !== parent && tx.parentId === parentId);
  const ids = parent.groupChildIds;
  if (!children.length && !ids?.length) return 'standalone';
  if (!Array.isArray(ids) || !ids.length || ids.length !== children.length
      || ids.some(id => !isTrustworthyTransactionId(id)) || new Set(ids).size !== ids.length) return 'unresolved';
  const present = children.map(row => row.providerTransactionId);
  if (new Set(present).size !== present.length || !present.every(id => ids.includes(id))
      || transactions.filter(tx => tx && tx.providerTransactionId === parent.providerTransactionId).length !== 1) return 'unresolved';
  const exactCents = row => {
    const amount = lunchMoneyDebitAmount(row.amount);
    if (amount == null) return null;
    const scaled = amount * 100, cents = Math.round(scaled);
    return Number.isSafeInteger(cents) && Math.abs(scaled - cents) < 0.000001 ? cents : null;
  };
  const treatment = pendingForecastTreatment(parent, asOf, opts);
  const stable = row => !row.pendingPostedDuplicate && !row.pendingPostedAmbiguous
    && !pendingForecastTreatment(row, asOf, opts).conflict;
  const total = children.reduce((sum, row) => {
    const part = exactCents(row);
    return sum != null && part != null && Number.isSafeInteger(sum + part) ? sum + part : null;
  }, 0);
  return stable(parent) && children.every(row => row.pending === true && row.isGroup !== true
      && row.providerAccountId === parent.providerAccountId && row.date === parent.date && row.currency === parent.currency
      && stable(row) && pendingForecastTreatment(row, asOf, opts).treatment === treatment.treatment)
    && total != null && total === exactCents(parent)
    ? 'represented' : 'unresolved';
}

function pendingComponentsForCard(transactions, mapping, asOf, opts) {
  const accountId = mapping && mapping.providerAccountId != null
    ? String(mapping.providerAccountId) : null;
  const components = [];
  let splitUnresolved = false;
  if (!accountId || !CREDIT_ROLES.has(mapping.atlasRole)) return { components, splitUnresolved };
  for (const tx of transactions || []) {
    if (String(tx.providerAccountId) !== accountId) continue;
    if (tx.pending !== true) continue;
    const split = pendingSplitProof(tx, transactions, asOf, opts);
    if (split === 'represented') continue;
    if (split === 'unresolved') splitUnresolved = true;
    // CARD-01: the card's balance already holds the linked posted row, so only the authorization's excess is still pending.
    const settled = opts?.cardPendingExcess?.get(tx), whole = lunchMoneyDebitAmount(tx.amount);
    const amount = settled ? Math.round((whole - lunchMoneyDebitAmount(settled.amount)) * 100) / 100 : whole;
    if (amount == null) continue;
    const treatment = pendingForecastTreatment(tx, asOf, opts);
    components.push({
      providerTransactionId: tx.providerTransactionId,
      date: tx.date,
      payee: tx.payee,
      amount,
      sign: amount >= 0 ? 'debit' : 'credit',
      pending: true,
      settlementTreatment: treatment.treatment,
      historicalStatus: treatment.historicalStatus,
      confidence: treatment.confidence,
      conflict: treatment.conflict === true,
      contributesToCurrentPending: treatment.treatment === 'unresolved' && treatment.conflict !== true,
      // The settlement pass flagged this pending row as a possible earlier
      // state of a posted row it could not link by identity (a lone surface
      // twin, or two or more candidates). The row is kept, never collapsed.
      ...(tx.pendingPostedDuplicate === true || tx.pendingPostedAmbiguous === true
        ? { possibleReplacement: true } : {}),
    });
  }
  return { components, splitUnresolved };
}

// A pending row on the card whose amount or date is unusable is not absent.
// It is counted here so the card's pending exposure stays unknown instead of
// becoming a proven zero (or a partial sum) under complete coverage. The
// caller passes the normalized rows from before every collapse (the
// provider-id collapse drops a pending copy beside a posted twin, and the
// settlement-identity collapse sets undated rows aside).
function invalidPendingRowsForCard(transactions, mapping) {
  const accountId = mapping && mapping.providerAccountId != null
    ? String(mapping.providerAccountId) : null;
  if (!accountId || !CREDIT_ROLES.has(mapping.atlasRole)) return 0;
  return (transactions || []).filter(tx => tx
    && String(tx.providerAccountId) === accountId
    && tx.pending === true
    && (lunchMoneyDebitAmount(tx.amount) == null || !dateOnly(tx.date))).length;
}

// Repeated pending copies sharing one providerTransactionId (with no posted
// replacement) are refused during collapse; keep every affected card's pending
// exposure unknown instead of publishing zero or a partial sum.
function duplicatePendingRowsForCard(transactions, mapping) {
  const accountId = mapping && mapping.providerAccountId != null
    ? String(mapping.providerAccountId) : null;
  if (!accountId || !CREDIT_ROLES.has(mapping.atlasRole)) return 0;
  const byId = new Map();
  for (const tx of transactions || []) {
    const id = tx && tx.providerTransactionId;
    if (!id) continue;
    const list = byId.get(id) || [];
    list.push(tx);
    byId.set(id, list);
  }
  let duplicates = 0;
  for (const list of byId.values()) {
    const posted = list.filter(t => t.pending !== true);
    const pending = list.filter(t => t.pending === true);
    if (posted.length === 0 && pending.length > 1
        && pending.some(t => String(t.providerAccountId) === accountId)) {
      duplicates += 1;
    }
  }
  return duplicates;
}

function netCurrentPending(components) {
  let sum = 0;
  let unresolved = 0;
  for (const c of components || []) {
    if (!c.contributesToCurrentPending) continue;
    unresolved += 1;
    sum += Number(c.amount);
  }
  return { amount: round2(sum), unresolved };
}

function inferredCardState(posted, pending, limit) {
  const postedN = posted == null || !isFinite(Number(posted)) ? null : Number(posted);
  const pendingN = pending == null || !isFinite(Number(pending)) ? null : Number(pending);
  const limitN = limit == null || !isFinite(Number(limit)) ? null : Number(limit);
  if (postedN == null || pendingN == null) {
    return {
      posted: postedN,
      pending: pendingN,
      exposure: null,
      limit: limitN,
      overLimit: null,
      kind: 'inference-from-posted-plus-pending',
      householdCash: 0,
      unknown: true,
    };
  }
  const exposure = round2(postedN + pendingN);
  const overLimit = limitN == null ? null : round2(Math.max(0, exposure - limitN));
  return {
    posted: postedN,
    pending: pendingN,
    exposure,
    limit: limitN,
    overLimit,
    kind: 'inference-from-posted-plus-pending',
    householdCash: 0,
    unknown: false,
  };
}

function pendingObservationsFromTransactions(input) {
  const mapDoc = input.accountMap;
  const asOf = dateOnly(input.asOf || input.fetchedAt);
  const opts = {
    plan: input.plan,
    billPaymentPayees: input.billPaymentPayees,
    cardPendingExcess: input.cardPendingExcess,
  };
  const coverage = input.pendingCoverage
    || classifyPendingCoverage(input.payload || input);
  const out = [];
  for (const mapping of (mapDoc && mapDoc.mappings) || []) {
    if (!CREDIT_ROLES.has(mapping.atlasRole) || !mapping.canonical || !mapping.canonical.id) {
      continue;
    }
    const { components, splitUnresolved } = pendingComponentsForCard(
      input.transactions, mapping, asOf, opts
    );
    const invalidPending = invalidPendingRowsForCard(
      input.unusablePendingSource || input.transactions, mapping);
    if (invalidPending > 0 || splitUnresolved) {
      out.push({
        observationId: `lm-${mapping.providerAccountId}-pending`,
        fact: 'pending',
        cardId: mapping.canonical.id,
        provider: 'lunchmoney',
        providerAccountId: String(mapping.providerAccountId),
        accountLabel: mapping.canonical.id,
        evidenceValue: null,
        observedAsOf: asOf,
        evidenceDate: asOf,
        unknown: true,
        unknownReason: invalidPending > 0 ? 'invalid-pending-row' : 'pending-split-unresolved',
        invalidPendingCount: invalidPending,
        balanceIncludesPending: false,
        pendingCoverage: coverage.status,
        pendingProof: null,
        canonical: { collection: 'debts', id: mapping.canonical.id, field: 'pending' },
        source: 'provider-observe:lunchmoney-transactions',
        note: splitUnresolved ? 'A pending split cannot be proved from the provider child roster. Pending exposure is unknown.'
          : 'A pending transaction on this card has an unusable amount or date. Pending exposure is unknown, not zero. Posted balance is a separate fact. Not household cash.',
        components,
      });
      continue;
    }
    const duplicatePending = duplicatePendingRowsForCard(
      input.unusablePendingSource || input.transactions, mapping);
    if (duplicatePending > 0) {
      out.push({
        observationId: `lm-${mapping.providerAccountId}-pending`,
        fact: 'pending',
        cardId: mapping.canonical.id,
        provider: 'lunchmoney',
        providerAccountId: String(mapping.providerAccountId),
        accountLabel: mapping.canonical.id,
        evidenceValue: null,
        observedAsOf: asOf,
        evidenceDate: asOf,
        unknown: true,
        unknownReason: 'pending-duplicate-identity',
        duplicatePendingCount: duplicatePending,
        balanceIncludesPending: false,
        pendingCoverage: coverage.status,
        pendingProof: null,
        canonical: { collection: 'debts', id: mapping.canonical.id, field: 'pending' },
        source: 'provider-observe:lunchmoney-transactions',
        note: 'More than one pending transaction on this card shares one provider transaction identity. Pending exposure is unknown, not an exact sum. Posted balance is a separate fact. Not household cash.',
        components,
      });
      continue;
    }
    // A pending row that may already be settled into a posted row the card's
    // own balance reports, with no provider identity to say so, is neither
    // added to the exposure nor dropped: the card's pending exposure is
    // unknown (the existing unknown lane), never an exact figure that may
    // count one purchase twice. The posted balance is a separate fact and is
    // left as observed; other pending rows stay listed as components.
    const unresolvedReplacement = components.filter(c =>
      c.possibleReplacement === true && c.contributesToCurrentPending).length;
    if (unresolvedReplacement > 0) {
      out.push({
        observationId: `lm-${mapping.providerAccountId}-pending`,
        fact: 'pending',
        cardId: mapping.canonical.id,
        provider: 'lunchmoney',
        providerAccountId: String(mapping.providerAccountId),
        accountLabel: mapping.canonical.id,
        evidenceValue: null,
        observedAsOf: asOf,
        evidenceDate: asOf,
        unknown: true,
        unknownReason: 'pending-replacement-unresolved',
        unresolvedReplacementCount: unresolvedReplacement,
        balanceIncludesPending: false,
        pendingCoverage: coverage.status,
        pendingProof: null,
        canonical: { collection: 'debts', id: mapping.canonical.id, field: 'pending' },
        source: 'provider-observe:lunchmoney-transactions',
        note: 'A pending transaction on this card may already be the posted transaction the card balance includes, and the provider gives no link that says so. Pending exposure is unknown, not an exact sum. Posted balance is a separate fact. Not household cash.',
        components,
      });
      continue;
    }
    if (!components.length) {
      if (!coverage.complete) continue;
      out.push({
        observationId: `lm-${mapping.providerAccountId}-pending`,
        fact: 'pending',
        cardId: mapping.canonical.id,
        provider: 'lunchmoney',
        providerAccountId: String(mapping.providerAccountId),
        accountLabel: mapping.canonical.id,
        evidenceValue: 0,
        observedAsOf: asOf,
        evidenceDate: asOf,
        unknown: false,
        balanceIncludesPending: false,
        pendingCoverage: coverage.status,
        pendingProof: coverage.basis,
        canonical: { collection: 'debts', id: mapping.canonical.id, field: 'pending' },
        source: 'provider-observe:lunchmoney-transactions',
        note: 'Proven zero pending from a completed is_pending=true query with no date bound. Absence inside a bounded include_pending window is not this proof. Posted balance is a separate fact. Not household cash.',
        components: [],
      });
      continue;
    }
    const net = netCurrentPending(components);
    const allSettledForForecast = net.unresolved === 0 && components.every(c =>
      c.settlementTreatment === 'presumed-settled-for-current-forecast'
      || c.settlementTreatment === 'confirmed-settled');
    const unknown = !allSettledForForecast && components.length > 0
      && components.some(c => c.conflict);
    out.push({
      observationId: `lm-${mapping.providerAccountId}-pending`,
      fact: 'pending',
      cardId: mapping.canonical.id,
      provider: 'lunchmoney',
      providerAccountId: String(mapping.providerAccountId),
      accountLabel: mapping.canonical.id,
      evidenceValue: unknown ? null : net.amount,
      observedAsOf: asOf,
      evidenceDate: asOf,
      unknown: !!unknown,
      balanceIncludesPending: false,
      pendingCoverage: coverage.status,
      pendingProof: coverage.complete ? coverage.basis : null,
      canonical: { collection: 'debts', id: mapping.canonical.id, field: 'pending' },
      source: 'provider-observe:lunchmoney-transactions',
      note: allSettledForForecast
        ? 'Aged pending bill/payment excluded from current pending; historical status remains pending.'
        : 'Pending exposure from mapped provider transactions. Posted balance is a separate fact. Not household cash.',
      components,
    });
  }
  return out;
}

function payeeMatches(payee, pattern, mode) {
  if (!payee || !pattern) return false;
  const left = String(payee).trim().toLowerCase();
  const right = String(pattern).trim().toLowerCase();
  if (mode === 'exact') return left === right;
  return left.includes(right);
}

function rulePayeeMatchMode(rule) {
  const mode = rule && String(rule.payeeMatchMode || '').trim().toLowerCase();
  return mode === 'exact' ? 'exact' : 'includes';
}

const WEEKEND_NEXT_BUSINESS_DAY = 'same-day-or-weekend-next-business-day';
const COVER_DUE_ON_OR_BEFORE_POSTING = 'covers-due-on-or-before-posting';
const COVER_EARLY_OR_DUE_ON_OR_BEFORE_POSTING = 'covers-early-or-due-on-or-before-posting';
const COVER_STATEMENT_CYCLE_OR_LATEST_DUE = 'covers-statement-cycle-or-latest-due';
// S3 (lead ruling 2026-11-17, after #1284; Grok Bot asked): a rule that
// names exactly one reviewed Lunch Money recurring item may opt in with
// settlementFrom 'lunchmoney-matched-occurrences'. When that item's own
// matches are consistent, Lunch Money's pairing decides which occurrence each
// linked payment settles. Atlas adds no matching of its own: it only orders
// LM's matched dates and found payments when their counts agree. Otherwise the rule's
// incumbent postingDateRule applies unchanged.
const SETTLEMENT_FROM_LM_MATCHED = 'lunchmoney-matched-occurrences';
const LM_MATCHED_RELATION = 'lunchmoney-matched-occurrence';
const EARLY_PAYROLL_NOTE_RELATION = 'dated-early-payroll-note';
// The recurring read reaches this far past the transaction window's end, so
// Lunch Money can report the next expected occurrence a payment made early
// was matched to. Same GET, wider end date.
const RECURRING_READ_LOOKAHEAD_DAYS = 31;
// The pairing is held beside each transaction object, never on it, so it
// cannot reach the report, the packet or replay memory. A copied row carries
// no pairing and falls back to the incumbent rule (fail closed).
const LM_MATCHED = new WeakMap();
// Opt-in bounded late window (adopted bills blueprint #787 6595179923:
// explicit identity windows, two days): a rule that names this
// postingDateRule matches a payment posted on the due date or up to two days
// after it, never earlier and never three days late. A rule without a
// postingDateRule stays same-day; no default widens.
const DUE_OR_UP_TO_TWO_DAYS_AFTER = 'due-or-up-to-two-days-after';
const DUE_OR_UP_TO_TWO_DAYS_AFTER_DAYS = 2;
const SETTLES_WHEN_AMOUNT_AT_LEAST = 'amount-at-least';
const SETTLES_WHEN_EXACT_SCHEDULED_AMOUNT = 'exact-scheduled-amount';
// Q2, owner decision (Dale, 2026-11-18, #821 6967081727): Amanda's two salary
// streams. A posted CAD credit into the rule's account settles an occurrence
// once, at its actual amount, when it is within amountToleranceDollars of THAT
// occurrence's scheduled amount and posts within postingBusinessDays business
// days (Forecast's Monday-to-Friday count) before or after the projected payday.
// Amount and timing are the identity here; nothing else is. Fail closed: two
// qualifying credits for one occurrence, or one credit qualifying for two
// occurrences, settle nothing (To confirm). Never a pending row, an excluded
// payee (refund, reversal, reimbursement), an internal household transfer, or a
// credit another rule identifies.
const SETTLES_WHEN_NEAR_AMOUNT_AND_PAYDAY = 'near-scheduled-amount-and-payday';
const NEAR_PAYDAY_RELATION = 'near-projected-payday';
// Words that mark a credit as not salary (owner decision 6967081727: reimbursements, coaching and refunds never
// qualify), read in the payee, the original bank name, the Lunch Money category, the notes and the tags (#1294 review).
const NEAR_PAYDAY_EXCLUDED_WORDS = Object.freeze([/REFUND/i, /REVERSAL/i, /REIMBURS/i, /COACH/i, /BUSINESS/i]);
// An income category counts only when its name says salary, or it is Lunch Money's generic "Income"; any other
// income category (coaching, business, reimbursement, "Other income") is not her pay.
const NEAR_PAYDAY_SALARY_CATEGORY = /SALARY|PAYROLL|PAYCHE|\bPAY\b|WAGE|^\s*INCOME\s*$/i;
const SETTLES_WHEN_TWO_LEG_SUM = 'two-leg-sum';
const SETTLES_WHEN_SCHEDULE_TRUST_ON_DUE = 'schedule-trust-on-due';
const INHERITED_PENDING_AUTHORIZATION = 'inherited-pending-authorization';
const COVER_DUE_LOOKBACK_DAYS = 62;
// covers-due-on-or-before-posting is a recurring "latest due" relation.
// A once occurrence is not a series: reuse after this grace would attach a
// later same-alias debit to an already-scheduled once bill.
const ONCE_COVER_GRACE_DAYS = 7;
const EARLY_PAY_LOOKAHEAD_DAYS = 7;
const IDENTITY_AMOUNT_EPSILON = 0.005;

function ruleEarlyPayLookaheadDays(rule) {
  const fallback = EARLY_PAY_LOOKAHEAD_DAYS;
  if (!rule || rule.postingDateRule !== COVER_EARLY_OR_DUE_ON_OR_BEFORE_POSTING) {
    return fallback;
  }
  const raw = rule.earlyPayLookaheadDays;
  if (raw == null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) return fallback;
  return Math.min(n, COVER_DUE_LOOKBACK_DAYS);
}

// The word lists of a rule, worked out once per reading (observeCore): the rules do not change while it runs. Never written to.
let ruleLists = null;
function ruleListOnce(kind, read) {
  return rule => {
    if (!ruleLists || !rule || typeof rule !== 'object') return read(rule);
    let lists = ruleLists.get(rule);
    if (!lists) ruleLists.set(rule, lists = {});
    return lists[kind] || (lists[kind] = read(rule));
  };
}
const rulePayeePatterns = ruleListOnce('payee', readRulePayeePatterns);
const rulePayeeExcludePatterns = ruleListOnce('exclude', readRulePayeeExcludePatterns);
const ruleOriginalNamePatterns = ruleListOnce('original', readRuleOriginalNamePatterns);
const ruleLunchMoneyRecurringIds = ruleListOnce('recurring', readRuleLunchMoneyRecurringIds);
const ruleLunchMoneyItemNames = ruleListOnce('items', readRuleLunchMoneyItemNames);
const ruleLunchMoneyCategoryIds = ruleListOnce('categories', readRuleLunchMoneyCategoryIds);
function readRulePayeePatterns(rule) {
  const values = [].concat((rule && rule.payeePatterns) || [],
    rule && rule.payeePattern ? [rule.payeePattern] : []);
  return Array.from(new Set(values.map(value => String(value).trim()).filter(Boolean)));
}

function readRulePayeeExcludePatterns(rule) {
  const values = [].concat((rule && rule.payeeExcludePatterns) || [],
    rule && rule.payeeExcludePattern ? [rule.payeeExcludePattern] : []);
  return Array.from(new Set(values.map(value => String(value).trim()).filter(Boolean)));
}

function readRuleOriginalNamePatterns(rule) {
  const values = [].concat((rule && rule.originalNamePatterns) || [],
    rule && rule.originalNamePattern ? [rule.originalNamePattern] : []);
  return Array.from(new Set(values.map(value => String(value).trim()).filter(Boolean)));
}

function identityPayeeFields(tx) {
  return [tx && tx.payee, tx && tx.displayedPayee];
}

function identityOriginalNameFields(tx) {
  return [tx && tx.originalName, tx && tx.original_name, tx && tx.originalMerchant];
}

function anyIdentityFieldMatches(fields, pattern, mode) {
  return (fields || []).some(value => payeeMatches(value, pattern, mode));
}

// Displayed-payee rename survival. Lunch Money never rewrites original_name,
// so a household-debit rule (bill or subscription) whose payee patterns are
// substring fragments reads them against the bank's original descriptor: a
// displayed-payee rename can neither break nor forge that match. Exact-mode
// patterns keep their displayed-payee reading. Exact-amount card debits may
// also use the exact bank descriptor through the same identity check.
function ruleReadsOriginalDescriptorFirst(rule) {
  return !!rule && rule.direction === 'debit'
    && rulePayeeMatchMode(rule) !== 'exact'
    && ruleOriginalNamePatterns(rule).length === 0;
}

const IDENTITY_DESCRIPTOR = Symbol('atlas.identityDescriptor');

// Stamped once per observation against the complete identity rule set.
// A descriptor that any guarded rule's originalNamePatterns claims stays on
// the incumbent displayed reading, so an unguarded sibling cannot take it
// past that guarded rule's posted / currency / exact-payee gates. No stamp
// (or no original descriptor) means the incumbent displayed reading.
function stampIdentityDescriptors(transactions, rules, accountMap) {
  const guards = [].concat(...(rules || []).map(ruleOriginalNamePatterns));
  for (const tx of transactions || []) {
    if (!tx || typeof tx !== 'object' || Object.hasOwn(tx, IDENTITY_DESCRIPTOR)) continue;
    const originals = identityOriginalNameFields(tx)
      .filter(value => value != null && String(value).trim() !== '');
    const guarded = originals.some(value => guards.some(pattern => payeeMatches(value, pattern)));
    const revolving = accountMap && CREDIT_ROLES.has(atlasAccountRole(mappingFor(accountMap, tx.providerAccountId)));
    Object.defineProperty(tx, IDENTITY_DESCRIPTOR, {
      value: originals.length && !guarded ? { originals, revolving } : null, enumerable: false });
  }
  return transactions;
}

function identityDescriptorFields(tx, revolvingOnly = false) {
  const descriptor = tx && tx[IDENTITY_DESCRIPTOR];
  return descriptor && (!revolvingOnly || descriptor.revolving) ? descriptor.originals : null;
}

function payeeRuleEvidence(tx, rule) {
  if (!tx || !rule) return null;
  const originalFields = identityOriginalNameFields(tx);
  const descriptorFields = ruleReadsOriginalDescriptorFirst(rule) ? identityDescriptorFields(tx) : null;
  const matchMode = rulePayeeMatchMode(rule);
  const originalPatterns = ruleOriginalNamePatterns(rule);
  const matches = fields => rulePayeePatterns(rule).some(pattern => anyIdentityFieldMatches(fields, pattern, matchMode));
  const payeeMatch = matches(descriptorFields || identityPayeeFields(tx));
  const bankExactMatch = !payeeMatch && matchMode === 'exact' && rule.direction === 'debit'
    && rule.settlesWhen === SETTLES_WHEN_EXACT_SCHEDULED_AMOUNT && !originalPatterns.length
    && matches(identityDescriptorFields(tx, true));
  if (!payeeMatch && !bankExactMatch) return null;
  if (originalPatterns.length
      && !originalPatterns.some(pattern => anyIdentityFieldMatches(originalFields, pattern))) {
    return null;
  }
  if (rulePayeeExcludePatterns(rule).some(pattern =>
    anyIdentityFieldMatches(identityPayeeFields(tx), pattern)
    || anyIdentityFieldMatches(originalFields, pattern))) {
    return null;
  }
  return descriptorFields || bankExactMatch || originalPatterns.length ? 'original-name' : 'payee';
}

function payeeMatchesRule(tx, rule) {
  return payeeRuleEvidence(tx, rule) !== null;
}

function transactionIsTransfer(tx) {
  if (!tx || tx.isIncome === true) return false;
  const kind = String(tx.kind || '').toLowerCase();
  if (kind === 'transfer' || kind === 'internal-transfer') return true;
  if (tx.excludeFromTotals === true) return true;
  return /transfer/i.test(String(tx.categoryLabel || ''));
}

function ruleCounterpartExternalId(rule) {
  const value = rule && rule.counterpartExternalId;
  return value != null && String(value).trim() !== '' ? String(value).trim() : '';
}

function mappingExternalId(mapping) {
  const value = mapping && mapping.externalId;
  return value != null && String(value).trim() !== '' ? String(value).trim() : '';
}

function amountsMatchExactly(left, right) {
  return isFinite(left) && isFinite(right)
    && Math.abs(Math.abs(Number(left)) - Math.abs(Number(right))) <= IDENTITY_AMOUNT_EPSILON;
}

function transferCounterpartMatches(tx, rule, input, amount, diagnostic) {
  const counterpartId = ruleCounterpartExternalId(rule);
  if (!tx || !counterpartId) return [];
  const mapDoc = input && input.accountMap;
  const matches = [];
  for (const other of (input && input.transactions) || []) {
    if (!other || other === tx) continue;
    if (!hasPostedReceipt(other)) continue;
    if (String(other.date || '') !== String(tx.date || '')) continue;
    if (!transactionIsTransfer(other)) continue;
    const mapping = mappingFor(mapDoc, other.providerAccountId);
    const roleMatches = !!mapping && mapping.atlasRole === EXTERNAL_LIVE_ROLE;
    diagnostic?.record(rule.eventId, 'externalRole', roleMatches,
      roleMatches ? undefined : 'SOURCE_ROLE_MISMATCH');
    if (!roleMatches) continue;
    const identityMatches = mappingExternalId(mapping) === counterpartId;
    diagnostic?.record(rule.eventId, 'externalIdentity', identityMatches,
      identityMatches ? undefined : 'EXTERNAL_ID_MISMATCH');
    if (!identityMatches) continue;
    const otherAmount = lunchMoneyDebitAmount(other.amount);
    const amountMatches = otherAmount > 0 && amountsMatchExactly(otherAmount, amount);
    diagnostic?.record(rule.eventId, 'amountGuard', amountMatches,
      amountMatches ? undefined : 'AMOUNT_GUARD_MISMATCH');
    if (!amountMatches) continue;
    matches.push(other);
  }
  return matches;
}

function uniqueTransferCounterpart(tx, rule, input, amount, diagnostic) {
  const matches = transferCounterpartMatches(tx, rule, input, amount, diagnostic);
  diagnostic?.record(rule.eventId, 'counterpart', matches.length === 1,
    matches.length === 1 ? undefined : matches.length ? 'COUNTERPART_AMBIGUOUS' : 'COUNTERPART_MISSING');
  return matches.length === 1 ? matches[0] : null;
}

function countTransferCounterparts(tx, rule, input, amount, diagnostic) {
  const count = transferCounterpartMatches(tx, rule, input, amount, diagnostic).length;
  diagnostic?.record(rule.eventId, 'counterpart', count === 1,
    count === 1 ? undefined : count ? 'COUNTERPART_AMBIGUOUS' : 'COUNTERPART_MISSING');
  return count;
}

// Lunch Money recurring-item identity (owner, 2026-11-11). A rule that names
// lunchMoneyRecurringIds identifies its event by the row's Lunch Money
// recurring link: no payee, original-name, note or amount fragment
// substitutes for it or widens it. Account, direction, posting-date relation,
// currency, posting evidence and the shared amount-consistency bound still
// apply through the incumbent matcher. Generic for any rule; configured only
// where transaction-identity.json names the ids.
// Recurring link alongside payee rules (Grok rule 4, link order 1 of 3): a
// rule may name both. A row carrying one of the rule's recurring ids links;
// otherwise the rule's existing payee patterns still apply exactly as before,
// so adding a recurring id never removes a link (retiring payee rules is a
// later, separately proven step). A rule with recurring ids and no payee
// patterns (rehearsal-space) reads the recurring link alone, as before. A row
// two rules claim stays on the incumbent transaction-consumed-twice path.
function readRuleLunchMoneyRecurringIds(rule) {
  const values = Array.isArray(rule && rule.lunchMoneyRecurringIds) ? rule.lunchMoneyRecurringIds : [];
  return Array.from(new Set(values.filter(value => value != null)
    .map(value => String(value).trim()).filter(Boolean)));
}

// Lunch Money item-note identity (Grok rule 4, link order 2 of 3). A rule that
// names lunchMoneyItemNames links a row whose note carries exactly one
// deliberate "item: <name>" part (line-end or ";"-separated; prefix in any case, spaces
// ignored) whose name equals one of the rule's names, ignoring case. A note
// with two item parts links nothing by note. Lunch Money's auto-copied
// recurring description has no prefix and never counts. Alongside, not
// instead: the rule's other link sources still apply as before.
const ITEM_NOTE_PREFIX = 'item:';
function normalizeItemName(value) {
  return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ').trim().toLowerCase();
}
function readRuleLunchMoneyItemNames(rule) {
  const values = Array.isArray(rule && rule.lunchMoneyItemNames) ? rule.lunchMoneyItemNames : [];
  return Array.from(new Set(values.map(normalizeItemName).filter(Boolean)));
}
// Grok Bot's bill verification marker (owner, Dale, 2026-11-20, #821 7046237901; Grok Bot, Plan #6 thread,
// ts 1795188508.458429): the exact text "bill verified" at the start of ANY line of the payment's note, then the
// end of the line or an optional comment starting " - " or " (". Case-sensitive, no leading space; every line is
// read. The note carries no amount and no bill name: the verified amount is the row's own, and the bill link is
// the incumbent one (rule 17: Atlas only reads the marker). Only the boolean leaves this file, never the note.
// Grok Bot's note can only be appended to, so a later "bill not verified" line withdraws an earlier "bill verified":
// the LAST marker line decides (Grok Bot, Plan #6 thread, after ts 1795212883.667279).
const BILL_VERIFIED_LINE = /^bill (not )?verified(?:$| - | \()/;
function lastBillVerification(notes) {
  if (typeof notes !== 'string') return null;
  let verified = null;
  for (const line of notes.split(/\r\n|\r|\n/)) {
    const m = BILL_VERIFIED_LINE.exec(line);
    if (m) verified = m[1] === undefined;
  }
  return verified;
}
function billVerifiedMarker(notes) {
  return lastBillVerification(notes) === true;
}
function exactBillVerifiedTag(tags) {
  return Array.isArray(tags) && tags.some(tag => tag?.name === 'bill verified');
}
// On a row it could not link the ledger agent's line may name the bill: "bill verified - <item name>" or "bill verified (<item name>)".
// Several matching passes read the same text for each candidate. These
// private arrays are read-only, and no note survives its observation.
let parsedNotes = null;
function noteReader(parse) {
  return notes => {
    if (!parsedNotes || typeof notes !== 'string') return parse(notes);
    let cache = parsedNotes.get(parse);
    if (!cache) parsedNotes.set(parse, cache = new Map());
    let names = cache.get(notes);
    if (!names) cache.set(notes, names = parse(notes));
    return names;
  };
}
const billVerifiedNoteNames = noteReader(readVerifiedNames);
const noteItemNames = noteReader(readItemNames);
const billPaidNoteNames = noteReader(readPaidNames);
function readVerifiedNames(notes) {
  return billVerifiedMarker(notes) ? notes.split(/\r\n|\r|\n/).map(line => /^bill verified(?: - (.+)| \((.+)\))$/.exec(line))
    .filter(Boolean).map(m => normalizeItemName(m[1] || m[2])) : [];
}

// True when the debit's one "bill paid:" / "item:" note name is this plan bill's own id or label (exactly, as item names compare).
function billNoteNamesPlanBill(tx, rule, plan) {
  const names = noteItemNames(tx && tx.notes);
  if (names.length !== 1 || !rule) return false;
  const bill = ((plan && plan.bills) || []).find(row => row && row.id === rule.eventId);
  if (!bill) return false;
  return [bill.id, bill.label].filter(v => typeof v === 'string' && v.trim()).map(normalizeItemName).includes(names[0]);
}
function readItemNames(notes) {
  if (typeof notes !== 'string') return [];
  const items = notes.split(/[;\r\n]+/).map(part => part.trim())
    .filter(part => part.slice(0, ITEM_NOTE_PREFIX.length).toLowerCase() === ITEM_NOTE_PREFIX)
    .map(part => normalizeItemName(part.slice(ITEM_NOTE_PREFIX.length)));
  // A "bill paid: <name>" line (below) is the same deliberate item link, at the same rank: one name, however written.
  return [...new Set(items.concat(billPaidNoteNames(notes)))];
}

// The bill-paid tie (owner, Dale, #821 7168507103: a bill is paid in full at the posted amount once "one good piece of
// evidence tied to the bill" shows the money left; Grok Bot, rule 17, Plan #6 thread, 2026-11-25 09:46 and 09:50 MST):
// the tie is Lunch Money's recurring-item match (the row's recurring_id, or the item's foundTransactions, naming an item
// this bill's rule names), or the backup note line "bill paid: <exact recurring item name>" naming one of the rule's
// item names. A category, a payee pattern
// or an amount alone is never the tie. The note line: exactly "bill paid:" at the start of any line (case-sensitive, no
// leading space, as Grok Bot's "bill verified" line is), then the name, compared as the "item:" note's names are. Only
// the boolean leaves this file, never the note.
const BILL_PAID_LINE = /^bill paid:(.+)$/;
function readPaidNames(notes) {
  if (typeof notes !== 'string') return [];
  const names = [];
  for (const line of notes.split(/\r\n|\r|\n/)) {
    const m = BILL_PAID_LINE.exec(line);
    const name = m ? normalizeItemName(m[1]) : '';
    if (name) names.push(name);
  }
  return [...new Set(names)];
}
// Lunch Money keeps its recurring-item matches on the item (matches.foundTransactions), not always on the row (Grok
// Bot, Plan #6, 2026-11-25 10:13 MST). Each observation records, per posted row, the one recurring item that lists it.
// Fail closed: only a complete read with no pagination doubt; a row listed twice under one item, or under two items,
// is no tie; a pending row is never tied from the item side (its tie is the note line alone).
const LM_FOUND_ITEM = new WeakMap();
const LM_FOUND_PAYDAY = new WeakMap();
// A posted row a complete read lists ambiguously (twice under one item, or under two items): no tie, as above, and for
// the above-range bill tie a conflict, never the same as no listing (ChatGPT (Atlas) P1 on #1740 7251190889).
const LM_FOUND_AMBIGUOUS = new WeakSet();
// A complete item read can contradict a transaction's own series link.
// Only distinct, uniquely configured bill owners can establish this veto.
// It never supplies a payment identity or changes the recorded debit.
const conflictingBillLinks = new WeakMap();
function stampRecurringFoundTransactions(transactions, rawRecurring, rules, plan) {
  for (const tx of transactions || []) if (tx && typeof tx === 'object') {
    identityReadings?.delete(tx);
    LM_FOUND_ITEM.delete(tx);
    LM_FOUND_PAYDAY.delete(tx);
    LM_FOUND_AMBIGUOUS.delete(tx);
    conflictingBillLinks.delete(tx);
  }
  const read = rawRecurring && rawRecurring.status === 'read' ? rawRecurring.read : null;
  if (!read || !Array.isArray(read.items) || read.unexpectedPaginationEvidence !== false) return;
  const ruleOwners = rules.find(rule => rule?.[RULE_SET_RECURRING_OWNERS])?.[RULE_SET_RECURRING_OWNERS];
  const reviewedMatches = new Set();
  const paydays = new Map();
  const owners = new Map();
  for (const item of read.items) {
    const found = item && item.matches && Array.isArray(item.matches.foundTransactions) ? item.matches.foundTransactions : null;
    if (!found || item.providerId == null) continue;
    const itemId = String(item.providerId);
    // An unclaimed item has no rule pairing. Only a single reviewed occurrence can date a late pay.
    const { expectedOccurrenceDates: expected, missingTransactionDates: missing } = item.matches;
    if (paydays.has(itemId)) paydays.set(itemId, null);
    else paydays.set(itemId, item.status === 'reviewed' && item.unavailableFields?.length === 0
      && found.length === 1 && Array.isArray(expected) && expected.length === 1
      && Array.isArray(missing) && !missing.length ? { due: expected[0], date: found[0]?.date } : null);
    const ids = found.map(f => (f && f.transactionId != null ? String(f.transactionId) : ''));
    for (const id of ids) {
      if (!id) continue;
      if (item.status === 'reviewed' && Array.isArray(item.unavailableFields) && !item.unavailableFields.length) {
        reviewedMatches.add(id);
      }
      const twice = ids.filter(other => other === id).length > 1;
      const prior = owners.get(id);
      owners.set(id, twice || (prior !== undefined && prior !== itemId) ? null : itemId);
    }
  }
  for (const tx of transactions || []) {
    if (!tx || typeof tx !== 'object' || tx.pending === true || tx.providerTransactionId == null) continue;
    const itemId = owners.get(String(tx.providerTransactionId));
    if (itemId) LM_FOUND_ITEM.set(tx, itemId);
    else if (itemId === null) LM_FOUND_AMBIGUOUS.add(tx);
    const occurrence = paydays.get(itemId);
    if (occurrence && occurrence.date === tx.date) LM_FOUND_PAYDAY.set(tx, occurrence.due);
    const linked = String(tx.recurringId ?? '').trim();
    if (!linked || !itemId || linked === itemId || !reviewedMatches.has(String(tx.providerTransactionId))
        || !(lunchMoneyDebitAmount(tx.amount) > 0)) continue;
    const linkedOwners = ruleOwners?.get(linked);
    const foundOwners = ruleOwners?.get(itemId);
    if (linkedOwners?.size !== 1 || foundOwners?.size !== 1) continue;
    const [id] = linkedOwners, [otherId] = foundOwners;
    if (id !== otherId && [id, otherId].every(name => plan?.bills?.some(bill => bill?.id === name))) {
      conflictingBillLinks.set(tx, { id, otherId });
    }
  }
}
// A pending row is tied only by the note line (lead 13 on Grok Bot's 10:13 MST finding): no recurring-match path is
// claimed for a pending row, from the row or from the item.
// Bills paid from Weekly spend (owner, Dale, #821 7168507103; Grok Bot, rule 17, 7169173042): a plan bill's debit rule
// whose payment is tied by Lunch Money's own recurring match (the row's recurring_id, or the item's foundTransactions)
// or the `bill paid:` note accepts a debit from either household chequing account, Bills or Weekly spend, whichever
// one its rule names. Nothing else moves: a non-household or card account is still refused, a card minimum or other
// obligation rule keeps its account, a transfer rule keeps its account, and a rule linked only by payee or category
// keeps its account pin (no tie, no widening).
const HOUSEHOLD_CHEQUING_ACCOUNT_IDS = new Set(['chequing-a', 'chequing-b']);
// OD-043: Bills and Weekly spend are the accounts that pay a bill. A rule that names no account lets in no other one, except the
// card its bill is charged to; the bank's own fee on each account (two-leg-sum) is no payment from another account.
function ruleAccountAccepts(rule, accountId, tx, plan, tied) {
  if (!rule || accountId === rule.atlasAccountId) return true;
  if (!rule.atlasAccountId) {
    const bill = rule.direction === 'debit' && rule.settlesWhen !== SETTLES_WHEN_TWO_LEG_SUM && plan?.bills?.find(row => row?.id === rule.eventId);
    return !bill || HOUSEHOLD_CHEQUING_ACCOUNT_IDS.has(accountId) || accountId === bill.payingAccount;
  }
  if (rule.direction !== 'debit' || rule.transactionKind === 'transfer') return false;
  if (!HOUSEHOLD_CHEQUING_ACCOUNT_IDS.has(rule.atlasAccountId) || !HOUSEHOLD_CHEQUING_ACCOUNT_IDS.has(accountId)) return false;
  if (!(plan && Array.isArray(plan.bills) && plan.bills.some(bill => bill && bill.id === rule.eventId))) return false;
  return tied === true || billPaidTie(tx, [rule]);
}
function billPaidTie(tx, rules) {
  if (conflictingBillLinks.has(tx)) return false;
  if (!tx || !Array.isArray(rules) || !rules.length) return false;
  if (tx.pending !== true) {
    const linked = tx.recurringId == null ? '' : String(tx.recurringId).trim();
    if (linked && rules.some(rule => ruleLunchMoneyRecurringIds(rule).includes(linked))) return true;
    const foundUnder = typeof tx === 'object' ? LM_FOUND_ITEM.get(tx) : undefined;
    if (foundUnder && rules.some(rule => ruleLunchMoneyRecurringIds(rule).includes(foundUnder))) return true;
  }
  const names = billPaidNoteNames(tx.notes || tx.note);
  return names.length === 1 && rules.some(rule => ruleLunchMoneyItemNames(rule).includes(names[0]));
}
// Whether every raw row behind one bill occurrence's link carries that bill's tie.
function occurrenceBillPaidTie(eventId, providerIds, collapsed, identityRules) {
  const rules = (Array.isArray(identityRules) ? identityRules : []).filter(rule => rule && rule.eventId === eventId);
  if (!rules.length || !providerIds.length) return false;
  return providerIds.every(id => {
    const rows = (collapsed || []).filter(tx => tx && String(tx.providerTransactionId) === String(id));
    return rows.length > 0 && rows.every(tx => billPaidTie(tx, rules));
  });
}

// Single-bill category identity (Grok rule 4, link order 3 of 3). A rule that
// names lunchMoneyCategoryIds links a row whose Lunch Money category_id is one
// of them, exactly. Opt-in and empty until Dale confirms each category; a
// category id named by two rules is refused for both before any row is
// matched (the config test also fails). Each entry is { id, name }: the id is
// the identity and the name is the category as Dale confirmed it. Grok Bot
// (recorded on #1207, 6927147873): a category renamed or removed in Lunch
// Money makes its link read To confirm, never move to another bill. So a row
// in the claimed id whose ledger category name is not the confirmed name links
// nothing, and the claim still keeps every other rule off it. An entry with no
// name cannot be checked, so it never links (fail closed).
function categoryEntryId(value) {
  const id = value && typeof value === 'object' ? value.id : value;
  return id == null ? '' : String(id).trim();
}
function readRuleLunchMoneyCategoryIds(rule) {
  const values = Array.isArray(rule && rule.lunchMoneyCategoryIds) ? rule.lunchMoneyCategoryIds : [];
  return Array.from(new Set(values.map(categoryEntryId).filter(Boolean)));
}
function normalizeCategoryName(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().toLowerCase() : '';
}
// True only when the row's ledger category name is the confirmed name for that id.
function categoryNameConfirmed(rule, categoryId, ledgerName) {
  const values = Array.isArray(rule && rule.lunchMoneyCategoryIds) ? rule.lunchMoneyCategoryIds : [];
  const names = values.filter(value => value && typeof value === 'object' && categoryEntryId(value) === categoryId)
    .map(value => normalizeCategoryName(value.name)).filter(Boolean);
  const ledger = normalizeCategoryName(ledgerName);
  return names.length > 0 && !!ledger && names.every(name => name === ledger);
}

// The one confirmed name recorded for that category id, as written; null when none or several.
function confirmedCategoryName(rule, categoryId) {
  const values = Array.isArray(rule && rule.lunchMoneyCategoryIds) ? rule.lunchMoneyCategoryIds : [];
  const names = values.filter(value => value && typeof value === 'object' && categoryEntryId(value) === categoryId)
    .map(value => typeof value.name === 'string' ? value.name.replace(/\s+/g, ' ').trim() : '').filter(Boolean);
  const distinct = Array.from(new Set(names.map(normalizeCategoryName)));
  return distinct.length === 1 ? names[0] : null;
}

// Category ids that more than one rule names. Refused for every rule.
function duplicatedRuleCategoryIds(rules) {
  const seen = new Map();
  for (const rule of rules || []) {
    for (const id of ruleLunchMoneyCategoryIds(rule)) {
      const owners = seen.get(id) || new Set();
      owners.add(rule.eventId);
      seen.set(id, owners);
    }
  }
  return new Set([...seen].filter(([, owners]) => owners.size > 1).map(([id]) => id));
}

// Link sources claimed anywhere in the rule set a rule was read with (Grok,
// Plan #6, 2026-11-16): the order is recurring link, then "item:" note, then
// single-bill category, then payee rule last, and each payment counts once
// against the winning bill. A row whose recurring_id, single item name or
// category another rule names is not taken by a lower-ranked source here. Exception: a recurring link and an item note
// naming DIFFERENT bills both still match, so neither wins and the row is
// held ambiguous (the incumbent consumed-twice path: To confirm).
// Stamped on every rule each time a rule set is read; a rule read on a path
// that never stamped it keeps its incumbent reading and links by no category
// (fail closed). A rule's own usable category ids can only narrow.
const RULE_SET_RECURRING_CLAIMS = Symbol('atlas.ruleSetRecurringClaims');
const RULE_SET_RECURRING_OWNERS = Symbol('atlas.ruleSetRecurringOwners');
const RULE_SET_ITEM_CLAIMS = Symbol('atlas.ruleSetItemClaims');
const RULE_SET_CATEGORY_CLAIMS = Symbol('atlas.ruleSetCategoryClaims');
const CATEGORY_CLAIMS = Symbol('atlas.categoryClaims');
// The rules the last call marked. Asking again for the same list, with nothing marked in between, would write the same marks back.
let lastStamped = null;
function stampRuleSetClaims(rules) {
  // A missing rule set reads as empty, as before; any other non-array is
  // returned untouched so malformed input keeps its incumbent failure.
  if (rules == null) return [];
  if (!Array.isArray(rules)) return rules;
  if (ruleLists && lastStamped?.rules === rules && lastStamped.members.length === rules.length
    && lastStamped.members.every((rule, i) => rule === rules[i])) return rules;
  if (identityReadings) identityReadings = new WeakMap();
  const claimed = new Set();
  const owners = new Map();
  const claimedItems = new Set();
  const claimedCategories = new Set();
  const duplicated = duplicatedRuleCategoryIds(rules.filter(rule => rule && typeof rule === 'object'));
  for (const rule of rules) {
    if (!rule || typeof rule !== 'object') continue;
    ruleLunchMoneyRecurringIds(rule).forEach(id => {
      claimed.add(id);
      if (!owners.has(id)) owners.set(id, new Set());
      if (rule.eventId) owners.get(id).add(String(rule.eventId));
    });
    ruleLunchMoneyItemNames(rule).forEach(name => claimedItems.add(name));
    ruleLunchMoneyCategoryIds(rule).forEach(id => { if (!duplicated.has(id)) claimedCategories.add(id); });
  }
  const set = (rule, key, value) => Object.defineProperty(rule, key,
    { configurable: true, enumerable: true, writable: true, value });
  for (const rule of rules) {
    if (!rule || typeof rule !== 'object') continue;
    set(rule, RULE_SET_RECURRING_CLAIMS, claimed);
    set(rule, RULE_SET_RECURRING_OWNERS, owners);
    set(rule, RULE_SET_ITEM_CLAIMS, claimedItems);
    set(rule, RULE_SET_CATEGORY_CLAIMS, claimedCategories);
    // Only ever narrows: a later read of a subset cannot un-refuse a duplicate.
    const prior = Array.isArray(rule[CATEGORY_CLAIMS]) ? new Set(rule[CATEGORY_CLAIMS]) : null;
    set(rule, CATEGORY_CLAIMS, ruleLunchMoneyCategoryIds(rule)
      .filter(id => !duplicated.has(id) && (!prior || prior.has(id))));
  }
  lastStamped = ruleLists && { rules, members: rules.slice() };
  return rules;
}
function ruleCategoryClaims(rule) {
  return rule && Array.isArray(rule[CATEGORY_CLAIMS]) ? rule[CATEGORY_CLAIMS] : [];
}
// The row's category is another rule's usable single-bill category: that
// rule's category link outranks this rule's payee rule (Grok's order).
function categoryClaimedElsewhere(rule, categoryId) {
  const claimed = rule && rule[RULE_SET_CATEGORY_CLAIMS];
  return !!(categoryId && claimed instanceof Set && claimed.has(categoryId)
    && !ruleLunchMoneyCategoryIds(rule).includes(categoryId));
}
// The note's single deliberate item names another rule's bill: that rule's
// item link outranks this rule's payee rule (Grok's order).
function itemNoteClaimedElsewhere(rule, items) {
  const claimed = rule && rule[RULE_SET_ITEM_CLAIMS];
  return !!(items.length === 1 && claimed instanceof Set && claimed.has(items[0])
    && !ruleLunchMoneyItemNames(rule).includes(items[0]));
}
function recurringLinkClaimedElsewhere(rule, linkedTo) {
  const claimed = rule && rule[RULE_SET_RECURRING_CLAIMS];
  return !!(linkedTo && claimed instanceof Set && claimed.has(linkedTo)
    && !ruleLunchMoneyRecurringIds(rule).includes(linkedTo)
    && !recurringLinkOfOwnSeries(rule, linkedTo));
}
// recurringLinkOf (aug15 outstanding repair, after #1508): a once rule for one
// past occurrence of a named recurring series (icbc-aug15-outstanding is the
// 15 August icbc occurrence) is not vetoed by that series' own Lunch Money
// recurring link. The row still has to pass this rule's own payee, account,
// direction and posting-date gates; the link alone settles nothing here. The
// once rule does not name the recurring id, so it is not a second owner of the
// item (schedule review, linked-bill lines and LM-matched pairing are
// unchanged). A link that any other event also names keeps the veto.
function recurringLinkOfOwnSeries(rule, linkedTo) {
  const series = rule && typeof rule.recurringLinkOf === 'string' ? rule.recurringLinkOf.trim() : '';
  const owners = rule && rule[RULE_SET_RECURRING_OWNERS];
  if (!series || !linkedTo || !(owners instanceof Map)) return false;
  const named = owners.get(linkedTo);
  return !!(named instanceof Set && named.size === 1 && named.has(series));
}

function ruleHasIdentity(rule, diagnostic) {
  // Also used directly as Array.filter's predicate, which passes its index.
  if (typeof diagnostic?.record !== 'function') diagnostic = null;
  if (!rule || !rule.eventId) return false;
  if (rule.settlesWhen === SETTLES_WHEN_SCHEDULE_TRUST_ON_DUE) return true;
  if (nearPaydayRule(rule)) return true;
  if (rule.transactionKind === 'transfer') {
    const present = !!ruleCounterpartExternalId(rule);
    diagnostic?.record(rule.eventId, 'externalIdentity', present,
      present ? undefined : 'EXTERNAL_ID_MISSING');
    return present;
  }
  if (ruleLunchMoneyRecurringIds(rule).length) return true;
  if (ruleLunchMoneyItemNames(rule).length) return true;
  if (ruleLunchMoneyCategoryIds(rule).length) return true;
  return rulePayeePatterns(rule).length > 0;
}

function hasPostedReceipt(tx) {
  // Normalization retains affirmative provider evidence separately from the
  // display-oriented pending boolean. A missing flag can project false there.
  return !!tx && tx.pending === false && tx.savingsPostingEvidence === 'posted'
    && tx.contradictoryEvidence !== true;
}

function ruleMatchesTransactionIdentity(tx, rule) {
  return hasPostedReceipt(tx) && matchesIdentityFields(tx, rule);
}

function matchesIdentityFields(tx, rule, previouslyProvedPayee = false) {
  return transactionIdentityEvidence(tx, rule, previouslyProvedPayee) !== null;
}

// One debit is one thing. A collapsed row whose served shape would carry a
// proved payer receipt is not also a bill. The set is replaced at the start
// of an observation. A later hit-groups call that has no proof list must not
// drop claims already made for that observation.
let provedPayerReceiptClaims = new WeakSet();

function provedPayerStandIn(tx, mapping, plan) {
  const amount = Number(tx.amount);
  const derivedInput = currentPeriodTransactionFlagInput(tx, mapping, amount, tx.tags);
  const flags = Forecast.classifyCurrentPeriodTransaction.derivedFlags({
    ...derivedInput,
    categoryId: tx.categoryId,
    recurringId: tx.recurringId,
  }, plan);
  const payeeDestination = payeeCardDestination(tx, mapping, flags);
  return {
    accountRole: atlasAccountRole(mapping),
    atlasAccountId: derivedInput.atlasAccountId,
    account: derivedInput.atlasAccountId,
    accountId: derivedInput.atlasAccountId,
    amount,
    currency: tx.currency,
    coverageCurrencyConflict: tx.coverageCurrencyConflict === true,
    notes: tx.notes,
    note: tx.notes || tx.note,
    categoryLabel: tx.categoryLabel,
    kindHint: derivedInput.kindHint,
    kind: tx.kind,
    coverageRef: cardCoverageReference(tx),
    cardPaymentIdentity: flags.cardPaymentIdentity === true,
    ...(flags.tdCardPaymentIdentity === true ? { tdCardPaymentIdentity: true } : {}),
    internalTransferIdentity: flags.internalTransferIdentity === true,
    ...(flags.cardPaymentNoteDestination ? { cardPaymentNoteDestination: flags.cardPaymentNoteDestination } : {}),
    ...(amount > 0 && payeeDestination ? { cardPaymentDestination: payeeDestination } : {}),
    ...(typeof tx.minimumCategoryDebt === 'string' ? { minimumCategoryDebt: tx.minimumCategoryDebt } : {}),
  };
}

function claimProvedPayerReceipts(transactions, proofs, accountMap, plan) {
  if (!Array.isArray(proofs) || !proofs.length) return;
  for (const tx of transactions || []) {
    if (!tx || typeof tx !== 'object' || provedPayerReceiptClaims.has(tx)) continue;
    const mapping = mappingFor(accountMap, tx.providerAccountId);
    if (!mapping || !mapping.canonical) continue;
    if (Forecast.carriedPayerReceipt(provedPayerStandIn(tx, mapping, plan), proofs)) {
      provedPayerReceiptClaims.add(tx);
      identityReadings?.delete(tx);
    }
  }
}

// Pending-bill disclosure and replacement inheritance can find an identity
// here. Only a posted receipt can settle it.
function transactionIdentityEvidence(tx, rule, previouslyProvedPayee = false, readRetainedRecurring = false) {
  if (previouslyProvedPayee || readRetainedRecurring || !billPass?.rules.has(rule)) {
    return readTransactionIdentityEvidence(tx, rule, previouslyProvedPayee, readRetainedRecurring);
  }
  for (const rows of [billPass.window, billPass.history]) if (rows.has(tx)) return passIdentities(rows, rule).get(tx) || null;
  return readTransactionIdentityEvidence(tx, rule);
}
function readTransactionIdentityEvidence(tx, rule, previouslyProvedPayee = false, readRetainedRecurring = false) {
  if (conflictingBillLinks.has(tx)) return null;
  if (!tx || !rule) return null;
  // Settlement respects the payer claim. The cash overlap probe can read an explicit recurring link.
  const payerClaimed = provedPayerReceiptClaims.has(tx);
  if (payerClaimed && !readRetainedRecurring) return null;
  // A near-amount-and-payday rule is matched only by nearPaydaySalaryHits.
  if (rule.settlesWhen === SETTLES_WHEN_NEAR_AMOUNT_AND_PAYDAY) return null;
  if (identityEvidenceExcluded(tx, rule)) return null;
  const recurringIds = ruleLunchMoneyRecurringIds(rule);
  const itemNames = ruleLunchMoneyItemNames(rule);
  const linkedTo = tx.recurringId == null ? '' : String(tx.recurringId).trim();
  if (recurringIds.length && linkedTo && recurringIds.includes(linkedTo)) return 'recurring';
  if (payerClaimed) return null;
  const noted = noteItemNames(tx.notes), names = rule[RULE_SET_ITEM_CLAIMS];
  const items = noted.length ? noted : billVerifiedNoteNames(tx.notes).filter(name => names instanceof Set && names.has(name));
  // Matched even when the row's recurring link names another bill: the two
  // deliberate links then disagree and neither wins (To confirm).
  if (itemNames.length && items.length === 1 && itemNames.includes(items[0])) return 'item-note';
  // Either deliberate link elsewhere outranks this rule's payee rule.
  if (recurringLinkClaimedElsewhere(rule, linkedTo)) return null;
  if (itemNoteClaimedElsewhere(rule, items)) return null;
  // Single-bill category, below the recurring link and the item note.
  const categoryId = tx.categoryId == null ? '' : String(tx.categoryId).trim();
  if (categoryId && ruleCategoryClaims(rule).includes(categoryId)) {
    // Renamed (or unnamed) since Dale confirmed it: To confirm, no link and no payee fallback.
    if (!categoryNameConfirmed(rule, categoryId, tx.categoryLabel)) return null;
    // TL ruling Dec 20 (same rule as D4): a category alone is no payment evidence (CITATIONS L14, 3.1-3), so a POSTED row's
    // confirmed category adds nothing and takes nothing away: it is read by the rule's payee evidence below, as with no category.
    // A pending row keeps the link the observer reads (an unsorted linked row, never a tick: provider-observe-bills.js, LANE-O).
    if (tx.pending === true) return 'category';
  }
  if (categoryClaimedElsewhere(rule, categoryId)) return null;
  if ((recurringIds.length || itemNames.length || ruleLunchMoneyCategoryIds(rule).length)
      && !rulePayeePatterns(rule).length) return null;
  if (rule.transactionKind === 'transfer') {
    if (!transactionIsTransfer(tx)) return null;
    if (!ruleCounterpartExternalId(rule)) return null;
    // The caller still has to prove the uniquely named counterpart.
    return !rulePayeePatterns(rule).length || payeeMatchesRule(tx, rule) ? 'transfer' : null;
  }
  return previouslyProvedPayee ? 'payee' : payeeRuleEvidence(tx, rule);
}

function identityEvidenceExcluded(tx, rule) {
  // An explicit posting qualifier also constrains candidate-only paths.
  return (Object.hasOwn(rule, 'requiredPostingEvidence')
    && (rule.requiredPostingEvidence !== 'posted' || !hasPostedReceipt(tx)))
    || rulePayeeExcludePatterns(rule).some(pattern => anyIdentityFieldMatches(identityPayeeFields(tx), pattern)
      || anyIdentityFieldMatches(identityOriginalNameFields(tx), pattern));
}

function payeeOnlyBillRule(rule, billIds) {
  return billIds.has(rule.eventId) && rule.direction === 'debit' && !rule.transactionKind
    && !rule.settlesWhen && rule.sameAccountSplitLegs !== true
    && rulePayeePatterns(rule).length > 0 && !ruleOriginalNamePatterns(rule).length
    && !ruleLunchMoneyRecurringIds(rule).length && !ruleLunchMoneyItemNames(rule).length
    && !ruleLunchMoneyCategoryIds(rule).length;
}

// Private to observation memory. The posted native id is part of the key,
// along with the economic evidence. Display payee and ordinary memos can change.
function postedBillReceiptKey(tx, window, mapping, plan, priorReceipts) {
  if (!hasPostedReceipt(tx) || window?.complete !== true || !tx.providerAccountId || !parseIsoDate(tx.date)
    || !parseIsoDate(window.startDate) || !parseIsoDate(window.endDate)
    || tx.date < window.startDate || tx.date > window.endDate || !(tx.amount > 0)
    || tx.currency !== 'cad' || tx.coverageCurrencyConflict || tx.currencySettlementUnconfirmed
    || tx.isGroup || tx.parentId || tx.splitIdentity || tx.pendingPostedAmbiguous
    || tx.recurringId || LM_FOUND_ITEM.has(tx) || noteItemNames(tx.notes).length
    || explicitPersonalOwnerFromTagsNotes(tx) || tx.isIncome || transactionIsTransfer(tx)
    || tx.minimumCategoryDebt || String(tx.kind).toLowerCase() === 'card-payment') return null;
  const key = crypto.hash('sha256', JSON.stringify([tx.providerTransactionId, tx.providerAccountId,
    tx.amount, tx.date, tx.currency, tx.originalName, tx.externalId, tx.plaidTransactionId,
    tx.pendingTransactionId, tx.plaidPendingTransactionId,
    tx.categoryId, tx.categoryLabel, tx.kind, tx.excludeFromBudget === true]));
  if (priorReceipts && !priorReceipts.has(key)) return null;
  const flagInput = {
    ...currentPeriodTransactionFlagInput(tx, mapping, tx.amount, tx.tags),
    categoryId: tx.categoryId, recurringId: tx.recurringId,
    accountRole: atlasAccountRole(mapping),
  };
  const classify = Forecast.classifyCurrentPeriodTransaction;
  const flags = classify.derivedFlags(flagInput, plan);
  if (isMbnaCardPayment(tx) || flags.cardPaymentNoteDestination
    || flags.cardPaymentIdentity || flags.tdCardPaymentIdentity || flags.internalTransferIdentity
    || flags.cashWithdrawalIdentity || flags.externalCashDeposit
    || flags.cardFinanceChargeIdentity || flags.helocFinanceChargeIdentity
    || classify.cancelledServiceForTransaction(flagInput, plan)) return null;
  return key;
}

// A mapped CAD account does not qualify an individual transaction's units.
// These opt-in rules accept native plan-currency evidence only. Provider FX
// amounts (to_base) are not an authorized conversion/settlement contract.
function ruleCurrencyQualified(tx, rule) {
  if (!rule.requiredCurrency) return true;
  return tx.currencySettlementUnconfirmed !== true
    && typeof tx.currency === 'string'
    && tx.currency.trim().toLowerCase() === rule.requiredCurrency;
}

function currencyRulesForTransaction(tx, accountMap, rules, plan) {
  // The standalone sanitizer permits an absent map. That caller cannot
  // establish a mapped settlement identity; preserve its incomplete packet.
  if (!accountMap) return [];
  const mapping = mappingFor(accountMap, tx && tx.providerAccountId);
  const accountId = mapping && mapping.canonical && mapping.canonical.id;
  return stampRuleSetClaims(rules).filter(rule => rule.requiredCurrency
    && (!rule.atlasAccountId || rule.atlasAccountId === accountId)
    // Reuse the incumbent matcher for direction and occurrence eligibility.
    // Removing this one guard tests candidacy; it never qualifies settlement.
    && collectIdentityHits(tx, { accountMap, plan },
      [{ ...rule, requiredCurrency: null }]).length > 0);
}

function ruleIdentityLabel(rule) {
  if (rule && rule.transactionKind === 'transfer') {
    return ruleCounterpartExternalId(rule)
      ? 'transfer+counterpart+account+date'
      : 'transfer+account+date';
  }
  if (ruleLunchMoneyRecurringIds(rule).length) return 'lunchmoney-recurring+account+date';
  return 'payee+account+date';
}

function daysInUtcMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function dateWithClampedDay(year, month, day) {
  const clamped = Math.min(Number(day), daysInUtcMonth(year, month));
  if (!isFinite(clamped) || clamped < 1) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(clamped).padStart(2, '0')}`;
}

function statementCloseDayForEvent(plan, event) {
  const debtId = event && event.debtId;
  if (!debtId) return null;
  const debt = ((plan && plan.debts) || []).find(row => row && row.id === debtId);
  const day = debt && debt.statementCloseDay;
  if (!isFinite(Number(day)) || Number(day) < 1 || Number(day) > 31) return null;
  return Number(day);
}

// H2-3: a statement closes at least STATEMENT_MIN_GRACE_DAYS before its own
// due date, so a due date moved later by a weekend or holiday keeps its own
// statement instead of borrowing a close day a few days earlier. A week is
// well inside every modelled card's grace gap (about 15 to 27 days).
const STATEMENT_MIN_GRACE_DAYS = 7;
function statementCloseDateForDue(dueDate, closeDay) {
  const due = parseIsoDate(dueDate);
  if (!due || !isFinite(Number(closeDay))) return null;
  const [year, month] = due.split('-').map(Number);
  const thisMonth = dateWithClampedDay(year, month, closeDay);
  const gap = thisMonth ? calendarDaysBetween(thisMonth, due) : null;
  if (thisMonth && gap != null && gap >= STATEMENT_MIN_GRACE_DAYS) return thisMonth;
  let priorYear = year;
  let priorMonth = month - 1;
  if (priorMonth < 1) {
    priorMonth = 12;
    priorYear -= 1;
  }
  return dateWithClampedDay(priorYear, priorMonth, closeDay);
}

function coveringStatementCycleDates(plan, rule, postingDate) {
  const posted = parseIsoDate(postingDate);
  if (!plan || !rule || !rule.eventId || !posted) return [];
  const from = Forecast.addDays(posted, -COVER_DUE_LOOKBACK_DAYS);
  const to = Forecast.addDays(posted, COVER_DUE_LOOKBACK_DAYS);
  if (!from || !to) return [];
  const events = scheduledEventsOnRange(plan, from, to)
    .filter(event => event && event.id === rule.eventId);
  const matching = [];
  for (const event of events) {
    const closeDay = statementCloseDayForEvent(plan, event);
    if (closeDay == null) continue;
    const closeDate = statementCloseDateForDue(event.date, closeDay);
    if (!closeDate || posted < closeDate) continue;
    matching.push(event);
  }
  if (!matching.length) return [];
  const outstanding = matching.filter(event => event.date <= posted)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  if (outstanding.length) {
    const latest = outstanding[0].date;
    if (outstanding.filter(event => event.date === latest).length !== 1) return [];
    return [latest];
  }
  const upcoming = matching.filter(event => event.date > posted)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  if (upcoming.length !== 1) return [];
  return [upcoming[0].date];
}

// Lead dispatch 2026-11-18 (the #1313 answer key's known gap): a payroll
// credit dated within one business day after its payday (Friday's pay landing
// Saturday or Monday) settles that payday once, at its actual amount, through
// the matcher's own ambiguity rules: a second candidate for the payday, or a
// credit the matcher can place on two occurrences, stays To confirm. Only the
// plain payroll rule qualifies (a credit identity with no posting-date rule, no
// settlement mode and no transfer kind); Amanda's near-amount rule keeps its own
// window. The late payday must be the payroll occurrence just before the credit,
// with none on the credit's own date, and strictly nearer than the next one.
// Any amount qualifies: the credit settles at what arrived, exactly as an
// on-time credit does (lead, 2026-11-18); there is no exact-amount gate.
// Business days are Forecast's (Monday to Friday, no holiday calendar).
const PAYROLL_LATE_RELATION = 'payroll-late-one-business-day';
const PAYROLL_LATE_BUSINESS_DAYS = 1;
function payrollLateRule(rule) {
  return !!rule && rule.eventId === 'payroll' && rule.direction === 'credit' && !rule.postingDateRule
    && !rule.settlesWhen && rule.transactionKind !== 'transfer';
}
// The late credit must be the only credit of this identity, on its account,
// from the day after the previous payday up to the next one, so an early
// credit for the late payday also competes. A credit that is itself the
// previous payday's own late posting is that payday's, not a rival, so a pay
// that is late every time settles every time. Without the transaction list,
// no late cover (fail closed).
function payrollLatePayday(plan, rule, posted, tx, transactions) {
  if (!payrollLateRule(rule) || !plan || !posted || !tx || !Array.isArray(transactions)) return null;
  const scanFrom = Forecast.addDays(posted, -45);
  const events = scheduledEventsOnRange(plan, scanFrom, Forecast.addDays(posted, 28))
    .filter(e => e && e.id === rule.eventId).map(e => e.date).sort();
  // The payday a credit on `date` would be a late posting of, by date alone.
  const lateBy = date => {
    if (events.includes(date)) return null;
    const payday = events.filter(d => d < date).pop();
    if (!payday || Forecast.businessDaysAfter(payday, date) > PAYROLL_LATE_BUSINESS_DAYS) return null;
    const after = events.find(d => d > date);
    return after && !(Forecast.diffDays(payday, date) < Forecast.diffDays(date, after)) ? null : payday;
  };
  const late = lateBy(posted);
  if (!late) return null;
  // Settles at the actual amount, as an on-time credit does (lead, 2026-11-18);
  // the matcher itself needs exactly one occurrence on the payday.
  const prev = events.filter(d => d < late).pop();
  const next = events.find(d => d > posted);
  const windowFrom = prev ? Forecast.addDays(prev, 1) : scanFrom;
  const rival = transactions.some(other => other && other !== tx
    && String(other.providerTransactionId) !== String(tx.providerTransactionId)
    && String(other.providerAccountId) === String(tx.providerAccountId)
    && lunchMoneyDebitAmount(other.amount) < 0 && matchesIdentityFields(other, rule)
    && other.date >= windowFrom && (!next || other.date < next)
    && !(prev && lateBy(other.date) === prev));
  return rival ? null : late;
}

function postingDateRelation(scheduledDate, postingDate, rule, tx) {
  const scheduled = parseIsoDate(scheduledDate);
  const posted = parseIsoDate(postingDate);
  if (!scheduled || !posted) return null;
  const lm = tx && LM_MATCHED.get(tx);
  if (lm && rule && lm.eventId === rule.eventId && lm.date === scheduled) return LM_MATCHED_RELATION;
  if (scheduled === posted) return 'same-day';
  if (payrollLateRule(rule)) {
    return scheduled < posted && Forecast.businessDaysAfter(scheduled, posted) <= PAYROLL_LATE_BUSINESS_DAYS
      ? PAYROLL_LATE_RELATION : null;
  }
  if (rule && rule.postingDateRule === DUE_OR_UP_TO_TWO_DAYS_AFTER) {
    const latest = Forecast.addDays(scheduled, DUE_OR_UP_TO_TWO_DAYS_AFTER_DAYS);
    return scheduled < posted && latest && posted <= latest ? 'late-within-two-days' : null;
  }
  if (rule && rule.postingDateRule === COVER_STATEMENT_CYCLE_OR_LATEST_DUE) {
    return COVER_STATEMENT_CYCLE_OR_LATEST_DUE;
  }
  if (rule && rule.postingDateRule === COVER_EARLY_OR_DUE_ON_OR_BEFORE_POSTING) {
    if (scheduled < posted) return COVER_DUE_ON_OR_BEFORE_POSTING;
    const earliest = Forecast.addDays(scheduled, -ruleEarlyPayLookaheadDays(rule));
    return earliest && posted >= earliest ? 'early-pay-before-due' : null;
  }
  if (rule && rule.postingDateRule === COVER_DUE_ON_OR_BEFORE_POSTING
    && scheduled < posted) {
    return COVER_DUE_ON_OR_BEFORE_POSTING;
  }
  if (!rule || rule.postingDateRule !== WEEKEND_NEXT_BUSINESS_DAY) return null;
  const weekday = new Date(`${scheduled}T00:00:00Z`).getUTCDay();
  const nextBusinessDay = weekday === 6
    ? Forecast.addDays(scheduled, 2)
    : weekday === 0 ? Forecast.addDays(scheduled, 1) : null;
  return nextBusinessDay === posted ? 'weekend-next-business-day' : null;
}

function sourceFrequency(plan, eventId) {
  if (!plan || !eventId) return null;
  const row = [].concat(
    (plan.bills) || [],
    (plan.obligations) || [],
    (plan.income) || [],
    (plan.commitments) || []
  ).find(item => item && item.id === eventId);
  return row && row.frequency != null ? String(row.frequency) : null;
}

function coveringEarlyOrDueDates(plan, rule, postingDate) {
  const posted = parseIsoDate(postingDate);
  if (!plan || !rule || !rule.eventId || !posted) return [];
  const lookahead = ruleEarlyPayLookaheadDays(rule);
  const from = Forecast.addDays(posted, -COVER_DUE_LOOKBACK_DAYS);
  const to = Forecast.addDays(posted, lookahead);
  if (!from || !to) return [];
  const events = scheduledEventsOnRange(plan, from, to)
    .filter(event => event && event.id === rule.eventId);
  const scored = [];
  for (const event of events) {
    if (!event || !event.date) continue;
    const dist = calendarDaysBetween(posted, event.date);
    if (dist == null) continue;
    const abs = Math.abs(dist);
    if (event.date > posted && abs > lookahead) continue;
    if (sourceFrequency(plan, rule.eventId) === 'once' && event.date < posted) {
      const lastAllowed = Forecast.addDays(event.date, ONCE_COVER_GRACE_DAYS);
      if (!lastAllowed || posted > lastAllowed) continue;
    }
    scored.push({
      date: event.date,
      dist: abs,
      outstanding: event.date <= posted,
    });
  }
  if (!scored.length) return [];
  scored.sort((a, b) => a.dist - b.dist || (Number(b.outstanding) - Number(a.outstanding)));
  const nearestDist = scored[0].dist;
  const nearest = scored.filter(row => row.dist === nearestDist);
  const nearestDates = new Set(nearest.map(row => row.date));
  if (nearestDates.size === 1) return [scored[0].date];
  const outstandingNearest = nearest.filter(row => row.outstanding);
  const outstandingDates = new Set(outstandingNearest.map(row => row.date));
  if (outstandingDates.size === 1) return [[...outstandingDates][0]];
  return [];
}

function coveringScheduledDates(plan, rule, postingDate, tx, transactions) {
  const posted = parseIsoDate(postingDate);
  if (!plan || !rule || !rule.eventId || !posted) return [];
  // CORE1-r4 R15 (P3): a succeeded bill (an ended bill a successor names in paymentHistoryFrom) covers nothing posted more
  // than the once-grace after its lastDue: a later same-payee debit is the successor's, never a rival for the old occurrence.
  const succeededLastDue = SUCCEEDED_BILL_LAST_DUE.get(rule);
  if (succeededLastDue) {
    const lastAllowed = Forecast.addDays(succeededLastDue, ONCE_COVER_GRACE_DAYS);
    if (!lastAllowed || posted > lastAllowed) return [];
  }
  // S3: when Lunch Money's own matches for the rule's reviewed item are
  // consistent (stampLunchMoneyMatched), they alone name the occurrence a
  // linked payment settles; one LM did not match settles none.
  const lm = tx && LM_MATCHED.get(tx);
  if (lm && lm.eventId === rule.eventId) return lm.date ? [lm.date] : [];
  if (rule.postingDateRule === COVER_STATEMENT_CYCLE_OR_LATEST_DUE) {
    return coveringStatementCycleDates(plan, rule, posted);
  }
  if (rule.postingDateRule === COVER_EARLY_OR_DUE_ON_OR_BEFORE_POSTING) {
    return coveringEarlyOrDueDates(plan, rule, posted);
  }
  if (payrollLateRule(rule)) {
    const late = payrollLatePayday(plan, rule, posted, tx, transactions);
    return late ? [posted, late] : [posted];
  }
  if (rule.postingDateRule !== COVER_DUE_ON_OR_BEFORE_POSTING) {
    return scheduledDatesForPosting(posted, rule);
  }
  const from = Forecast.addDays(posted, -COVER_DUE_LOOKBACK_DAYS);
  if (!from) return [];
  const events = scheduledEventsOnRange(plan, from, posted)
    .filter(e => e && e.id === rule.eventId && e.date <= posted);
  if (!events.length) return [];
  events.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const latest = events[0].date;
  if (events.filter(e => e.date === latest).length !== 1) return [];
  if (sourceFrequency(plan, rule.eventId) === 'once') {
    const lastAllowed = Forecast.addDays(latest, ONCE_COVER_GRACE_DAYS);
    if (!lastAllowed || posted > lastAllowed) return [];
  }
  return [latest];
}

function scheduledDatesForPosting(postingDate, rule) {
  const posted = parseIsoDate(postingDate);
  if (!posted) return [];
  const dates = [posted];
  if (rule && (rule.postingDateRule === WEEKEND_NEXT_BUSINESS_DAY
    || rule.postingDateRule === DUE_OR_UP_TO_TWO_DAYS_AFTER)) {
    dates.push(Forecast.addDays(posted, -1), Forecast.addDays(posted, -2));
  }
  return dates.filter((date, index) => date && dates.indexOf(date) === index
    && postingDateRelation(date, posted, rule));
}

const BANK_REOPENING_RELATION = 'bank-holiday-next-business-day';

function reopeningDueDates(posted, household = false) {
  const closed = date => [0, 6].includes(new Date(`${date}T12:00:00Z`).getUTCDay()) || Forecast.bankHoliday(date)
    || (household && Forecast.householdBankHoliday(date));
  const dates = [];
  if (!parseIsoDate(posted) || closed(posted)) return dates;
  for (let due = Forecast.addDays(posted, -1); closed(due); due = Forecast.addDays(due, -1)) dates.push(due);
  return dates;
}

// Only dates added by the household calendar; incumbent federal and ordinary dates stay as before.
function householdOnlyReopeningDate(due, posted) {
  return !reopeningDueDates(posted).includes(due) && reopeningDueDates(posted, true).includes(due);
}

function householdReopeningBillProof(tx, rule, plan) {
  if (billPaidTie(tx, [rule])) return true;
  const names = billPaidNoteNames(tx?.notes || tx?.note);
  const bill = [...(plan?.bills || []), ...(plan?.obligations || [])].find(row => row?.id === rule.eventId);
  return names.length === 1 && !!bill && [bill.id, bill.label].filter(Boolean).map(normalizeItemName).includes(names[0]);
}

function schedulePlan(plan) {
  return {
    income: (plan && plan.income) || [],
    obligations: (plan && plan.obligations) || [],
    bills: (plan && plan.bills) || [],
    commitments: (plan && plan.commitments) || [],
    startingCash: plan && plan.startingCash,
    debts: (plan && plan.debts) || [],
  };
}

// The same dates are asked for once per payment and bill, so a matching pass works each range out once, and the later passes of the
// same reading (observeCore) use it too while the schedule's own six parts are the same objects. Dropped with the reading.
let schedules = null;
function scheduleOnce(plan, key, expand) {
  const parts = schedulePlan(plan);
  if (!billPass || !schedules || billPass.input.plan !== plan) return expand(parts);
  if (billPass.schedule === undefined) {
    billPass.schedule = schedules.find(known => SCHEDULE_PARTS.every(name => known.parts[name] === plan[name]));
    if (!billPass.schedule) schedules.push(billPass.schedule = { parts: Object.fromEntries(SCHEDULE_PARTS.map(name => [name, plan[name]])), ranges: new Map() });
  }
  const { ranges } = billPass.schedule;
  let events = ranges.get(key);
  if (!events) ranges.set(key, events = expand(parts));
  return events.slice();
}
const SCHEDULE_PARTS = ['income', 'obligations', 'bills', 'commitments', 'startingCash', 'debts'];
function scheduledEventsOn(plan, date) {
  if (!plan || !date) return [];
  return scheduleOnce(plan, date, parts => Forecast.expandEvents(parts, date, date, {})
    .filter(e => e && e.kind !== 'noncash'));
}

function scheduledEventsOnRange(plan, from, to) {
  if (!plan || !from || !to || to < from) return [];
  return scheduleOnce(plan, from + '|' + to, parts => Forecast.expandEvents(parts, from, to, {})
    .filter(e => e && e.kind !== 'noncash' && e.date >= from && e.date <= to));
}

// expandEvents hides a commitment once settledOn is on or before the
// one-day window start, so a due-date lookup cannot see an already-settled
// occurrence. Identity still has to name that occurrence. Cash settlement
// stays on settledOn; this is not a second cash event.
function settledCommitmentSchedule(plan, eventId, date) {
  const row = ((plan && plan.commitments) || []).find(c => c && c.id === eventId);
  if (!row || !Forecast.commitmentSettledBy(row, date)) return [];
  if (row.flexibility === 'optional' || row.optional === true) return [];
  const cashDate = Forecast.commitmentCashDate(row);
  const amount = Number(row.amount);
  if (cashDate !== date || !isFinite(amount)) return [];
  return [{
    date: cashDate,
    amount: -amount,
    kind: 'commitment',
    label: row.label,
    id: row.id,
    confidence: row.confidence,
  }];
}

function scheduledOccurrence(plan, eventId, date) {
  const due = Forecast.statementOccurrenceDate(plan, eventId,
    Forecast.statementOccurrenceIdentity(plan, eventId, date));
  const expanded = scheduledEventsOn(plan, due)
    .filter(e => e && e.id === eventId && e.date === due);
  if (expanded.length === 1) return expanded;
  const settled = settledCommitmentSchedule(plan, eventId, date);
  return settled.length === 1 ? settled : expanded;
}

function openingAsOfFromData(data) {
  const opening = data && data.plan && data.plan.opening;
  return opening && opening.asOf ? String(opening.asOf) : null;
}

function classifyRepresentedCandidate(candidate, asOf) {
  const date = candidate && candidate.date ? String(candidate.date) : null;
  const current = !!(asOf && date && date === asOf);
  let openingRelevance = 'incomparable';
  if (asOf && date) {
    if (date === asOf) openingRelevance = 'current-opening';
    else if (date < asOf) openingRelevance = 'historical-before-opening';
    else openingRelevance = 'after-opening';
  }
  return Object.assign({}, candidate, {
    currentOpeningImpact: current,
    mustNotBackfillOpening: !current,
    openingRelevance,
  });
}

function postingObservationFromCandidate(candidate, fetchedAt) {
  return {
    observationId: `lm-${candidate.providerTransactionId}-posting`,
    fact: 'posting',
    eventId: candidate.id,
    accountLabel: candidate.payee,
    scheduledDate: candidate.scheduledDate || candidate.date,
    posted: true,
    unknown: false,
    observedAsOf: dateOnly(fetchedAt),
    evidenceDate: dateOnly(fetchedAt),
    canonical: { collection: 'representedEvents', id: candidate.id, date: candidate.scheduledDate || candidate.date },
    source: 'provider-observe:lunchmoney-transactions',
    note: candidate && candidate.identity === 'transfer+counterpart+account+date'
      ? 'Identity is a uniquely proven transfer credit into the mapped BILLS account paired to the TENNIS INCOME salary-flow counterpart + direction + allowed scheduled/posting-date relation. Amount is a necessary guard, not identity. Historical candidates are not current-opening posting comparisons.'
      : candidate && candidate.identity === 'transfer+account+date'
      ? 'Identity is a uniquely proven transfer credit into the mapped BILLS account + direction + allowed scheduled/posting-date relation. Amount is a necessary guard, not identity. Historical candidates are not current-opening posting comparisons.'
      : 'Identity is explicit payee alias + mapped account + direction + allowed scheduled/posting-date relation. Amount similarity was not used. Historical candidates are not current-opening posting comparisons.',
    currentOpeningImpact: candidate.currentOpeningImpact === true,
    mustNotBackfillOpening: candidate.mustNotBackfillOpening !== false,
    openingRelevance: candidate.openingRelevance || 'incomparable',
  };
}

function sameDayDiscrepancies(recon) {
  return ((recon && recon.rows) || [])
    .filter(r => r && r.status === 'CHANGE' && r.dateRelation === 'same-day')
    .map(r => ({
      canonicalTarget: r.canonicalTarget || null,
      fact: r.fact || null,
      evidenceValue: r.evidenceValue,
      canonicalValue: r.canonicalValue,
      evidenceDate: r.evidenceDate || r.observedAsOf || null,
      dateRelation: 'same-day',
      winnerChosen: false,
      reason: 'same-day without adequate time evidence — no canonical winner',
    }))
    .sort((a, b) => String(a.canonicalTarget).localeCompare(String(b.canonicalTarget)));
}

function observationIdentityKey(obs) {
  if (obs && obs.canonical && obs.canonical.collection) {
    const c = obs.canonical;
    return [c.collection, c.id, obs.fact || c.field || '', c.date || '']
      .filter(part => part !== '')
      .join(':');
  }
  return obs && obs.fact ? String(obs.fact) : 'unknown';
}

function identityFingerprint(report) {
  const mapped = (report.mapped || [])
    .map(m => ({
      atlasId: m.atlasId,
      collection: m.collection,
      atlasRole: m.atlasRole,
    }))
    .sort((a, b) => String(a.atlasId).localeCompare(String(b.atlasId)));
  const observations = (report.observations || [])
    .map(o => ({
      key: observationIdentityKey(o),
      fact: o.fact || null,
      evidenceValue: o.evidenceValue,
      unknown: o.unknown === true,
      evidenceDate: o.evidenceDate || o.observedAsOf || null,
    }))
    .sort((a, b) => String(a.key).localeCompare(String(b.key))
      || String(a.fact).localeCompare(String(b.fact)));
  const reconciliation = ((report.reconciliation && report.reconciliation.rows) || [])
    .map(r => ({
      target: r.canonicalTarget || null,
      fact: r.fact || null,
      status: r.status,
      dateRelation: r.dateRelation || null,
      evidenceValue: r.evidenceValue,
      canonicalValue: r.canonicalValue,
    }))
    .sort((a, b) => String(a.target).localeCompare(String(b.target))
      || String(a.fact).localeCompare(String(b.fact)));
  const classified = report.representedEventCandidates || [];
  const historical = classified
    .filter(c => !c.currentOpeningImpact)
    .map(c => ({
      eventId: c.id,
      date: c.date,
      openingRelevance: c.openingRelevance,
      mustNotBackfillOpening: c.mustNotBackfillOpening !== false,
    }))
    .sort((a, b) => String(a.date).localeCompare(String(b.date))
      || String(a.eventId).localeCompare(String(b.eventId)));
  const currentOpening = classified
    .filter(c => c.currentOpeningImpact)
    .map(c => ({
      eventId: c.id,
      date: c.date,
      openingRelevance: c.openingRelevance,
      mustNotBackfillOpening: false,
    }))
    .sort((a, b) => String(a.eventId).localeCompare(String(b.eventId)));
  return {
    writesCanonicalState: report.writesCanonicalState === true,
    canonicalWriteAuthorized: false,
    mappingBy: 'provider-account-id',
    displayNameIsLabelOnly: true,
    endpointOriginPreserved: false,
    cardCapacityIsCash: report.cardCapacityIsCash,
    spendableCash: report.spendableCash,
    fetchedAt: report.fetchedAt || null,
    mapped,
    unmappedCount: (report.unmapped || []).length,
    observations,
    reconciliation,
    historicalRepresentedEventCandidates: historical,
    currentOpeningRepresentedEventCandidates: currentOpening,
    pendingToPostedTransitions: (report.identityEvidence || [])
      .filter(e => e && e.transition === 'pending-to-posted').length,
    sameDayDiscrepancies: report.sameDayDiscrepancies
      || sameDayDiscrepancies(report.reconciliation),
  };
}

function identityProofLooksSanitized(proof) {
  const blob = JSON.stringify(proof == null ? {} : proof);
  return !/"providerAccountId"\s*:/.test(blob)
    && !/"providerTransactionId"\s*:/.test(blob)
    && !/"plaidTransactionId"\s*:/.test(blob)
    && !/"plaidPendingTransactionId"\s*:/.test(blob)
    && !/"plaid_metadata"\s*:/.test(blob)
    && !/"plaidMetadata"\s*:/.test(blob)
    && !/"pending_transaction_id"\s*:/.test(blob)
    && !/"pendingTransactionId"\s*:/.test(blob)
    && !/Bearer\s+\S+/.test(blob)
    && !/LUNCHMONEY_ACCESS_TOKEN/.test(blob);
}

function compareIdentityFingerprints(a, b) {
  const left = JSON.stringify(a);
  const right = JSON.stringify(b);
  const keyShape = proof => ({
    mapped: proof && proof.mapped,
    unmappedCount: proof && proof.unmappedCount,
    observationKeys: ((proof && proof.observations) || []).map(o => o.key),
    historical: proof && proof.historicalRepresentedEventCandidates,
    currentOpening: proof && proof.currentOpeningRepresentedEventCandidates,
  });
  return {
    equal: left === right,
    keysEqual: JSON.stringify(keyShape(a)) === JSON.stringify(keyShape(b)),
  };
}

function postedWindowIsComplete(window) {
  if (!window || typeof window !== 'object') return false;
  return window.complete === true
    && window.truncated !== true
    && window.hasMore !== true;
}

function pendingCoverageIsComplete(coverage) {
  return !!(coverage
    && coverage.complete === true
    && coverage.status === 'complete'
    && coverage.basis === PENDING_COVERAGE_BASIS);
}

function expectedHouseholdIdentities(mapDoc) {
  const ids = [];
  const seen = new Set();
  for (const mapping of (mapDoc && mapDoc.mappings) || []) {
    if (!mapping || mapping.atlasRole === EXTERNAL_LIVE_ROLE) continue;
    const id = mapping.canonical && mapping.canonical.id;
    if (!id) continue;
    const key = String(id);
    if (seen.has(key)) continue;
    seen.add(key);
    ids.push(key);
  }
  ids.sort();
  return ids;
}

function mappedHouseholdIdentities(mapped) {
  const ids = [];
  const seen = new Set();
  for (const row of mapped || []) {
    if (!row || !row.atlasId || row.atlasRole === EXTERNAL_LIVE_ROLE) continue;
    const key = String(row.atlasId);
    if (seen.has(key)) continue;
    seen.add(key);
    ids.push(key);
  }
  ids.sort();
  return ids;
}

function requiredCashObserved(identities) {
  const have = new Set(identities || []);
  return REQUIRED_LIVE_CASH_IDS.filter(id => have.has(id));
}

function requiredCashMissingFrom(identities) {
  const have = new Set(identities || []);
  return REQUIRED_LIVE_CASH_IDS.filter(id => !have.has(id));
}

function datedRequiredCash(observations, savingsPools) {
  const dated = [];
  for (const id of REQUIRED_LIVE_CASH_IDS) {
    const obs = (observations || []).find(o =>
      o
      && o.canonical
      && o.canonical.collection === 'cash'
      && String(o.canonical.id) === id
      // A balance the observer qualified as unknown (future-dated or
      // undated) is not dated evidence, even when it carries a date.
      && o.unknown !== true
      && (o.evidenceDate || o.observedAsOf)
      && o.evidenceValue != null
      && isFinite(Number(o.evidenceValue)));
    // Purpose reserves deliberately do not emit operating-cash observations.
    // Consume their incumbent semantic balance evidence for this dated-source
    // receipt only; it grants neither current backing nor spendable cash.
    const reserves = (savingsPools && Array.isArray(savingsPools.accounts) ? savingsPools.accounts : [])
      .filter(row => row && row.accountId === id);
    const reserve = id === 'savings' && reserves.length === 1 ? reserves[0] : null;
    const cents = reserve && typeof reserve.value === 'number' ? Math.round(reserve.value * 100) : null;
    const date = reserve && reserve.evidenceDate;
    const reserveDated = reserve && Number.isSafeInteger(cents) && reserve.value === cents / 100
      && reserve.currency === 'CAD' && reserve.source === 'provider-observe:lunchmoney'
      && typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
      && Number.isFinite(Date.parse(date + 'T00:00:00Z'))
      && new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) === date
      && dateOnly(savingsPools.asOf) && date <= dateOnly(savingsPools.asOf);
    if (obs || reserveDated) dated.push(id);
  }
  return dated;
}

function observationReceiptLooksSanitized(receipt) {
  if (receipt && Object.hasOwn(receipt, 'salaryMatcherDiagnostic')
      && !SalaryDiagnostic.project(receipt.salaryMatcherDiagnostic)) return false;
  const blob = JSON.stringify(receipt == null ? {} : receipt);
  return identityProofLooksSanitized(receipt)
    && !/"payee"\s*:/.test(blob)
    && !/"original_name"\s*:/.test(blob)
    && !/"observationId"\s*:/.test(blob)
    && !/"status"\s*:\s*"(MATCH|CHANGE|CONFLICT|MISSING|STALE)"/.test(blob)
    && !/"evidenceValue"\s*:/.test(blob)
    && !/"reconciliation"\s*:/.test(blob)
    && !/"recommend"\s*:/.test(blob)
    && !/"safeToSpend"\s*:/.test(blob);
}

function observationFingerprintFromParts(parts) {
  return {
    schema: RECEIPT_SCHEMA,
    provider: 'lunchmoney',
    observedAt: parts.observedAt || null,
    householdDate: parts.householdDate || null,
    writesCanonicalState: parts.writesCanonicalState === true,
    canonicalStateChanged: false,
    mappedHouseholdIdentities: parts.mappedHouseholdIdentities || [],
    unmappedCount: Number(parts.unmappedCount) || 0,
    missingExpectedIdentities: parts.missingExpectedIdentities || [],
    requiredCashMissing: parts.requiredCashMissing || [],
    requiredCashBalanceMissing: parts.requiredCashBalanceMissing || [],
    postedComplete: parts.postedComplete === true,
    pendingComplete: parts.pendingComplete === true,
    pendingToPostedTransitions: Number(parts.pendingToPostedTransitions) || 0,
    readyForReconciliation: parts.readyForReconciliation === true,
  };
}

function observationFingerprintDigest(fingerprint) {
  return crypto.createHash('sha256').update(JSON.stringify(fingerprint)).digest('hex');
}

// The one rule for whether the savings cash balance is a REQUIRED live
// cash balance: it is while savings earmarks are not yet set up. The live
// overlay's freshness gates and the household date both read this.
function savingsCashRequired(plan, asOf) {
  return !plan || Forecast.savingsEarmarksState(plan, asOf).status === 'setup-unknown';
}

// Schedule-trust uses one provider/household financial date.
// fetchedAt and the process clock are fetch timestamps, not as-of.
function householdDateFromProviderEvidence(observations, plan) {
  // Only required, known cash balances date the household. Savings is
  // required exactly when the live overlay's freshness gate requires it
  // (earmarks not yet set up); otherwise a stale savings date would pull
  // the schedule-trust date back and switch off the early-income check.
  const known = id => (observations || []).find(o =>
    o
    && o.canonical
    && o.canonical.collection === 'cash'
    && String(o.canonical.id) === id
    && o.unknown !== true
    && o.evidenceValue != null
    && isFinite(Number(o.evidenceValue)));
  const dayOf = obs => dateOnly(obs && (obs.evidenceDate || obs.observedAsOf));
  const dates = [];
  for (const id of REQUIRED_LIVE_CASH_IDS) {
    if (id === 'savings') continue;
    const day = dayOf(known(id));
    if (day) dates.push(day);
  }
  dates.sort();
  const savingsRequired = !dates.length || savingsCashRequired(plan, dates[dates.length - 1]);
  if (savingsRequired) {
    const day = dayOf(known('savings'));
    if (day) dates.push(day);
  }
  if (!dates.length) return null;
  dates.sort();
  return dates[0];
}

function householdFinancialDate(input, observations) {
  const explicit = dateOnly(input && (input.asOf || input.householdDate));
  if (explicit) return explicit;
  const plan = input && ((input.data && input.data.plan) || input.plan);
  return householdDateFromProviderEvidence(observations, plan || null);
}

function observationReceipt(report, opts) {
  opts = opts || {};
  const salaryMatcherDiagnostic = SalaryDiagnostic.project(opts.salaryMatcherDiagnostic
    || report?.observationReceipt?.salaryMatcherDiagnostic);
  const fetchedAt = (report && report.fetchedAt) || null;
  const householdDate = dateOnly(fetchedAt);
  const pending = (report && report.pendingCoverage) || classifyPendingCoverage({});
  const window = (report && report.transactionWindow) || {};
  const mappedIds = mappedHouseholdIdentities(report && report.mapped);
  const expected = expectedHouseholdIdentities(opts.accountMap);
  const missingExpected = expected.filter(id => mappedIds.indexOf(id) === -1);
  const unmappedCount = ((report && report.unmapped) || []).length;
  const cashMissing = requiredCashMissingFrom(mappedIds);
  const cashDated = datedRequiredCash(report && report.observations, report && report.savingsPools);
  const cashDatedMissing = REQUIRED_LIVE_CASH_IDS.filter(id => cashDated.indexOf(id) === -1);
  const cashBalanceMissing = cashDatedMissing.filter(id => cashMissing.indexOf(id) === -1);
  const postedComplete = postedWindowIsComplete(window);
  const pendingComplete = pendingCoverageIsComplete(pending);
  const pendingToPosted = ((report && report.identityEvidence) || [])
    .filter(e => e && e.transition === 'pending-to-posted').length;
  const writeClaimed = !!(report && report.writesCanonicalState === true);
  const failClosedReasons = [];
  if (!postedComplete) {
    failClosedReasons.push(window.truncated === true
      ? 'posted-window-truncated'
      : 'posted-window-unproven');
  }
  if (!pendingComplete) {
    failClosedReasons.push(pending.status === 'bounded-window'
      ? 'pending-coverage-bounded-window'
      : 'pending-coverage-unproven');
  }
  if (cashMissing.length) failClosedReasons.push('required-cash-unobserved');
  if (cashBalanceMissing.length) failClosedReasons.push('required-cash-balance-unproven');
  if (missingExpected.length) failClosedReasons.push('expected-mapped-identity-missing');
  if (report?.ambiguousProviderAccount === true) failClosedReasons.push('ambiguous-provider-account-id');
  if (writeClaimed) failClosedReasons.push('canonical-write-claimed');
  const ready = failClosedReasons.length === 0;
  const fingerprint = observationFingerprintFromParts({
    observedAt: fetchedAt,
    householdDate,
    writesCanonicalState: writeClaimed,
    mappedHouseholdIdentities: mappedIds,
    unmappedCount,
    missingExpectedIdentities: missingExpected,
    requiredCashMissing: cashMissing,
    requiredCashBalanceMissing: cashBalanceMissing,
    postedComplete,
    pendingComplete,
    pendingToPostedTransitions: pendingToPosted,
    readyForReconciliation: ready,
  });
  return {
    schema: RECEIPT_SCHEMA,
    provider: 'lunchmoney',
    observedAt: fetchedAt,
    householdDate,
    writesCanonicalState: writeClaimed,
    canonicalStateChanged: false,
    ...(salaryMatcherDiagnostic ? { salaryMatcherDiagnostic } : {}),
    accountCoverage: {
      status: (cashMissing.length || missingExpected.length) ? 'incomplete' : 'required-cash-observed',
      mappedHouseholdIdentities: mappedIds,
      unmappedCount,
      expectedMappedCount: expected.length,
      missingExpectedIdentities: missingExpected,
      requiredCashObserved: requiredCashObserved(mappedIds),
      requiredCashMissing: cashMissing,
    },
    balanceCoverage: {
      status: cashDatedMissing.length ? 'incomplete' : 'required-cash-dated',
      requiredCashWithDatedBalance: cashDated,
      requiredCashMissingDatedBalance: cashDatedMissing,
      freshnessVerdict: 'not-claimed',
      freshnessNote: 'Dated balance evidence is not a current/freshness verdict. MATCH is not freshness.',
    },
    postedTransactionCoverage: {
      complete: postedComplete,
      truncated: window.truncated === true,
      hasMore: window.hasMore === true,
      status: postedComplete ? 'complete' : (window.truncated === true ? 'truncated' : 'unproven'),
    },
    pendingTransactionCoverage: {
      complete: pendingComplete,
      status: pending.status || 'insufficient',
      reason: pendingComplete
        ? null
        : (pending.reason || 'Pending coverage is not the completed unbounded is_pending query.'),
    },
    identity: {
      mappingBy: 'provider-account-id',
      displayNameIsLabelOnly: true,
      pendingToPostedTransitions: pendingToPosted,
      vsPriorObservation: 'not-claimed',
      vsPriorObservationNote: 'No authorized previous-observation store. Intra-payload pending-to-posted and account-map coverage are the incumbent identity evidence.',
    },
    readyForReconciliation: ready,
    failClosedReasons,
    fingerprint,
    fingerprintDigest: observationFingerprintDigest(fingerprint),
  };
}

function transactionWithMappedAccount(tx, accountMap) {
  if (!tx) return tx;
  if (tx.atlasAccountId || tx.account) return tx;
  const mapping = mappingFor(accountMap, tx.providerAccountId);
  const id = mapping && mapping.canonical && mapping.canonical.id;
  if (!id) return tx;
  return Object.assign({}, tx, { atlasAccountId: id, account: id });
}

function soleOwnerConfirmedSpotifyTransaction(transactions, accountMap) {
  const matches = (transactions || []).filter(tx =>
    hasPostedReceipt(tx)
    && Forecast.classifyCurrentPeriodTransaction.ownerConfirmedSpotify(
      transactionWithMappedAccount(tx, accountMap)
    ));
  return matches.length === 1 ? matches[0] : null;
}

// A schedule fallback is not a second charge. Bind a unique posted debit
// to its own recurring bill even when the processor posts a day or two off.
function linkedSubscriptionDate(input, rule, tx, mapping, amount, uniquePosted) {
  if (rule.settlesWhen !== SETTLES_WHEN_SCHEDULE_TRUST_ON_DUE || rule.direction !== 'debit'
    || rule.postingDateRule || rule.settlementFrom || rule.transactionKind || rule.sameAccountSplitLegs
    || !uniquePosted || !tx.recurringId || LM_MATCHED.has(tx) || LM_FOUND_AMBIGUOUS.has(tx)
    || (LM_FOUND_ITEM.has(tx) && LM_FOUND_ITEM.get(tx) !== String(tx.recurringId))
    || rule[RULE_SET_RECURRING_OWNERS]?.get(String(tx.recurringId))?.size !== 1
    || transactionIdentityEvidence(tx, rule) !== 'recurring'
    || !offDueBillDebit(tx, mapping, amount, input.plan)) return null;
  const window = input.transactionWindow;
  if (!postedWindowIsComplete(window) || !realIsoDay(tx.date)
    || tx.date < window.startDate || tx.date > window.endDate) return null;
  const bill = input.plan.bills?.find(row => row.id === rule.eventId);
  if (!bill || bill.frequency === 'once' || bill.payingAccount !== mapping.canonical.id
    || !Forecast.billAffectsJointCash(bill, input.plan)) return null;
  const nearby = scheduledEventsOnRange(input.plan, Forecast.addDays(tx.date, -OFF_DUE_BILL_DAYS),
    Forecast.addDays(tx.date, OFF_DUE_BILL_DAYS)).filter(row => row.id === rule.eventId && row.kind === 'bill');
  if (nearby.length !== 1 || nearby[0].date === tx.date
    || Math.abs(nearby[0].amount + amount) > IDENTITY_AMOUNT_EPSILON) return null;
  return nearby[0].date;
}

function scheduleTrustCandidates(input) {
  const asOf = parseIsoDate(input && input.asOf);
  if (!asOf || !input || !input.plan) return [];
  const cycle = Forecast.spendingCycle(input.plan, asOf);
  const cycleStart = cycle && cycle.start ? parseIsoDate(cycle.start) : null;
  const openingAsOf = input.plan.opening && input.plan.opening.asOf
    ? parseIsoDate(input.plan.opening.asOf) : null;
  // A schedule-trust occurrence stays settled after its pay period rolls.
  // Forecast carries an unrepresented joint-cash outflow from the canonical
  // opening (priorAsOf) onward, so the window reaches back to that opening,
  // not just the current cycle start; otherwise a trusted bill prints
  // unverified in the prior period and is reserved again.
  const afterOpening = openingAsOf ? Forecast.addDays(openingAsOf, 1) : null;
  const from = (cycleStart && afterOpening
    ? (afterOpening < cycleStart ? afterOpening : cycleStart)
    : (cycleStart || afterOpening))
    || Forecast.addDays(asOf, -COVER_DUE_LOOKBACK_DAYS);
  if (!from || from > asOf) return [];
  const hits = [];
  const seen = new Set();
  for (const rule of stampRuleSetClaims(input.identityRules)) {
    if (!rule || !rule.eventId || rule.settlesWhen !== SETTLES_WHEN_SCHEDULE_TRUST_ON_DUE) {
      continue;
    }
    const events = scheduledEventsOnRange(input.plan, from, asOf)
      .filter(event => event && event.id === rule.eventId
        && event.date >= from && event.date <= asOf);
    for (const event of events) {
      const key = rule.eventId + '@' + event.date;
      if (seen.has(key)) continue;
      const amount = Math.abs(Number(event.amount));
      if (!isFinite(amount)) continue;
      seen.add(key);
      hits.push({
        id: rule.eventId,
        date: event.date,
        postingDate: event.date,
        postingDateRelation: SETTLES_WHEN_SCHEDULE_TRUST_ON_DUE,
        direction: null,
        providerTransactionId: null,
        providerAccountId: null,
        payee: null,
        identity: 'schedule-trust-on-due',
        amountNotUsed: true,
        observedAmount: Math.round(amount * 100) / 100,
        atlasAccountId: null,
        settlesWhen: SETTLES_WHEN_SCHEDULE_TRUST_ON_DUE,
      });
    }
  }
  return hits;
}

// A schedule-trusted occurrence can bind a posted receipt only with a specific item note or merchant plus bill history.
// Timing and amount alone leave the debit in spending and preserve the schedule-only settlement basis.
// The debit must equal the scheduled amount and post within OFF_DUE_BILL_DAYS (2); amount tolerances do not widen this.
// Run after the existing matchers, including direct recurring links. A claimed debit or competing debit or occurrence
// prevents this fallback from binding a receipt.
// CORE1-r4 R46b (HIGH-1): Forecast's own reading of the debit, as unmatchedHouseholdCash and reachesOtherSpendingOn use it: only a debit
// it counts as household spending (the one the bill would otherwise count twice) may bind; any card payment, transfer, internal or
// cash movement, income or excluded row never does.
function scheduleTrustDebitIsSpending(tx, mapping, amount, plan) {
  const input = currentPeriodTransactionFlagInput(tx, mapping, amount, tx.tags);
  const flags = Forecast.classifyCurrentPeriodTransaction.derivedFlags({ ...input, categoryId: tx.categoryId, recurringId: tx.recurringId }, plan);
  if (!flags || flags.cardPaymentIdentity === true || flags.tdCardPaymentIdentity === true || flags.internalTransferIdentity === true
    || flags.tfrReference || flags.cardFinanceChargeIdentity === true || flags.helocFinanceChargeIdentity === true
    || flags.cashWithdrawalIdentity === true || flags.externalCashDeposit === true || flags.outgoingETransferIdentity === true
    || flags.cardPaymentNoteDestination) return false;
  const cls = Forecast.classifyCurrentPeriodTransaction({ ...input, ...flags, categoryId: tx.categoryId, recurringId: tx.recurringId,
    currency: 'cad', pending: false, isIncome: tx.isIncome === true, excludeFromTotals: tx.excludeFromTotals === true,
    excludeFromBudget: tx.excludeFromBudget === true, accountRole: 'household-cash' }, plan, {});
  return !!cls && (cls.kind === 'unclassified' || (cls.kind === 'spend' && cls.householdSpending === true));
}

function bindScheduleTrustSoleDebits(input, rules, postedIdCount, eventHits, nameOnlyByTx) {
  const window = input && input.transactionWindow;
  if (!input || !input.plan || !postedWindowIsComplete(window) || !realIsoDay(window.startDate)
    || !realIsoDay(window.endDate)) return;
  const claimed = new Set();
  for (const hits of eventHits.values()) {
    for (const hit of hits) for (const id of candidateTransactionIds(hit)) claimed.add(String(id));
  }
  const open = [];
  for (const [key, hits] of eventHits) {
    const hit = hits.length === 1 ? hits[0] : null;
    if (!hit || hit.settlesWhen !== SETTLES_WHEN_SCHEDULE_TRUST_ON_DUE || candidateTransactionIds(hit).length) continue;
    const own = (rules || []).filter(rule => rule && rule.eventId === hit.id
      && rule.settlesWhen === SETTLES_WHEN_SCHEDULE_TRUST_ON_DUE);
    const bills = (input.plan.bills || []).filter(row => row && row.id === hit.id);
    const need = Math.abs(Number(hit.observedAmount));
    if (own.length !== 1 || bills.length !== 1 || !bills[0].payingAccount || !(need > 0) || !realIsoDay(hit.date)) continue;
    open.push({ key, hit, rule: own[0], payer: bills[0].payingAccount, need,
      from: Forecast.addDays(hit.date, -OFF_DUE_BILL_DAYS), to: Forecast.addDays(hit.date, OFF_DUE_BILL_DAYS) });
  }
  if (!open.length) return;
  const found = new Map();
  const fits = new Map();
  for (const tx of input.transactions || []) {
    if (!tx || tx.providerTransactionId == null) continue;
    const id = String(tx.providerTransactionId);
    if (claimed.has(id) || (nameOnlyByTx && nameOnlyByTx.has(id)) || postedIdCount.get(id) !== 1 || tx.recurringId || LM_MATCHED.has(tx) || LM_FOUND_ITEM.has(tx)
      || LM_FOUND_AMBIGUOUS.has(tx) || !realIsoDay(tx.date) || tx.date < window.startDate || tx.date > window.endDate) continue;
    const mapping = mappingFor(input.accountMap, tx.providerAccountId);
    const amount = lunchMoneyDebitAmount(tx.amount);
    if (!offDueBillDebit(tx, mapping, amount, input.plan) || !scheduleTrustDebitIsSpending(tx, mapping, amount, input.plan)) continue;
    const nearby = scheduledEventsOnRange(input.plan, Forecast.addDays(tx.date, -OFF_DUE_BILL_DAYS), Forecast.addDays(tx.date, OFF_DUE_BILL_DAYS));
    for (const row of open) {
      if (mapping.canonical.id !== row.payer || Math.abs(amount - row.need) > IDENTITY_AMOUNT_EPSILON
        || tx.date < row.from || tx.date > row.to || identityEvidenceExcluded(tx, row.rule)) continue;
      // R46b (HIGH-2): another occurrence of the same amount in the debit's window, or another bill's rule naming it: it fits two.
      const rival = nearby.some(event => event && event.id !== row.hit.id && Number(event.amount) < 0
        && Math.abs(Math.abs(Number(event.amount)) - amount) <= IDENTITY_AMOUNT_EPSILON)
        || (rules || []).some(rule => rule && rule.eventId && rule.eventId !== row.hit.id
          && (matchesIdentityFields(tx, rule) || billNoteNamesPlanBill(tx, rule, input.plan)));
      if (rival) fits.set(id, (fits.get(id) || 0) + 2);
      found.set(row.key, (found.get(row.key) || []).concat([tx]));
      fits.set(id, (fits.get(id) || 0) + 1);
    }
  }
  for (const row of open) {
    const list = found.get(row.key) || [];
    if (list.length !== 1 || fits.get(String(list[0].providerTransactionId)) !== 1) continue;
    const tx = list[0];
    const tier = transactionIdentityEvidence(tx, row.rule);
    if (!billNoteNamesPlanBill(tx, row.rule, input.plan) && !(
      billMerchantEvidenceTier(tier)
      && qualifyingBillPaymentHistory(input, rules, row.rule, tx, row.need, row.hit.date)
    )) continue;
    row.hit.providerTransactionId = tx.providerTransactionId;
    row.hit.postingDate = tx.date;
  }
}

function candidateTransactionIds(candidate) {
  const ids = [];
  const seen = new Set();
  const push = value => {
    if (value == null || value === '') return;
    const key = String(value);
    if (seen.has(key)) return;
    seen.add(key);
    ids.push(value);
  };
  if (candidate && Array.isArray(candidate.providerTransactionIds)) {
    for (const value of candidate.providerTransactionIds) push(value);
  }
  if (candidate) push(candidate.providerTransactionId);
  return ids;
}

function combineTwoLegHits(hits) {
  const ordered = hits.slice().sort((a, b) =>
    String(a.postingDate).localeCompare(String(b.postingDate))
    || String(a.providerTransactionId).localeCompare(String(b.providerTransactionId)));
  const sum = ordered.reduce((total, hit) => total + Number(hit.observedAmount), 0);
  const last = ordered[ordered.length - 1];
  const accounts = new Set(ordered.map(hit => hit.atlasAccountId).filter(Boolean));
  const sameAccountSplit = ordered.every(hit => hit && hit.sameAccountSplitLegs === true)
    && accounts.size === 1;
  return {
    id: ordered[0].id,
    date: ordered[0].date,
    postingDate: last && last.postingDate,
    postingDateRelation: last && last.postingDateRelation,
    direction: ordered[0].direction,
    providerTransactionId: ordered[0].providerTransactionId,
    providerTransactionIds: ordered.map(hit => hit.providerTransactionId),
    providerAccountId: ordered[0].providerAccountId,
    payee: ordered[0].payee,
    identity: 'two-leg-payee+account+date',
    amountNotUsed: true,
    observedAmount: Math.round(sum * 100) / 100,
    atlasAccountId: ordered[0].atlasAccountId,
    atlasAccountIds: ordered.map(hit => hit.atlasAccountId),
    settlesWhen: SETTLES_WHEN_TWO_LEG_SUM,
    sameAccountSplitLegs: sameAccountSplit,
  };
}

// Incumbent two-leg-sum is two distinct transactions on two distinct
// accounts (TD monthly account fees). A same-account pair settles only
// when every leg opted in on the rule (sameAccountSplitLegs === true),
// the pair shares one canonical account, and both posted on the same
// household date. Amount is not consulted. Anything else fails closed.
function twoLegSumAccepted(hits) {
  if (!hits || hits.length !== 2) return false;
  if (!hits.every(hit => hit && hit.settlesWhen === SETTLES_WHEN_TWO_LEG_SUM)) return false;
  const accounts = new Set(hits.map(hit => hit.atlasAccountId).filter(Boolean));
  const txIds = new Set(hits.map(hit => hit.providerTransactionId)
    .filter(id => id != null && id !== '').map(String));
  if (txIds.size !== 2 || accounts.size < 1) return false;
  if (accounts.size === 2) return true;
  if (accounts.size !== 1) return false;
  if (!hits.every(hit => hit.sameAccountSplitLegs === true)) return false;
  const postingDates = new Set(hits.map(hit => hit.postingDate).filter(Boolean));
  return postingDates.size === 1;
}

// One occurrence's hits, already limited to a single settlement shape.
// Two-leg-sum accepts only an incumbent pair. One same-account split
// leg is never a settlement. Anything else with several hits is ambiguous
// unless every hit is an amount-at-least coverage of that same occurrence.
function classifyOccurrenceHits(key, hits, scheduledAmount) {
  const empty = { unique: null, ambiguous: null };
  if (!hits || !hits.length) return empty;
  if (hits.every(hit => hit && hit.settlesWhen === SETTLES_WHEN_TWO_LEG_SUM)) {
    // On an opted-in rule, a leg whose provider id also names another posted
    // row is not clean evidence: the occurrence settles nothing, as a pair or
    // as a lone leg (ChatGPT (Atlas) blocker on #1533 at f050d614).
    if (hits.some(hit => hit && hit.singleLegDuplicateId === true)) return empty;
    // D136: a bill always paid in pieces: a payment of the whole wins; else its pieces so far, and the rest stays held.
    const pieces = hits.filter(hit => hit.tiedShort);
    const whole = hits.filter(hit => !hit.tiedShort && hit.observedAmount + BILL_SETTLE_ROUNDING >= Math.abs(Number(scheduledAmount)));
    if (pieces.length && whole.length) return classifyOccurrenceHits(key, whole, scheduledAmount);
    if (pieces.length) return { unique: { ...(pieces.length > 1 ? combineTwoLegHits(pieces) : pieces[0]), tiedShort: pieces[0].tiedShort }, ambiguous: null };
    if (twoLegSumAccepted(hits)) return { unique: combineTwoLegHits(hits), ambiguous: null };
    // D148: the legs of a same-account split may post on different days when they are linked or make the plan exactly.
    const legs = hits.every(hit => hit && hit.sameAccountSplitLegs === true && hit.atlasAccountId === hits[0].atlasAccountId)
      ? pickBillPieces(hits.map(hit => ({ hit, amount: hit.observedAmount, date: hit.postingDate,
        linked: ['item-note', 'recurring'].includes(hit.identityEvidence) })), Math.abs(Number(scheduledAmount)), 0).rows : [];
    if (legs.length > 1) return { unique: combineTwoLegHits(legs.map(leg => leg.hit)), ambiguous: null };
    // Owner 2026-11-21 (Dale): on a rule that opts in with singleLegSettles,
    // one posted leg alone is that occurrence's payment. Two legs that are
    // not an accepted pair, or three, still settle nothing.
    if (hits.length === 1 && hits[0] && hits[0].singleLegSettles === true
      && hits[0].singleLegDuplicateId !== true) {
      return { unique: hits[0], ambiguous: null };
    }
    if (hits.length > 2) {
      return {
        unique: null,
        ambiguous: {
          key,
          id: hits[0] && hits[0].id,
          date: hits[0] && hits[0].date,
          hits,
          reason: 'multiple-compatible-candidates',
          candidateCount: hits.length,
        },
      };
    }
    return empty;
  }
  if (hits.length === 1) {
    // An explicit same-account split opt-in is never a one-leg settlement,
    // including when settlesWhen was omitted on that rule.
    if (hits[0] && hits[0].sameAccountSplitLegs === true) return empty;
    return { unique: hits[0], ambiguous: null };
  }
  const sameOccurrence = hits.every(hit => hit && hit.id === hits[0].id
    && hit.date === hits[0].date);
  // D126: the short payments tied to one occurrence add up; others at the shop stay spending. Known by the shop only and no set of
  // pieces: a payment of the whole bill wins, else the one nearest the plan is the bill.
  // The receipt the opening had settled, and every other payment tied to that due date: each counts, once.
  const settled = sameOccurrence && hits.find(hit => hit.tiedShort?.settled);
  if (settled) return { unique: { ...combineTwoLegHits(hits), identity: settled.identity, settlesWhen: null, tiedShort: settled.tiedShort }, ambiguous: null };
  const short = sameOccurrence ? hits.filter(hit => hit.tiedShort) : [], whole = hits.filter(hit => !(hit && hit.tiedShort));
  if (short.length && !whole.length) {
    const pieces = short.filter(hit => hit.tiedShort.piece), off = hit => Math.abs(hit.tiedShort.need - hit.observedAmount);
    return { unique: pieces.length ? { ...combineTwoLegHits(pieces), identity: pieces[0].identity, settlesWhen: null, tiedShort: pieces[0].tiedShort }
      : short.reduce((best, hit) => (off(hit) < off(best) ? hit : best)), ambiguous: null };
  }
  if (short.length && short.every(hit => billMerchantEvidenceTier(hit.identityEvidence))) return classifyOccurrenceHits(key, whole, scheduledAmount);
  const amountAtLeast = hits.every(hit => hit
    && hit.settlesWhen === SETTLES_WHEN_AMOUNT_AT_LEAST);
  if (sameOccurrence && amountAtLeast) {
    const ordered = hits.slice().sort((a, b) =>
      String(a.postingDate).localeCompare(String(b.postingDate))
      || String(a.providerTransactionId).localeCompare(String(b.providerTransactionId)));
    return { unique: ordered[0], ambiguous: null };
  }
  // Owner rule 1 (2026-12-16): one qualifying payment with the specific
  // recurring link wins over merchant-only matches for the same occurrence.
  // Each separate transaction is preserved; losers stay ordinary spending and
  // no payment is used twice. Competing specific links still fail closed.
  const linkedHits = hits.filter(hit => hit && (hit.identityEvidence === 'recurring'
    || hit.identityEvidence === 'item-note' || hit.postingDateRelation === LM_MATCHED_RELATION));
  if (linkedHits.length === 1 && hits.every(hit => hit === linkedHits[0]
    || billMerchantEvidenceTier(hit && hit.identityEvidence) || (hit && hit.identityEvidence == null))) {
    return { unique: linkedHits[0], ambiguous: null };
  }
  // One exact-scheduled-amount debit among merchant candidates settles the
  // occurrence at its own amount; a second distinct debit is not erased and
  // stays spending. Two exact debits still fail closed above.
  const need = Math.abs(Number(scheduledAmount));
  if (Number.isFinite(need) && need > 0) {
    const exact = hits.filter(hit => hit && Number.isFinite(Number(hit.observedAmount))
      && Math.abs(Math.abs(Number(hit.observedAmount)) - need) <= IDENTITY_AMOUNT_EPSILON);
    if (exact.length === 1 && hits.every(hit => hit && hit.direction === 'debit')) {
      return { unique: exact[0], ambiguous: null };
    }
  }
  return {
    unique: null,
    ambiguous: {
      key,
      id: hits[0] && hits[0].id,
      date: hits[0] && hits[0].date,
      hits,
      reason: 'multiple-compatible-candidates',
      candidateCount: hits.length,
    },
  };
}

function isBillOrObligationEvent(plan, eventId) {
  if (!plan || !eventId) return false;
  return [].concat(plan.bills || [], plan.obligations || [])
    .some(row => row && row.id === eventId);
}

// A posted card payment proves a balance movement, not the household's
// purpose for it. Purchase backfills can have the same payee, date and amount
// as a minimum payment. Generic identity leaves these occurrences unconfirmed;
// the separate owner-approved exact-category path now supplies typed household
// confirmation without opening this payee/amount gate. Owner/statement confirmations
// already on plan.opening.representedEvents remain Forecast inputs unchanged.
// Visa purchase reconciliation publishes the backfill split for Budget. It
// does not reopen this gate.
function cardMinimumNeedsConfirmation(plan, eventId, accountMap) {
  const row = ((plan && plan.obligations) || []).find(item => item && item.id === eventId);
  if (!row || row.effect !== 'payment' || !row.debtId) return false;
  const mappedCard = ((accountMap && accountMap.mappings) || []).some(mapping =>
    mapping && CREDIT_ROLES.has(mapping.atlasRole) && mapping.canonical
    && mapping.canonical.collection === 'debts' && mapping.canonical.id === row.debtId);
  const debt = ((plan && plan.debts) || []).find(item => item && item.id === row.debtId);
  return mappedCard || !!(debt && !debt.secured && /^Revolving\b/i.test(debt.structure || ''));
}

// Finish-line audit finding 2 (#821 6788704527): a payee fragment is not
// enough to say a debit paid a bill. A default-rule debit (no settlesWhen of
// its own, not a transfer) more than BILL_IDENTITY_AMOUNT_SHARE times the
// occurrence's scheduled amount is inconsistent with that bill: a 400.00
// Groceries purchase at a shop whose name contains a 15.00 bill's payee is
// that shop's spending, not the bill.
// Never infer full payment from a partial
// debit. Below the scheduled amount a debit settles only within a rounding
// tolerance (BILL_SETTLE_ROUNDING), or at the bill's own most recent
// qualifying paid amount (a real price change, read from payment history and
// itself plausible for the bill). Any other lower debit is a partial: it
// settles nothing, stays visible as spending, and the bill remains due.
// The wider two-sided band (need / SHARE .. need * SHARE) only says a debit is
// plausibly this bill: it qualifies payment history and sibling conflicts.
// Rules that state their own amount semantics (amount-at-least,
// exact-scheduled-amount, two-leg-sum, schedule trust) keep them, and an
// occurrence with no positive scheduled amount has nothing to compare.
const BILL_IDENTITY_AMOUNT_SHARE = 1.5;
const BILL_SETTLE_ROUNDING = 0.01;
// Only the posted occurrence graph offers an exception here. Other callers
// (pending, off-day disclosure and diagnostics) keep the amount bound.
function billDebitAmountConsistent(rule, amount, scheduledAmount, admission, recentPaid) {
  if (billDebitWithinRange(rule, amount, scheduledAmount, recentPaid)) return true;
  return !!admission && aboveRangeTiedBillDebit(rule, admission.tx, admission.plan, admission.mapping,
    { native: admission.native });
}
// D148: which payments are one bill's pieces: every linked one, plus those known by their shop only when the pieces then make the
// plan exactly. With no link and no exact sum: the first ones, at most `count` of them and never above `limit`.
function pickBillPieces(rows, need, count, limit = need) {
  const cents = list => Math.round(list.reduce((sum, row) => sum + row.amount * 100, 0));
  const linked = rows.filter(row => row.linked);
  const named = rows.filter(row => !row.linked).sort((a, b) => String(a.date).localeCompare(String(b.date))).slice(0, 8);
  let exact = null;
  for (let mask = 0; mask < 2 ** named.length; mask += 1) {
    const set = linked.concat(named.filter((row, i) => mask & (1 << i)));
    if (Math.abs(cents(set) - Math.round(need * 100)) <= 1 && (!exact || set.length < exact.length)) exact = set;
  }
  const first = named.reduce((set, row) => (set.length < count && cents(set.concat(row)) <= Math.round(limit * 100) + 1 ? set.concat(row) : set), []);
  return { rows: exact || (linked.length ? linked : first), exact: !!exact };
}
// A last note line "bill not verified" withdraws the tie: such a row settles only what it settled before these rules.
function billTieWithdrawn(tx) {
  return lastBillVerification(tx.notes || tx.note) === false;
}
function billPieceLinked(rule, tx) {
  return !billTieWithdrawn(tx) && (!!billPaidTie(tx, [rule]) || ['item-note', 'recurring'].includes(transactionIdentityEvidence(tx, rule)));
}
// A tied payment pays the due date nearest to it, up to this many days before or after.
const LINKED_BILL_DAYS = 5;
// One recurring item named by two bills that are both due around this payment names neither.
function billLinkShared(rule, tx, plan) {
  const owners = rule[RULE_SET_RECURRING_OWNERS]?.get(String(tx.recurringId ?? '').trim());
  return rule.direction === 'debit' && owners?.size > 1 && owners.has(String(rule.eventId))
    && scheduledEventsOnRange(plan, Forecast.addDays(tx.date, -LINKED_BILL_DAYS), Forecast.addDays(tx.date, LINKED_BILL_DAYS))
      .some(event => event.kind === 'bill' && event.id !== rule.eventId && owners.has(String(event.id)));
}
// Payee history alone (no link, tag or note) ties only a payment inside the range of the bill's own earlier payments, or within
// this share of the plan.
const BILL_HISTORY_ALONE_SHARE = 0.1;
// What one matching pass (representedEventHitGroups) has already worked out about its own rows: which rows identify to a rule, and
// what the plan schedules between two dates. The rows, rules and plan do not change while the pass runs. It is dropped when the
// pass ends, so nothing is kept between passes or refreshes. Any other caller reads every row, as before.
let billPass = null;
function withBillPass(input, rules, run) {
  const outer = billPass;
  billPass = { input, rules: new Set(rules), schedule: undefined,
    window: new Set(input.transactions || []), history: new Set(input.billHistoryTransactions || []), identities: new Map(), nearest: new Map() };
  try { return run(); } finally { billPass = outer; }
}
// One observation runs the matching pass three times over the same rows and rules. What a row is to a rule is read once and kept
// for that observation only: dropped for a row when a claim or a recurring link of it is set, and altogether when the rules are stamped.
let identityReadings = null;
function identityReading(row, rule) {
  if (!identityReadings || !row || typeof row !== 'object') return readTransactionIdentityEvidence(row, rule);
  let byRule = identityReadings.get(row);
  if (!byRule) identityReadings.set(row, byRule = new Map());
  let tier = byRule.get(rule);
  if (tier === undefined) byRule.set(rule, tier = readTransactionIdentityEvidence(row, rule));
  return tier;
}
// Row to its identity evidence for this rule, in row order, only the rows that have any.
function passIdentities(rows, rule) {
  let byRows = billPass.identities.get(rule);
  if (!byRows) billPass.identities.set(rule, byRows = new Map());
  let found = byRows.get(rows);
  if (!found) {
    byRows.set(rows, found = new Map());
    for (const row of rows) {
      const tier = identityReading(row, rule);
      if (tier) found.set(row, tier);
    }
  }
  return found;
}
// The posted rows (the window, then the 200-day history, in that order) that identify to this rule.
function billRulePayments(input, rule) {
  if (billPass?.input === input && billPass.rules.has(rule)) {
    return [billPass.window, billPass.history].flatMap(rows => [...passIdentities(rows, rule).keys()].filter(hasPostedReceipt));
  }
  return (input.transactions || []).concat(input.billHistoryTransactions || [])
    .filter(row => hasPostedReceipt(row) && !!transactionIdentityEvidence(row, rule));
}
// The bill's occurrence nearest to a date (the earlier of two as near), or null. Worked out once per bill and date in a matching pass.
function nearestOccurrence(input, rule, date) {
  const known = billPass?.input === input ? billPass.nearest : null, key = JSON.stringify([rule.eventId, date]);
  if (known?.has(key)) return known.get(key);
  let best = null;
  for (const event of scheduledEventsOnRange(input.plan, Forecast.addDays(date, -45), Forecast.addDays(date, 45))) {
    if (event.id === rule.eventId && (!best
      || Math.abs(Forecast.diffDays(date, event.date)) < Math.abs(Forecast.diffDays(date, best.date)))) best = event;
  }
  known?.set(key, best);
  return best;
}
// D136: the payments to this bill's payee, each on the occurrence nearest to it. Returns the pieces on the occurrence of `tx`; how
// many pieces the last earlier occurrence paid in pieces took (0: none was); and `only`: every payment to this payee in view, in
// any month and from any account, is or could be the bill's own, one (or one set of pieces) each time it was due, and this one is
// of the bill's usual size (BILL_HISTORY_ALONE_SHARE).
function billPieces(input, rule, tx) {
  const due = (a, b) => scheduledEventsOnRange(input.plan, a, b).filter(event => event.id === rule.eventId);
  const nearest = date => nearestOccurrence(input, rule, date);
  const groups = new Map(), seen = new Set();
  for (const row of billRulePayments(input, rule)) {
    const amount = lunchMoneyDebitAmount(row.amount), id = String(row.providerTransactionId);
    if (!(amount > 0) || seen.has(id)) continue;
    seen.add(id);
    const event = nearest(row.date);
    if (!event) continue;
    const group = groups.get(event.date) || { event, rows: [], plain: [], paid: [], whole: 0, other: 0, need: Math.abs(event.amount) };
    groups.set(event.date, group);
    const linked = billPieceLinked(rule, row);
    if (!linked) group.plain.push({ id, amount, off: Math.abs(Forecast.diffDays(row.date, event.date)) });
    if (row.providerAccountId !== tx.providerAccountId || amount > group.need * BILL_IDENTITY_AMOUNT_SHARE + IDENTITY_AMOUNT_EPSILON) group.other += 1;
    else if (amount + BILL_SETTLE_ROUNDING + IDENTITY_AMOUNT_EPSILON >= group.need) { group.whole += 1; group.paid.push(amount); }
    else group.rows.push({ id, amount, date: row.date, linked });
  }
  const sum = rows => Math.round(rows.reduce((total, row) => total + row.amount, 0) * 100) / 100;
  const event = nearest(tx.date), own = event && groups.get(event.date);
  if (!own) return { event, rows: [], total: 0, usual: 0, only: false };
  const others = [...groups.values()].filter(group => group !== own).sort((a, b) => (a.event.date < b.event.date ? 1 : -1))
    .map(group => ({ ...group, picked: group.whole ? { rows: [] } : pickBillPieces(group.rows, group.need, group.rows.length) }));
  const past = others.filter(group => group.event.date < event.date);
  const loose = past.some(({ rows, picked }) => rows.length > 1 && !picked.exact && !rows.every(row => row.linked));
  const oneEach = others.every(({ rows, whole, other, picked }) => rows.length + other === (whole ? 0 : picked.rows.length || Math.min(other, 1)))
    && !(loose && past.some(({ rows, whole }) => whole || rows.length === 1))
    && past.reduce((count, group) => count + group.whole, 0) <= (past.length ? due(past[past.length - 1].event.date, event.date).length - 1 : 0);
  const split = past.find(({ picked, need }) => picked.rows.length > 1 && billAmountPlausible(sum(picked.rows), need));
  const usual = split ? split.picked.rows.length : 0;
  const picked = pickBillPieces(own.rows, own.need, usual, split ? Math.max(own.need, sum(split.picked.rows)) : own.need);
  // A payment that cannot be the bill or one of its pieces, by its size or (another one this month) by its day, is a purchase there.
  const sizes = [...(split ? split.picked.rows : []), ...(picked.exact ? picked.rows : [])].map(row => row.amount);
  const purchase = (group, set) => group.plain.some(row => !(set.exact && set.rows.some(piece => piece.id === row.id))
    && ((group === own && row.off > OFF_DUE_BILL_DAYS + 1 && row.id !== String(tx.providerTransactionId))
      || ![group.need, ...sizes].some(size => billAmountPlausible(row.amount, size))));
  const paid = past.flatMap(group => [...group.paid, ...group.picked.rows.map(row => row.amount)]);
  const size = picked.exact ? own.need : lunchMoneyDebitAmount(tx.amount), cent = IDENTITY_AMOUNT_EPSILON;
  const usualSize = Math.abs(size - own.need) <= own.need * BILL_HISTORY_ALONE_SHARE + cent
    || (paid.length > 0 && size >= Math.min(...paid) - cent && size <= Math.max(...paid) + cent);
  const only = usualSize && !billTieWithdrawn(tx) && oneEach && !purchase(own, picked)
    && !others.some(group => purchase(group, group.picked) || (group.event.date > event.date && group.whole > 1));
  return { event, ...picked, usual, only, total: sum(picked.rows.length ? picked.rows : own.rows),
    onTime: picked.rows.some(row => Math.abs(Forecast.diffDays(row.date, event.date)) <= OFF_DUE_BILL_DAYS) };
}
// The opening says a due date is paid, not by which receipt: the payment tied to the bill that had posted by then is that receipt (known by
// its shop only: when it is the one payment there), and keeps paying that due date at its own amount when the bill's price changes.
function openingSettledReceipt(rule, tx, { id, date }, plan, transactions) {
  const near = row => hasPostedReceipt(row) && lunchMoneyDebitAmount(row.amount) > 0
    && Math.abs(Forecast.diffDays(row.date, date)) <= LINKED_BILL_DAYS && transactionIdentityEvidence(row, rule);
  return hasPostedReceipt(tx)
    && (plan.opening?.representedEvents || []).some(row => row?.id === id && row.date === date && tx.date <= (row.effectiveAsOf || plan.opening.asOf))
    && (billPieceLinked(rule, tx) || (!billTieWithdrawn(tx) && near(tx) && transactions.filter(near).length === 1));
}
// D126: a payment below the plan is its bill's, at what was paid, when a note, a recurring link or the bill's own payee history
// ties it: null, or the plan, the pieces to expect and whether this is one of the pieces. The amount alone never ties, and
// neither does payee history (recentPaid, or earlier pieces) where the shop also sold other things.
function shortBillTie(rule, tx, amount, occurrence, recentPaid, input) {
  const need = Math.abs(Number(occurrence.amount));
  // A "two legs, one leg settles" rule is asked only for a bill known to come in pieces.
  const legs = !!input && rule.singleLegSettles === true && rule.sameAccountSplitLegs === true && rule.settlesWhen === SETTLES_WHEN_TWO_LEG_SUM;
  if (input && occurrence.kind === 'bill' && (legs || !billAmountRuleExempt(rule)) && !billDebitWithinRange(rule, amount, need, recentPaid)
    && openingSettledReceipt(rule, tx, occurrence, input.plan, input.transactions || [])) return { need, usual: 0, piece: true, settled: true };
  if (occurrence.kind !== 'bill' || (billAmountRuleExempt(rule) && !legs)
    || !(amount > 0 && amount + BILL_SETTLE_ROUNDING + IDENTITY_AMOUNT_EPSILON < need)) return null;
  const linked = billPieceLinked(rule, tx), stored = storedBillPiece(input, rule, tx, occurrence.date);
  if (stored && stored.usual !== null && stored.date === occurrence.date) return { need, usual: stored.usual, piece: true };
  if (!input) return linked ? { need, usual: 0, piece: true } : null;
  const { rows, total, usual, only } = billPieces(input, rule, tx);
  if (legs && !usual) return null;
  const piece = linked || (rows.length ? rows.some(row => row.id === String(tx.providerTransactionId)) : billAmountClose(total, need, recentPaid));
  return linked || (only && (usual || recentPaid != null) && (piece || (!rows.length && billAmountPlausible(amount, need))))
    ? { need, usual, piece } : null;
}
// What the 200-day history told a reading about a bill, for its saved copy (ObservationMemory.billPieces): how many pieces it comes
// in, or, for one known by its shop's name only, the last amount paid, or only that it was paid early. The history itself is never kept, so without the answer the
// copy could not give the same bill again. Each answer is sealed with the payments it was given for.
function billPiecesSeal({ billId, date, usual, paid, ids }, transactions) {
  const rows = ids.map(id => (transactions || []).filter(tx => (tx?.pending === true || hasPostedReceipt(tx)) && String(tx.providerTransactionId) === id));
  if (rows.some(found => found.length !== 1)) return null;
  return crypto.hash('sha256', JSON.stringify([billId, date, usual, paid,
    ...rows.map(([tx]) => [tx.providerTransactionId, tx.providerAccountId, tx.amount, tx.date, tx.currency, tx.originalName, ...(tx.pending ? ['pending'] : [])].map(String))]));
}
function billPiecesAnswer(hit, transactions, paid) {
  if (!hit.tiedShort && !hit.paidEarly && !hit.crossAccountLinked && paid == null) return [];
  const answer = { billId: hit.id, date: hit.date, usual: hit.tiedShort?.usual ?? null, paid, ids: candidateTransactionIds(hit).map(String).sort() };
  const seal = billPiecesSeal(answer, transactions);
  return seal ? [{ ...answer, seal }] : [];
}
// A saved copy only (a reading with its own history never asks it). An answer that does not fit its own rows refuses the copy.
function storedBillPieces(payload, transactions) {
  if (payload?.amountHistory !== undefined || payload?.billPieces === undefined) return null;
  const answers = ObservationMemory.billPieces(payload.billPieces);
  if (answers.some(answer => billPiecesSeal(answer, transactions) !== answer.seal)) throw new Error('observation-input-invalid');
  return new Map(answers.flatMap(answer => answer.ids.map(id => [openAnswerKind(answer) || answer.billId.startsWith(CROSS_ACCOUNT_LINKED)
    ? openAnswerKey(id, answer.billId, answer.date) : id, answer])));
}
function storedBillPiece(input, rule, tx, date) {
  const id = String(tx.providerTransactionId), answer = input?.billPieces?.get(id);
  return answer && answer.billId === rule.eventId ? answer : input?.billPieces?.get(openAnswerKey(id, UNDECIDED + rule.eventId, date)) || null;
}
// What the 200-day history said of a payment that settled no bill: a claim on a bill, dropped because another bill or payment claimed as well,
// or that it is held on the bill it is near. Without it the copy, which has no history, would settle or spend what the reading left open.
// Kept under a name no bill has and a key of its own, so nothing else reads it.
const UNDECIDED = 'undecided:', NEAR = 'near:';
// #2724: one sealed positive history answer; the observation-copy schema and old seals are unchanged.
const CROSS_ACCOUNT_LINKED = 'cross-account-linked:';
// The no of the history, kept the same way: not this bill's payment at its size (the shop sold other things too), too far from its day, as near to a sister bill,
// not held on the bill.
const NOT_TIED = 'not-tied:', OTHER_DAY = 'other-day:', SISTER = 'sister:', NOT_HELD = 'not-held:';
const openAnswerKind = ({ billId }) => [UNDECIDED, NEAR, NOT_TIED, OTHER_DAY, SISTER, NOT_HELD].find(kind => billId.startsWith(kind));
const openAnswerKey = (id, billId, date) => JSON.stringify([id, billId, date]);
// One question about a payment and a due date of a bill. Where this reading says no and its window alone (all its copy will have, beside the kept
// last amount paid) would say yes, the no goes to `refusals`, and the copy is told it here. Only a no is kept or told: it never ties, settles or holds anything.
function withKeptNo(input, kind, billId, tx, date, ask) {
  const id = String(tx.providerTransactionId), own = input?.pendingToo && input.billPieces?.get(id);
  if (!(own && own.billId === billId && own.date === date) && input?.billPieces?.has(openAnswerKey(id, kind + billId, date))) return null;
  const said = ask(input);
  if (!said && input?.refusals && ask({ ...input, billHistoryTransactions: [], billPieces: null, refusals: null })) input.refusals.push(keptNo(kind, billId, id, date));
  return said;
}
const keptNo = (kind, billId, id, date) => ({ billId: kind + billId, date, usual: null, paid: null, ids: [id] });
// Whether a payment short of the plan, or a third day off, is this bill's at all: linked, or at a shop with nothing else.
function billPaymentIsItsOwn(rule, tx, input) {
  return billPieceLinked(rule, tx) || billPieces(input, rule, tx).only;
}
function billAmountRuleExempt(rule) {
  return !rule || rule.direction !== 'debit' || !!rule.settlesWhen || rule.transactionKind === 'transfer';
}
function billDebitWithinRange(rule, amount, scheduledAmount, recentPaid) {
  return billAmountRuleExempt(rule) || billAmountWithinRange(rule, amount, scheduledAmount, recentPaid);
}
function billAmountWithinRange(rule, amount, scheduledAmount, recentPaid) {
  const need = Math.abs(Number(scheduledAmount));
  if (!(Number.isFinite(need) && need > 0)) return true;
  if (!Number.isFinite(amount) || Math.abs(amount) > need * BILL_IDENTITY_AMOUNT_SHARE + IDENTITY_AMOUNT_EPSILON) return false;
  // CORE1-r4 R15 (P3): an opt-in amountToleranceDollars accepts down to the estimate minus the tolerance.
  const tolerance = ruleAmountTolerance(rule);
  if (tolerance != null && Math.abs(amount) + tolerance + IDENTITY_AMOUNT_EPSILON >= need) return true;
  return Math.abs(amount) + BILL_SETTLE_ROUNDING + IDENTITY_AMOUNT_EPSILON >= need
    || billAmountIsRecentPaid(amount, recentPaid, need);
}
// CORE1-r4 R15 (P3): the validated tolerance of each rule, stamped per observation from its plan (never on the rule object).
const RULE_AMOUNT_TOLERANCE = new WeakMap();
// CORE1-r4 R15 (P3): the lastDue of an ended bill named by a successor's paymentHistoryFrom, per rule of that bill. A debit
// posted more than ONCE_COVER_GRACE_DAYS after it is no longer read as covering any of its occurrences (coveringScheduledDates).
const SUCCEEDED_BILL_LAST_DUE = new WeakMap();
// CORE1-r4 R22 (D1b, VERC-S11): per observation input, the predecessor settlements its own matcher made ('id@date@providerId'),
// read from a probe run with no predecessor history (PREDECESSOR_SETTLEMENT_PROBE marks the probe's own input).
const PREDECESSOR_SETTLED = new WeakMap();
const PREDECESSOR_SETTLEMENT_PROBE = new WeakSet();
function predecessorSettlementKey(id, date, providerTransactionId) {
  return String(id) + '@' + String(date) + '@' + String(providerTransactionId);
}
function ruleAmountTolerance(rule) {
  return rule && RULE_AMOUNT_TOLERANCE.has(rule) ? RULE_AMOUNT_TOLERANCE.get(rule) : null;
}
function identityPatternKeys(rule) {
  return rulePayeePatterns(rule).map(value => 'payee:' + value.toLowerCase())
    .concat(ruleOriginalNamePatterns(rule).map(value => 'original:' + value.toLowerCase()));
}
function sameProviderRules(a, b) {
  const keys = identityPatternKeys(a);
  return identityPatternKeys(b).some(key => keys.includes(key));
}
function planBillsWithId(plan, id) {
  return (plan && Array.isArray(plan.bills) ? plan.bills : []).filter(bill => bill && bill.id === id);
}
// A plan bill's band: each of its plan amounts (amount and any amountSchedule term) +/- the tolerance.
function planBillBand(bill, tolerance) {
  const amounts = [bill.amount].concat(Array.isArray(bill.amountSchedule) ? bill.amountSchedule.map(term => term && term.amount) : [])
    .map(value => Math.abs(Number(value)));
  if (!amounts.every(value => Number.isFinite(value) && value > 0)) return null;
  return { lo: Math.min(...amounts) - tolerance, hi: Math.max(...amounts) + tolerance };
}
// The dates a plan bill can fall on: [first, last], open where the plan gives no bound.
function planBillSpan(bill) {
  if (bill.frequency === 'once') return { first: parseIsoDate(bill.date) ? bill.date : null, last: parseIsoDate(bill.date) ? bill.date : null };
  return { first: parseIsoDate(bill.firstDue) ? bill.firstDue : null, last: parseIsoDate(bill.lastDue) ? bill.lastDue : null };
}
function planBillSpansMeet(a, b) {
  const x = planBillSpan(a), y = planBillSpan(b);
  return !(x.last && y.first && x.last < y.first) && !(y.last && x.first && y.last < x.first);
}
function ruleToleranceRequested(rule) {
  return !!rule && typeof rule === 'object' && rule.amountToleranceDollars !== undefined;
}
function stampToleranceBands(rules, plan, asOf) {
  if (!Array.isArray(rules)) return;
  for (const rule of rules) if (rule && typeof rule === 'object') { RULE_AMOUNT_TOLERANCE.delete(rule); SUCCEEDED_BILL_LAST_DUE.delete(rule); }
  // An ended bill that a successor validly names in paymentHistoryFrom: its own rules stop covering late debits.
  for (const rule of rules) {
    if (!rule || typeof rule !== 'object') continue;
    for (const pred of paymentHistoryPredecessors(plan, rules, rule, asOf)) {
      for (const own of rules) if (own && typeof own === 'object' && own.eventId === pred.id) SUCCEEDED_BILL_LAST_DUE.set(own, pred.lastDue);
    }
  }
  for (const rule of rules) {
    if (!ruleToleranceRequested(rule)) continue;
    const tolerance = rule.amountToleranceDollars;
    if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || !(tolerance > 0)) continue;
    if (rule.direction !== 'debit' || billAmountRuleExempt(rule)) continue;
    const own = planBillsWithId(plan, rule.eventId);
    if (own.length !== 1) continue;
    const ownBand = planBillBand(own[0], tolerance);
    if (!ownBand) continue;
    let overlap = false;
    for (const other of rules) {
      if (!other || typeof other !== 'object' || other === rule || other.eventId === rule.eventId) continue;
      if (other.direction !== 'debit' || !sameProviderRules(rule, other)) continue;
      const bills = planBillsWithId(plan, other.eventId);
      if (!bills.length) continue;
      const otherTolerance = typeof other.amountToleranceDollars === 'number' && Number.isFinite(other.amountToleranceDollars)
        && other.amountToleranceDollars > 0 ? other.amountToleranceDollars : 0;
      for (const bill of bills) {
        if (!planBillSpansMeet(own[0], bill)) continue;
        const band = planBillBand(bill, otherTolerance);
        if (!band || (band.lo <= ownBand.hi && ownBand.lo <= band.hi)) { overlap = true; break; }
      }
      if (overlap) break;
    }
    if (!overlap) RULE_AMOUNT_TOLERANCE.set(rule, tolerance);
  }
}
// CORE1-r4 R15 (P3): the ended same-provider bills a rule may read payment history from (paymentHistoryFrom).
// CORE1-r4 R21 (D1, VERC-S10): a predecessor counts only once it has ended: its lastDue on or before the observation date (asOf).
function paymentHistoryPredecessors(plan, rules, rule, asOf) {
  const ids = rule && Array.isArray(rule.paymentHistoryFrom) ? rule.paymentHistoryFrom : [];
  const out = [];
  const cut = parseIsoDate(asOf) ? String(asOf).slice(0, 10) : null;
  if (!cut) return out;
  for (const id of ids) {
    if (typeof id !== 'string' || !id || id === rule.eventId || out.some(row => row.id === id)) continue;
    const bills = planBillsWithId(plan, id);
    if (bills.length !== 1 || bills[0].frequency === 'once' || !parseIsoDate(bills[0].lastDue)) continue;
    if (bills[0].lastDue > cut) continue;
    if (!(rules || []).some(other => other && other !== rule && other.eventId === id && sameProviderRules(rule, other))) continue;
    out.push({ id, lastDue: bills[0].lastDue });
  }
  return out;
}
function billAmountPlausible(amount, need) {
  return Number.isFinite(amount) && Number.isFinite(need) && need > 0
    && Math.abs(amount) <= need * BILL_IDENTITY_AMOUNT_SHARE + IDENTITY_AMOUNT_EPSILON
    && Math.abs(amount) + IDENTITY_AMOUNT_EPSILON >= need / BILL_IDENTITY_AMOUNT_SHARE;
}
function billDebitPlausibleForRule(rule, amount, scheduledAmount) {
  if (billAmountRuleExempt(rule)) return true;
  const need = Math.abs(Number(scheduledAmount));
  if (!(Number.isFinite(need) && need > 0)) return true;
  return billAmountPlausible(amount, need);
}
function billAmountIsRecentPaid(amount, recentPaid, need) {
  return Number.isFinite(recentPaid) && recentPaid > 0 && billAmountPlausible(recentPaid, need)
    && Math.abs(Math.abs(amount) - recentPaid) <= BILL_SETTLE_ROUNDING + IDENTITY_AMOUNT_EPSILON;
}
// "Close": the scheduled amount within rounding, or the bill's recent paid amount.
function billAmountClose(amount, scheduledAmount, recentPaid) {
  const need = Math.abs(Number(scheduledAmount));
  if (!(Number.isFinite(amount) && Number.isFinite(need) && need > 0)) return false;
  return Math.abs(Math.abs(amount) - need) <= BILL_SETTLE_ROUNDING + IDENTITY_AMOUNT_EPSILON
    || billAmountIsRecentPaid(amount, recentPaid, need);
}
// A merchant (payee/original-name)
// match identifies an ordinary recurring bill only with supporting payment
// history, a reasonable amount and timing, and no conflicting evidence. A
// specific link (recurring link, item note, LM pairing for this rule, or a
// single-bill category) needs no history. Timing alone never proves payment.
function billMerchantEvidenceTier(tier) {
  return tier === 'payee' || tier === 'original-name';
}
function billSpecificEvidenceTier(tier) {
  return tier === 'recurring' || tier === 'item-note' || tier === 'category';
}
function billSpecificLinkForRule(tx, rule) {
  if (!tx || !rule) return false;
  const tier = transactionIdentityEvidence(tx, rule);
  if (billSpecificEvidenceTier(tier)) return true;
  const lm = LM_MATCHED.get(tx);
  if (lm && lm.eventId === rule.eventId) return true;
  const found = LM_FOUND_ITEM.get(tx);
  return !!(found && ruleLunchMoneyRecurringIds(rule).map(String).includes(String(found)));
}
// Sibling test (BP3): a sibling bill whose occurrence is within the owner
// +/-2d window of the debit, and for which the debit is plausibly a payment
// (two-sided band), conflicts unless the candidate is strictly better. Amount
// ranks before timing: a candidate with a close amount beats a sibling whose
// amount is not close; with both close, strictly closer timing wins. A
// candidate whose amount is not close never beats a plausible sibling, and
// anything equal fails closed (both bills stay due, the debit stays visible).
// recentFor (main path only) reads the sibling's own recent paid amount.
function billSiblingConflictsFor(input, other, tx, amount, cand, recentFor) {
  if (!Number.isFinite(amount)) return false;
  const events = scheduledEventsOnRange(input.plan,
    Forecast.addDays(tx.date, -OFF_DUE_BILL_DAYS), Forecast.addDays(tx.date, OFF_DUE_BILL_DAYS))
    .filter(event => event.id === other.eventId);
  for (const occurrence of events) {
    if (!billDebitPlausibleForRule(other, amount, occurrence.amount)) continue;
    const sibOffset = Math.abs(Forecast.diffDays(tx.date, occurrence.date));
    if (cand.close) {
      const sibClose = billAmountClose(amount, occurrence.amount)
        || (!!recentFor && billAmountClose(amount, occurrence.amount, recentFor(other, occurrence)));
      if (!sibClose || cand.offset < sibOffset) continue;
    }
    return true;
  }
  return false;
}
// Payment history for a merchant match: posted rows of this account before the
// debit, in the observation window or the separate 200-day history read
// (input.billHistoryTransactions), identified to this bill at a plausible
// amount and not better explained by a sibling bill. A prior counts only as
// the payment of an earlier occurrence of this bill (its nearest occurrence is
// before the one being settled), never of the same cycle. Returns the most
// recent qualifying prior's amount (null when none): its presence is the
// history rule 2 needs, its amount is the bill's recent paid amount.
function billRecentPaidAmount(input, rules, rule, tx, scheduledAmount, scheduledDate) {
  if (!input || !rule || !tx) return null;
  let best = null;
  for (const prior of billRulePayments(input, rule)) {
    if (prior === tx) continue;
    if (String(prior.providerTransactionId) === String(tx.providerTransactionId)) continue;
    if (String(prior.providerAccountId) !== String(tx.providerAccountId)) continue;
    if (!(parseIsoDate(prior.date) && prior.date < tx.date)) continue;
    if (best && prior.date <= best.date) continue;
    const priorAmount = lunchMoneyDebitAmount(prior.amount);
    if (!(Number.isFinite(priorAmount) && priorAmount > 0)) continue;
    if (!billDebitPlausibleForRule(rule, priorAmount, scheduledAmount)) continue;
    const nearestOwn = nearestOccurrence(input, rule, prior.date);
    let viaPredecessor = null;
    if (!nearestOwn || (parseIsoDate(scheduledDate) && nearestOwn.date >= scheduledDate)) {
      // CORE1-r4 R15 (P3): a prior that paid an occurrence of a named ended predecessor (on or before its lastDue, before
      // the occurrence being settled, strictly nearer than any own occurrence) is this bill's payment history.
      // CORE1-r4 R22 (D1b): none inside the probe; outside it, only what the probe saw the predecessor's own matcher settle.
      const predecessors = parseIsoDate(scheduledDate) && !PREDECESSOR_SETTLEMENT_PROBE.has(input)
        ? paymentHistoryPredecessors(input.plan, rules, rule, input.asOf) : [];
      const predecessorSettled = PREDECESSOR_SETTLED.get(input) || null;
      let nearestPred = null;
      for (const pred of predecessors) {
        // CORE1-r4 R21 (D1, VERC-S10): only a debit the predecessor itself could settle: posted on or before its lastDue + the
        // once-cover grace (the window a succeeded bill still covers), settling one of its occurrences dated on or before lastDue
        // (its own rule covers that occurrence for this posting, or owner rule 3's two days), at a plausible amount for it.
        const lastAllowed = Forecast.addDays(pred.lastDue, ONCE_COVER_GRACE_DAYS);
        if (!lastAllowed || prior.date > lastAllowed) continue;
        const predRules = (rules || []).filter(own => own && own !== rule && own.eventId === pred.id);
        // CORE1-r4 R22 (D1b, VERC-S11): and only if the predecessor's own matcher settled that occurrence with this very debit.
        const settledBy = event => !!predecessorSettled && predRules.length > 0
          && predecessorSettled.has(predecessorSettlementKey(pred.id, event.date, prior.providerTransactionId));
        for (const event of scheduledEventsOnRange(input.plan, Forecast.addDays(prior.date, -45), Forecast.addDays(prior.date, 45))
          .filter(row => row.id === pred.id && row.date <= pred.lastDue && row.date < scheduledDate && settledBy(row))) {
          if (!nearestPred || Math.abs(Forecast.diffDays(prior.date, event.date))
            < Math.abs(Forecast.diffDays(prior.date, nearestPred.event.date))) nearestPred = { id: pred.id, event };
        }
      }
      if (!nearestPred || (nearestOwn && Math.abs(Forecast.diffDays(prior.date, nearestOwn.date))
        <= Math.abs(Forecast.diffDays(prior.date, nearestPred.event.date)))) continue;
      nearestOwn = nearestPred.event;
      viaPredecessor = nearestPred.id;
    }
    const cand = {
      offset: Math.abs(Forecast.diffDays(prior.date, nearestOwn.date)),
      close: billAmountClose(priorAmount, nearestOwn.amount),
    };
    let conflict = false;
    for (const other of rules || []) {
      if (!other || other.eventId === rule.eventId || (viaPredecessor && other.eventId === viaPredecessor)) continue;
      if (other.direction !== 'debit') continue;
      if (!transactionIdentityEvidence(prior, other)) continue;
      if (billSiblingConflictsFor(input, other, prior, priorAmount, cand, null)) {
        conflict = true; break;
      }
    }
    if (conflict) continue;
    best = { date: prior.date, amount: priorAmount };
  }
  const stored = storedBillPiece(input, rule, tx, scheduledDate);
  return best ? best.amount : stored?.date === scheduledDate ? stored.paid : null;
}
function qualifyingBillPaymentHistory(input, rules, rule, tx, scheduledAmount, scheduledDate) {
  return billRecentPaidAmount(input, rules, rule, tx, scheduledAmount, scheduledDate) != null;
}
// The recent paid amount, read only when a debit is below the scheduled amount
// beyond rounding (the only case it can change the answer).
function billRecentPaidIfShort(input, rules, rule, tx, amount, scheduledAmount, scheduledDate) {
  if (billAmountRuleExempt(rule)) return null;
  const need = Math.abs(Number(scheduledAmount));
  if (!(Number.isFinite(need) && need > 0 && Number.isFinite(amount))) return null;
  if (Math.abs(amount) + BILL_SETTLE_ROUNDING + IDENTITY_AMOUNT_EPSILON >= need) return null;
  return billRecentPaidAmount(input, rules, rule, tx, scheduledAmount, scheduledDate);
}
// The candidate itself is conflicting evidence when another ordinary bill's
// identity also matches it at a plausible amount within the owner window and
// the candidate is not strictly better (billSiblingConflictsFor).
function billCandidateConflicts(input, rules, billIds, rule, tx, amount, scheduledDate, scheduledAmount, recentPaid) {
  const cand = {
    offset: scheduledDate ? Math.abs(Forecast.diffDays(tx.date, scheduledDate)) : 0,
    close: billAmountClose(amount, scheduledAmount, recentPaid),
  };
  const recentFor = (other, occurrence) => billRecentPaidIfShort(input, rules, other, tx, amount,
    occurrence.amount, occurrence.date);
  for (const other of rules || []) {
    if (!other || other.eventId === rule.eventId) continue;
    if (!ordinaryBillRuleForOwnerWindow(other, input.plan, billIds, input.accountMap)) continue;
    if (!transactionIdentityEvidence(tx, other)) continue;
    if (billSiblingConflictsFor(input, other, tx, amount, cand, recentFor)) return true;
  }
  return false;
}
function ordinaryBillRuleForOwnerWindow(rule, plan, billIds, accountMap, includeOnce = false, includeAmountRules = false) {
  if (!rule || !billIds.has(rule.eventId)) return false;
  // LANE-F F3 (Ember F-R1): for a once bill (includeOnce) the two amount rules keep their own amount test but get the same
  // date evidence as any bill; two-leg-sum, schedule-trust and the other kinds stay out. LANE-F F7: the merchant-evidence gate asks
  // for the same of a recurring bill (includeAmountRules), so a settlesWhen rule no longer settles it on the payee name alone.
  const onceAmountRule = (includeOnce || includeAmountRules) && (rule.settlesWhen === SETTLES_WHEN_AMOUNT_AT_LEAST
    || rule.settlesWhen === SETTLES_WHEN_EXACT_SCHEDULED_AMOUNT);
  if (rule.direction !== 'debit' || (rule.settlesWhen && !onceAmountRule) || rule.transactionKind
    || rule.sameAccountSplitLegs === true) return false;
  if (rule.settlementFrom === SETTLEMENT_FROM_LM_MATCHED) return false;
  // Rule 3 exempts only card-minimum-style rules: STATEMENT_CYCLE stays out
  // (card-statement shaped). Ordinary COVER_DUE / COVER_EARLY bills get the
  // owner +/-2d allowance; their configured authority beyond it is unchanged.
  if (rule.postingDateRule === COVER_STATEMENT_CYCLE_OR_LATEST_DUE) return false;
  if (!includeOnce && sourceFrequency(plan, rule.eventId) === 'once') return false;
  if (cardMinimumNeedsConfirmation(plan, rule.eventId, accountMap)) return false;
  return true;
}
// Count a bill and its bank debit once (OD-071 rank 1, #1698; Dale, #821 7250055833; Grok Bot, rule 17, Plan #6
// thread, ts 1795922955.712329). A debit above the bound is not this bill on its payee alone: it could be a catch-up,
// two periods or another charge, so Grok Bot identifies it first. That identification is Grok Bot's deliberate note
// line on an unlinked row, the exact "bill paid: <item name>" (billPaidNoteNames). For a linked row (#2097, Rule 17,
// #2141 7431826955), the native recurring_id is the identity and the exact bill verified tag confirms the larger
// amount. The recurring link alone still does not lift the served-price bound. Then the one posted debit links to
// its one occurrence like any other, so the bill and the debit count
// once: the occurrence takes the posted amount, the excess above the plan stays in it (never suppressed), and the
// debit leaves Other spending. It never settles more than that one occurrence (the link's uniqueness is unchanged;
// beside any other candidate it is dropped, representedEventHitGroups), and it never invents Paid: the link carries no
// paidTie (representedActuals). A note-only tie reads "payment not confirmed" without a verification marker;
// a qualifying tagged debit gets its check through the existing posted verification path.
// Never: a pending row (its deduction stands until it posts; a pending row that drops off restores nothing it took), a
// non-bill rule (card minimum, mortgage, other obligation), a transfer or schedule rule, a row whose own recurring link
// names another item, an own-account transfer, an outgoing e-transfer, a card payment, a refund or credit. The display
// payee, category, recurring match or amount alone never admit it.
function aboveRangeTiedBillDebit(rule, tx, plan, mapping, { native = false, note = true } = {}) {
  if (!tx || typeof tx !== 'object' || tx.pending === true) return false;
  if (!rule || rule.direction !== 'debit' || rule.settlesWhen || rule.transactionKind) return false;
  if (!(plan && Array.isArray(plan.bills) && plan.bills.some(bill => bill && bill.id === rule.eventId))) return false;
  const amount = lunchMoneyDebitAmount(tx.amount);
  if (!(Number.isFinite(amount) && amount > 0) || tx.isIncome === true) return false;
  const noted = billPaidNoteNames(tx.notes || tx.note);
  const tiedByNote = note && ((noted.length === 1 && ruleLunchMoneyItemNames(rule).includes(noted[0]))
    || billVerifiedNoteNames(tx.notes || tx.note).some(name => ruleLunchMoneyItemNames(rule).includes(name)));
  const linked = tx.recurringId == null ? '' : String(tx.recurringId).trim();
  const tiedByNative = native && hasPostedReceipt(tx) && !provedPayerReceiptClaims.has(tx)
    && !tx.coverageCurrencyConflict && !tx.currencySettlementUnconfirmed && tx.currency === 'cad'
    && !tx.isGroup && tx.parentId == null && !tx.splitIdentity && !tx.pendingPostedAmbiguous
    && linked && ruleLunchMoneyRecurringIds(rule).includes(linked)
    && rule[RULE_SET_RECURRING_OWNERS]?.get(linked)?.size === 1
    && exactBillVerifiedTag(tx.tags) && lastBillVerification(tx.notes || tx.note) !== false;
  if (!tiedByNote && !tiedByNative) return false;
  if (aboveRangeIdentityConflict(rule, tx)) return false;
  if (transactionIsTransfer(tx) || outgoingETransferDescriptorIdentity(tx.originalName)) return false;
  // The observer's own card-payment and own-account-transfer readings (the same flags the served row carries).
  const input = currentPeriodTransactionFlagInput(tx, mapping, amount, tx.tags);
  if (['payment', 'card-payment', 'transfer'].includes(input.kindHint)) return false;
  const flags = Forecast.classifyCurrentPeriodTransaction.derivedFlags({
    ...input,
    categoryId: tx.categoryId,
    recurringId: tx.recurringId,
  }, plan);
  return flags.cardPaymentIdentity !== true && flags.tdCardPaymentIdentity !== true
    && !flags.cardPaymentNoteDestination && !payeeCardDestination(tx, mapping, flags)
    && flags.internalTransferIdentity !== true;
}
// Any ledger identity on the row that names something other than this bill (ChatGPT (Atlas) P1 on #1740 7251085887):
// the row's own recurring link or the recurring item that lists it (foundTransactions, LM_FOUND_ITEM) naming another
// item, a complete read listing it ambiguously (LM_FOUND_AMBIGUOUS: under two items, or twice under one), a deliberate item name other than this bill's (an "item:" part on any line or ";" part, or a second
// "bill paid:" name), or a category another rule claims as its single-bill category. Above the range the note alone
// identifies the bill, so any disagreement fails closed and the row stays on the incumbent path (the bound applies).
function aboveRangeIdentityConflict(rule, tx, allowForeignNote = false) {
  const recurringIds = ruleLunchMoneyRecurringIds(rule);
  const linkedTo = tx.recurringId == null ? '' : String(tx.recurringId).trim();
  if (linkedTo && !recurringIds.includes(linkedTo)) return true;
  if (LM_FOUND_AMBIGUOUS.has(tx)) return true;
  const foundUnder = LM_FOUND_ITEM.get(tx);
  if (foundUnder && !recurringIds.includes(String(foundUnder))) return true;
  const notes = typeof (tx.notes || tx.note) === 'string' ? (tx.notes || tx.note) : '';
  const itemParts = notes.split(/[;\r\n]+/).map(part => part.trim())
    .filter(part => part.slice(0, ITEM_NOTE_PREFIX.length).toLowerCase() === ITEM_NOTE_PREFIX)
    .map(part => normalizeItemName(part.slice(ITEM_NOTE_PREFIX.length)));
  const names = new Set(itemParts.concat(billPaidNoteNames(notes)).filter(Boolean));
  const own = ruleLunchMoneyItemNames(rule);
  if (!allowForeignNote && [...names].some(name => !own.includes(name))) return true;
  const categoryId = tx.categoryId == null ? '' : String(tx.categoryId).trim();
  return categoryClaimedElsewhere(rule, categoryId);
}
// A note cannot take away a uniquely owned native link on an exact, posted
// bill receipt, but it can still contradict that link with a known obligation.
// This rank is NOT identity on its own, and is never used above the amount range.
function exactLinkedBillNoteRank(rule, tx, plan, rules) {
  if (!aboveRangeIdentityConflict(rule, tx)) return 0;
  const link = String(tx.recurringId ?? '').trim();
  if (!link || !ruleLunchMoneyRecurringIds(rule).includes(link)
      || rule[RULE_SET_RECURRING_OWNERS]?.get(link)?.size !== 1
      || aboveRangeIdentityConflict(rule, tx, true)) return null;
  const notes = typeof (tx.notes || tx.note) === 'string' ? (tx.notes || tx.note) : '';
  const names = [...new Set(notes.split(/[;\r\n]+/).map(part => part.trim())
    .filter(part => part.slice(0, ITEM_NOTE_PREFIX.length).toLowerCase() === ITEM_NOTE_PREFIX)
    .map(part => normalizeItemName(part.slice(ITEM_NOTE_PREFIX.length)))
    .concat(billPaidNoteNames(notes)).filter(Boolean))];
  if (names.length !== 1) return null;
  const [name] = names;
  const namesOf = row => [row?.id, row?.label, row?.payee, row?.ledgerName].map(normalizeItemName);
  const planRows = [...(plan.bills || []), ...(plan.obligations || [])];
  if (planRows.some(row => row?.id !== rule.eventId && namesOf(row).includes(name))
      || (plan.debts || []).some(row => namesOf(row).includes(name))
      || (rules || []).some(other => other?.eventId !== rule.eventId && other?.direction === 'debit'
      && (ruleLunchMoneyItemNames(other).includes(name)
        || rulePayeePatterns(other).some(pattern => anyIdentityFieldMatches([name], pattern, rulePayeeMatchMode(other)))
        || ruleOriginalNamePatterns(other).some(pattern => anyIdentityFieldMatches([name], pattern, rulePayeeMatchMode(other)))))) return null;
  return planRows.some(row => row?.id === rule.eventId && namesOf(row).includes(name)) ? 1 : 2;
}
const LINKED_NOTE_RANK = Symbol('atlas.linkedBillNoteRank');

// Whether every linked row of an occurrence is within the bound, so its bill-paid tie may stand (representedActuals).
function occurrenceWithinBillRange(eventId, date, providerIds, collapsed, plan, identityRules) {
  const rule = (Array.isArray(identityRules) ? identityRules : []).find(item => item && item.eventId === eventId);
  const scheduled = scheduledOccurrence(plan, eventId, date);
  if (!rule || scheduled.length !== 1) return true;
  return providerIds.every(id => (collapsed || []).filter(tx => tx && String(tx.providerTransactionId) === String(id))
    .every(tx => billDebitWithinRange(rule, lunchMoneyDebitAmount(tx.amount), scheduled[0].amount)));
}

// Outgoing e-transfer descriptor identity (Atlas decision, 2026-10-12):
// computed from tx.originalName alone — never tx.payee, never the
// originalMerchant fallback (which falls back to payee), never a
// Payment/Transfer category inference. Normalized as trim + collapse
// whitespace + uppercase, anchored at the start: 'SEND E-TFR' followed by
// end-of-string or a non-alphanumeric boundary, so SEND E-TFRXYZ and
// SEND E-TFR2 do not qualify. SEND E-TFR FEE is a fee, not a transfer
// (the scripts/interac.js precedent), and is excluded. Boolean only —
// the raw descriptor is never retained.
function outgoingETransferDescriptorIdentity(originalName) {
  const name = typeof originalName === 'string'
    ? originalName.trim().replace(/\s+/g, ' ').toUpperCase() : '';
  return /^SEND E-TFR(?=$|[^A-Z0-9])/.test(name)
    && !/^SEND E-TFR FEE(?=$|[^A-Z0-9])/.test(name);
}

function collectIdentityHits(tx, input, rules, payeeRulesByHit) {
  if (!tx || tx.contradictoryEvidence === true) return [];
  const mapDoc = input && input.accountMap;
  const mapping = mappingFor(mapDoc, tx.providerAccountId);
  if (!mapping || !mapping.canonical || !mapping.canonical.id) return [];
  const amount = lunchMoneyDebitAmount(tx.amount);
  const hits = [];
  for (const rule of rules || []) {
    if (cardMinimumNeedsConfirmation(input.plan, rule.eventId, mapDoc) && !lmMatchedCardMinimum(tx, rule)) continue;
    if (!ruleAccountAccepts(rule, mapping.canonical.id, tx, input.plan)) continue;
    const evidence = transactionIdentityEvidence(tx, rule);
    if (!evidence) continue;
    if (!ruleCurrencyQualified(tx, rule)) continue;
    if (rule.direction === 'credit' && !(amount < 0)) continue;
    if (rule.direction === 'debit' && !(amount > 0)) continue;
    if (rule.postingDateRule === DUE_OR_UP_TO_TWO_DAYS_AFTER && !(Number.isFinite(amount) && amount > 0)) continue;
    for (const scheduledDate of coveringScheduledDates(input.plan, rule, tx.date, tx, input.transactions)) {
      const scheduled = scheduledOccurrence(input.plan, rule.eventId, scheduledDate);
      if (scheduled.length !== 1) continue;
      const relation = postingDateRelation(scheduledDate, tx.date, rule, tx);
      if (!relation) continue;
      if (rule.settlesWhen === SETTLES_WHEN_AMOUNT_AT_LEAST) {
        const need = Math.abs(Number(scheduled[0].amount));
        if (!(Math.abs(amount) + IDENTITY_AMOUNT_EPSILON >= need)) continue;
      }
      // Same as representedEventHitGroups: for a credit rule only, Lunch Money's own pairing replaces the
      // exact-amount guard. A debit rule keeps it (Codex P2 on #1292).
      if (rule.settlesWhen === SETTLES_WHEN_EXACT_SCHEDULED_AMOUNT
        && !(relation === LM_MATCHED_RELATION && rule.direction === 'credit')) {
        const need = Math.abs(Number(scheduled[0].amount));
        if (!(isFinite(need) && isFinite(amount)
          && Math.abs(Math.abs(amount) - need) <= IDENTITY_AMOUNT_EPSILON)) {
          continue;
        }
      }
      if (!shortBillTie(rule, tx, amount, scheduled[0]) && !billDebitAmountConsistent(rule, amount, scheduled[0].amount)) continue;
      if (rule.transactionKind === 'transfer') {
        const counterpartCount = countTransferCounterparts(tx, rule, input, amount);
        if (counterpartCount !== 1) continue;
      }
      const hit = {
        id: rule.eventId,
        date: scheduledDate,
        postingDate: tx.date,
        postingDateRelation: relation,
        direction: rule.direction || null,
        providerTransactionId: tx.providerTransactionId,
        providerAccountId: tx.providerAccountId,
        payee: tx.payee,
        identity: ruleIdentityLabel(rule),
        amountNotUsed: true,
        observedAmount: amount,
        atlasAccountId: mapping.canonical.id,
        settlesWhen: rule.settlesWhen || null,
        identityEvidence: evidence,
        sameAccountSplitLegs: rule.sameAccountSplitLegs === true,
        ...(rule.postingDateRule === DUE_OR_UP_TO_TWO_DAYS_AFTER ? { lateWindow: true } : {}),
      };
      if (evidence === 'payee') payeeRulesByHit?.set(hit, rule);
      hits.push(hit);
    }
  }
  return hits;
}

// Provider-native 1:1 pending→posted replacement. Same Lunch Money id, or
// the incumbent directed Plaid link plus the same known provider account.
// Merchant, date, and amount are not this link. Ambiguous mates are not
// a link. This does not collapse rows; collapse stays the incumbent path.
function uniqueProviderReplacementLinks(transactions, opts) {
  const list = (transactions || []).filter(tx => tx && tx.date);
  const links = [];
  const usedPending = new Set();
  const usedPosted = new Set();
  const byId = new Map();
  for (const tx of list) {
    const id = tx && tx.providerTransactionId;
    if (id == null || id === '') continue;
    const bucket = byId.get(String(id)) || [];
    bucket.push(tx);
    byId.set(String(id), bucket);
  }
  for (const bucket of byId.values()) {
    const pending = bucket.filter(tx => tx.pending === true);
    const posted = bucket.filter(tx => tx.pending !== true);
    if (pending.length !== 1 || posted.length !== 1) continue;
    if (!sameSettlementAccount(pending[0], posted[0], opts)) continue;
    links.push({ pending: pending[0], posted: posted[0] });
    usedPending.add(pending[0]);
    usedPosted.add(posted[0]);
  }
  const pendingLeft = list.filter(tx => tx.pending === true && !usedPending.has(tx));
  const postedLeft = list.filter(tx => tx.pending !== true && !usedPosted.has(tx));
  const pairs = [];
  for (const pend of pendingLeft) {
    for (const post of postedLeft) {
      if (!directedPlaidSettlementMate(post, pend)) continue;
      if (!sameNativeSettlementAccount(pend, post)) continue;
      pairs.push({ pending: pend, posted: post });
    }
  }
  for (const pend of pendingLeft) {
    const mates = [];
    for (const pair of pairs) {
      if (pair.pending === pend && !mates.includes(pair.posted)) mates.push(pair.posted);
    }
    if (mates.length !== 1) continue;
    const post = mates[0];
    if (pairs.some(pair => pair.posted === post && pair.pending !== pend)) continue;
    links.push({ pending: pend, posted: post });
  }
  return links;
}

// Carry a unique incumbent identity hit from a dropped pending row onto
// the posted survivor. Not a second matcher. Two-leg and same-account
// split legs stay posted-only. Disagreeing occurrences fail closed later
// as one transaction consumed twice. Identity and scheduled date stay
// the pending hit. Posting provenance is the posted survivor's date;
// the inherited relation is not a claim that the posted row itself
// was same-day.
function stampPendingReplacementHits(preTransactions, collapsedTransactions, input) {
  const links = uniqueProviderReplacementLinks(preTransactions, input);
  const kept = new Set(collapsedTransactions || []);
  const byPostedId = new Map();
  for (const tx of collapsedTransactions || []) {
    if (!hasPostedReceipt(tx) || tx.providerTransactionId == null || tx.providerTransactionId === '') {
      continue;
    }
    const id = String(tx.providerTransactionId);
    const list = byPostedId.get(id) || [];
    list.push(tx);
    byPostedId.set(id, list);
  }
  const rules = stampRuleSetClaims(input.identityRules).filter(ruleHasIdentity);
  const billIdSet = new Set((input.plan?.bills || []).map(row => row?.id));
  const payeeRulesByHit = new WeakMap();
  for (const link of links) {
    if (!link || kept.has(link.pending)) continue;
    const postedId = link.posted && link.posted.providerTransactionId;
    if (postedId == null || postedId === '') continue;
    const survivors = byPostedId.get(String(postedId)) || [];
    if (survivors.length !== 1) continue;
    // LANE-F F2 (TL 2026-12-19): the posted row's own units decide whether it is plan-currency evidence. A CAD posted row is the
    // settled purchase in the household's currency whatever units its authorization was in; flagging it removed it from the packet
    // (a linked USD pending 45 / CAD posted 35 read Surplus high by the whole 35). A posted row that is not CAD stays flagged.
    if ((!link.pending.currency || !link.posted.currency || link.pending.currency !== link.posted.currency)
      && link.posted.currency !== 'cad') {
      survivors[0].coverageCurrencyConflict = true;
    }
    const currencyRules = currencyRulesForTransaction(link.pending, input.accountMap, rules, input.plan)
      .concat(currencyRulesForTransaction(link.posted, input.accountMap, rules, input.plan));
    if (currencyRules.some(rule => !ruleCurrencyQualified(link.pending, rule)
      || !ruleCurrencyQualified(link.posted, rule))) {
      survivors[0].currencySettlementUnconfirmed = true;
      continue;
    }
    if (Forecast.classifyCurrentPeriodTransaction.ownerConfirmedFuel(
      transactionWithMappedAccount(link.pending, input.accountMap)
    )) {
      survivors[0].ownerConfirmedFuel = true;
    }
    if (conflictingBillLinks.has(survivors[0])) continue;
    // TICKFAM4 item 5 (VERC-D28-EMBER N3): a pending row that posted in another currency (or with none) inherits nothing: the posted row is not plan-currency evidence.
    if (!link.pending.currency || !link.posted.currency || link.pending.currency !== link.posted.currency) continue;
    const hits = collectIdentityHits(link.pending, input, rules, payeeRulesByHit).filter(hit =>
      hit && hit.settlesWhen !== SETTLES_WHEN_TWO_LEG_SUM
      && hit.sameAccountSplitLegs !== true
      && isBillOrObligationEvent(input.plan, hit.id));
    if (hits.length !== 1) continue;
    // LANE-O3 (TL ruling Dec 20, same rule as O2/D4): a category alone is no payment evidence (CITATIONS L14, 3.1-3). The pending
    // leg keeps its category link (an unsorted linked row, never a tick), but that link is not inherited by the posted survivor:
    // the item name, a note or the recurring link on the pending leg still settle it, the category alone does not.
    if (hits[0].identityEvidence === 'category') continue;
    const payeeRule = payeeRulesByHit.get(hits[0]);
    // A provider replacement identifies the posted row. A pending match made
    // on display payee alone still needs bill identity on that posted row.
    if (payeeRule && !ruleMatchesTransactionIdentity(survivors[0], payeeRule)) continue;
    const postedDate = parseIsoDate(link.posted.date);
    if (!postedDate) continue;
    // The opt-in late window never inherits through pending replacement
    // (#918, lead rescope): only a directly posted, finite, positive debit
    // inside due..due+2 settles it, through the normal posted path.
    if (hits[0].lateWindow === true) continue;
    // LANE-F F6 (D1, DeepSeek 4.1): an inherited hit gets the once-bill test of a posted hit. A payee-only pending leg more than
    // OFF_DUE_BILL_DAYS from the due date, with no note or link, settles nothing: the name alone never settles a bill.
    // LANE-F F7: a recurring bill's inherited hit needs what its posted hit needs, qualifying payment history (owner rule 2).
    const ordinaryRule = billMerchantEvidenceTier(hits[0].identityEvidence)
      && rules.find(rule => rule.eventId === hits[0].id && transactionIdentityEvidence(link.pending, rule)
        && ordinaryBillRuleForOwnerWindow(rule, input.plan, billIdSet, input.accountMap, true));
    if (ordinaryRule && !billSpecificLinkForRule(link.pending, ordinaryRule)) {
      const planned = scheduledOccurrence(input.plan, hits[0].id, hits[0].date);
      if (sourceFrequency(input.plan, hits[0].id) === 'once'
        ? Math.abs(Forecast.diffDays(link.pending.date, hits[0].date)) > OFF_DUE_BILL_DAYS
        : !(planned.length === 1 && qualifyingBillPaymentHistory(input, rules, ordinaryRule, link.pending, planned[0].amount, hits[0].date))) continue;
    }
    const postedAmount = lunchMoneyDebitAmount(link.posted.amount);
    const samePostedDate = hits[0].date === postedDate;
    // OD-089: the posted payment takes the place of its pending row, tie included, below the plan too. One marked not verified has none.
    if (billTieWithdrawn(survivors[0])) continue;
    const due = scheduledOccurrence(input.plan, hits[0].id, hits[0].date);
    const tiedShort = due.length === 1 && withKeptNo({ ...input, ...input.billHistory }, NOT_TIED, hits[0].id, survivors[0], hits[0].date, from =>
      [survivors[0], link.pending].flatMap(tx => rules.filter(rule => rule.eventId === hits[0].id).map(rule => shortBillTie(rule, tx, postedAmount, due[0], null, from))).find(Boolean));
    survivors[0].pendingReplacementHit = Object.assign({}, hits[0], {
      providerTransactionId: postedId,
      providerAccountId: link.posted.providerAccountId,
      observedAmount: postedAmount != null ? postedAmount : hits[0].observedAmount,
      inheritedPendingReplacement: true,
      ...(tiedShort ? { tiedShort } : {}),
      postingDate: postedDate,
      postingDateRelation: samePostedDate
        ? (hits[0].postingDateRelation || 'same-day')
        : INHERITED_PENDING_AUTHORIZATION,
    });
  }
}

const {
  earlyPayrollNoteDate,
  explicitPayrollReceipt,
  nearPaydayRule,
  nearPaydaySalaryCandidates,
  nearPaydaySalaryHits,
  salaryDescriptionEligible,
  salaryReceiptTransferHits,
  salarySourceReceipts,
  keptBackLinePayments,
} = require('./provider-observe-income.js')({
  EXTERNAL_LIVE_ROLE,
  Forecast,
  IDENTITY_AMOUNT_EPSILON,
  NEAR_PAYDAY_EXCLUDED_WORDS,
  NEAR_PAYDAY_RELATION,
  NEAR_PAYDAY_SALARY_CATEGORY,
  SETTLES_WHEN_NEAR_AMOUNT_AND_PAYDAY,
  amountsMatchExactly,
  anyIdentityFieldMatches,
  hasPostedReceipt,
  identityOriginalNameFields,
  identityPayeeFields,
  lunchMoneyDebitAmount,
  mappingExternalId,
  mappingFor,
  parseIsoDate,
  payeeMatchesRule,
  ruleCounterpartExternalId,
  ruleMatchesTransactionIdentity,
  rulePayeeExcludePatterns,
  scheduledEventsOnRange,
  scheduledOccurrence,
  transactionIsTransfer,
  uniqueTransferCounterpart,
});

// E2 (lead ruling 2026-11-18, #821 6967807281, under Dale's standing
// direction; Dale may veto). A card minimum stays withheld from automatic
// settlement (cardMinimumNeedsConfirmation: a card payment may be a purchase
// backfill, not the minimum) except in one narrow case. The rule opts in
// (settlementFrom), Lunch Money's own matches for its reviewed item are
// consistent (stampLunchMoneyMatched), and Lunch Money paired exactly this
// one payment with the cycle, where:
//   - the cycle has a CONFIRMED statement (statementOccurrences, confidence
//     confirmed) whose scheduled date is the paired occurrence;
//   - the payment posted inside the cycle (after the previous occurrence, up
//     to the statement's due date) and is at least that statement's minimum;
//     and
//   - no other linked payment of the rule posted in that cycle (after the
//     previous occurrence, up to the statement's due date), and the fetched
//     transaction window is complete and starts no later than the cycle's
//     first day, so an earlier payment in the cycle cannot be missing.
// Otherwise today's withholding stands: a payment below the minimum, two
// payments in a cycle, or no confirmed statement (the plan's estimated
// minimum never counts). coveringStatementCycleDates is untouched.
function lmMatchedCardMinimumQualifies(plan, rule, tx, date, linked, txWindow) {
  const row = ((plan && plan.obligations) || []).find(item => item && item.id === rule.eventId);
  if (!row || row.effect !== 'payment' || !Array.isArray(row.statementOccurrences)) return false;
  const original = Forecast.statementOccurrenceIdentity(plan, rule.eventId, date);
  const statements = row.statementOccurrences.filter(r => r && r.scheduledDate === original);
  if (statements.length !== 1) return false;
  const statement = statements[0];
  const minimum = Number(statement.minimum);
  if (statement.confidence !== 'confirmed' || !realIsoDay(statement.dueDate) || !(Number.isFinite(minimum) && minimum > 0)) return false;
  const resolved = Forecast.obligationOccurrences(row, statement.dueDate, statement.dueDate)
    .find(occ => occ && occ.statement === true && occ.scheduledDate === original);
  if (!resolved || !(resolved.amount > 0)) return false;
  if (!(lunchMoneyDebitAmount(tx.amount) + IDENTITY_AMOUNT_EPSILON >= minimum)) return false;
  const previous = Forecast.occurrences(row, Forecast.addDays(original, -62), Forecast.addDays(original, -1)).pop() || Forecast.addDays(original, -31);
  if (!txWindow || txWindow.complete !== true || !realIsoDay(txWindow.startDate)
    || txWindow.startDate > Forecast.addDays(previous, 1)) return false;
  // The paired payment itself must post inside the cycle: a payment before
  // the cycle starts, or after the statement is due, pays no part of it.
  if (!realIsoDay(tx.date) || !(tx.date > previous && tx.date <= statement.dueDate)) return false;
  // An issuer minimum still owing already reflects payments through its read date.
  const reflectedThrough = Forecast.statementPaymentsReflectedThrough(plan, rule.eventId, original);
  if (reflectedThrough && tx.date <= reflectedThrough) return false;
  const others = (linked || []).filter(other => other !== tx && other && other.pending === false && other.date
    && lunchMoneyDebitAmount(other.amount) > 0 && other.date > previous && other.date <= statement.dueDate);
  return others.length === 0;
}
// True only for the narrow E2 case above, on the rule that opted in.
function lmMatchedCardMinimum(tx, rule) {
  const lm = tx && typeof tx === 'object' ? LM_MATCHED.get(tx) : null;
  return !!(rule && rule.settlementFrom === SETTLEMENT_FROM_LM_MATCHED && lm && lm.eventId === rule.eventId
    && lm.date && lm.cardMinimum === true);
}

// S3: read which occurrences Lunch Money itself matched for an opt-in rule's
// reviewed recurring item, and stamp each linked transaction of that rule
// with the occurrence LM paired it to (LM_MATCHED date) or none (null). The
// Lunch Money spec gives matches.expected_occurrence_dates,
// found_transactions ({date, transaction_id}) and missing_transaction_dates
// ("expected but none was found"); it does not pair a found transaction to a
// date. So an expected date not in missing is LM-matched, and the matched
// dates and found transactions are paired in date order only when everything
// agrees. Every one of these must hold, or the rule is left to its incumbent
// postingDateRule (fail closed to today's behaviour):
//   - the read is complete, the rule's one item is reviewed, and no other rule
//     names it;
//   - missing dates are a subset of expected dates, with no duplicates;
//   - every found transaction is in this observation, posted, on the rule's
//     account, in its currency, in the rule's direction (money out for a
//     debit rule, money in for a credit rule; a transfer-kind rule also
//     needs a transfer row), and carries the rule's link;
//   - the found count equals the matched-date count;
//   - every matched date is exactly one scheduled occurrence of the bill;
//   - each paired payment's amount is consistent with that occurrence (a
//     debit rule only), or the row independently proves the larger actual
//     with its own recurring link and exact verified tag. A credit rule's paired receipt settles at its actual
//     amount: Lunch Money paired it, and Forecast publishes the represented
//     actual, so no scheduled-amount guard is asked (Q1, lead 2026-11-18).
const PRIVATE_PAYROLL_ITEM = Symbol('private-payroll-recurring-item');
function withPrivatePayrollItem(rules, itemId) {
  if (typeof itemId !== 'string' || !/^[1-9]\d{0,9}$/.test(itemId)
    || rules.some(rule => ruleLunchMoneyRecurringIds(rule).includes(itemId))) return rules;
  const payroll = rules.filter(rule => rule?.eventId === 'payroll');
  if (payroll.length !== 1 || payroll[0].direction !== 'credit' || payroll[0].earlyPayrollNote !== true
    || payroll[0].transactionKind || payroll[0].settlementFrom
    || ruleLunchMoneyRecurringIds(payroll[0]).length) return rules;
  // The raw item ID never joins the public rules used to emit recurring
  // schedules. The dated-note and all unrelated rules stay as configured.
  return stampRuleSetClaims(rules.map(rule => rule === payroll[0]
    ? { ...rule, [PRIVATE_PAYROLL_ITEM]: true, lunchMoneyRecurringIds: [itemId],
      settlementFrom: SETTLEMENT_FROM_LM_MATCHED }
    : rule && { ...rule }));
}

// The unnamed recurring inventory also carries provider IDs. The privately
// selected employer item belongs to neither browser recurring inventory.
function recurringWithoutPrivatePayroll(source, itemId) {
  if (!itemId || source?.status !== 'read' || !Array.isArray(source.read?.items)) return source;
  return { ...source, read: { ...source.read, items: source.read.items.filter(item => item.providerId !== itemId) } };
}

function stampLunchMoneyMatched(transactions, identityRules, plan, accountMap, rawRecurring, txWindow,
  recurringSchedules = [], originalTransactions = transactions, payrollAsOf = null) {
  for (const tx of transactions || []) if (tx && typeof tx === 'object') LM_MATCHED.delete(tx);
  const linkedPaydayBill = rule => paydayBillRule(rule, plan) && postedWindowIsComplete(txWindow)
    && realIsoDay(txWindow.startDate) && realIsoDay(txWindow.endDate);
  const rules = (identityRules || []).filter(rule => rule
    && (rule.settlementFrom === SETTLEMENT_FROM_LM_MATCHED || linkedPaydayBill(rule))
    && rule.eventId && (rule.direction === 'debit' || rule.direction === 'credit')
    // A rule with its own salary-receipt matcher never takes LM's pairing: two matchers could then settle one
    // arrival on different paydays (Codex P2 on #1292). Payroll is the credit rule Q1 opts in.
    && !(Array.isArray(rule.salaryReceiptPayeePatterns) && rule.salaryReceiptPayeePatterns.length)
    && ruleLunchMoneyRecurringIds(rule).length === 1);
  const applied = [];
  const read = rawRecurring && rawRecurring.status === 'read' ? rawRecurring.read : null;
  if (!rules.length || !plan || !read || !Array.isArray(read.items) || read.unexpectedPaginationEvidence !== false) return applied;
  const isDate = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
  for (const rule of rules) {
    const paydayBill = linkedPaydayBill(rule);
    const id = ruleLunchMoneyRecurringIds(rule)[0];
    if ((identityRules || []).filter(other => other && ruleLunchMoneyRecurringIds(other).includes(id)).length !== 1) continue;
    const items = read.items.filter(item => item && String(item.providerId) === id);
    if (items.length !== 1 || items[0].status !== 'reviewed') continue;
    const m = items[0].matches;
    if (!m || !Array.isArray(m.expectedOccurrenceDates) || !Array.isArray(m.missingTransactionDates)
      || !Array.isArray(m.foundTransactions)) continue;
    const expected = m.expectedOccurrenceDates, missing = m.missingTransactionDates;
    if (!expected.every(isDate) || !missing.every(isDate) || new Set(expected).size !== expected.length
      || new Set(missing).size !== missing.length || !missing.every(d => expected.includes(d))) continue;
    const matched = expected.filter(d => !missing.includes(d)).sort();
    const found = m.foundTransactions;
    if (!found.every(f => f && f.transactionId != null && isDate(f.date))) continue;
    const privatePayroll = rule[PRIVATE_PAYROLL_ITEM] === true;
    if (privatePayroll && (!realIsoDay(payrollAsOf) || txWindow?.complete !== true
      || txWindow.hasMore === true || txWindow.truncated === true
      || !realIsoDay(txWindow.startDate) || !realIsoDay(txWindow.endDate) || txWindow.startDate > txWindow.endDate)) continue;
    const linked = (transactions || []).filter(tx => tx && (privatePayroll
      ? LM_FOUND_ITEM.get(tx) === id && !LM_FOUND_AMBIGUOUS.has(tx)
        && (tx.recurringId == null || String(tx.recurringId) === id) && !identityEvidenceExcluded(tx, rule)
      : ruleMatchesTransactionIdentity(tx, rule)));
    // Grok Bot's guard (LM-matched route): when Lunch Money lists one
    // transaction more than once, it has matched it to several due dates.
    // None of the matched dates reads Paid and no linked payment of the rule
    // settles anything in this observation.
    const ids = found.map(f => String(f.transactionId));
    // The incumbent To confirm follows: each linked payment is the bill of no
    // occurrence and its line names the bill (linkedBillMisfit), while every
    // occurrence stays due and reserved.
    if (new Set(ids).size !== ids.length) {
      if (paydayBill) continue;
      for (const tx of linked) LM_MATCHED.set(tx, { eventId: rule.eventId, date: null });
      applied.push({ eventId: rule.eventId, reusedTransaction: true });
      continue;
    }
    const foundTx = found.map(f => {
      const rows = linked.filter(tx => String(tx.providerTransactionId) === String(f.transactionId));
      return rows.length === 1 ? rows[0] : null;
    });
    const accepted = tx => {
      if (!hasPostedReceipt(tx)) return false;
      const mapping = accountMap && mappingFor(accountMap, tx.providerAccountId);
      // Every row here is listed under the rule's own recurring item (foundTx), so it carries the tie.
      if (!mapping || !mapping.canonical || !ruleAccountAccepts(rule, mapping.canonical.id, tx, plan, true)) return false;
      if (rule.transactionKind === 'transfer' && !transactionIsTransfer(tx)) return false;
      const amount = lunchMoneyDebitAmount(tx.amount);
      return ruleCurrencyQualified(tx, rule) && (rule.direction === 'credit' ? amount < 0 : amount > 0);
    };
    if (!foundTx.every(accepted) || foundTx.length !== matched.length) continue;
    // The item list is provider evidence of the due dates. Posted-day ties
    // cannot choose which receipt goes to which date, so refuse the whole
    // private payroll pairing rather than ordering tied rows by an ID.
    if (privatePayroll && (new Set(foundTx.map(tx => tx.date)).size !== foundTx.length
      || foundTx.some((tx, i) => found[i].date !== tx.date || noteItemNames(tx.notes).length
        || provedPayerReceiptClaims.has(tx)
        || !explicitPayrollReceipt({ asOf: payrollAsOf, transactionWindow: txWindow }, rule, tx,
          mappingFor(accountMap, tx.providerAccountId),
          originalTransactions.filter(row => hasPostedReceipt(row)
            && String(row.providerTransactionId) === String(tx.providerTransactionId)).length === 1)))) continue;
    const pairs = foundTx.slice().sort((a, b) => String(a.date).localeCompare(String(b.date))
      || String(a.providerTransactionId).localeCompare(String(b.providerTransactionId)))
      .map((tx, i) => ({ tx, date: matched[i] }));
    // A recorded opening proves an occurrence was already paid; it does not
    // identify the receipt or store its actual (representedEvents carries the
    // bill, the date and effectiveAsOf only). So no pair is exempt from the
    // amount check: an opening keeps its occurrence settled, while a pair that
    // fails the served-price check supplies no actual (#1510 review
    // 7073788253, blockers 1 and 2: one contract on both matching paths).
    if (paydayBill) {
      // Only one residual pairing is readable without a new rule. Every
      // other matched date needs its unique same-day posting. Neither
      // nearby dates nor the amount can select the occurrence.
      const offDay = pairs.filter(({ tx, date }) => tx.date !== date);
      if (offDay.length !== 1 || new Set(foundTx.map(tx => tx.date)).size !== foundTx.length
          || foundTx.some((tx, i) => tx.date !== found[i].date)) continue;
      const [{ tx, date }] = offDay;
      const criteria = items[0].criteria, span = read.requestedWindow;
      if (!criteria || criteria.granularity !== 'month' || criteria.quantity !== 1
          || lunchMoneyDebitAmount(criteria.amount) !== lunchMoneyDebitAmount(tx.amount)
          || !realIsoDay(criteria.anchorDate) || criteria.anchorDate.slice(8) !== date.slice(8)
          || (criteria.startDate != null && (!realIsoDay(criteria.startDate) || criteria.startDate > date))
          || (criteria.endDate != null && (!realIsoDay(criteria.endDate) || criteria.endDate < date))
          || String(criteria.currency).toLowerCase() !== 'cad'
          || (criteria.plaidAccountId == null) === (criteria.manualAccountId == null)
          || String(criteria.plaidAccountId ?? criteria.manualAccountId) !== String(tx.providerAccountId)
          || (items[0].unavailableFields || []).length
          || !realIsoDay(span?.startDate) || !realIsoDay(span?.endDate)
          || span.startDate > date || span.startDate > tx.date || span.endDate < tx.date || span.endDate < txWindow.endDate) continue;
      if (tx.date < txWindow.startDate || tx.date > txWindow.endDate || LM_FOUND_ITEM.get(tx) !== id
          || !paydayBillDebit(tx, date, rule, plan, accountMap, originalTransactions, txWindow, 3)) continue;
      LM_MATCHED.set(tx, { eventId: rule.eventId, date });
      applied.push({ eventId: rule.eventId, matchedDates: 1 });
      continue;
    }
    const consistent = pairs.every(({ tx, date }) => {
      const occ = scheduledOccurrence(plan, rule.eventId, date);
      if (privatePayroll) {
        const marker = earlyPayrollNoteDate({ asOf: payrollAsOf, transactionWindow: txWindow, plan },
          rule, tx, mappingFor(accountMap, tx.providerAccountId), true);
        return realIsoDay(date) && occ.length === 1 && occ[0].date === date && occ[0].kind === 'income'
          && Number.isFinite(occ[0].amount) && occ[0].amount > 0 && (marker === undefined || marker === date);
      }
      return occ.length === 1 && (rule.direction === 'credit'
        || billDebitWithinRange(rule, lunchMoneyDebitAmount(tx.amount), occ[0].amount)
        || shortBillTie(rule, tx, lunchMoneyDebitAmount(tx.amount), occ[0])
        || aboveRangeTiedBillDebit(rule, tx, plan, mappingFor(accountMap, tx.providerAccountId),
          { native: true, note: false }));
    });
    if (!consistent) continue;
    for (const tx of linked) LM_MATCHED.set(tx, { eventId: rule.eventId, date: null });
    // E2: a card minimum is otherwise withheld by cardMinimumNeedsConfirmation;
    // the pairing marks only the narrow case that may settle it.
    const card = cardMinimumNeedsConfirmation(plan, rule.eventId, accountMap);
    for (const { tx, date } of pairs) {
      LM_MATCHED.set(tx, { eventId: rule.eventId, date,
        ...(card ? { cardMinimum: lmMatchedCardMinimumQualifies(plan, rule, tx, date, linked, txWindow) } : {}) });
    }
    applied.push({ eventId: rule.eventId, matchedDates: matched.length });
  }
  return applied;
}

const OFF_DUE_BILL_RELATION = 'off-due-bill';
const OFF_DUE_BILL_DAYS = 2;

// Rule 17, Grok Bot on #2488. A recurring link identifies the bill.
// Require one posted whole debit for one occurrence, whether or not a
// payday separates the two dates. Custom matchers keep their own rules.
function paydayBillRule(rule, plan) {
  if (rule.direction !== 'debit' || rule.atlasAccountId !== 'chequing-a' || rule.settlementFrom
      || rule.postingDateRule || rule.settlesWhen || rule.transactionKind || rule.sameAccountSplitLegs
      || ruleLunchMoneyRecurringIds(rule).length !== 1) return false;
  const candidates = (plan?.bills || []).filter(row => row && row.id === rule.eventId);
  const bill = candidates[0];
  return candidates.length === 1 && bill.frequency === 'monthly' && bill.payingAccount === rule.atlasAccountId
    && Number.isFinite(bill.amount) && bill.amount > 0 && Forecast.billAffectsJointCash(bill, plan);
}

function paydayBillDebit(tx, date, rule, plan, accountMap, originals, window, days = OFF_DUE_BILL_DAYS) {
  const [id] = ruleLunchMoneyRecurringIds(rule);
  const bank = offDueBankDescription(tx), amount = lunchMoneyDebitAmount(tx.amount);
  const mapping = mappingFor(accountMap, tx.providerAccountId);
  if (String(tx.recurringId) !== id || !bank || !realIsoDay(date) || !realIsoDay(tx.date)
      || tx.date === date || Math.abs(Forecast.diffDays(tx.date, date)) > days
      || mapping?.canonical?.id !== rule.atlasAccountId || !ruleCurrencyQualified(tx, rule)
      || !offDueBillDebit(tx, mapping, amount, plan) || identityEvidenceExcluded(tx, rule)
      || aboveRangeIdentityConflict(rule, tx)) return false;
  const categories = ruleLunchMoneyCategoryIds(rule);
  if (tx.categoryId != null && categories.length && !categories.includes(String(tx.categoryId))) return false;
  const originalsForRule = ruleOriginalNamePatterns(rule);
  const patterns = originalsForRule.length ? originalsForRule : rulePayeePatterns(rule);
  if (!patterns.some(pattern => anyIdentityFieldMatches([bank], pattern, 'exact'))) return false;
  // An observation starting mid-window can hide an earlier competing
  // debit. A posted early debit still counts before its scheduled day.
  if (window.startDate > Forecast.addDays(date, -days)
      || !Forecast.spendingCycle(plan, tx.date) || !Forecast.spendingCycle(plan, date)) return false;
  const occurrence = scheduledOccurrence(plan, rule.eventId, date);
  if (occurrence.length !== 1 || occurrence[0].kind !== 'bill' || !Number.isFinite(occurrence[0].amount)
      || !(occurrence[0].amount < 0) || Math.abs(amount + occurrence[0].amount) > IDENTITY_AMOUNT_EPSILON) return false;
  // Unknown posting status, splits and another debit with the same
  // identity cannot be resolved by comparing amounts.
  let seen = 0;
  for (const row of originals) {
    if (!row) continue;
    if (String(row.providerTransactionId) === String(tx.providerTransactionId)) { seen++; continue; }
    // A second full same-day match gets its own claim in the graph.
    // Both claims must reach it so neither appears uniquely paid.
    if (row.date === date && hasPostedReceipt(row) && String(row.recurringId) === id
        && offDueBankDescription(row) === bank && lunchMoneyDebitAmount(row.amount) === amount) continue;
    if (row.providerAccountId !== tx.providerAccountId
        || (String(row.recurringId) !== id && offDueBankDescription(row) !== bank)) continue;
    const rivalAmount = lunchMoneyDebitAmount(row.amount);
    if ((!realIsoDay(row.date) || Math.abs(Forecast.diffDays(row.date, date)) <= days)
        && (rivalAmount == null || rivalAmount > 0)) return false;
  }
  return seen === 1;
}

function offDueBillDebit(tx, mapping, amount, plan) {
  if (!mapping?.canonical || atlasAccountRole(mapping) !== 'household-cash'
    || !hasPostedReceipt(tx) || !(Number.isFinite(amount) && amount > 0) || tx.currency !== 'cad'
    || tx.coverageCurrencyConflict || tx.currencySettlementUnconfirmed || tx.isIncome
    || tx.isGroup || tx.parentId != null || tx.splitIdentity || tx.pendingPostedAmbiguous || tx.pendingReplacementHit
    || provedPayerReceiptClaims.has(tx) || transactionIsTransfer(tx)) return false;
  const bank = String(tx.originalName || '').trim();
  if (outgoingETransferDescriptorIdentity(bank)
    || /^(?:SEND\s+E-TFR\s+FEE|(?:INTERAC\s+)?E[-\s]?TRANSFER)(?=$|[^A-Z0-9])/i.test(bank)
    || /^refund$/i.test(String(tx.kind || ''))) return false;
  const receipt = provedPayerStandIn(tx, mapping, plan);
  return !['payment', 'card-payment', 'transfer'].includes(receipt.kindHint)
    && !receipt.cardPaymentIdentity && !receipt.tdCardPaymentIdentity && !receipt.cardPaymentNoteDestination
    && !receipt.cardPaymentDestination && !receipt.internalTransferIdentity;
}

function offDueBankDescription(tx) {
  const name = typeof tx.originalName === 'string' ? tx.originalName.trim().replace(/\s+/g, ' ').toUpperCase() : '';
  // A bare processor descriptor can repeat for unrelated merchants. Full bank
  // descriptors are compared as a whole and never fall back to the payee.
  return name && !/^(?:PAYPAL(?:\s+MSP)?|STRIPE|SQUARE|SHOPIFY|AMAZON PAY)[\s*.-]*$/.test(name) ? name : null;
}

function addClearLinkedCashBillHits(input, rules, billIds, postedIdCount, eventHits) {
  const { plan, transactions, accountMap, transactionWindow: window, preCollapseTransactions } = input;
  // A pending debit, also as the stand-in of the pending pass, may still change or go: it settles nothing here.
  if (input.pendingToo || !preCollapseTransactions || !postedWindowIsComplete(window)
    || !realIsoDay(window.startDate) || !realIsoDay(window.endDate)) return;
  const days = 25;
  const claimed = new Set([...eventHits.values()].flatMap(hits => hits.flatMap(candidateTransactionIds)).map(String));
  for (const rule of rules) {
    if (!ordinaryBillRuleForOwnerWindow(rule, plan, billIds, accountMap)
      || rule.postingDateRule || rules.filter(other => other.eventId === rule.eventId).length !== 1) continue;
    const [link, secondLink] = ruleLunchMoneyRecurringIds(rule);
    if (!link || secondLink || rule[RULE_SET_RECURRING_OWNERS]?.get(link)?.size !== 1) continue;
    const linked = row => String(row.recurringId ?? '') === link || LM_FOUND_ITEM.get(row) === link;
    const nearest = row => {
      if (!realIsoDay(row.date)) return [];
      const occurrences = scheduledEventsOnRange(plan, Forecast.addDays(row.date, -days), Forecast.addDays(row.date, days))
        .filter(event => event.kind === 'bill' && event.id === rule.eventId);
      const distance = event => Math.abs(Forecast.diffDays(row.date, event.date));
      occurrences.sort((a, b) => distance(a) - distance(b));
      return occurrences.length > 1 && distance(occurrences[0]) === distance(occurrences[1]) ? [] : occurrences;
    };
    for (const tx of transactions) {
      if (String(tx.recurringId ?? '') !== link || !hasPostedReceipt(tx)
        || tx.isGroup || tx.isLedgerGroup || tx.parentId != null || tx.splitIdentity) continue;
      const id = String(tx.providerTransactionId);
      const mapping = mappingFor(accountMap, tx.providerAccountId);
      const amount = lunchMoneyDebitAmount(tx.amount);
      const otherChequing = mapping?.canonical?.id !== rule.atlasAccountId;
      const ownChequing = id => ['chequing-a', 'chequing-b'].includes(id) && (accountMap.mappings || []).some(m =>
        m?.canonical?.id === id && atlasAccountRole(m) === 'household-cash');
      // #2724: the explicit, exclusively owned native link can identify a
      // bill paid from the other mapped household chequing account. A name
      // or tag alone cannot establish that exception.
      if (postedIdCount.get(id) !== 1 || claimed.has(id)
        || (otherChequing && (!ownChequing(mapping?.canonical?.id) || !ownChequing(rule.atlasAccountId)))
        || !ruleCurrencyQualified(tx, rule) || !offDueBillDebit(tx, mapping, amount, plan)
        || identityEvidenceExcluded(tx, rule) || aboveRangeIdentityConflict(rule, tx)
        || lastBillVerification(tx.notes) === false
        || (rulePayeePatterns(rule).length && !payeeMatchesRule(tx, rule))) continue;
      const nearby = nearest(tx);
      // The native recurring link identifies a series, not a particular
      // occurrence. Beyond the customary window accept only one scheduled
      // due occurrence in the complete retained reading, never resolve a
      // tie or choose a later occurrence by proximity alone.
      const distant = nearby.length === 0 && !scheduledEventsOnRange(plan, Forecast.addDays(tx.date, -days), Forecast.addDays(tx.date, days))
        .some(event => event.kind === 'bill' && event.id === rule.eventId) && scheduledEventsOnRange(plan, window.startDate, tx.date)
        .filter(event => event.kind === 'bill' && event.id === rule.eventId);
      const due = nearby[0] || (distant?.length === 1 ? distant[0] : null);
      // The incumbent linked-payment path owns the short window, including
      // a debit from either household chequing account. Extend across
      // accounts only beyond that window; leave the older same-account
      // off-due admission unchanged.
      if (!due || due.date === tx.date
        || (otherChequing && Math.abs(Forecast.diffDays(tx.date, due.date)) <= LINKED_BILL_DAYS)
        || tx.date > window.endDate
        || window.startDate > Forecast.addDays(due.date, -days)
        || !(due.amount < 0) || !billDebitWithinRange(rule, amount, due.amount)
        // Paid after payday with more than the plan: the excess belongs to the period it left in, which the existing path keeps.
        || (amount > -due.amount && tx.date > due.date && paydayFromPlan(plan, tx.date) !== paydayFromPlan(plan, due.date))
        || (plan.opening?.representedEvents || []).some(row => row.id === rule.eventId && row.date === due.date)) continue;
      const key = rule.eventId + '@' + due.date;
      if (eventHits.has(key) || rules.some(other => other !== rule && billIds.has(other.eventId)
        && other.direction === 'debit' && payeeMatchesRule(tx, other))) continue;
      const priorLinked = preCollapseTransactions.some(row => linked(row) && row.date < due.date
        && hasPostedReceipt(row) && row.amount > 0 && nearest(row)[0]?.date < due.date);
      const extended = otherChequing || !nearby.length;
      if (!extended && sourceFrequency(plan, rule.eventId) === 'monthly' && !priorLinked) continue;
      if (extended && scheduledEventsOnRange(plan, window.startDate, tx.date)
        .filter(event => event.kind === 'bill' && event.id === rule.eventId
          && !eventHits.has(rule.eventId + '@' + event.date)
          && !(plan.opening?.representedEvents || []).some(row => row.id === rule.eventId && row.date === event.date)).length > 1) continue;
      const crossAccountAnswerId = extended ? CROSS_ACCOUNT_LINKED + crypto.hash('sha256', JSON.stringify([
        rule.eventId, link, rule.atlasAccountId, mapping?.canonical?.id, due.date, amount,
      ])).slice(0, 40) : null;
      if (extended) {
        // Exact amount and earlier native linked payment on the rule's own
        // account. The earlier payment can live in the complete amount
        // history, outside the shorter transaction window. Keep its answer
        // (not its row) in the existing sealed billPieces copy.
        if (amount !== -due.amount) continue;
        const stored = input.billPieces?.get(openAnswerKey(id, crossAccountAnswerId, due.date));
        const prior = new Map();
        for (const row of [...preCollapseTransactions, ...(input.billHistoryTransactions || [])]) {
          if (String(row.recurringId ?? '') !== link || row.date >= due.date || !hasPostedReceipt(row)
            || row.providerTransactionId == null || lunchMoneyDebitAmount(row.amount) !== amount
            || mappingFor(accountMap, row.providerAccountId)?.canonical?.id !== rule.atlasAccountId
            || !offDueBillDebit(row, mappingFor(accountMap, row.providerAccountId), amount, plan)
            || identityEvidenceExcluded(row, rule) || billTieWithdrawn(row)
            || nearest(row)[0]?.date !== row.date) continue;
          prior.set(String(row.providerTransactionId), row);
        }
        const latest = [...prior.values()].map(row => row.date).sort().at(-1);
        if (!(stored?.ids.length === 1 && stored.ids[0] === id && stored.usual === null && stored.paid === null)
          && (!latest || [...prior.values()].filter(row => row.date === latest).length !== 1)) continue;
      }
      // The retained transaction window covers every date the new admission considers.
      const rival = preCollapseTransactions.some(row => {
        if (String(row.providerTransactionId) === id) return false;
        const byPayee = payeeMatchesRule(row, rule);
        if (row.amount < 0 && row.date >= tx.date && row.providerAccountId === tx.providerAccountId) {
          const returned = /^(?:RETURNED ITEM|NSF RETURN|PAD RETURN|PAYMENT RETURNED)(?:\s|$)/i.test(row.originalName || '');
          if (linked(row) || byPayee || (returned && -row.amount === amount)) return true;
        }
        if (!(row.amount > 0) || !(linked(row) || byPayee)) return false; // Of any amount: two parts can have paid it already.
        const [otherDue] = nearest(row);
        return !otherDue || otherDue.date === due.date;
      });
      if (rival) continue;
      eventHits.set(key, [{
        id: rule.eventId, date: due.date, postingDate: tx.date, postingDateRelation: OFF_DUE_BILL_RELATION,
        direction: 'debit', providerTransactionId: tx.providerTransactionId, providerAccountId: tx.providerAccountId,
        payee: tx.payee, identity: ruleIdentityLabel(rule), identityEvidence: 'recurring', amountNotUsed: true,
        observedAmount: amount, atlasAccountId: mapping.canonical.id, settlesWhen: null, sameAccountSplitLegs: false,
        ...(extended ? { crossAccountLinked: crossAccountAnswerId } : {}),
      }]);
      claimed.add(id);
    }
  }
}

// #1705, Rule 17 (Plan #6, ts 1795997037.271599). Add only bounded posted
// claims to the incumbent occurrence graph. A prior receipt must already be
// uniquely tied to this recurring bill. New claims cannot establish history.
// The fallback is for bills using the same-day default. An explicitly
// configured dating, amount or settlement rule keeps its existing authority.
function addOffDueBillHits(input, rules, billIds, postedIdCount, eventHits) {
  const { plan, transactions, accountMap, transactionWindow: window } = input;
  if (!postedWindowIsComplete(window) || !parseIsoDate(window.startDate) || !parseIsoDate(window.endDate)) return;
  const eligibleRules = rules.filter(rule => billIds.has(rule.eventId) && rule.direction === 'debit'
    && rule.atlasAccountId && !rule.postingDateRule && !rule.settlementFrom && !rule.settlesWhen
    && !rule.transactionKind && !rule.sameAccountSplitLegs
    && sourceFrequency(plan, rule.eventId) !== 'once'
    && (ruleLunchMoneyRecurringIds(rule).length || ruleLunchMoneyItemNames(rule).length));
  if (!eligibleRules.length) return;

  const covered = tx => tx.date >= window.startDate && tx.date <= window.endDate && parseIsoDate(tx.date);
  const byId = new Map((transactions || []).filter(tx => hasPostedReceipt(tx) && tx.providerTransactionId != null
    && postedIdCount.get(String(tx.providerTransactionId)) === 1 && covered(tx))
    .map(tx => [String(tx.providerTransactionId), tx]));
  const incumbentHits = [...eventHits.values()];
  const claimed = new Map();
  for (const hits of incumbentHits) {
    for (const hit of hits) for (const id of candidateTransactionIds(hit).map(String)) {
      claimed.set(id, (claimed.get(id) || 0) + 1);
    }
  }

  // Without a prior receipt the only possible paths below are a row
  // link or an explicit bill-paid tie. LM_FOUND_ITEM rows are excluded
  // unconditionally. Keep the input order and run all incumbent gates.
  const explicit = [...byId].filter(([, tx]) => tx.recurringId
    || billPaidNoteNames(tx.notes || tx.note).length === 1);
  const scheduleByPosting = new Map();
  const offDueHits = new Map();
  const nativeKeys = new Set();
  const keysByDebit = new Map();
  for (const rule of eligibleRules) {
    const recurringIds = ruleLunchMoneyRecurringIds(rule);
    const originalPatterns = ruleOriginalNamePatterns(rule);
    const history = [];
    for (const hits of incumbentHits) {
      if (hits.length !== 1 || hits[0].id !== rule.eventId) continue;
      const [hit] = hits;
      const id = String(hit.providerTransactionId);
      const tx = byId.get(id);
      if (!tx || claimed.get(id) !== 1 || hit.aboveRangeTie || aboveRangeIdentityConflict(rule, tx)) continue;
      const item = LM_FOUND_ITEM.get(tx);
      if (!item || rule[RULE_SET_RECURRING_OWNERS]?.get(item)?.size !== 1
        || !recurringIds.includes(item)) continue;
      const description = offDueBankDescription(tx);
      const mapping = mappingFor(accountMap, tx.providerAccountId);
      if (description && ruleCurrencyQualified(tx, rule) && offDueBillDebit(tx, mapping, hit.observedAmount, plan)) {
        history.push({ date: hit.date, postedOn: tx.date, account: tx.providerAccountId, description });
      }
    }

    for (const [id, tx] of history.length ? byId : explicit) {
      if (claimed.has(id) || LM_FOUND_ITEM.has(tx) || LM_MATCHED.has(tx)
        || identityEvidenceExcluded(tx, rule) || aboveRangeIdentityConflict(rule, tx)) continue;
      // A row link may stand on its own corroborating evidence only
      // when there is no inventory to contradict it. A missing, disputed
      // or failed provider match in an actual read keeps its hold.
      const rowLink = tx.recurringId && input.rowLinksOnly === true && paydayBillRule(rule, plan)
        && rule[RULE_SET_RECURRING_OWNERS]?.get(String(tx.recurringId))?.size === 1;
      if (tx.recurringId && !rowLink) continue;
      const exactNote = billPaidTie(tx, [rule]);
      const description = offDueBankDescription(tx);
      const earlier = exactNote ? [] : history.filter(prior => prior.account === tx.providerAccountId
        && prior.description === description && prior.postedOn < tx.date);
      if (!rowLink && !exactNote && (!earlier.length || (originalPatterns.length
        && !originalPatterns.some(pattern => anyIdentityFieldMatches(identityOriginalNameFields(tx), pattern))))) continue;
      const mapping = mappingFor(accountMap, tx.providerAccountId);
      const amount = lunchMoneyDebitAmount(tx.amount);
      if (mapping?.canonical?.id !== rule.atlasAccountId || !ruleCurrencyQualified(tx, rule)
        || !offDueBillDebit(tx, mapping, amount, plan)) continue;

      if (!scheduleByPosting.has(tx.date)) {
        scheduleByPosting.set(tx.date, scheduledEventsOnRange(plan,
          Forecast.addDays(tx.date, -OFF_DUE_BILL_DAYS), Forecast.addDays(tx.date, OFF_DUE_BILL_DAYS)));
      }
      const dates = scheduleByPosting.get(tx.date).filter(occurrence => occurrence.id === rule.eventId);
      if (dates.length !== 1 || dates[0].date === tx.date) continue;
      const [{ date, amount: scheduledAmount }] = dates;
      if (rowLink) {
        if (!paydayBillDebit(tx, date, rule, plan, accountMap, input.preCollapseTransactions, window)) continue;
      } else if (!exactNote && !earlier.some(prior => prior.date < date)) continue;
      const scheduledDebit = Math.abs(Number(scheduledAmount));
      const tiedShort = withKeptNo(input, NOT_TIED, rule.eventId, tx, date, from => shortBillTie(rule, tx, amount, dates[0], null, from));
      if (!Number.isFinite(scheduledDebit) || scheduledDebit === 0
        || !(tiedShort || billDebitWithinRange(rule, amount, scheduledDebit))) continue;

      const key = rule.eventId + '@' + date;
      if (!rowLink && eventHits.get(key)?.some(hit => {
        const incumbent = byId.get(String(hit.providerTransactionId));
        return hit.postingDateRelation === LM_MATCHED_RELATION || (incumbent
          && (recurringIds.includes(incumbent.recurringId) || recurringIds.includes(LM_FOUND_ITEM.get(incumbent))));
      })) nativeKeys.add(key);
      const hits = offDueHits.get(key) || [];
      if (hits.some(hit => String(hit.providerTransactionId) === id)) continue;
      const keys = keysByDebit.get(id) || new Set();
      keys.add(key);
      keysByDebit.set(id, keys);
      hits.push({
        id: rule.eventId,
        date,
        postingDate: tx.date,
        postingDateRelation: OFF_DUE_BILL_RELATION,
        direction: 'debit',
        providerTransactionId: tx.providerTransactionId,
        providerAccountId: tx.providerAccountId,
        payee: tx.payee,
        identity: ruleIdentityLabel(rule),
        amountNotUsed: true,
        observedAmount: amount,
        atlasAccountId: mapping.canonical.id,
        settlesWhen: null,
        sameAccountSplitLegs: false,
        ...(tiedShort ? { tiedShort } : {}),
      });
      offDueHits.set(key, hits);
    }
  }
  // Consider all claims before skipping occurrences with native evidence.
  // A competing claim never displaces a native link or resolves another bill.
  for (const [key, hits] of offDueHits) {
    if (!nativeKeys.has(key)) eventHits.set(key, (eventHits.get(key) || []).concat(hits));
  }
  return new Set([...keysByDebit.values()].filter(keys => keys.size > 1)
    .flatMap(keys => [...keys].filter(key => !nativeKeys.has(key))));
}

// Owner rule 3 (2026-12-16): for established regular bills and subscriptions,
// allow up to two calendar days early or late. Timing alone never proves
// payment: a specific recurring link settles on timing alone, a merchant-only
// match also needs qualifying payment history. Card-minimum and other
// specially-configured rules keep their own authority (excluded in
// ordinaryBillRuleForOwnerWindow). One payment settles at most one
// occurrence; a debit claimed for two occurrences fails closed downstream.
// CORE1-r4 R20 (ROLL1 lead A-2, the E1 family): owner rule 3's two days early or late also covers a plan bill paid by a
// card. One posted whole purchase on the bill's OWN paying card (the rule's account, a card; the plan bill's payingAccount)
// qualifies under the same gates as a household-cash debit (a specific link, or merchant identity with qualifying payment
// history). Without it the early charge leaves the bill Due while the card's repayment already holds the same amount.
function ownerWindowCardBillCharge(tx, mapping, amount, rule, plan) {
  if (!tx || !rule || !mapping?.canonical || !CREDIT_ROLES.has(atlasAccountRole(mapping))
    || mapping.canonical.id !== rule.atlasAccountId) return false;
  const bills = ((plan && plan.bills) || []).filter(row => row && row.id === rule.eventId);
  if (bills.length !== 1 || bills[0].payingAccount !== rule.atlasAccountId) return false;
  return hasPostedReceipt(tx) && tx.pending !== true && Number.isFinite(amount) && amount > 0 && tx.currency === 'cad'
    && !tx.coverageCurrencyConflict && !tx.currencySettlementUnconfirmed && !tx.isIncome && !tx.isGroup && !tx.isLedgerGroup
    && tx.parentId == null && !tx.splitIdentity && !tx.pendingPostedAmbiguous && !tx.pendingReplacementHit
    && !provedPayerReceiptClaims.has(tx) && !transactionIsTransfer(tx) && !/^refund$/i.test(String(tx.kind || ''));
}
// A debit that names its bill (a "bill paid:" note or the bill's own recurring link) and posts more than two days early is
// that bill's payment too: otherwise the same dollars are Other spending now and the bill is still held at its due date.
// Only the very next occurrence, at most EARLY_NAMED_BILL_DAYS ahead, and only when the occurrence before it is itself
// shown paid by another posted debit: a debit that could still be that late payment is left as it is. A payee name alone,
// or a payee's history, keeps the owner's two days.
const EARLY_NAMED_BILL_DAYS = 14;
function earlyNamedBillDate(input, rule, tx, amount, eventHits) {
  const own = scheduledEventsOnRange(input.plan, Forecast.addDays(tx.date, -45), Forecast.addDays(tx.date, 45))
    .filter(row => row.id === rule.eventId && row.kind === 'bill').sort((a, b) => (a.date < b.date ? -1 : 1));
  const next = own.find(row => row.date > tx.date), previous = own.filter(row => row.date <= tx.date).pop();
  if (!next || !previous || Forecast.diffDays(tx.date, next.date) > EARLY_NAMED_BILL_DAYS
    || eventHits.has(rule.eventId + '@' + next.date)) return null;
  const paidBy = eventHits.get(rule.eventId + '@' + previous.date) || [];
  if (paidBy.length === 1 && String(paidBy[0].providerTransactionId) !== String(tx.providerTransactionId)) return next.date;
  const prior = (input.transactions || []).concat(input.billHistoryTransactions || []).some(row => row && hasPostedReceipt(row)
    && String(row.providerTransactionId) !== String(tx.providerTransactionId)
    && String(row.providerAccountId) === String(tx.providerAccountId) && parseIsoDate(row.date)
    && row.date >= Forecast.addDays(previous.date, -EARLY_NAMED_BILL_DAYS) && row.date <= Forecast.addDays(previous.date, OFF_DUE_BILL_DAYS)
    && !identityEvidenceExcluded(row, rule) && transactionIdentityEvidence(row, rule)
    && Math.abs(lunchMoneyDebitAmount(row.amount) - amount) <= Math.abs(amount) / 2);
  return prior ? next.date : null;
}
function addOwnerWindowBillHits(input, rules, billIds, postedIdCount, eventHits) {
  const { plan, transactions, accountMap, transactionWindow: window } = input;
  if (!postedWindowIsComplete(window) || !parseIsoDate(window.startDate) || !parseIsoDate(window.endDate)) return;
  const eligibleRules = rules.filter(rule => ordinaryBillRuleForOwnerWindow(rule, plan, billIds, accountMap));
  if (!eligibleRules.length) return;
  const covered = tx => tx.date >= window.startDate && tx.date <= window.endDate && parseIsoDate(tx.date);
  const byId = new Map((transactions || []).filter(tx => hasPostedReceipt(tx) && tx.providerTransactionId != null
    && postedIdCount.get(String(tx.providerTransactionId)) === 1 && covered(tx))
    .map(tx => [String(tx.providerTransactionId), tx]));
  const claimed = new Map();
  for (const hits of eventHits.values()) {
    for (const hit of hits) for (const id of candidateTransactionIds(hit).map(String)) {
      claimed.set(id, (claimed.get(id) || 0) + 1);
    }
  }
  const ownerHits = new Map();
  const keysByDebit = new Map();
  for (const rule of eligibleRules) {
    // Use the incumbent matcher in observation order, after the same
    // unique posted ID and window gates. No eligible row means no scan.
    if (!byId.size) continue;
    for (const [tx, tier] of passIdentities(billPass.window, rule)) {
      const id = String(tx.providerTransactionId);
      if (byId.get(id) !== tx || claimed.has(id)) continue;
      if (tx.pendingReplacementHit || tx.pendingPostedAmbiguous) continue;
      const mapping = mappingFor(accountMap, tx.providerAccountId);
      if (!mapping?.canonical || !ruleAccountAccepts(rule, mapping.canonical.id, tx, plan) || !(rule.atlasAccountId || billPieceLinked(rule, tx))) continue;
      if (!ruleCurrencyQualified(tx, rule) || identityEvidenceExcluded(tx, rule)) continue;
      if (billLinkShared(rule, tx, plan)) continue;
      const noteRank = exactLinkedBillNoteRank(rule, tx, plan, rules);
      if (noteRank == null || noteRank > 0 && input.pendingToo && !(input.preCollapseTransactions || []).some(row =>
        String(row?.providerTransactionId) === id && hasPostedReceipt(row))) continue;
      const amount = lunchMoneyDebitAmount(tx.amount);
      if (!offDueBillDebit(tx, mapping, amount, plan) && !ownerWindowCardBillCharge(tx, mapping, amount, rule, plan)) continue;
      const dates = scheduledEventsOnRange(plan,
        Forecast.addDays(tx.date, -OFF_DUE_BILL_DAYS), Forecast.addDays(tx.date, OFF_DUE_BILL_DAYS))
        .filter(occurrence => occurrence.id === rule.eventId && occurrence.date !== tx.date);
      const specificLink = billSpecificLinkForRule(tx, rule), tied = billPieceLinked(rule, tx);
      const stored = storedBillPiece(input, rule, tx);
      if (!dates.length && stored) dates.push(...scheduledOccurrence(plan, rule.eventId, stored.date));
      if (!dates.length) {
        // D136: a linked piece further from the due day counts to the same bill while the pieces stay within the plan. One known by
        // its shop only does so (D148) when it completes the plan exactly, for a bill usually paid in pieces or within three days.
        const event = withKeptNo(input, OTHER_DAY, rule.eventId, tx, nearestOccurrence(input, rule, tx.date)?.date, from => {
          const pieces = billPieces(from, rule, tx), off = pieces.event ? Math.abs(Forecast.diffDays(tx.date, pieces.event.date)) : 0;
          return ((tied && off && off <= LINKED_BILL_DAYS)
            || ((pieces.usual || pieces.onTime) && pieces.total <= Math.abs(pieces.event.amount) + BILL_SETTLE_ROUNDING
              && (specificLink || (pieces.exact && pieces.rows.some(row => row.id === id) && (pieces.usual || off <= 3))))) && pieces.event;
        });
        if (event) dates.push(event);
      }
      const early = dates.length || !specificLink ? null : earlyNamedBillDate(input, rule, tx, amount, eventHits);
      if (dates.length !== 1 && !early) continue;
      const date = early || dates[0].date;
      const key = rule.eventId + '@' + date;
      // Owner rule 1 (BP3): an occurrence already claimed only by merchant-only
      // debits still admits one specifically linked debit within +/-2d; the
      // linked-wins classification then settles it and the merchant debit
      // stays ordinary spending. Any other existing claim keeps it out.
      const scheduled = scheduledOccurrence(plan, rule.eventId, date);
      if (scheduled.length !== 1) continue;
      const scheduledAmount = scheduled[0].amount;
      if (noteRank > 0 && (!(Forecast.diffDays(date, tx.date) > 0) || !specificLink)) continue;
      const recentPaid = billRecentPaidIfShort(input, rules, rule, tx, amount, scheduledAmount, date);
      const tiedShort = withKeptNo(input, NOT_TIED, rule.eventId, tx, date, from => shortBillTie(rule, tx, amount, scheduled[0], recentPaid, from));
      // D126: another payment joins the short ones already there (classifyOccurrenceHits says which are the bill).
      if (eventHits.has(key) && !eventHits.get(key).every(hit => hit && hit.tiedShort) && !(specificLink
        && eventHits.get(key).every(hit => hit && billMerchantEvidenceTier(hit.identityEvidence)))) continue;
      if (noteRank > 0 && !tiedShort && !billDebitWithinRange(rule, amount, scheduledAmount, recentPaid)) continue;
      if (!tiedShort && !billDebitAmountConsistent(rule, amount, scheduledAmount, { tx, plan, mapping, native: true }, recentPaid)) continue;
      const merchantTier = billMerchantEvidenceTier(tier);
      if (merchantTier && !specificLink
        && (!withKeptNo(input, SISTER, rule.eventId, tx, date, from => !billCandidateConflicts(from, rules, billIds, rule, tx, amount, date, scheduledAmount, recentPaid))
          || !(tiedShort || qualifyingBillPaymentHistory(input, rules, rule, tx, scheduledAmount, date)))) continue;
      const hits = ownerHits.get(key) || [];
      if (hits.some(hit => String(hit.providerTransactionId) === id)) continue;
      const keys = keysByDebit.get(id) || new Set();
      keys.add(key);
      keysByDebit.set(id, keys);
      hits.push({
        [LINKED_NOTE_RANK]: noteRank,
        id: rule.eventId,
        date,
        postingDate: tx.date,
        postingDateRelation: OFF_DUE_BILL_RELATION,
        direction: 'debit',
        providerTransactionId: tx.providerTransactionId,
        providerAccountId: tx.providerAccountId,
        payee: tx.payee,
        identity: ruleIdentityLabel(rule),
        identityEvidence: merchantTier && specificLink ? 'recurring' : tier,
        amountNotUsed: true,
        observedAmount: amount,
        atlasAccountId: mapping.canonical.id,
        settlesWhen: null,
        sameAccountSplitLegs: false,
        ...(early ? { paidEarly: true } : {}),
        ...(tiedShort ? { tiedShort } : !billDebitWithinRange(rule, amount, scheduledAmount, recentPaid) ? { aboveRangeTie: true } : {}),
      });
      ownerHits.set(key, hits);
    }
  }
  for (const [key, hits] of ownerHits) {
    // A weaker note rank cannot displace a stronger receipt merely
    // by being nearer. Among equally strong candidates retain the
    // incumbent near-date precedence for whole payments.
    const incumbent = eventHits.get(key) || [];
    const best = Math.min(...hits.map(hit => hit[LINKED_NOTE_RANK] ?? 0), ...incumbent.map(() => 0));
    const strongest = hits.filter(hit => (hit[LINKED_NOTE_RANK] ?? 0) === best);
    const near = strongest.filter(hit => Math.abs(Forecast.diffDays(hit.postingDate, hit.date)) <= OFF_DUE_BILL_DAYS);
    const eligible = near.some(hit => !hit.tiedShort) ? near : strongest;
    eventHits.set(key, incumbent.concat(eligible));
  }
  return new Set([...keysByDebit.values()].filter(keys => keys.size > 1)
    .flatMap(keys => [...keys]));
}

// CORE1-r4 R2, B4 (Manual p.28, subscriptions): a planned monthly bill that is charged to a card can post days after its
// usual date. One bounded claim links that one card charge to its one occurrence, so the charge counts once, in Bills,
// and never in a Budget row. Every condition below must hold; otherwise nothing is claimed (the incumbent result stands):
//  - rule: an ordinary debit bill rule (ordinaryBillRuleForOwnerWindow), not once-off; exactly one plan bill with that id,
//    monthly, positive amount; the bill's payingAccount is the rule's account and that account maps to a card;
//  - posting: posted (never pending), one provider id, inside a complete observation window, on that card, in CAD, one
//    whole debit (no split, group, transfer, income or refund) that no occurrence has claimed;
//  - recurring evidence: the row's own recurring_id is one of the rule's Lunch Money recurring ids, owned by that rule alone;
//  - payee: the rule's payee or original-name pattern matches the row's payee or bank description;
//  - amount: exactly the occurrence's scheduled amount (identity epsilon);
//  - date: 1 to CARD_PAID_LATE_BILL_DAYS days after exactly one scheduled occurrence that has no claim yet, before the next
//    occurrence, and the observation window starts on or before the occurrence date;
//  - uniqueness: no other row on that card from the occurrence date to the next occurrence carries the same recurring item
//    or matches the payee (pending rows included); one posting settles one occurrence.
// The claim is an ordinary represented-bill hit: downstream paid, release and protection rules are unchanged.
const CARD_PAID_LATE_BILL_DAYS = 14;
function addCardPaidLateBillHits(input, rules, billIds, postedIdCount, eventHits) {
  const { plan, transactions, accountMap, transactionWindow: window } = input;
  if (!plan || !postedWindowIsComplete(window) || !parseIsoDate(window.startDate) || !parseIsoDate(window.endDate)) return;
  const cardBill = rule => {
    const rows = (plan.bills || []).filter(row => row && row.id === rule.eventId);
    return rows.length === 1 && rows[0].frequency === 'monthly' && Number.isFinite(rows[0].amount) && rows[0].amount > 0
      && rows[0].payingAccount === rule.atlasAccountId ? rows[0] : null;
  };
  const eligibleRules = rules.filter(rule => ordinaryBillRuleForOwnerWindow(rule, plan, billIds, accountMap)
    && rule.atlasAccountId && ruleLunchMoneyRecurringIds(rule).length && cardBill(rule));
  if (!eligibleRules.length) return;
  const originals = input.preCollapseTransactions || transactions || [];
  const claimed = new Set();
  for (const hits of eventHits.values()) for (const hit of hits) for (const id of candidateTransactionIds(hit).map(String)) claimed.add(id);
  const payeeMatches = (row, rule) => {
    const patterns = rulePayeePatterns(rule).concat(ruleOriginalNamePatterns(rule));
    const bank = offDueBankDescription(row);
    return patterns.length > 0 && patterns.some(pattern => anyIdentityFieldMatches(identityPayeeFields(row), pattern)
      || anyIdentityFieldMatches(identityOriginalNameFields(row).concat(bank ? [bank] : []), pattern));
  };
  const lateHits = new Map();
  const keysByDebit = new Map();
  for (const rule of eligibleRules) {
    const recurringIds = ruleLunchMoneyRecurringIds(rule);
    for (const tx of transactions || []) {
      if (!tx || !hasPostedReceipt(tx) || tx.pending === true || tx.providerTransactionId == null) continue;
      const link = tx.recurringId == null ? '' : String(tx.recurringId).trim();
      if (!link || !recurringIds.includes(link) || rule[RULE_SET_RECURRING_OWNERS]?.get(link)?.size !== 1
        || LM_FOUND_AMBIGUOUS.has(tx) || (LM_FOUND_ITEM.has(tx) && LM_FOUND_ITEM.get(tx) !== link)) continue;
      const id = String(tx.providerTransactionId);
      if (postedIdCount.get(id) !== 1 || claimed.has(id) || !realIsoDay(tx.date)
        || tx.date < window.startDate || tx.date > window.endDate) continue;
      const mapping = mappingFor(accountMap, tx.providerAccountId);
      if (!mapping?.canonical || mapping.canonical.id !== rule.atlasAccountId
        || !CREDIT_ROLES.has(atlasAccountRole(mapping))) continue;
      const amount = lunchMoneyDebitAmount(tx.amount);
      if (!(Number.isFinite(amount) && amount > 0) || tx.currency !== 'cad' || tx.coverageCurrencyConflict
        || tx.currencySettlementUnconfirmed || tx.isIncome || tx.isGroup || tx.isLedgerGroup || tx.parentId != null
        || tx.splitIdentity || tx.pendingPostedAmbiguous || tx.pendingReplacementHit || transactionIsTransfer(tx)
        || /^refund$/i.test(String(tx.kind || ''))) continue;
      if (!ruleCurrencyQualified(tx, rule) || identityEvidenceExcluded(tx, rule) || aboveRangeIdentityConflict(rule, tx)
        || !payeeMatches(tx, rule)) continue;
      const earlier = scheduledEventsOnRange(plan, Forecast.addDays(tx.date, -CARD_PAID_LATE_BILL_DAYS), Forecast.addDays(tx.date, -1))
        .filter(row => row.id === rule.eventId && row.kind === 'bill');
      if (earlier.length !== 1) continue;
      const date = earlier[0].date;
      const key = rule.eventId + '@' + date;
      if (eventHits.has(key) || date < window.startDate) continue;
      const next = scheduledEventsOnRange(plan, Forecast.addDays(date, 1), Forecast.addDays(date, 62))
        .filter(row => row.id === rule.eventId && row.kind === 'bill').map(row => row.date).sort()[0];
      if (!next || next <= tx.date) continue;
      const scheduled = scheduledOccurrence(plan, rule.eventId, date);
      if (scheduled.length !== 1 || !Number.isFinite(scheduled[0].amount) || !(scheduled[0].amount < 0)
        || Math.abs(amount + scheduled[0].amount) > IDENTITY_AMOUNT_EPSILON) continue;
      const rival = originals.some(row => row && String(row.providerTransactionId) !== id
        && row.providerAccountId === tx.providerAccountId
        && (!realIsoDay(row.date) || (row.date >= date && row.date < next))
        && (String(row.recurringId ?? '').trim() === link || payeeMatches(row, rule)));
      if (rival) continue;
      const hits = lateHits.get(key) || [];
      if (hits.some(hit => String(hit.providerTransactionId) === id)) continue;
      const keys = keysByDebit.get(id) || new Set();
      keys.add(key);
      keysByDebit.set(id, keys);
      hits.push({
        id: rule.eventId,
        date,
        postingDate: tx.date,
        postingDateRelation: OFF_DUE_BILL_RELATION,
        direction: 'debit',
        providerTransactionId: tx.providerTransactionId,
        providerAccountId: tx.providerAccountId,
        payee: tx.payee,
        identity: ruleIdentityLabel(rule),
        identityEvidence: 'recurring',
        amountNotUsed: true,
        observedAmount: amount,
        atlasAccountId: mapping.canonical.id,
        settlesWhen: null,
        sameAccountSplitLegs: false,
      });
      lateHits.set(key, hits);
    }
  }
  // One posting settles one occurrence: a posting claimed for two occurrences claims neither, and an occurrence with two
  // postings is left to the incumbent ambiguity rules (both claims reach it, so neither reads uniquely paid).
  for (const [key, hits] of lateHits) {
    const single = hits.filter(hit => keysByDebit.get(String(hit.providerTransactionId))?.size === 1);
    if (single.length) eventHits.set(key, single);
  }
}

// CORE1-r4 R4, B4 (tech lead, B4C): the bill's own reviewed Lunch Money recurring item settles it. A posted row that
// carries the rule's recurring id, that Lunch Money's reviewed item lists as its one found transaction for one matched
// occurrence, and that is marked bill verified, settles that occurrence: whatever the posting date or the paying account.
// Lunch Money's pairing (expected dates not missing, paired with found transactions in date order, as stampLunchMoneyMatched
// reads it) names the occurrence; Atlas never picks one by date. Every condition below must hold, or nothing is claimed:
//  - rule: an ordinary debit bill rule (ordinaryBillRuleForOwnerWindow) naming one Lunch Money recurring id, owned by that
//    rule alone; exactly one plan bill with that id, positive amount;
//  - read: the recurring read is complete (no pagination doubt), the item is listed once and reviewed, its expected,
//    missing and found lists are well formed, and the found count equals the matched-date count;
//  - posting: posted (never pending), one provider id, inside a complete observation window, on a mapped household
//    account, in CAD, one whole debit (no split, group, transfer, income or refund) that no occurrence has claimed; its own
//    recurring_id is the item, and the item's found list names it once (LM_FOUND_ITEM, not ambiguous);
//  - marker: the row reads bill verified (its last note marker, or the exact tag on a posted debit), as published;
//  - occurrence: the matched date paired with this row is exactly one scheduled occurrence of the bill, inside the
//    window, with no claim yet; the amount is exactly that occurrence's scheduled amount (identity epsilon);
//  - uniqueness: no other posted row carries the item or is listed under it. A pending row is never tied from the item
//    side (lead 13), so the pending copy of the same charge is neither a claim nor a rival.
// The claim is an ordinary represented-bill hit: downstream paid, release and protection rules are unchanged.
// Marks the hit (never serialised: a symbol) so the packet pass can give the claimed payment's pending copy its treatment.
const RECURRING_VERIFIED_BILL = Symbol('atlas.recurringVerifiedBill');
function addRecurringVerifiedBillHits(input, rules, billIds, postedIdCount, eventHits) {
  const { plan, transactions, accountMap, transactionWindow: window } = input;
  const read = input.recurringItems?.status === 'read' ? input.recurringItems.read : null;
  if (!plan || !read || !Array.isArray(read.items) || read.unexpectedPaginationEvidence !== false
    || !postedWindowIsComplete(window) || !parseIsoDate(window.startDate) || !parseIsoDate(window.endDate)) return;
  const isDate = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
  const claimed = new Set();
  for (const hits of eventHits.values()) for (const hit of hits) for (const id of candidateTransactionIds(hit).map(String)) claimed.add(id);
  const originals = input.preCollapseTransactions || transactions || [];
  const keysByDebit = new Map();
  const found = new Map();
  for (const rule of rules) {
    if (!ordinaryBillRuleForOwnerWindow(rule, plan, billIds, accountMap)) continue;
    const ids = ruleLunchMoneyRecurringIds(rule);
    if (ids.length !== 1 || rule[RULE_SET_RECURRING_OWNERS]?.get(ids[0])?.size !== 1) continue;
    const link = ids[0];
    const bills = (plan.bills || []).filter(row => row && row.id === rule.eventId);
    if (bills.length !== 1 || !Number.isFinite(bills[0].amount) || !(bills[0].amount > 0)) continue;
    const items = read.items.filter(item => item && String(item.providerId) === link);
    if (items.length !== 1 || items[0].status !== 'reviewed') continue;
    const m = items[0].matches;
    if (!m || !Array.isArray(m.expectedOccurrenceDates) || !Array.isArray(m.missingTransactionDates)
      || !Array.isArray(m.foundTransactions)) continue;
    const expected = m.expectedOccurrenceDates, missing = m.missingTransactionDates;
    if (!expected.every(isDate) || !missing.every(isDate) || new Set(expected).size !== expected.length
      || new Set(missing).size !== missing.length || !missing.every(d => expected.includes(d))) continue;
    const matched = expected.filter(d => !missing.includes(d)).sort();
    const list = m.foundTransactions;
    if (!list.every(f => f && f.transactionId != null && isDate(f.date)) || list.length !== matched.length
      || new Set(list.map(f => String(f.transactionId))).size !== list.length) continue;
    const paired = list.slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    for (let i = 0; i < paired.length; i++) {
      const id = String(paired[i].transactionId);
      const date = matched[i];
      const tx = (transactions || []).find(row => row && String(row.providerTransactionId) === id);
      if (!tx || !hasPostedReceipt(tx) || tx.pending === true || postedIdCount.get(id) !== 1 || claimed.has(id)
        || !realIsoDay(tx.date) || tx.date < window.startDate || tx.date > window.endDate) continue;
      if (String(tx.recurringId ?? '').trim() !== link || LM_FOUND_AMBIGUOUS.has(tx) || LM_FOUND_ITEM.get(tx) !== link) continue;
      const mapping = mappingFor(accountMap, tx.providerAccountId);
      const role = mapping?.canonical ? atlasAccountRole(mapping) : null;
      if (!role || role === 'unmapped' || role === 'household-external' || role === 'external') continue;
      const amount = lunchMoneyDebitAmount(tx.amount);
      if (!(Number.isFinite(amount) && amount > 0) || tx.currency !== 'cad' || tx.coverageCurrencyConflict
        || tx.currencySettlementUnconfirmed || tx.isIncome || tx.isGroup || tx.isLedgerGroup || tx.parentId != null
        || tx.splitIdentity || tx.pendingPostedAmbiguous || transactionIsTransfer(tx)
        || /^refund$/i.test(String(tx.kind || ''))) continue;
      const verified = lastBillVerification(tx.notes || tx.note)
        ?? (tx.savingsPostingEvidence === 'posted' && exactBillVerifiedTag(tx.tags));
      if (verified !== true || !ruleCurrencyQualified(tx, rule) || identityEvidenceExcluded(tx, rule)
        || aboveRangeIdentityConflict(rule, tx)) continue;
      const key = rule.eventId + '@' + date;
      if (eventHits.has(key) || date < window.startDate || date > window.endDate) continue;
      const scheduled = scheduledOccurrence(plan, rule.eventId, date);
      if (scheduled.length !== 1 || !Number.isFinite(scheduled[0].amount) || !(scheduled[0].amount < 0)
        || Math.abs(amount + scheduled[0].amount) > IDENTITY_AMOUNT_EPSILON) continue;
      const rival = originals.some(row => row && row.pending !== true && String(row.providerTransactionId) !== id
        && (String(row.recurringId ?? '').trim() === link || LM_FOUND_ITEM.get(row) === link || LM_FOUND_AMBIGUOUS.has(row)
          && String(row.recurringId ?? '').trim() === link));
      if (rival) continue;
      const keys = keysByDebit.get(id) || new Set();
      keys.add(key);
      keysByDebit.set(id, keys);
      found.set(key, {
        [RECURRING_VERIFIED_BILL]: true,
        id: rule.eventId,
        date,
        postingDate: tx.date,
        postingDateRelation: OFF_DUE_BILL_RELATION,
        direction: 'debit',
        providerTransactionId: tx.providerTransactionId,
        providerAccountId: tx.providerAccountId,
        payee: tx.payee,
        identity: ruleIdentityLabel(rule),
        identityEvidence: 'recurring',
        amountNotUsed: true,
        observedAmount: amount,
        atlasAccountId: mapping.canonical.id,
        settlesWhen: null,
        sameAccountSplitLegs: false,
      });
    }
  }
  // One posting settles one occurrence.
  for (const [key, hit] of found) {
    if (keysByDebit.get(String(hit.providerTransactionId))?.size === 1) eventHits.set(key, [hit]);
  }
}

// A posted card charge can settle a plan bill if the charge is
// linked to the bill’s recurring item or is marked bill verified
// with a matching payee. A pending twin contributes nothing.
// The posted charge settles the identified plan bill in Bills.
// as that bill. The charge stays in that card's Spent (where paying the card back is tracked) and, being a card-paid bill,
// is one of the card's charges already counted above, so the Credit deduction does not deduct it again, and it leaves
// Other spending: one deduction, in Bills. Identification is ANY ONE of:
//  (A) ledger link: the row's own recurring_id, or the one item whose complete read lists it (LM_FOUND_ITEM), is one of
//      the rule's Lunch Money recurring ids, owned by that rule alone, never listed ambiguously; both, when present, agree;
//  (B) bill verified (the row's last note marker, or the exact tag on a posted row) with the rule's own payee pattern
//      matching the row's payee;
//  (C) on a card only: the rule's own payee pattern matching the row's payee, within the occurrence's period, with one
//      occurrence and no rival (the owner's third tie; it supersedes "a payee pattern alone is never the tie" for this
//      claim only, and only with every condition below: never a payee alone).
// Every condition below must hold, or nothing is claimed (the incumbent result stands):
//  - rule: an ordinary debit bill rule (ordinaryBillRuleForOwnerWindow); exactly one plan bill with that id, positive amount;
//  - posting: posted (never pending: a pending-only charge never pays a bill), one provider id, inside a complete
//    observation window, unclaimed, in CAD, one whole debit (no split, group, transfer, income or refund);
//  - account: a card (revolving-credit) only: the owner's rule is for bills paid with the credit card. A cash-account
//    debit is left to the incumbent ties (marking it paid here would raise the payday remainder: guard 4). For (B) and (C)
//    the account is the rule's own account when the rule names one;
//  - no "bill not verified": a row whose last marker withdraws verification is never claimed by any tie;
//  - no other bill's item: a row linked to an item that a rule of another bill names is never claimed here;
//  - amount: exactly the occurrence's scheduled amount (identity epsilon);
//  - period (Q3): the occurrence is the latest scheduled bill date on or before the posting date, the next occurrence is
//    after the posting date, the occurrence is inside the observation window, and it has no claim yet;
//  - no rival: no other row (pending included, any account) dated in [occurrence, next occurrence) matches the rule's
//    payee or carries the rule's link, apart from at most one pending twin of this same charge (same account, date and
//    amount); one posting settles one occurrence.
// The claim is an ordinary represented-bill hit marked RECURRING_VERIFIED_BILL, so its one same-day pending twin is the
// payment's pending copy (pendingBillCopy: counted nowhere). Paid, minimum, release and protection rules are unchanged:
// nothing here releases a minimum, cash or a sweep.
function addPostedBillChargeHits(input, rules, billIds, postedIdCount, eventHits) {
  const { plan, transactions, accountMap, transactionWindow: window } = input;
  if (!plan || !postedWindowIsComplete(window) || !parseIsoDate(window.startDate) || !parseIsoDate(window.endDate)) return;
  const claimed = new Set();
  for (const hits of eventHits.values()) for (const hit of hits) for (const id of candidateTransactionIds(hit).map(String)) claimed.add(id);
  const originals = input.preCollapseTransactions || transactions || [];
  const rowLinks = row => {
    const own = row && row.recurringId != null ? String(row.recurringId).trim() : '';
    const listed = row && LM_FOUND_ITEM.has(row) ? String(LM_FOUND_ITEM.get(row)) : '';
    return [own, listed].filter(Boolean);
  };
  const namedByRules = new Map();
  for (const rule of rules) for (const id of ruleLunchMoneyRecurringIds(rule)) {
    const owners = namedByRules.get(id) || new Set();
    owners.add(rule);
    namedByRules.set(id, owners);
  }
  const payeeOf = (row, rule) => {
    const patterns = rulePayeePatterns(rule);
    return patterns.length > 0 && patterns.some(pattern => anyIdentityFieldMatches(identityPayeeFields(row), pattern, rulePayeeMatchMode(rule)));
  };
  const payeeBroad = (row, rule) => {
    const patterns = rulePayeePatterns(rule).concat(ruleOriginalNamePatterns(rule));
    const bank = offDueBankDescription(row);
    return patterns.length > 0 && patterns.some(pattern => anyIdentityFieldMatches(identityPayeeFields(row), pattern)
      || anyIdentityFieldMatches(identityOriginalNameFields(row).concat(bank ? [bank] : []), pattern));
  };
  // CORE1-r4 R10 (tech lead rule): the fields tie (B) also reads, bill verified only.
  const itemRead = input.recurringItems && input.recurringItems.status === 'read' && input.recurringItems.read
    && Array.isArray(input.recurringItems.read.items) && input.recurringItems.read.unexpectedPaginationEvidence === false
    ? input.recurringItems.read.items : [];
  const itemNames = link => itemRead.filter(item => item && item.status === 'reviewed' && String(item.providerId) === link)
    .flatMap(item => [item.overrides && item.overrides.payee, item.criteria && item.criteria.payee])
    .filter(value => typeof value === 'string' && value.trim());
  const verifiedFields = row => [].concat(identityOriginalNameFields(row), [offDueBankDescription(row)],
    rowLinks(row).flatMap(itemNames), [row.notes || row.note]).filter(value => typeof value === 'string' && value.trim());
  const verifiedMatch = (row, rule) => rulePayeePatterns(rule).some(pattern =>
    anyIdentityFieldMatches(verifiedFields(row), pattern, rulePayeeMatchMode(rule)));
  // The posting and account conditions, which are the same for every rule.
  let charges = null;
  const cardCharges = () => charges || (charges = (transactions || []).flatMap(tx => {
    if (!tx || !hasPostedReceipt(tx) || tx.pending === true || tx.providerTransactionId == null) return [];
    const id = String(tx.providerTransactionId);
    if (postedIdCount.get(id) !== 1 || claimed.has(id) || !realIsoDay(tx.date)
      || tx.date < window.startDate || tx.date > window.endDate) return [];
    const mapping = mappingFor(accountMap, tx.providerAccountId);
    const role = mapping?.canonical ? atlasAccountRole(mapping) : null;
    if (!CREDIT_ROLES.has(role)) return [];
    const amount = lunchMoneyDebitAmount(tx.amount);
    if (!(Number.isFinite(amount) && amount > 0) || tx.currency !== 'cad' || tx.coverageCurrencyConflict
      || tx.currencySettlementUnconfirmed || tx.isIncome || tx.isGroup || tx.isLedgerGroup || tx.parentId != null
      || tx.splitIdentity || tx.pendingPostedAmbiguous || tx.pendingReplacementHit || transactionIsTransfer(tx)
      || /^refund$/i.test(String(tx.kind || ''))) return [];
    const marker = lastBillVerification(tx.notes || tx.note);
    return marker === false ? [] : [{ tx, id, mapping, amount, marker, links: rowLinks(tx) }];
  }));
  const found = new Map();
  const keysByDebit = new Map();
  for (const rule of rules) {
    if (!ordinaryBillRuleForOwnerWindow(rule, plan, billIds, accountMap)) continue;
    const bills = (plan.bills || []).filter(row => row && row.id === rule.eventId);
    if (bills.length !== 1 || !Number.isFinite(bills[0].amount) || !(bills[0].amount > 0)) continue;
    const ids = ruleLunchMoneyRecurringIds(rule);
    for (const { tx, id, mapping, amount, marker, links } of cardCharges()) {
      // A link to an item that a rule of ANOTHER bill names: this row may be that bill's, never claimed here.
      if (links.some(link => [...(namedByRules.get(link) || [])].some(other => other.eventId !== rule.eventId))) continue;
      const own = tx.recurringId != null ? String(tx.recurringId).trim() : '';
      const listed = LM_FOUND_ITEM.has(tx) ? String(LM_FOUND_ITEM.get(tx)) : '';
      const tieA = links.length > 0 && !(own && listed && own !== listed) && !LM_FOUND_AMBIGUOUS.has(tx)
        && links.every(link => ids.includes(link) && rule[RULE_SET_RECURRING_OWNERS]?.get(link)?.size === 1);
      const onRuleAccount = !rule.atlasAccountId || mapping.canonical.id === rule.atlasAccountId;
      const verified = marker === true || (tx.savingsPostingEvidence === 'posted' && exactBillVerifiedTag(tx.tags));
      const tieB = !tieA && onRuleAccount && verified && (payeeOf(tx, rule) || verifiedMatch(tx, rule));
      const tieC = !tieA && !tieB && onRuleAccount && payeeOf(tx, rule);
      if (!tieA && !tieB && !tieC) continue;
      const unownedLink = tieB && !ids.length && links.length > 0 && !LM_FOUND_AMBIGUOUS.has(tx) && !(own && listed && own !== listed)
        && links.every(link => !namedByRules.has(link)
          && itemRead.some(item => item && item.status === 'reviewed' && String(item.providerId) === link));
      if (!ruleCurrencyQualified(tx, rule) || identityEvidenceExcluded(tx, rule)
        || aboveRangeIdentityConflict(rule, unownedLink ? { ...tx, recurringId: null } : tx)) continue;
      const earlier = scheduledEventsOnRange(plan, Forecast.addDays(tx.date, -62), tx.date)
        .filter(row => row.id === rule.eventId && row.kind === 'bill').map(row => row.date).sort();
      if (!earlier.length) continue;
      const date = earlier[earlier.length - 1];
      const key = rule.eventId + '@' + date;
      if (eventHits.has(key) || date < window.startDate) continue;
      const next = scheduledEventsOnRange(plan, Forecast.addDays(date, 1), Forecast.addDays(date, 62))
        .filter(row => row.id === rule.eventId && row.kind === 'bill').map(row => row.date).sort()[0];
      if (!next || next <= tx.date) continue;
      const scheduled = scheduledOccurrence(plan, rule.eventId, date);
      if (scheduled.length !== 1 || !Number.isFinite(scheduled[0].amount) || !(scheduled[0].amount < 0)
        || Math.abs(amount + scheduled[0].amount) > IDENTITY_AMOUNT_EPSILON) continue;
      const inPeriod = row => !realIsoDay(row.date) || (row.date >= date && row.date < next);
      const related = row => payeeBroad(row, rule) || rowLinks(row).some(link => ids.includes(link))
        || (row.recurringId != null && ids.includes(String(row.recurringId).trim()));
      const others = originals.filter(row => row && row !== tx && String(row.providerTransactionId) !== id
        && inPeriod(row) && related(row));
      const twin = row => row.pending === true && row.providerAccountId === tx.providerAccountId && row.date === tx.date
        && Math.abs(Math.abs(Number(lunchMoneyDebitAmount(row.amount))) - amount) <= IDENTITY_AMOUNT_EPSILON;
      const twins = others.filter(twin);
      if (twins.length > 1 || others.length !== twins.length) continue;
      const keys = keysByDebit.get(id) || new Set();
      keys.add(key);
      keysByDebit.set(id, keys);
      // Two rules of the same bill reaching the same posting for the same occurrence are one claim, not two.
      if (found.has(key)) { if (String(found.get(key)?.providerTransactionId) !== id) found.set(key, null); continue; }
      found.set(key, {
        [RECURRING_VERIFIED_BILL]: true,
        id: rule.eventId,
        date,
        postingDate: tx.date,
        postingDateRelation: OFF_DUE_BILL_RELATION,
        direction: 'debit',
        providerTransactionId: tx.providerTransactionId,
        providerAccountId: tx.providerAccountId,
        payee: tx.payee,
        identity: ruleIdentityLabel(rule),
        identityEvidence: tieA ? 'recurring' : 'payee',
        amountNotUsed: true,
        observedAmount: amount,
        atlasAccountId: mapping.canonical.id,
        settlesWhen: null,
        sameAccountSplitLegs: false,
      });
    }
  }
  // One posting settles one occurrence; an occurrence two postings qualify for is claimed by neither.
  for (const [key, hit] of found) {
    if (hit && keysByDebit.get(String(hit.providerTransactionId))?.size === 1) eventHits.set(key, [hit]);
  }
}

// A posted charge settles a plan bill
// paid by a card when ALL hold, and only when exactly one plan bill and exactly one such charge qualify (else nothing):
//  - it is on the plan bill's payingAccount, and that account maps to a card (revolving credit);
//  - it falls in the bill's period: the bill's latest scheduled date on or before the posting date, the next one after it;
//  - its amount is the occurrence's exactly (CAD, an ordinary debit: never a transfer, refund, group, split or credit);
//  - it is bill verified (marker or the exact tag) OR linked to a Lunch Money recurring item (its own link or the item's found
//    list, agreeing; never an item an identity rule of another bill names, nor, when the bill's own rules name items, any other);
//  - its payee or its bank text (spaces removed) contains the FIRST word of the plan label, case-insensitive.
// "Exactly one plan bill": every plan bill paid by that card whose label's first word the charge carries counts, whatever its
// amount, so two such bills claim nothing. "Exactly one charge": two qualifying postings for one occurrence claim nothing. A
// pending row counts nowhere (its posted twin is the charge). An occurrence another tie already settled is left as it is.
function addFirstWordCardBillHits(input, rules, billIds, postedIdCount, eventHits) {
  const { plan, transactions, accountMap, transactionWindow: window } = input;
  if (!plan || !Array.isArray(plan.bills) || !postedWindowIsComplete(window)
    || !parseIsoDate(window.startDate) || !parseIsoDate(window.endDate)) return;
  const claimed = new Set();
  for (const hits of eventHits.values()) for (const hit of hits) for (const id of candidateTransactionIds(hit).map(String)) claimed.add(id);
  const namedByRules = new Map();
  for (const rule of rules) for (const id of ruleLunchMoneyRecurringIds(rule)) {
    const owners = namedByRules.get(id) || new Set();
    owners.add(rule.eventId);
    namedByRules.set(id, owners);
  }
  const firstWord = label => {
    const word = typeof label === 'string' ? label.trim().split(/\s+/)[0] : '';
    return word ? word.toLowerCase() : '';
  };
  const cardOf = id => {
    if (typeof id !== 'string' || !id) return false;
    const entries = Array.isArray(accountMap?.mappings) ? accountMap.mappings : [];
    return entries.some(entry => entry?.canonical?.id === id && CREDIT_ROLES.has(atlasAccountRole(entry)));
  };
  const bills = plan.bills.filter(bill => bill && billIds.has(bill.id) && bill.frequency !== 'once'
    && Number.isFinite(bill.amount) && bill.amount > 0 && firstWord(bill.label) && cardOf(bill.payingAccount));
  if (!bills.length) return;
  const carries = (tx, word) => {
    const payee = typeof tx.payee === 'string' ? tx.payee.toLowerCase() : '';
    const bank = [].concat(identityOriginalNameFields(tx), [offDueBankDescription(tx)])
      .filter(value => typeof value === 'string' && value.trim()).map(value => value.replace(/\s+/g, '').toLowerCase());
    return payee.includes(word) || bank.some(value => value.includes(word));
  };
  const pairs = [];
  for (const tx of transactions || []) {
    if (!tx || !hasPostedReceipt(tx) || tx.pending === true || tx.providerTransactionId == null) continue;
    const id = String(tx.providerTransactionId);
    if (postedIdCount.get(id) !== 1 || claimed.has(id) || !realIsoDay(tx.date)
      || tx.date < window.startDate || tx.date > window.endDate) continue;
    const mapping = mappingFor(accountMap, tx.providerAccountId);
    if (!mapping?.canonical || !CREDIT_ROLES.has(atlasAccountRole(mapping))) continue;
    const amount = lunchMoneyDebitAmount(tx.amount);
    if (!(Number.isFinite(amount) && amount > 0) || tx.currency !== 'cad' || tx.coverageCurrencyConflict
      || tx.currencySettlementUnconfirmed || tx.isIncome || tx.isGroup || tx.isLedgerGroup || tx.parentId != null
      || tx.splitIdentity || tx.pendingPostedAmbiguous || tx.pendingReplacementHit || transactionIsTransfer(tx)
      || /^refund$/i.test(String(tx.kind || ''))) continue;
    const marker = lastBillVerification(tx.notes || tx.note);
    if (marker === false) continue;
    const own = tx.recurringId != null ? String(tx.recurringId).trim() : '';
    const listed = LM_FOUND_ITEM.has(tx) ? String(LM_FOUND_ITEM.get(tx)) : '';
    const links = [own, listed].filter(Boolean);
    const linked = links.length > 0 && !(own && listed && own !== listed) && !LM_FOUND_AMBIGUOUS.has(tx);
    const verified = marker === true || exactBillVerifiedTag(tx.tags);
    if (!linked && !verified) continue;
    // The charge's paying card and the label's first word: every such bill, whatever its amount (the one-bill rule).
    const named = bills.filter(bill => bill.payingAccount === mapping.canonical.id && carries(tx, firstWord(bill.label)));
    if (named.length !== 1) continue;
    const bill = named[0];
    if (links.some(link => [...(namedByRules.get(link) || [])].some(eventId => eventId !== bill.id))) continue;
    // The incumbent link-conflict gate: a charge linked to an item the bill's own rules do not name is not this bill's.
    const ownIds = new Set(rules.filter(rule => rule && rule.eventId === bill.id).flatMap(rule => ruleLunchMoneyRecurringIds(rule).map(String)));
    if (ownIds.size && links.some(link => !ownIds.has(link))) continue;
    const earlier = scheduledEventsOnRange(plan, Forecast.addDays(tx.date, -62), tx.date)
      .filter(row => row.id === bill.id && row.kind === 'bill').map(row => row.date).sort();
    if (!earlier.length) continue;
    const date = earlier[earlier.length - 1];
    const key = bill.id + '@' + date;
    if (eventHits.has(key) || date < window.startDate) continue;
    const next = scheduledEventsOnRange(plan, Forecast.addDays(date, 1), Forecast.addDays(date, 62))
      .filter(row => row.id === bill.id && row.kind === 'bill').map(row => row.date).sort()[0];
    if (!next || next <= tx.date) continue;
    const scheduled = scheduledOccurrence(plan, bill.id, date);
    if (scheduled.length !== 1 || !Number.isFinite(scheduled[0].amount) || !(scheduled[0].amount < 0)
      || Math.abs(amount + scheduled[0].amount) > IDENTITY_AMOUNT_EPSILON) continue;
    pairs.push({ key, tx, id, bill, date, amount, mapping, linked });
  }
  const perKey = new Map();
  for (const pair of pairs) perKey.set(pair.key, (perKey.get(pair.key) || 0) + 1);
  for (const { key, tx, bill, date, amount, mapping, linked } of pairs) {
    if (perKey.get(key) !== 1) continue;
    eventHits.set(key, [{
      [RECURRING_VERIFIED_BILL]: true,
      id: bill.id,
      date,
      postingDate: tx.date,
      postingDateRelation: OFF_DUE_BILL_RELATION,
      direction: 'debit',
      providerTransactionId: tx.providerTransactionId,
      providerAccountId: tx.providerAccountId,
      payee: tx.payee,
      identity: linked ? 'lunchmoney-recurring+account+date' : 'payee+account+date',
      identityEvidence: linked ? 'recurring' : 'payee',
      amountNotUsed: true,
      observedAmount: amount,
      atlasAccountId: mapping.canonical.id,
      settlesWhen: null,
      sameAccountSplitLegs: false,
    }]);
  }
}

// The generic issuer descriptor can repeat across cards. It can disqualify
// an unsafe claim, never identify an occurrence. Keep every competing claim
// in the graph until its normal ambiguity checks finish (Grok Bot, #2488).
// CORE1-r4 R9, B5a (tech lead GO via the coordinator, 2026-12-17, "with your cautious design"). A REVIEWED Lunch Money
// recurring item that no identity rule names and no plan bill is, with a POSTED, bill-verified charge linked to it, is a
// bill: it gets its own Bills row (the item's display name, its expected amount, the paid check), counts in Bills and not
// Budget, once. Only what that row needs leaves the read: the display name and the expected amount (no other item field;
// the bill's id is a one-way digest, never the provider id). The row is this observation's working plan bill plus one
// recurring-link rule for it, served by live-plan after the owner-policy guard (data.json is never written); the existing
// recurring-verified claim (addRecurringVerifiedBillHits: posted, the row's own link and the item's found list agreeing,
// bill verified, exact amount, one occurrence, no rival) then pays it. Every condition must hold, or nothing is added:
//  - the read is complete; the item is reviewed, has no unavailable field, no end date, CAD, a cadence Forecast expands
//    exactly (recurringItemTiming), a positive whole-cent expected amount and a display name of at most 80 characters;
//  - its account is mapped to a card (revolving credit) only: a cash-account item is left as it is (its charge stays in
//    Budget). Marking a cash debit paid would raise the payday remainder (guard 4 of addPostedBillChargeHits), and this
//    only ever adds a reserve;
//  - no identity rule names the item; no plan bill or obligation has its name (label or payee); no other qualifying item
//    has its name; no planned bill's payee rule matches its charge (the planned bill keeps it): the duplicate guards;
//  - at least one charge it found is posted, linked to it (recurring_id), bill verified, on its account, CAD, an ordinary
//    debit of exactly the expected amount, inside the complete observation window.
// The bill starts at the first occurrence such a charge pays, so no earlier occurrence is ever reserved or shown unpaid.
// It only ever ADDS a reserve: the paid occurrence moves its charge from Budget to Bills (a Budget category keeps at least
// its plan: max(plan, spent - x) + x >= max(plan, spent)), and each later occurrence is reserved in Bills.
function recurringItemBillsFrom(raw, identityRules, plan, accountMap, transactions, window) {
  const read = raw && raw.status === 'read' && raw.read && Array.isArray(raw.read.items)
    && raw.read.unexpectedPaginationEvidence === false ? raw.read : null;
  if (!read || !plan || !Array.isArray(plan.bills) || !accountMap || !postedWindowIsComplete(window)
    || !realIsoDay(window.startDate) || !realIsoDay(window.endDate)) return [];
  const rules = Array.isArray(identityRules) ? identityRules.filter(rule => rule && typeof rule === 'object') : [];
  const named = new Set();
  for (const rule of rules) for (const id of ruleLunchMoneyRecurringIds(rule)) named.add(String(id));
  const norm = s => (typeof s === 'string' ? s.trim().replace(/\s+/g, ' ').toLowerCase() : '');
  const planNames = new Set([].concat(plan.bills || [], plan.obligations || [])
    .flatMap(row => (row ? [norm(row.label), norm(row.payee)] : [])).filter(Boolean));
  const isDate = d => typeof d === 'string' && realIsoDay(d);
  const candidates = [];
  for (const item of read.items) {
    if (!item || item.status !== 'reviewed' || item.providerId == null) continue;
    const id = String(item.providerId).trim();
    if (!id || named.has(id) || (Array.isArray(item.unavailableFields) && item.unavailableFields.length)) continue;
    const c = item.criteria, m = item.matches;
    // CORE1-r4 R10: the item's name (its payee), never its description, which is free text (a note). With no item payee the
    // name is the paid charges' one ledger payee (below): still a payee, never a note.
    const ownName = [item.overrides && item.overrides.payee, c && c.payee].find(v => typeof v === 'string' && v.trim());
    let name = ownName ? ownName.trim().replace(/\s+/g, ' ') : '';
    if (!c || !m || name.length > 80 || (name && planNames.has(norm(name)))) continue;
    if (c.endDate != null || typeof c.currency !== 'string' || c.currency.toLowerCase() !== 'cad' || !isDate(c.anchorDate)) continue;
    const timing = recurringItemTiming({ anchorDate: c.anchorDate, granularity: c.granularity, quantity: c.quantity });
    const amount = typeof c.amount === 'string' ? lunchMoneyDebitAmount(c.amount) : null;
    if (!timing || !(Number.isFinite(amount) && amount > 0) || Math.abs(Math.round(amount * 100) - amount * 100) > 1e-6) continue;
    const providerAccountId = c.plaidAccountId != null ? c.plaidAccountId : c.manualAccountId;
    const mapping = providerAccountId == null ? null : mappingFor(accountMap, providerAccountId);
    const role = mapping?.canonical ? atlasAccountRole(mapping) : null;
    if (role !== 'revolving-credit') continue;
    // The found list pairs with the expected dates Lunch Money matched (expected minus missing), in date order.
    const expected = Array.isArray(m.expectedOccurrenceDates) ? m.expectedOccurrenceDates : null;
    const missing = Array.isArray(m.missingTransactionDates) ? m.missingTransactionDates : null;
    const found = Array.isArray(m.foundTransactions) ? m.foundTransactions : null;
    if (!expected || !missing || !found || !expected.every(isDate) || !missing.every(isDate)
      || !missing.every(d => expected.includes(d)) || new Set(expected).size !== expected.length) continue;
    const matched = expected.filter(d => !missing.includes(d)).sort();
    if (!found.every(f => f && f.transactionId != null && isDate(f.date)) || found.length !== matched.length) continue;
    const paired = found.slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const paid = [];
    for (let i = 0; i < paired.length; i++) {
      const txId = String(paired[i].transactionId);
      const rows = (transactions || []).filter(row => row && String(row.providerTransactionId) === txId);
      const tx = rows.length === 1 ? rows[0] : null;
      if (!tx || !hasPostedReceipt(tx) || tx.pending === true || String(tx.recurringId ?? '').trim() !== id
        || String(tx.providerAccountId) !== String(providerAccountId)
        || !realIsoDay(tx.date) || tx.date < window.startDate || tx.date > window.endDate) continue;
      const debit = lunchMoneyDebitAmount(tx.amount);
      if (!(Number.isFinite(debit) && debit > 0) || Math.abs(debit - amount) > IDENTITY_AMOUNT_EPSILON
        || tx.currency !== 'cad' || tx.coverageCurrencyConflict || tx.currencySettlementUnconfirmed || tx.isIncome
        || tx.isGroup || tx.isLedgerGroup || tx.parentId != null || tx.splitIdentity || tx.pendingPostedAmbiguous
        || transactionIsTransfer(tx) || /^refund$/i.test(String(tx.kind || ''))) continue;
      const verified = lastBillVerification(tx.notes || tx.note)
        ?? (tx.savingsPostingEvidence === 'posted' && exactBillVerifiedTag(tx.tags));
      if (verified !== true) continue;
      paid.push({ date: matched[i], tx });
    }
    if (!paid.length) continue;
    if (!name) {
      const payees = [...new Set(paid.map(p => (typeof p.tx.payee === 'string' ? p.tx.payee.trim().replace(/\s+/g, ' ') : '')))];
      if (payees.length !== 1 || !payees[0] || payees[0].length > 80 || planNames.has(norm(payees[0]))) continue;
      name = payees[0];
    }
    candidates.push({ id, name, description: item.description, amount, timing, atlasId: mapping.canonical.id, firstDue: paid.map(p => p.date).sort()[0],
      charges: paid.map(p => p.tx) });
  }
  // CORE1-r4 R10 (tech lead rule): B5a applies ONLY when no plan bill matches.
  const planIds = new Set((plan.bills || []).map(row => row && row.id).filter(Boolean));
  const planPatterns = rules.filter(rule => planIds.has(rule.eventId))
    .flatMap(rule => rulePayeePatterns(rule).concat(ruleOriginalNamePatterns(rule)))
    .concat((plan.bills || []).map(row => row && row.payee))
    .filter(value => typeof value === 'string' && value.trim());
  const planBillMatches = cand => {
    const fields = [cand.name, cand.description].concat(...cand.charges.map(tx => [].concat(identityPayeeFields(tx),
      identityOriginalNameFields(tx), [tx.notes || tx.note]))).filter(value => typeof value === 'string' && value.trim());
    // Duplicate guard (cautious): a plan bill on the item's own account at the item's amount may be this bill under other
    // wording; B5a then adds nothing either, so a second row for one charge can never appear.
    const sameBill = (plan.bills || []).some(row => row && (row.account === cand.atlasId || row.payingAccount === cand.atlasId)
      && Number.isFinite(row.amount) && Math.abs(row.amount - cand.amount) < 0.005);
    return sameBill || planPatterns.some(pattern => anyIdentityFieldMatches(fields, pattern));
  };
  const nameCount = new Map();
  for (const cand of candidates) nameCount.set(norm(cand.name), (nameCount.get(norm(cand.name)) || 0) + 1);
  const out = [];
  for (const cand of candidates) {
    if (nameCount.get(norm(cand.name)) !== 1) continue;
    if (cand.charges.some(tx => rules.some(rule => payeeMatchesRule(tx, rule)))) continue;
    if (planBillMatches(cand)) continue;
    const billId = 'lm-recurring-' + crypto.createHash('sha256').update('lm-recurring-item:' + cand.id).digest('hex').slice(0, 12);
    if (plan.bills.some(row => row && row.id === billId)) continue;
    out.push({
      bill: { id: billId, label: cand.name, account: cand.atlasId, payingAccount: cand.atlasId, amount: cand.amount,
        ...cand.timing, firstDue: cand.firstDue, confidence: 'confirmed' },
      rule: { eventId: billId, atlasAccountId: cand.atlasId, direction: 'debit', lunchMoneyRecurringIds: [cand.id] },
    });
  }
  return out;
}

function unsupportedAnnualFee(hit, ids, txById, input, rules, eventHits) {
  if (hit.direction !== 'debit' || !ids.length) return false;
  const bill = input.plan?.bills?.find(row => row?.id === hit.id && row.frequency === 'yearly');
  if (!bill) return false;
  const candidates = rules.filter(rule => rule.eventId === hit.id);
  const tx = txById.get(ids[0]);
  const generic = text => typeof text === 'string' && /^annual\s+fee$/i.test(text.trim());
  if (!generic(tx?.originalName) && !generic(tx?.payee) && !candidates.some(rule =>
    rulePayeePatterns(rule).some(generic) || ruleOriginalNamePatterns(rule).some(generic))) return false;
  const [occurrence] = scheduledOccurrence(input.plan, hit.id, hit.date);
  const chargedOnCard = CREDIT_ROLES.has(atlasAccountRole(mappingFor(input.accountMap, tx?.providerAccountId)));
  if (occurrence?.cardPaid !== true) return chargedOnCard;
  if (!chargedOnCard) return true;
  // Some ordinary bill rules select just one of several large debits.
  // A generic fee requires a single claim before that selection.
  if (eventHits.get(hit.id + '@' + hit.date)?.length !== 1 || ids.length !== 1 || !hasPostedReceipt(tx)
      || (input.preCollapseTransactions || input.transactions).filter(row =>
        row && String(row.providerTransactionId) === ids[0]).length !== 1
      || tx.isGroup || tx.isLedgerGroup || tx.parentId != null || tx.splitIdentity || tx.pendingPostedAmbiguous
      || tx.pendingReplacementHit || tx.currency !== 'cad' || tx.currencySettlementUnconfirmed || tx.coverageCurrencyConflict
      || transactionIsTransfer(tx) || !occurrence.payingAccount || occurrence.payingAccount !== hit.atlasAccountId
      || lastBillVerification(tx.notes || tx.note) === false
      || !Number.isFinite(occurrence.amount) || occurrence.amount >= 0 || lunchMoneyDebitAmount(tx.amount) !== -occurrence.amount) return true;
  const bank = offDueBankDescription(tx);
  const link = tx.recurringId || LM_FOUND_ITEM.get(tx);
  return !bank || !candidates.some(rule => {
    if (rule.direction !== 'debit' || !ruleAccountAccepts(rule, hit.atlasAccountId, tx, input.plan)
        || !ruleCurrencyQualified(tx, rule) || identityEvidenceExcluded(tx, rule) || aboveRangeIdentityConflict(rule, tx)
        || (link && rule[RULE_SET_RECURRING_OWNERS]?.get(String(link))?.size !== 1)) return false;
    const originals = ruleOriginalNamePatterns(rule);
    return (originals.length ? originals : rulePayeePatterns(rule))
      .some(pattern => anyIdentityFieldMatches([bank], pattern, 'exact'))
      && (billPaidTie(tx, [rule]) || transactionIdentityEvidence(tx, rule) === 'item-note');
  });
}

// BP3 (owner rule 2, defect D): the separate 200-day history read is payment
// history for a merchant-only bill match, beside the observation window. Only
// a complete read, and never one with a colliding account (the same guard as
// the bill sheet's history below). Posted rows only; never a settlement itself.
function billHistoryTransactionsFor(payload, normalized) {
  const history = payload && payload.amountHistory;
  const window = history && history.transactionWindow;
  if (!window || window.complete !== true || window.truncated === true || window.hasMore === true
    || !Array.isArray(history.transactions)) return [];
  if (normalized.ambiguousAccountIds.size && history.transactions.some(raw => raw
      && normalized.ambiguousAccountIds.has(String(lunchMoneyTransactionAccountId(raw))))) return [];
  return normalizeLunchMoneyPayload({ transactions: history.transactions, categories: payload.categories || [],
    tags: payload.tags || [] }, normalized.fetchedAt).transactions.filter(tx => hasPostedReceipt(tx));
}

function reopeningBudgetConflict(tx, rule, plan, accountMap) {
  const bill = [...(plan.bills || []), ...(plan.obligations || [])].find(row => row?.id === rule.eventId);
  const owned = bill?.budgetCategory;
  const managed = accountMap?.categoryRows?.rows?.find(row => row.categoryIds.includes(Number(tx.categoryId)));
  if (managed) return managed.rowId !== owned;
  const group = tx.categoryGroupId == null ? null : groupRowIdsForPlan(plan).get(String(tx.categoryGroupId));
  if (group) return group !== owned;
  const label = normalizeCategoryName(tx.categoryLabel);
  return !!label && (plan.budget?.categories || []).some(row => row?.id && row.id !== owned
    && [row.id, row.label, ...(row.from || [])].some(alias => normalizeCategoryName(alias) === label));
}

// A visible credit can make a merchant-only debit doubtful. Leave both rows
// for their ordinary classifications. Explicit bank returns keep their own proof.
function reopeningHasPossibleReturn(tx, plan, transactions) {
  const payee = normalizeItemName(tx.payee);
  const periodStart = paydayFromPlan(plan, tx.date);
  return !!payee && !!periodStart && transactions.some(credit => credit?.amount === -tx.amount
    && credit.providerAccountId === tx.providerAccountId && credit.date > tx.date
    && credit.currency === tx.currency && hasPostedReceipt(credit) && !credit.isIncome && !transactionIsTransfer(credit)
    && normalizeItemName(credit.payee) === payee && paydayFromPlan(plan, credit.date) === periodStart);
}

// Make the fallback from the ordinary allocator's answer. A settled pair reserves all of its IDs at any amount;
// candidates the classifier found insufficient do not reserve an ID merely by adding up to the plan.
function reopeningSettlements(plan, candidates, ordinary, ambiguous, nameOnly, retained, opening) {
  const reservedIds = new Set(ordinary.concat(ambiguous.flatMap(group => group.hits), nameOnly)
    .flatMap(candidateTransactionIds).map(String));
  for (const [id] of retained) reservedIds.add(id);
  const keyOf = hit => hit.id + '@' + hit.date;
  const reservedKeys = new Set([...opening, ...ordinary.concat(nameOnly).map(keyOf),
    ...ambiguous.flatMap(group => group.hits.map(keyOf).concat(group.key))]);
  const eligible = new Map(), claims = new Map();
  for (const [key, hits] of candidates) {
    if (reservedKeys.has(key)) continue;
    const free = hits.filter(hit => !reservedIds.has(String(hit.providerTransactionId)));
    eligible.set(key, free);
    for (const hit of free) {
      const id = String(hit.providerTransactionId);
      claims.set(id, (claims.get(id) || 0) + 1);
    }
  }
  const settlements = [];
  for (const [key, hits] of eligible) {
    if (!hits.length || hits.some(hit => claims.get(String(hit.providerTransactionId)) !== 1)) continue;
    const [event] = scheduledOccurrence(plan, hits[0].id, hits[0].date);
    const { unique } = classifyOccurrenceHits(key, hits, event?.amount);
    if (unique) settlements.push(unique);
  }
  return settlements;
}

// #2639/#2619/#2794: one authority for a reviewed native item's uniquely paired
// payment and due date. The item proves identity, not amount or payer account.
// Unproved dates, split/contradictory receipts and the old matchers' other cases
// stay exactly where they were. Never select a nearest occurrence by amount.
const NATIVE_BILL_CLAIM = Symbol('atlas.nativeBillClaim');
function nativeBillClaims(input, rules, postedIdCount, returnOnly = new Map()) {
  const { plan, transactions, accountMap, transactionWindow: window } = input;
  const read = input.recurringItems?.status === 'read' ? input.recurringItems.read : null;
  const claims = new Map(), candidates = [];
  if (input.pendingToo && !input.preCollapseTransactions) return claims;
  if (!read || !Array.isArray(read.items) || read.unexpectedPaginationEvidence !== false
    || !postedWindowIsComplete(window) || !realIsoDay(window.startDate) || !realIsoDay(window.endDate)) return claims;
  const planned = [].concat(plan?.bills || [], plan?.obligations || []).filter(Boolean);
  const allRules = input.identityRules || rules;
  const rows = transactions || [], originals = input.preCollapseTransactions || rows;
  const nativeId = row => String(row?.recurringId ?? '').trim();
  const foundUnder = row => LM_FOUND_ITEM.get(row);
  const namesFor = row => [row?.label, row?.payee].map(normalizeItemName).filter(Boolean);
  const keysByTx = new Map(), txsByKey = new Map();
  const itemNames = item => [item?.overrides?.payee || item?.criteria?.payee].map(normalizeItemName).filter(Boolean);
  for (const item of read.items) {
    const link = String(item?.providerId ?? '').trim();
    if (!link || item.status !== 'reviewed' || !Array.isArray(item.unavailableFields) || item.unavailableFields.length
      || read.items.filter(row => String(row?.providerId ?? '').trim() === link).length !== 1) continue;
    const names = itemNames(item);
    const explicit = new Set(allRules.filter(rule => ruleLunchMoneyRecurringIds(rule).includes(link)).map(rule => rule.eventId));
    const byName = planned.filter(row => namesFor(row).some(name => names.includes(name)));
    const owners = new Set([...explicit, ...byName.map(row => row.id)]);
    if (owners.size !== 1) continue;
    const [id] = owners;
    const bills = planned.filter(row => row.id === id);
    if (bills.length !== 1 || cardMinimumNeedsConfirmation(plan, id, accountMap)) continue;
    const bill = bills[0];
    // Another native item with the same exact name is not a unique mapping.
    if (!explicit.size && read.items.some(other => other !== item && itemNames(other).some(name => names.includes(name)))) continue;
    const billRules = allRules.filter(rule => rule?.eventId === id);
    if (billRules.some(rule => rule.direction !== 'debit' || rule.transactionKind || rule.sameAccountSplitLegs
      || rule.settlesWhen === SETTLES_WHEN_TWO_LEG_SUM
      || ruleLunchMoneyRecurringIds(rule).some(other => other !== link))) continue;
    const source = billRules.find(rule => ruleLunchMoneyRecurringIds(rule).includes(link)) || billRules[0] || { eventId: id, direction: 'debit' };
    const allowedNames = new Set([...names, ...namesFor(bill), ...billRules.flatMap(ruleLunchMoneyItemNames)]);
    const m = item.matches;
    if (!m || !Array.isArray(m.expectedOccurrenceDates) || !Array.isArray(m.missingTransactionDates) || !Array.isArray(m.foundTransactions)) continue;
    const expected = m.expectedOccurrenceDates, missing = m.missingTransactionDates, found = m.foundTransactions;
    if (!expected.every(realIsoDay) || !missing.every(realIsoDay) || new Set(expected).size !== expected.length
      || new Set(missing).size !== missing.length || !missing.every(date => expected.includes(date))) continue;
    const matched = expected.filter(date => !missing.includes(date));
    if (matched.length !== found.length || !found.every(row => row?.transactionId != null && realIsoDay(row.date))
      || new Set(found.map(row => String(row.transactionId))).size !== found.length) continue;
    // Same-day pairs are unambiguous; only one residual off-day pair may be
    // inferred from the provider's matched dates. Two off-day pairs do not
    // tell us which occurrence either payment belongs to.
    const pairs = [], remaining = new Set(matched), residual = [];
    for (const row of found) {
      if (remaining.has(row.date) && found.filter(other => other.date === row.date).length === 1) {
        remaining.delete(row.date); pairs.push([row, row.date]);
      } else residual.push(row);
    }
    if (residual.length !== remaining.size || residual.length > 1) continue;
    if (residual.length) pairs.push([residual[0], [...remaining][0]]);
    for (const [foundRow, due] of pairs) {
      const txId = String(foundRow.transactionId);
      const tx = rows.find(row => String(row?.providerTransactionId) === txId);
      if (!tx || !hasPostedReceipt(tx) || postedIdCount.get(txId) !== 1 || tx.date !== foundRow.date
        || tx.date < window.startDate || tx.date > window.endDate || due < window.startDate
        || nativeId(tx) && nativeId(tx) !== link || foundUnder(tx) !== link || LM_FOUND_AMBIGUOUS.has(tx)
        || input.pendingToo && !originals.some(row => String(row?.providerTransactionId) === txId && hasPostedReceipt(row))) continue;
      const mapping = mappingFor(accountMap, tx.providerAccountId), role = atlasAccountRole(mapping);
      const amount = lunchMoneyDebitAmount(tx.amount);
      if (!mapping?.canonical || !['household-cash', 'revolving-credit'].includes(role)
        || !(Number.isFinite(amount) && amount > 0) || tx.currency !== 'cad' || tx.coverageCurrencyConflict
        || tx.currencySettlementUnconfirmed || tx.isIncome || tx.isGroup || tx.isLedgerGroup || tx.parentId != null
        || tx.splitIdentity || tx.pendingPostedAmbiguous || tx.pendingPostedDuplicate || tx.contradictoryEvidence || tx.minimumCategoryDebt
        || provedPayerReceiptClaims.has(tx) || transactionIsTransfer(tx) || outgoingETransferDescriptorIdentity(tx.originalName)
        || /^refund$/i.test(String(tx.kind || '')) || explicitPersonalOwnerFromTagsNotes(tx)
        || lastBillVerification(tx.notes || tx.note) === false) continue;
      const flags = provedPayerStandIn(tx, mapping, plan);
      if (['payment', 'card-payment', 'transfer'].includes(flags.kindHint) || flags.cardPaymentIdentity
        || flags.tdCardPaymentIdentity || flags.cardPaymentNoteDestination || flags.cardPaymentDestination || flags.internalTransferIdentity) continue;
      const privateLinks = accountMap?.savingsLinks?.links || [];
      if (privateLinks.some(marker => (marker.tagId != null && (tx.tagIds || []).some(tag => String(tag) === String(marker.tagId)))
        || (marker.categoryId != null && String(tx.categoryId) === String(marker.categoryId)))) continue;
      const notes = tx.notes || tx.note;
      const foreignNote = [...noteItemNames(notes), ...billPaidNoteNames(notes)].some(name => !allowedNames.has(name));
      if (allRules.some(rule => rule?.eventId !== id && ruleCategoryClaims(rule).includes(String(tx.categoryId ?? '')))) continue;
      const scheduled = scheduledOccurrence(plan, id, due);
      if (scheduled.length !== 1 || scheduled[0].date !== due || !(scheduled[0].amount < 0) || !Number.isFinite(scheduled[0].amount)) continue;
      // A found-list match without a row's native recurring ID is not the
      // user's link. It may prove only the exact one occurrence/amount, not
      // confer the linked receipt's changed-price admission. Special amount
      // rules and the household paying-account boundary still apply.
      const need = Math.abs(scheduled[0].amount);
      const exact = Math.abs(amount - need) <= IDENTITY_AMOUNT_EPSILON;
      if (foreignNote && (!plan.bills?.some(row => row?.id === id) || due >= tx.date
        || nativeId(tx) !== link || source.settlesWhen
        || !(billAmountWithinRange(source, amount, scheduled[0].amount) || shortBillTie(source, tx, amount, scheduled[0]))
        || exactLinkedBillNoteRank(source, tx, plan, allRules) == null
        || originals.some(other => other && String(other.providerTransactionId) !== txId && hasPostedReceipt(other)
          && nativeId(other) === link && other.amount > 0 && realIsoDay(other.date)
          && Math.abs(Forecast.diffDays(due, other.date)) <= LINKED_BILL_DAYS))) continue;
      if (role === 'household-cash' && !HOUSEHOLD_CHEQUING_ACCOUNT_IDS.has(mapping.canonical.id)) continue;
      if (!nativeId(tx) && !exact) continue;
      const exactRemainder = billRules.some(rule => rule.settlesWhen === SETTLES_WHEN_EXACT_SCHEDULED_AMOUNT)
        && amount + IDENTITY_AMOUNT_EPSILON < need;
      if (billRules.some(rule => rule.settlesWhen === SETTLES_WHEN_AMOUNT_AT_LEAST) && amount + IDENTITY_AMOUNT_EPSILON < need) continue;
      // A later receipt must not replace an occurrence already paid at the
      // admitted opening. That could be an extra payment, not this bill.
      if ((plan.opening?.representedEvents || []).some(event => event?.id === id && event.date === due
        && Forecast.representedEventEffectiveBy(event, tx.date)
        && (event.effectiveAsOf || plan.opening.priorAsOf || plan.opening.asOf || due) < tx.date)) continue;
      // A potential return is not a paid tie. Preserve its unique native identity
      // solely for a later exact bank-return pair; a replacement needs its own proof.
      const possibleReturn = originals.some(other => other && other.providerAccountId === tx.providerAccountId && other.date >= tx.date
        && lunchMoneyDebitAmount(other.amount) < 0 && (nativeId(other) === link
          || foundUnder(other) === link || /^(?:RETURNED ITEM|NSF RETURN|PAD RETURN|PAYMENT RETURNED)(?:\s|$)/i.test(String(other.originalName || '').trim())
            && Math.abs(lunchMoneyDebitAmount(other.amount) + amount) < IDENTITY_AMOUNT_EPSILON));
      const key = id + '@' + due;
      const txKeys = keysByTx.get(txId) || new Set(); txKeys.add(key); keysByTx.set(txId, txKeys);
      const keyTxs = txsByKey.get(key) || new Set(); keyTxs.add(txId); txsByKey.set(key, keyTxs);
      candidates.push({ key, txId, possibleReturn, hit: {
        [NATIVE_BILL_CLAIM]: true, nativeExactRemainder: exactRemainder, id, date: due, postingDate: tx.date,
        postingDateRelation: LM_MATCHED_RELATION, direction: 'debit',
        providerTransactionId: tx.providerTransactionId, providerAccountId: tx.providerAccountId,
        payee: tx.payee, identity: ruleIdentityLabel(source), identityEvidence: 'recurring', amountNotUsed: true,
        observedAmount: amount, atlasAccountId: mapping.canonical.id, settlesWhen: null, sameAccountSplitLegs: false,
      } });
    }
  }
  for (const { key, txId, hit, possibleReturn } of candidates) {
    if (keysByTx.get(txId).size === 1 && txsByKey.get(key).size === 1) (possibleReturn ? returnOnly : claims).set(key, hit);
  }
  return claims;
}

// #2722: the owner's exact bill-paid note is itself a receipt for a plan bill
// without a matching rule. It is not a native provider occurrence claim.
const EXACT_UNRULED_BILL_NOTE = Symbol('atlas.exactUnruledBillNote');
function exactUnruledBillNoteClaims(input, rules, postedIdCount, nativeClaims) {
  const { plan, accountMap, transactionWindow: window } = input;
  const result = new Map(), grouped = new Map();
  if (!postedWindowIsComplete(window) || !realIsoDay(window.startDate) || !realIsoDay(window.endDate)) return result;
  const bills = (plan?.bills || []).filter(Boolean), allRules = input.identityRules || rules;
  const rows = input.transactions || [], nativeIds = new Set([...nativeClaims.values()].map(hit => String(hit.providerTransactionId)));
  for (const tx of rows) {
    if (!hasPostedReceipt(tx) || tx.providerTransactionId == null || postedIdCount.get(String(tx.providerTransactionId)) !== 1
      || nativeIds.has(String(tx.providerTransactionId)) || !realIsoDay(tx.date) || tx.date < window.startDate || tx.date > window.endDate
      || tx.currency !== 'cad' || tx.coverageCurrencyConflict || tx.currencySettlementUnconfirmed || tx.isIncome
      || tx.isGroup || tx.isLedgerGroup || tx.parentId != null || tx.splitIdentity || tx.pendingPostedAmbiguous || tx.pendingPostedDuplicate
      || tx.contradictoryEvidence || tx.minimumCategoryDebt || tx.recurringId || LM_FOUND_ITEM.has(tx) || LM_FOUND_AMBIGUOUS.has(tx)
      || provedPayerReceiptClaims.has(tx) || transactionIsTransfer(tx) || outgoingETransferDescriptorIdentity(tx.originalName)
      || /^refund$/i.test(String(tx.kind || '')) || explicitPersonalOwnerFromTagsNotes(tx) || lastBillVerification(tx.notes || tx.note) === false) continue;
    const amount = lunchMoneyDebitAmount(tx.amount), mapping = mappingFor(accountMap, tx.providerAccountId), role = atlasAccountRole(mapping);
    if (!(Number.isFinite(amount) && amount > 0) || !mapping?.canonical || !['household-cash', 'revolving-credit'].includes(role)
      || role === 'household-cash' && !HOUSEHOLD_CHEQUING_ACCOUNT_IDS.has(mapping.canonical.id)) continue;
    const notes = tx.notes || tx.note, names = billPaidNoteNames(notes);
    if (names.length !== 1 || noteItemNames(notes).some(name => name !== names[0])) continue;
    const matching = [...bills, ...(plan?.obligations || []).filter(Boolean)].filter(bill => normalizeItemName(bill.label) === names[0]);
    if (matching.length !== 1 || !bills.includes(matching[0])) continue;
    const bill = matching[0], id = bill.id;
    if (!id || bills.filter(row => row.id === id).length !== 1 || allRules.some(rule => rule?.eventId === id)
      || rules.some(rule => rule.direction === 'debit' && ruleAccountAccepts(rule, mapping.canonical.id, tx, plan) && ruleMatchesTransactionIdentity(tx, rule))) continue;
    const flags = provedPayerStandIn(tx, mapping, plan);
    if (['payment', 'card-payment', 'transfer'].includes(flags.kindHint) || flags.cardPaymentIdentity || flags.tdCardPaymentIdentity
      || flags.cardPaymentNoteDestination || flags.cardPaymentDestination || flags.internalTransferIdentity) continue;
    if ((accountMap?.savingsLinks?.links || []).some(marker => (marker.tagId != null && (tx.tagIds || []).some(tag => String(tag) === String(marker.tagId)))
      || (marker.categoryId != null && String(marker.categoryId) === String(tx.categoryId)))) continue;
    const next = scheduledEventsOnRange(plan, Forecast.addDays(tx.date, -45), Forecast.addDays(tx.date, 45))
      .filter(event => event.id === id && event.kind === 'bill' && Number.isFinite(event.amount) && event.amount < 0)
      .sort((a, b) => Math.abs(Forecast.diffDays(tx.date, a.date)) - Math.abs(Forecast.diffDays(tx.date, b.date)));
    const due = next[0]?.date;
    if (input.pendingToo && tx.pending === false && !(input.preCollapseTransactions || []).some(row => String(row?.providerTransactionId) === String(tx.providerTransactionId) && hasPostedReceipt(row))
      && amount > Math.abs(next[0]?.amount || 0) + IDENTITY_AMOUNT_EPSILON) continue;
    if (!due || due < window.startDate || next[1] && Math.abs(Forecast.diffDays(tx.date, next[1].date)) === Math.abs(Forecast.diffDays(tx.date, due))) continue;
    const key = id + '@' + due;
    if (nativeClaims.has(key) || (plan.opening?.representedEvents || []).some(event => event?.id === id && event.date === due
        && Forecast.representedEventEffectiveBy(event, tx.date) && (event.effectiveAsOf || plan.opening.priorAsOf || plan.opening.asOf || due) < tx.date)) continue;
    // A return with this exact amount and account is enough doubt not to mark the note paid. Never guess its source from its text alone.
    if (rows.some(other => other && other.providerAccountId === tx.providerAccountId && other.date >= tx.date
      && Math.abs(lunchMoneyDebitAmount(other.amount) + amount) < IDENTITY_AMOUNT_EPSILON
      && /^(?:RETURNED ITEM|NSF RETURN|PAD RETURN|PAYMENT RETURNED)(?:\s|$)/i.test(String(other.originalName || '').trim()))) continue;
    const list = grouped.get(key) || [];
    list.push({ [EXACT_UNRULED_BILL_NOTE]: true, id, date: due, postingDate: tx.date, postingDateRelation: due === tx.date ? 'same-day' : OFF_DUE_BILL_RELATION,
      direction: 'debit', providerTransactionId: tx.providerTransactionId, providerAccountId: tx.providerAccountId, payee: tx.payee,
      identity: 'payee+account+date', identityEvidence: 'item-note', amountNotUsed: true, observedAmount: amount, atlasAccountId: mapping.canonical.id,
      settlesWhen: null, sameAccountSplitLegs: false });
    grouped.set(key, list);
  }
  for (const [key, hits] of grouped) {
    hits.sort((a, b) => a.postingDate.localeCompare(b.postingDate));
    // Two same-day debits have no evidenced order. Two on different days: the first settles this occurrence; later cash remains spending.
    if (hits.length > 1 && hits[1].postingDate === hits[0].postingDate) continue;
    result.set(key, hits[0]);
  }
  return result;
}

function representedEventHitGroups(input) {
  const diagnostic = input.salaryDiagnostic;
  const empty = { unique: [], ambiguous: [], postedBillReceipts: [], retainedBillOverlaps: [], nameOnlyBillPayments: [] };
  if (input.transactionWindow && input.transactionWindow.complete === false) {
    diagnostic?.window(false, 'WINDOW_INCOMPLETE');
    return empty;
  }
  // CORE1-r4 R22 (D1b, VERC-S11): which debit settled which predecessor occurrence, by the predecessors' own matcher.
  if (!PREDECESSOR_SETTLEMENT_PROBE.has(input) && !PREDECESSOR_SETTLED.has(input)
    && (input.identityRules || []).some(rule => rule && Array.isArray(rule.paymentHistoryFrom) && rule.paymentHistoryFrom.length)) {
    const probe = { ...input, salaryDiagnostic: undefined, refusals: null };
    PREDECESSOR_SETTLEMENT_PROBE.add(probe);
    const settled = new Set();
    for (const hit of representedEventHitGroups(probe).unique || []) {
      if (!hit || hit.providerTransactionId == null) continue;
      settled.add(predecessorSettlementKey(hit.id, hit.date, hit.providerTransactionId));
      if (hit.scheduledDate) settled.add(predecessorSettlementKey(hit.id, hit.scheduledDate, hit.providerTransactionId));
    }
    PREDECESSOR_SETTLED.set(input, settled);
  }
  stampToleranceBands(stampRuleSetClaims(input.identityRules), input.plan, input.asOf); // CORE1-r4 R15 (P3); R21 (D1) asOf
  const rules = stampRuleSetClaims(input.identityRules).filter(rule => {
    diagnostic?.rule(rule?.eventId);
    const eligible = ruleHasIdentity(rule, diagnostic)
      && (!cardMinimumNeedsConfirmation(input.plan, rule.eventId, input.accountMap)
        || rule.settlementFrom === SETTLEMENT_FROM_LM_MATCHED);
    diagnostic?.record(rule?.eventId, 'rule', !!eligible, eligible ? undefined : 'RULE_INELIGIBLE');
    return eligible;
  });
  diagnostic?.rulesScanned();
  if (!rules.length) return empty;
  const mapDoc = input.accountMap;
  const billIds = new Set((input.plan?.bills || []).map(row => row?.id));
  const payeeOnlyRules = new Set(rules.filter(rule => payeeOnlyBillRule(rule, billIds)));
  const priorReceipts = new Map((input.priorPostedBillReceipts || []).map(row => [row.receipt, row]));
  claimProvedPayerReceipts(input.transactions, input.provedPayerReceipts, mapDoc, input.plan);
  // Every claim that can change a row's identity is made by now.
  return withBillPass(input, rules, matchBillsAndIncome);
  function matchBillsAndIncome() {
  const receiptByHit = new WeakMap();
  const eventHits = new Map();
  const reopeningHits = new Map();
  const nameOnlyByTx = new Map();
  const counterpartAmbiguous = new Map();
  const retainedBillHits = new Map();
  const subscriptionHits = new Map();
  const window = input.transactionWindow;
  for (const hit of nearPaydaySalaryHits(input, rules).concat(salaryReceiptTransferHits(input, rules))) {
    const key = hit.id + '@' + hit.date;
    const list = eventHits.get(key) || [];
    list.push(hit);
    eventHits.set(key, list);
  }
  // Posted provider ids across the whole input, counted before any identity,
  // account or date filter (Codex P2 on #1533): a single leg whose id also
  // names another posted row is not one clean payment, even when that other
  // row matches no rule.
  const postedIdCount = new Map();
  for (const tx of input.transactions || []) {
    if (!hasPostedReceipt(tx) || tx.providerTransactionId == null) continue;
    const id = String(tx.providerTransactionId);
    postedIdCount.set(id, (postedIdCount.get(id) || 0) + 1);
  }
  const nativeReturns = new Map();
  const firstNativeClaims = nativeBillClaims(input, rules, postedIdCount, nativeReturns);
  for (const [key, hit] of exactUnruledBillNoteClaims(input, rules, postedIdCount, firstNativeClaims)) firstNativeClaims.set(key, hit);
  const firstNativeReceipts = new Set([...firstNativeClaims.values()].map(hit => String(hit.providerTransactionId)));
  for (const [key, hit] of firstNativeClaims) eventHits.set(key, [hit]);
  for (const tx of input.transactions || []) {
    if (!hasPostedReceipt(tx) || firstNativeReceipts.has(String(tx.providerTransactionId))) continue;
    const mapping = mappingFor(mapDoc, tx.providerAccountId);
    if (!mapping || !mapping.canonical || !mapping.canonical.id) continue;
    const amount = lunchMoneyDebitAmount(tx.amount);
    const uniquePosted = postedIdCount.get(String(tx.providerTransactionId)) === 1;
    let closedDates, legacyClosedDates;
    const linkedTo = tx.recurringId == null ? '' : String(tx.recurringId).trim();
    const foundItem = LM_FOUND_ITEM.get(tx);
    const readRetainedRecurring = linkedTo && input.captureRetainedBillOverlaps === true && provedPayerReceiptClaims.has(tx)
      && window?.complete === true && tx.date >= window.startDate && tx.date <= window.endDate
      && mapping.canonical.id === 'chequing-a' && atlasAccountRole(mapping) === 'household-cash'
      && tx.currency === 'cad' && !tx.coverageCurrencyConflict && !tx.currencySettlementUnconfirmed && amount > 0;
    const unambiguousDebit = readRetainedRecurring && uniquePosted
      && !tx.isGroup && tx.parentId == null && !tx.pendingPostedAmbiguous && !tx.pendingReplacementHit
      && !noteItemNames(tx.notes).length && !LM_FOUND_AMBIGUOUS.has(tx)
      && (!foundItem || foundItem === linkedTo);
    const receipt = payeeOnlyRules.size && uniquePosted && priorReceipts.size
      ? postedBillReceiptKey(tx, input.transactionWindow, mapping, input.plan, priorReceipts) : null;
    const prior = priorReceipts.get(receipt);
    const carry = prior && !tx.pendingReplacementHit
      && !rules.some(rule => ruleMatchesTransactionIdentity(tx, rule)) ? prior : null;
    // Only skip a known negative from this observation. Unknown rows still
    // take the original path, as do every carry and separate receipt lane.
    const known = !carry && !readRetainedRecurring && !LM_MATCHED.has(tx)
      && noteItemNames(tx.notes).length !== 1 && identityReadings?.get(tx);
    for (const rule of known ? rules.filter(rule => rule.earlyPayrollNote === true || known.get(rule) !== null) : rules) {
      // E2: an opted-in card rule is let through only for its narrow LM case.
      if (cardMinimumNeedsConfirmation(input.plan, rule.eventId, mapDoc) && !lmMatchedCardMinimum(tx, rule)) continue;
      if (!ruleAccountAccepts(rule, mapping.canonical.id, tx, input.plan)) continue;
      const reuse = carry?.id === rule.eventId && payeeOnlyRules.has(rule);
      const overlap = readRetainedRecurring && billIds.has(rule.eventId)
        && rule.direction === 'debit' && rule.transactionKind !== 'transfer' && !rule.sameAccountSplitLegs
        && rule.settlesWhen !== SETTLES_WHEN_TWO_LEG_SUM
        && rule.settlementFrom !== SETTLEMENT_FROM_LM_MATCHED
        && transactionIdentityEvidence(tx, rule, false, true) === 'recurring';
      // A dated payroll note is its own authority, never a fabricated recurring link. Do not
      // use a marked credit with a competing provider/item identity, or let a malformed note settle by resemblance.
      const markedPayday = rule.earlyPayrollNote === true && !linkedTo && !foundItem && !LM_FOUND_AMBIGUOUS.has(tx)
        && !noteItemNames(tx.notes).length && !provedPayerReceiptClaims.has(tx)
        && !identityEvidenceExcluded(tx, rule)
        ? earlyPayrollNoteDate(input, rule, tx, mapping, uniquePosted) : undefined;
      if (markedPayday === null) continue;
      const nativePayroll = rule[PRIVATE_PAYROLL_ITEM] === true ? LM_MATCHED.get(tx) : null;
      const providerPayday = nativePayroll?.eventId === rule.eventId ? nativePayroll.date : null;
      if (providerPayday && (!uniquePosted || tx.pendingReplacementHit || tx.pendingPostedAmbiguous)) continue;
      // A "bill paid:" note naming this plan bill by its own label or id, on a debit no rule matches by payee, account or
      // item name: a name only (owner rule 2). It never settles; it is remembered as the occurrence's name-only payment.
      const labelNoteOnly = !markedPayday && !providerPayday && !overlap && !reuse
        && !ruleMatchesTransactionIdentity(tx, rule) && billNoteNamesPlanBill(tx, rule, input.plan)
        && ordinaryBillRuleForOwnerWindow(rule, input.plan, billIds, mapDoc);
      if (!markedPayday && !providerPayday && !overlap && !labelNoteOnly
        && !(reuse ? matchesIdentityFields(tx, rule, true) : ruleMatchesTransactionIdentity(tx, rule))) continue;
      if (!ruleCurrencyQualified(tx, rule) || billLinkShared(rule, tx, input.plan)) continue;
      // TICKFAM4 items 3-4 (VERC-D28-EMBER N1, N2): a debit that is not native plan-currency evidence (cad, no coverage conflict, settlement confirmed) is
      // dropped from the served packet, so it settles no bill by any lane below (history, note tie, subscription tie): its dollars are counted nowhere.
      if (rule.direction === 'debit' && !(tx.currency === 'cad' && !tx.coverageCurrencyConflict && !tx.currencySettlementUnconfirmed)) continue;
      if (rule.direction === 'credit' && !(amount < 0)) continue;
      if (rule.direction === 'debit' && !(amount > 0)) continue;
      if (rule.postingDateRule === DUE_OR_UP_TO_TWO_DAYS_AFTER && !(Number.isFinite(amount) && amount > 0)) continue;
      // Owner rule 2 (2026-12-16): merchant-tier evidence for an ordinary
      // recurring bill needs qualifying payment history; a name alone never
      // settles. A prior-receipt carry is that history; specific links exempt.
      const identityTier = reuse ? 'payee' : overlap ? 'recurring'
        : transactionIdentityEvidence(tx, rule);
      const merchantGate = labelNoteOnly || (!reuse && !overlap && !markedPayday && !providerPayday
        && billMerchantEvidenceTier(identityTier)
        && ordinaryBillRuleForOwnerWindow(rule, input.plan, billIds, mapDoc, false, true));
      const subscription = linkedSubscriptionDate(input, rule, tx, mapping, amount, uniquePosted);
      // LANE-F (TL 2026-12-19, D1): a once bill has no earlier occurrence, so it can never have the payment history owner rule 2
      // asks for, and a name alone never settles. Its merchant evidence (payee or original name, no recurring link, item note,
      // category or Lunch Money pairing) settles it only inside owner rule 3's two days of the due date, and only at an amount
      // the range test admits (billDebitAmountConsistent below). Outside it the debit is a name-only payment, as for any bill.
      const onceNameOnly = !merchantGate && !reuse && !overlap && !markedPayday && !providerPayday && !subscription
        && billMerchantEvidenceTier(identityTier) && sourceFrequency(input.plan, rule.eventId) === 'once'
        && ordinaryBillRuleForOwnerWindow(rule, input.plan, billIds, mapDoc, true) && !billSpecificLinkForRule(tx, rule);
      let dates = subscription ? [subscription] : markedPayday ? [markedPayday] : coveringScheduledDates(input.plan, rule, tx.date, tx, input.transactions);
      // BP2 defect C: an ordinary COVER_DUE/COVER_EARLY bill also gets the
      // owner +/-2d allowance. Its covering lane would otherwise claim an
      // early debit for an earlier occurrence (lookback) and block the
      // owner-window lane; prefer the single +/-2d occurrence instead.
      let ownerCoverDate = null;
      // D148: so does one leg of a same-account split whose rule names no posting day.
      if (!subscription && !markedPayday
        && ((rule.postingDateRule === COVER_DUE_ON_OR_BEFORE_POSTING
          || rule.postingDateRule === COVER_EARLY_OR_DUE_ON_OR_BEFORE_POSTING)
        && ordinaryBillRuleForOwnerWindow(rule, input.plan, billIds, mapDoc)
        || rule.sameAccountSplitLegs === true && rule.direction === 'debit' && !rule.postingDateRule)) {
        const near = scheduledEventsOnRange(input.plan,
          Forecast.addDays(tx.date, -OFF_DUE_BILL_DAYS), Forecast.addDays(tx.date, OFF_DUE_BILL_DAYS))
          .filter(occurrence => occurrence.id === rule.eventId && occurrence.date !== tx.date);
        if (near.length === 1) ownerCoverDate = near[0].date;
      }
      if (ownerCoverDate && !dates.includes(ownerCoverDate)) dates = [ownerCoverDate];
      let fallbackDates = [];
      // Only a posted payment: a pending one, also as the stand-in of the pending pass, may still change or go.
      if (!subscription && !input.pendingToo && hasPostedReceipt(tx) && !LM_MATCHED.has(tx) && uniquePosted && rule.direction === 'debit'
        && rule.postingDateRule === WEEKEND_NEXT_BUSINESS_DAY && isBillOrObligationEvent(input.plan, rule.eventId)
        && !overlap && !reuse && !rule.transactionKind && !tx.pendingReplacementHit && !tx.pendingPostedAmbiguous
        && !tx.isGroup && !tx.isLedgerGroup && tx.parentId == null && !tx.splitIdentity && !billTieWithdrawn(tx)) {
        legacyClosedDates ??= reopeningDueDates(tx.date);
        closedDates ??= reopeningDueDates(tx.date, true);
        // Preserve incumbent federal matches even when a provincial closure changes the new opening day.
        closedDates = [...new Set(legacyClosedDates.concat(closedDates))];
        fallbackDates = closedDates.filter(date => !dates.includes(date));
      }
      for (const scheduledDate of dates.concat(fallbackDates)) {
        if (reuse && scheduledDate !== carry.date) continue;
        const scheduled = scheduledOccurrence(input.plan, rule.eventId, scheduledDate);
        if (scheduled.length !== 1) continue;
        // A native Lunch Money group header is not itself a receipt: it cannot name an income occurrence as received.
        // Bills, card payments and transfers keep their own rules.
        if (tx.isLedgerGroup === true && rule.direction === 'credit' && scheduled[0].kind === 'income') continue;
        const ordinaryRelation = subscription ? OFF_DUE_BILL_RELATION : markedPayday ? EARLY_PAYROLL_NOTE_RELATION
          : (ownerCoverDate && scheduledDate === ownerCoverDate) ? OFF_DUE_BILL_RELATION
          : postingDateRelation(scheduledDate, tx.date, rule, tx);
        const reopening = !ordinaryRelation && fallbackDates.includes(scheduledDate);
        if (reopening) {
          if (!offDueBillDebit(tx, mapping, amount, input.plan)) continue;
          const tied = billSpecificLinkForRule(tx, rule) || billNoteNamesPlanBill(tx, rule, input.plan);
          // New household closure dates require affirmative bill identity. Merchant and amount alone do not settle.
          if (!legacyClosedDates.includes(scheduledDate) && !householdReopeningBillProof(tx, rule, input.plan)) continue;
          if (!tied && (reopeningBudgetConflict(tx, rule, input.plan, mapDoc)
            || reopeningHasPossibleReturn(tx, input.plan, input.transactions))) continue;
        }
        const relation = reopening ? BANK_REOPENING_RELATION : ordinaryRelation;
        if (!relation || (rule.earlyPayrollNote === true && rule.eventId === 'payroll' && scheduledDate > tx.date
          && relation !== EARLY_PAYROLL_NOTE_RELATION && relation !== LM_MATCHED_RELATION)) continue;
        // The normal due-day matcher runs before the R46 fallback. Require the same affirmative identity
        // for a schedule-trusted bill here, while preserving the existing direct ledger links.
        if (rule.settlesWhen === SETTLES_WHEN_SCHEDULE_TRUST_ON_DUE && rule.direction === 'debit'
          && scheduled[0].kind === 'bill' && relation !== LM_MATCHED_RELATION && identityTier !== 'recurring'
          && identityTier !== 'item-note' && !billNoteNamesPlanBill(tx, rule, input.plan)
          && !(LM_FOUND_ITEM.has(tx) && billPaidTie(tx, [rule]))
          && !(billMerchantEvidenceTier(identityTier)
            && qualifyingBillPaymentHistory(input, rules, rule, tx, scheduled[0].amount, scheduledDate))) continue;
        if (rule.settlesWhen === SETTLES_WHEN_AMOUNT_AT_LEAST) {
          const need = Math.abs(Number(scheduled[0].amount));
          if (!(Math.abs(amount) + IDENTITY_AMOUNT_EPSILON >= need)) continue;
        }
        // Q1 (lead 2026-11-18): when Lunch Money itself paired a CREDIT rule's receipt to the occurrence, the
        // exact-scheduled-amount guard is not asked; the receipt settles at its actual amount. A debit rule keeps
        // the guard (Codex P2 on #1292). Without that pairing the incumbent guard applies unchanged.
        if (rule.settlesWhen === SETTLES_WHEN_EXACT_SCHEDULED_AMOUNT
          && !(rule.direction === 'credit' && (relation === LM_MATCHED_RELATION || markedPayday))) {
          const need = Math.abs(Number(scheduled[0].amount));
          if (!(isFinite(need) && isFinite(amount)
            && Math.abs(Math.abs(amount) - need) <= IDENTITY_AMOUNT_EPSILON)) {
            continue;
          }
        }
        const admission = overlap ? undefined : { tx, plan: input.plan, mapping,
          native: uniquePosted && (rule.settlementFrom !== SETTLEMENT_FROM_LM_MATCHED || relation === LM_MATCHED_RELATION) };
        const recentPaid = billRecentPaidIfShort(input, rules, rule, tx, amount, scheduled[0].amount, scheduledDate);
        if (reopening && !billPieceLinked(rule, tx) && !billAmountWithinRange(rule, amount, scheduled[0].amount, recentPaid)) continue;
        const tiedShort = admission && withKeptNo(input, NOT_TIED, rule.eventId, tx, scheduledDate, from => shortBillTie(rule, tx, amount, scheduled[0], recentPaid, from));
        if (!tiedShort && !billDebitAmountConsistent(rule, amount, scheduled[0].amount, admission, recentPaid)) continue;
        const onceOutsideWindow = onceNameOnly && Math.abs(Forecast.diffDays(tx.date, scheduledDate)) > OFF_DUE_BILL_DAYS;
        if ((merchantGate && !subscription) || onceOutsideWindow) {
          if (merchantGate && !withKeptNo(input, SISTER, rule.eventId, tx, scheduledDate, from =>
            !billCandidateConflicts(from, rules, billIds, rule, tx, amount, scheduledDate, scheduled[0].amount, recentPaid))) continue;
          if (labelNoteOnly || onceOutsideWindow
            || !(tiedShort || qualifyingBillPaymentHistory(input, rules, rule, tx, scheduled[0].amount, scheduledDate))) {
            if (reopening) continue;
            // Owner rule 2 stands: this name-only debit does not settle the bill. It is remembered (below) as that
            // occurrence's name-only payment, so its dollars are counted once, not as the bill and again as spending.
            // Surplus may be low but never high: only a payment of at most the plan is remembered. Anything above the plan
            // keeps its whole amount in Other spending (the excess is real spending the held bill would otherwise swallow).
            const planned = Math.abs(Number(scheduled[0].amount));
            // OPEN3: only a debit the packet itself counts is remembered. A row that is not native plan-currency (CAD) evidence is dropped from
            // the served packet, so its dollars are counted nowhere; remembering it would stop the walk deducting the bill and read the next
            // period too high. Same test as the retained-overlap path above (cad, no coverage conflict, settlement confirmed).
            if (uniquePosted && atlasAccountRole(mapping) === 'household-cash' && !tx.pendingReplacementHit && !tx.pendingPostedAmbiguous
              && tx.currency === 'cad' && !tx.coverageCurrencyConflict && !tx.currencySettlementUnconfirmed
              && !tx.isGroup && tx.parentId == null && Number.isFinite(planned) && amount <= planned + IDENTITY_AMOUNT_EPSILON) {
              const mine = nameOnlyByTx.get(String(tx.providerTransactionId)) || [];
              mine.push({ id: rule.eventId, date: scheduledDate, postingDate: tx.date,
                providerTransactionId: tx.providerTransactionId, observedAmount: amount });
              nameOnlyByTx.set(String(tx.providerTransactionId), mine);
            }
            continue;
          }
        }
        if (rule.transactionKind === 'transfer') {
          const counterpartCount = countTransferCounterparts(tx, rule, input, amount,
            diagnostic?.forDate(tx.date)?.forOccurrence(rule.eventId, scheduledDate));
          if (counterpartCount !== 1) {
            if (counterpartCount > 1) {
              const ambKey = rule.eventId + '@' + scheduledDate;
              const prior = counterpartAmbiguous.get(ambKey);
              counterpartAmbiguous.set(ambKey, {
                id: rule.eventId,
                date: scheduledDate,
                candidateCount: Math.max(counterpartCount, prior && prior.candidateCount || 0),
              });
            }
            continue;
          }
        }
        const key = rule.eventId + '@' + scheduledDate;
        if (firstNativeClaims.has(key)) continue; // another debit is still ordinary spending
        if (overlap) {
          // Keep these out of every settlement, verification and Paid input.
          const id = String(tx.providerTransactionId);
          const candidates = retainedBillHits.get(id) || new Map();
          const unambiguous = unambiguousDebit && rule[RULE_SET_RECURRING_OWNERS]?.get(linkedTo)?.size === 1;
          candidates.set(key, { id: rule.eventId, date: scheduledDate, unambiguous });
          retainedBillHits.set(id, candidates);
          continue;
        }
        const byOccurrence = reopening ? reopeningHits : eventHits;
        const list = byOccurrence.get(key) || [];
        // The stronger salary packet and its legacy same-day transfer are
        // one credit, not two compatible receipts for the same occurrence.
        const sameTx = list.find(hit => String(hit.providerTransactionId) === String(tx.providerTransactionId));
        if (sameTx) {
          // A provider id seen on two posted rows is not one clean single leg.
          if (sameTx.singleLegSettles === true && sameTx.singleLegDuplicateId !== true
            && rule.singleLegSettles === true) sameTx.singleLegDuplicateId = true;
          continue;
        }
        const hit = {
          id: rule.eventId,
          date: scheduledDate,
          postingDate: tx.date,
          postingDateRelation: relation,
          direction: rule.direction || null,
          providerTransactionId: tx.providerTransactionId,
          providerAccountId: tx.providerAccountId,
          payee: tx.payee,
          identity: ruleIdentityLabel(rule),
          amountNotUsed: true,
          observedAmount: amount,
          atlasAccountId: mapping.canonical.id,
          settlesWhen: rule.settlesWhen || null,
          identityEvidence: identityTier || null,
          sameAccountSplitLegs: rule.sameAccountSplitLegs === true,
          // Linked only through the above-range bill tie (aboveRangeTiedBillDebit): it must stand alone (below).
          ...(tiedShort ? { tiedShort } : !billDebitWithinRange(rule, amount, scheduled[0].amount, recentPaid) ? { aboveRangeTie: true } : {}),
          ...(rule.singleLegSettles === true && rule.settlesWhen === SETTLES_WHEN_TWO_LEG_SUM
            ? { singleLegSettles: true,
              ...((postedIdCount.get(String(tx.providerTransactionId)) || 0) > 1 ? { singleLegDuplicateId: true } : {}) }
            : {}),
        };
        if (subscription) {
          // Prefer an existing due-day receipt regardless of input order.
          subscriptionHits.set(key, subscriptionHits.has(key) ? null : hit);
          continue;
        }
        if (uniquePosted && payeeOnlyRules.has(rule)) {
          const key = receipt || postedBillReceiptKey(tx, input.transactionWindow, mapping, input.plan);
          if (key) receiptByHit.set(hit, { receipt: key, id: hit.id, date: hit.date });
        }
        list.push(hit);
        byOccurrence.set(key, list);
      }
    }
  }
  for (const tx of input.transactions || []) {
    const inherited = tx && tx.pendingReplacementHit;
    if (!inherited || !inherited.id || !inherited.date || !hasPostedReceipt(tx)) continue;
    // TICKFAM4 item 5: an inherited pending-replacement hit settles only as a plan-currency debit does.
    if (!(tx.currency === 'cad' && !tx.coverageCurrencyConflict && !tx.currencySettlementUnconfirmed)) continue;
    if (cardMinimumNeedsConfirmation(input.plan, inherited.id, input.accountMap)) continue;
    const key = inherited.id + '@' + inherited.date;
    if (firstNativeClaims.has(key) || candidateTransactionIds(inherited).some(id => firstNativeReceipts.has(String(id)))) continue;
    const list = eventHits.get(key) || [];
    if (list.some(hit => String(hit.providerTransactionId) === String(inherited.providerTransactionId))) {
      continue;
    }
    list.push(inherited);
    eventHits.set(key, list);
  }
  // Two candidate debits for one occurrence cancel nothing (Grok Bot, rule 17, ts 1795922955.712329): an above-range
  // debit links only as its occurrence's one candidate. Beside any other candidate it is dropped, so that occurrence is
  // decided exactly as before the above-range tie existed and the debit stays counted where it was (Other spending).
  const removedAboveRangeClaims = new Set();
  for (const [key, list] of eventHits) {
    if (list.length < 2 || !list.some(hit => hit && hit.aboveRangeTie === true)) continue;
    const rest = list.filter(hit => !(hit && hit.aboveRangeTie === true));
    if (rest.length) eventHits.set(key, rest);
    else {
      eventHits.delete(key);
      // The rejected candidates still make this occurrence unsafe for a HELOC cash-overlap veto.
      removedAboveRangeClaims.add(key);
    }
  }
  for (const [key, hit] of subscriptionHits) {
    if (hit && !eventHits.has(key)) eventHits.set(key, [hit]);
  }
  for (const hit of scheduleTrustCandidates(input)) {
    if (cardMinimumNeedsConfirmation(input.plan, hit.id, input.accountMap)) continue;
    const key = hit.id + '@' + hit.date;
    if (eventHits.has(key)) continue;
    if (hit.id === 'spotify' && hit.date === '2026-09-23') {
      const evidence = soleOwnerConfirmedSpotifyTransaction(input.transactions, input.accountMap);
      if (evidence) {
        hit.providerTransactionId = evidence.providerTransactionId;
        hit.postingDate = evidence.date || hit.postingDate;
      }
    }
    eventHits.set(key, [hit]);
  }
  const offDueShared = addOffDueBillHits(input, rules, billIds, postedIdCount, eventHits);
  const ownerShared = addOwnerWindowBillHits(input, rules, billIds, postedIdCount, eventHits);
  addCardPaidLateBillHits(input, rules, billIds, postedIdCount, eventHits);
  addRecurringVerifiedBillHits(input, rules, billIds, postedIdCount, eventHits);
  addPostedBillChargeHits(input, rules, billIds, postedIdCount, eventHits);
  addFirstWordCardBillHits(input, rules, billIds, postedIdCount, eventHits);
  bindScheduleTrustSoleDebits(input, rules, postedIdCount, eventHits, nameOnlyByTx);
  addClearLinkedCashBillHits(input, rules, billIds, postedIdCount, eventHits);
  // All older candidates defer to the same proved receipt and due date only.
  for (const [key, hits] of eventHits) {
    if (firstNativeClaims.has(key)) { eventHits.set(key, [firstNativeClaims.get(key)]); continue; }
    const rest = hits.filter(hit => !candidateTransactionIds(hit).some(id => firstNativeReceipts.has(String(id))));
    if (rest.length) eventHits.set(key, rest); else eventHits.delete(key);
  }
  for (const key of firstNativeClaims.keys()) { offDueShared?.delete(key); ownerShared?.delete(key); }
  const unique = [];
  const ambiguous = [];
  // Q2 (owner decision 6967081727): one near-amount-and-payday credit that qualifies for two or more
  // occurrences leaves every one of them To confirm. Found across ALL qualifying hits, before any occurrence
  // is classified, so an occurrence that is also ambiguous for another reason cannot hide the reuse.
  const nearKeysByTx = new Map();
  for (const [key, hits] of eventHits) {
    for (const hit of hits) {
      if (!hit || hit.settlesWhen !== SETTLES_WHEN_NEAR_AMOUNT_AND_PAYDAY) continue;
      const keys = nearKeysByTx.get(String(hit.providerTransactionId)) || new Set();
      keys.add(key);
      nearKeysByTx.set(String(hit.providerTransactionId), keys);
    }
  }
  const nearShared = new Set([...nearKeysByTx.values()].filter(keys => keys.size > 1).flatMap(keys => [...keys]));
  // A payment the bank returned pays nothing, alone or beside the payment made again for that due date.
  const returnsIn = hits => returnedBillPairs(input.transactions || [], hits, input.plan, rules, input.transactionWindow, input.asOf, nameOnlyByTx, nativeReturns);
  const billReturns = returnsIn([...eventHits.values()].flat());
  for (const [key, found] of eventHits) {
    const hits = found.filter(hit => !billReturns.has(hit?.providerTransactionId));
    if (nearShared.has(key) || offDueShared?.has(key) || ownerShared?.has(key)) {
      ambiguous.push({ key, id: hits[0] && hits[0].id, date: hits[0] && hits[0].date, hits,
        reason: 'transaction-consumed-twice' });
      continue;
    }
    const twoLegHits = hits.filter(hit => hit && hit.settlesWhen === SETTLES_WHEN_TWO_LEG_SUM);
    const otherHits = hits.filter(hit => !hit || hit.settlesWhen !== SETTLES_WHEN_TWO_LEG_SUM);
    // A pure shape keeps the incumbent decision. Standing bell is the
    // occurrence that can carry both a Travel Visa debit and a chequing-a
    // two-leg pair (or, owner 2026-11-21, one posted leg). Those shapes are
    // judged separately. A subset that is not accepted does not veto the
    // other shape. Two accepted shapes for one occurrence stay unresolved.
    const scheduledForKey = (scheduledOccurrence(input.plan, hits[0] && hits[0].id, hits[0] && hits[0].date) || [])[0];
    if (!twoLegHits.length || !otherHits.length) {
      const classified = classifyOccurrenceHits(key, hits, scheduledForKey && scheduledForKey.amount);
      if (classified.unique) unique.push(classified.unique);
      else if (classified.ambiguous) ambiguous.push(classified.ambiguous);
      continue;
    }
    const twoClass = classifyOccurrenceHits(key, twoLegHits, scheduledForKey && scheduledForKey.amount);
    const otherClass = classifyOccurrenceHits(key, otherHits, scheduledForKey && scheduledForKey.amount);
    if (twoClass.unique && otherClass.unique) {
      ambiguous.push({
        key,
        id: hits[0] && hits[0].id,
        date: hits[0] && hits[0].date,
        hits,
        reason: 'multiple-compatible-candidates',
        candidateCount: hits.length,
      });
      continue;
    }
    if (twoClass.unique) {
      unique.push(twoClass.unique);
      continue;
    }
    if (otherClass.unique) {
      unique.push(otherClass.unique);
      continue;
    }
    if (twoClass.ambiguous) ambiguous.push(twoClass.ambiguous);
    else if (otherClass.ambiguous) ambiguous.push(otherClass.ambiguous);
  }
  const byTx = new Map();
  for (const hit of unique) {
    for (const rawId of candidateTransactionIds(hit)) {
      const list = byTx.get(String(rawId)) || [];
      list.push(hit);
      byTx.set(String(rawId), list);
    }
  }
  const preferred = [];
  const droppedUpcoming = new Set();
  // Grok Bot (#1206, 6928328181): a recurring link and an item note naming DIFFERENT bills leave
  // neither the winner. That holds whatever their due dates: the outstanding-before-upcoming
  // preference below must not pick one of them (Astra's audit, #821 6934483625, observation 2),
  // so such a row goes on to the consumed-twice path (To confirm).
  const txById = new Map((input.transactions || []).map(tx => [String(tx && tx.providerTransactionId), tx]));
  const deliberateLinksDisagree = txId => {
    const tx = txById.get(String(txId));
    if (!tx) return false;
    const linkedTo = tx.recurringId == null ? '' : String(tx.recurringId).trim();
    const items = noteItemNames(tx.notes);
    const byRecurring = new Set(rules.filter(rule => linkedTo
      && ruleLunchMoneyRecurringIds(rule).includes(linkedTo)).map(rule => rule.eventId));
    const byItem = new Set(rules.filter(rule => items.length === 1
      && ruleLunchMoneyItemNames(rule).includes(items[0])).map(rule => rule.eventId));
    return byRecurring.size > 0 && byItem.size > 0 && [...byRecurring].some(id => !byItem.has(id));
  };
  for (const [txId, siblings] of byTx) {
    const outstanding = siblings.filter(hit => hit && hit.date <= hit.postingDate);
    const upcoming = siblings.filter(hit => hit && hit.date > hit.postingDate);
    if (outstanding.length && upcoming.length && !deliberateLinksDisagree(txId)
      && !siblings.some(hit => hit.postingDateRelation === EARLY_PAYROLL_NOTE_RELATION)) {
      for (const hit of upcoming) {
        droppedUpcoming.add(hit.id + '@' + hit.date + '@' + txId);
      }
    }
  }
  for (const hit of unique) {
    const txIds = candidateTransactionIds(hit).map(String);
    if (txIds.some(txId => droppedUpcoming.has(hit.id + '@' + hit.date + '@' + txId))) {
      continue;
    }
    preferred.push(hit);
  }
  const preferredByTx = new Map();
  for (const hit of preferred) {
    for (const rawId of candidateTransactionIds(hit)) {
      const list = preferredByTx.get(String(rawId)) || [];
      list.push(hit);
      preferredByTx.set(String(rawId), list);
    }
  }
  const uniqueOnce = [];
  const consumedTwice = new Set();
  for (const hit of preferred) {
    const txIds = candidateTransactionIds(hit).map(String);
    const conflictId = txIds.find(txId => (preferredByTx.get(txId) || []).length > 1);
    if (conflictId) {
      if (!consumedTwice.has(conflictId)) {
        consumedTwice.add(conflictId);
        const siblings = preferredByTx.get(conflictId) || [];
        ambiguous.push({
          key: siblings.map(s => s.id + '@' + s.date).sort().join(','),
          id: null,
          date: null,
          hits: siblings,
          reason: 'transaction-consumed-twice',
        });
      }
      continue;
    }
    if (!unsupportedAnnualFee(hit, txIds, txById, input, rules, eventHits)) uniqueOnce.push(hit);
  }
  for (const [key, row] of counterpartAmbiguous) {
    if (uniqueOnce.some(hit => hit && hit.id + '@' + hit.date === key)) continue;
    if (ambiguous.some(group => group && (group.key === key
      || (group.id === row.id && group.date === row.date)))) continue;
    ambiguous.push({
      key,
      id: row.id,
      date: row.date,
      hits: [],
      reason: 'multiple-compatible-candidates',
      candidateCount: row.candidateCount,
    });
  }
  diagnostic?.resolve();
  const retainedBillOverlaps = [];
  if (retainedBillHits.size) {
    const claimCounts = new Map();
    for (const candidates of retainedBillHits.values()) {
      for (const key of candidates.keys()) claimCounts.set(key, (claimCounts.get(key) || 0) + 1);
    }
    const ordinarilyClaimed = new Set([...eventHits.values()].flatMap(hits =>
      hits.flatMap(candidateTransactionIds).map(String)));
    for (const [providerId, candidates] of retainedBillHits) {
      if (candidates.size !== 1 || ordinarilyClaimed.has(providerId)) continue;
      const [[key, { id, date, unambiguous }]] = candidates;
      if (unambiguous && claimCounts.get(key) === 1 && !eventHits.has(key)
        && !removedAboveRangeClaims.has(key) && !counterpartAmbiguous.has(key)) {
        retainedBillOverlaps.push([providerId, { id, date }]);
      }
    }
  }
  // A name-only payment is kept only when it is one debit for one occurrence and nothing else claims either: a debit
  // named at two occurrences, two name-only debits for one occurrence, or an occurrence a hit or an ambiguity already
  // owns, stays exactly as before (ordinary spending beside the still-due bill, the cautious reading).
  const nameOnlyKeyCounts = new Map();
  for (const rows of nameOnlyByTx.values()) for (const row of rows) {
    const key = row.id + '@' + row.date;
    nameOnlyKeyCounts.set(key, (nameOnlyKeyCounts.get(key) || 0) + 1);
  }
  const claimedTx = new Set([...eventHits.values()].flatMap(hits => hits.flatMap(candidateTransactionIds).map(String)));
  // An occurrence the opening already names represented (or that sits before the opening boundary, which Forecast prints Paid) is
  // settled: a second debit near it is ordinary spending, never held on a bill that is already paid (nearDueBillCandidateIds' own rule).
  const openingPlan = input.plan && input.plan.opening;
  const openingBoundary = openingPlan && parseIsoDate(openingPlan.priorAsOf || openingPlan.asOf);
  const settledByOpening = new Set(((openingPlan && openingPlan.representedEvents) || [])
    .filter(row => row && row.id && row.date && (!input.asOf || Forecast.representedEventEffectiveBy(row, input.asOf)))
    .map(row => row.id + '@' + row.date));
  const nameOnlyOnceIds = new Set([].concat((input.plan && input.plan.bills) || [], (input.plan && input.plan.obligations) || [])
    .filter(row => row && row.frequency === 'once').map(row => row.id));
  // Any other debit, pending or posted, that names the same bill near the same occurrence (a pending twin, a sorted pending
  // row, a second payment): the evidence is then not one clean payment, so nothing is held and every dollar stays counted.
  const hasRival = row => { const nearDay = new Map(); return (input.transactions || []).some(other => {
    if (!other || String(other.providerTransactionId) === String(row.providerTransactionId)) return false;
    if (other.isGroup || other.parentId != null) return false;
    const otherAmount = lunchMoneyDebitAmount(other.amount);
    if (!(Number.isFinite(otherAmount) && otherAmount > 0)) return false;
    const near = date => parseIsoDate(date) && (Math.abs(Forecast.diffDays(date, row.date)) <= 2 || Math.abs(Forecast.diffDays(date, row.postingDate)) <= 2);
    let close = nearDay.get(other.date); // the rows lie on a few dozen days
    if (close === undefined) nearDay.set(other.date, close = !!near(other.date));
    if (!close) return false;
    return rules.some(rule => rule.eventId === row.id
      && (matchesIdentityFields(other, rule) || billNoteNamesPlanBill(other, rule, input.plan)));
  }); };
  const nameOnlyBillPayments = [];
  for (const [txId, rows] of nameOnlyByTx) {
    if (rows.length !== 1 || claimedTx.has(txId)) continue;
    const row = rows[0];
    const key = row.id + '@' + row.date;
    if (settledByOpening.has(key) || (openingBoundary && row.date < openingBoundary && !nameOnlyOnceIds.has(row.id)) || hasRival(row)) continue;
    if (nameOnlyKeyCounts.get(key) !== 1 || eventHits.has(key) || counterpartAmbiguous.has(key)
      || unique.some(hit => hit && hit.id + '@' + hit.date === key)
      || ambiguous.some(group => group && (group.key === key || (group.id === row.id && group.date === row.date)))) continue;
    nameOnlyBillPayments.push(row);
  }
  nameOnlyBillPayments.sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.id).localeCompare(String(b.id)));
  for (const [id, mate] of returnsIn(uniqueOnce)) billReturns.set(id, mate);
  const surviving = billReturns.size
    ? uniqueOnce.filter(hit => !billReturns.has(hit.providerTransactionId)) : uniqueOnce;
  if (reopeningHits.size) {
    const fallback = reopeningSettlements(input.plan, reopeningHits, uniqueOnce, ambiguous,
      nameOnlyBillPayments, retainedBillOverlaps, settledByOpening).filter(hit =>
      !unsupportedAnnualFee(hit, candidateTransactionIds(hit).map(String), txById, input, rules, reopeningHits));
    const returned = returnsIn(fallback);
    for (const hit of fallback) {
      if (!returned.has(hit.providerTransactionId)) surviving.push(hit);
    }
    for (const [id, mate] of returned) if (!billReturns.has(id)) billReturns.set(id, mate);
  }
  // One order for every settled or doubtful bill, whichever path found it: after the salaries, which keep the order they have, by the place of its
  // payment in the reading, then its due date and its name; one without a payment stands last. A replay from the server's own copy can find a bill by
  // another path, and the strict comparison of both readings (live-plan.js) would refuse the reading for the order alone (#2741).
  const placeOf = new Map((input.transactions || []).map((tx, index) => [String(tx && tx.providerTransactionId), index]));
  const place = hits => Math.min(Infinity, ...hits.flatMap(candidateTransactionIds).map(id => placeOf.get(String(id)) ?? Infinity));
  const inOneOrder = (list, hitsOf) => {
    const isBill = row => isBillOrObligationEvent(input.plan, row.id), bills = list.filter(isBill)
      .map(row => ({ row, at: place(hitsOf(row)), name: row.date + ' ' + row.id }));
    bills.sort((a, b) => (a.at !== b.at ? (a.at < b.at ? -1 : 1) : a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    list.splice(0, list.length, ...list.filter(row => !isBill(row)), ...bills.map(({ row }) => row));
  };
  inOneOrder(surviving, hit => [hit]);
  inOneOrder(ambiguous, group => group.hits || []);
  // The claims that settled nothing (neither their payment nor their due date is settled by another one), where the window alone would not make them.
  const keysOf = hit => [hit.id + '@' + hit.date, ...candidateTransactionIds(hit).map(String)], settledBy = new Set(surviving.flatMap(keysOf));
  const openAnswers = [...eventHits.values()].flat().flatMap(hit => {
    if (!hit || keysOf(hit).some(key => settledBy.has(key)) || !(hit.tiedShort || billMerchantEvidenceTier(hit.identityEvidence))) return [];
    const rule = rules.find(row => row.eventId === hit.id), [event] = scheduledOccurrence(input.plan, hit.id, hit.date);
    const tx = (input.transactions || []).find(row => row.providerTransactionId === hit.providerTransactionId);
    if (event?.kind !== 'bill') return [];
    const recentPaid = from => billRecentPaidAmount(from, rules, rule, tx, event.amount, hit.date), paid = recentPaid(input);
    const bare = { ...input, billHistoryTransactions: [], billPieces: null }, known = recentPaid(bare);
    return paid === known && (!hit.tiedShort || shortBillTie(rule, tx, hit.observedAmount, event, known, bare)) ? []
      : billPiecesAnswer({ ...hit, id: UNDECIDED + hit.id }, input.transactions, paid);
  });
  return { unique: surviving.map(hit => {
    const original = Forecast.statementOccurrenceIdentity(input.plan, hit.id, hit.date);
    return original === hit.date ? hit : { ...hit, scheduledDate: original };
  }), ambiguous, billPieces: surviving.filter(hit => hit.tiedShort || hit.paidEarly || hit.crossAccountLinked || billMerchantEvidenceTier(hit.identityEvidence)
    // A debit bound to a bill the schedule settles (bindScheduleTrustSoleDebits): bound by its last amount paid.
    || (input.refusals && hit.settlesWhen === SETTLES_WHEN_SCHEDULE_TRUST_ON_DUE)).flatMap(hit => {
    const rule = rules.find(row => row.eventId === hit.id), [event] = scheduledOccurrence(input.plan, hit.id, hit.date);
    const tx = (input.transactions || []).find(row => row.providerTransactionId === hit.providerTransactionId);
    if (hit.crossAccountLinked) return billPiecesAnswer({ ...hit, id: hit.crossAccountLinked }, input.transactions, null);
    return billPiecesAnswer(hit, input.transactions,
      event?.kind === 'bill' ? billRecentPaidAmount(input, rules, rule, tx, event.amount, hit.date) : null);
  }).concat(openAnswers),
  postedBillReceipts: surviving.map(hit => receiptByHit.get(hit)).filter(Boolean), retainedBillOverlaps, nameOnlyBillPayments,
  ...(billReturns.size ? { billReturns } : {}) };
  }
}

function sanitizedSameDayInboundAmbiguity(groups) {
  return (groups || [])
    .filter(group => group && group.id && group.date)
    .map(group => ({
      id: group.id,
      date: group.date,
      reason: group.reason || 'multiple-compatible-candidates',
      candidateCount: Number(group.candidateCount) > 0
        ? Number(group.candidateCount)
        : ((group.hits || []).length || 0),
      // Earliest posting among the competing hits (a date, never provider
      // text). An early-income hold needs a posting already in the opening.
      earliestPostingDate: (group.hits || []).map(hit => hit && hit.postingDate)
        .filter(date => parseIsoDate(date)).sort()[0] || null,
    }));
}

function representedEventCandidates(input) {
  return representedEventHitGroups(input).unique;
}
// OD-089 (owner): a pending debit pays a household bill on the evidence that settles it once it has posted. The posted matcher runs once
// more with the pending debits standing in as posted. Posted money that pays its bill keeps it; when more pieces
// are still to come it keeps its own row, and only the pending pieces make this one.
function pendingBillPayments(input, posted, absentPendingIds) {
  const { plan, transactions } = input, standIns = new Map(), pendingAmounts = new Map();
  for (const tx of transactions || []) {
    if (!tx || tx.pending !== true || tx.contradictoryEvidence === true || tx.pendingPostedDuplicate === true || tx.pendingPostedAmbiguous === true
      || absentPendingIds.has(String(tx.providerTransactionId)) || !(lunchMoneyDebitAmount(tx.amount) > 0)
      || !['household-cash', 'revolving-credit'].includes(atlasAccountRole(mappingFor(input.accountMap, tx.providerAccountId)))) continue;
    standIns.set(tx, Object.assign(Object.defineProperties({}, Object.getOwnPropertyDescriptors(tx)), { pending: false, savingsPostingEvidence: 'posted' }));
    pendingAmounts.set(String(tx.providerTransactionId), lunchMoneyDebitAmount(tx.amount));
  }
  if (!standIns.size) return [];
  stampRecurringFoundTransactions([...standIns.values()], input.recurringItems, input.identityRules, plan);
  const idsOf = hit => candidateTransactionIds(hit).map(String);
  const refusals = input.refusals && [];
  const found = representedEventHitGroups({ ...input, transactions: transactions.map(tx => standIns.get(tx) || tx), salaryDiagnostic: null, refusals, pendingToo: true });
  input.refusals?.push(...refusals.filter(row => pendingAmounts.has(row.ids[0])));
  // An incomplete ledger list, or no bill rule left, gives no answers at all.
  input.answers?.push(...(found.billPieces || []).filter(row => openAnswerKind(row) && row.ids.some(id => pendingAmounts.has(id)))
    .map(row => ({ ...row, seal: billPiecesSeal(row, transactions) })));
  return found.unique.flatMap(hit => {
    const bill = plan?.bills?.find(row => row?.id === hit.id), ids = idsOf(hit).filter(id => pendingAmounts.has(id));
    if (!bill || !ids.length) return [];
    const pieces = found.billPieces.filter(row => row.billId === hit.id && row.date === hit.date).map(row => ({ ...row, seal: billPiecesSeal(row, transactions) }));
    const before = (posted || []).find(row => row.id === hit.id && row.date === hit.date), short = before && before.tiedShort;
    // A posted piece that is the bill's only beside the pending one: alone, among the posted payments, it is not.
    if (!before) input.refusals?.push(...idsOf(hit).filter(id => !pendingAmounts.has(id)).map(id => keptNo(NOT_TIED, hit.id, id, hit.date)));
    if (!before) return [{ ...hit, pieces }];
    if (!short || !(idsOf(before).length < short.usual) || !idsOf(before).every(id => idsOf(hit).includes(id))) return [];
    return [{ ...hit, pieces, providerTransactionId: ids[0], providerTransactionIds: ids,
      observedAmount: Math.round(ids.reduce((sum, id) => sum + pendingAmounts.get(id), 0) * 100) / 100,
      tiedShort: { ...short, usual: short.usual - idsOf(before).length } }];
  });
}

// A qualified posted receipt can be in today's stock before its nominal
// occurrence. This is uncertainty evidence only: never select a settlement,
// change the calendar, or attach the receipt to a future represented event.
// How far before the observation window the income's own schedule is read for the occurrence just
// before a credit (covers monthly and quarterly incomes).
const LATE_POSTING_LOOKBACK_DAYS = 100;
function futureIncomeUncertainty(input, represented, ambiguous) {
  const window = input.transactionWindow, asOf = input.asOf;
  const empty = { asOf, status: 'ready', issues: [] };
  if (!window || window.complete !== true || window.hasMore === true || window.truncated === true
      || !parseIsoDate(window.startDate) || !parseIsoDate(asOf)
      || window.endDate !== asOf || window.startDate > asOf || !input.plan) return empty;
  const used = new Set((represented || []).flatMap(candidateTransactionIds));
  // Occurrences the observer already claims: a unique represented receipt, or competing
  // compatible credits. A future occurrence with competing credits already posted on or before
  // this opening is held precisely by live-plan earlyIncomeAmbiguityGuards (the same three
  // conditions: it is after the opening, a credit is already in it, and it is an exact scheduled
  // occurrence), which withholds just that occurrence and keeps the cap; the wider guard for
  // other scheduled incomes leaves exactly those to it rather than withholding more. Any other
  // ambiguous group is not skipped here.
  const ambiguousKeys = new Set((ambiguous || []).filter(group => group && group.id && group.date
    && group.date > asOf && (group.hits || []).some(hit => hit && parseIsoDate(hit.postingDate) && hit.postingDate <= asOf)
    && Forecast.prepaidIncomeOccurrence(input.plan, group.id, group.date, asOf))
    .map(group => String(group.id) + '@' + String(group.date)));
  const claimedKeys = new Set([...(represented || []).filter(candidate => candidate && candidate.id && candidate.date)
    .map(candidate => String(candidate.id) + '@' + String(candidate.date)), ...ambiguousKeys]);
  const native = tx => tx && tx.pending !== true && tx.contradictoryEvidence !== true
    && tx.currencySettlementUnconfirmed !== true && tx.currency === 'cad'
    && parseIsoDate(tx.date) && tx.date >= window.startDate && tx.date <= asOf
    && tx.providerTransactionId != null && !used.has(String(tx.providerTransactionId));
  const identityRules = stampRuleSetClaims(input.identityRules).filter(rule => ruleHasIdentity(rule));
  const rules = identityRules.filter(rule => rule.direction === 'credit' && rule.atlasAccountId === 'chequing-a');
  // U6 (lead, boundary (ii)): a plain credit that could be her pay but posted before the owner's window. A credit
  // the near-amount matcher placed under any occurrence (settled, or competing To confirm) is explained by it and
  // never held here; every other candidate passed the matcher's exclusions and differs only in timing or amount.
  const secondPay = nearPaydaySalaryHits(input, identityRules);
  const nearPaydayExplained = new Set(secondPay.map(hit => String(hit.providerTransactionId))
    .concat([...secondPay.landed].filter(([, deposit]) => deposit.salaryDepositWhole).map(([tx]) => String(tx.providerTransactionId))));
  const nearPaydayEarly = nearPaydaySalaryCandidates(input, identityRules)
    .filter(candidate => !nearPaydayExplained.has(String(candidate.tx.providerTransactionId)));
  const payroll = rules.filter(rule => rule.eventId === 'payroll' && rule.transactionKind !== 'transfer');
  const salaryIds = new Set(['amandaSalary15', 'amandaSalaryMonthEnd']);
  const salary = rules.filter(rule => salaryIds.has(rule.eventId)
    && (rule.transactionKind === 'transfer' ? ruleCounterpartExternalId(rule)
      && Array.isArray(rule.salaryReceiptPayeePatterns) && rule.salaryReceiptPayeePatterns.length
      : rulePayeePatterns(rule).length || nearPaydayRule(rule)));
  // Every other scheduled income with its own credit identity rule into Bills is held to
  // the same rule as payroll: a posting after its previous occurrence that no occurrence
  // claimed may be the NEXT occurrence arriving early, which the cash walk would count a
  // second time. A transfer-kind rule without salary receipt evidence cannot be proven
  // either way here and is left to its own matcher.
  const named = new Set(['payroll', 'amandaSalary15', 'amandaSalaryMonthEnd']);
  const otherRules = rules.filter(rule => !named.has(rule.eventId) && rule.transactionKind !== 'transfer');
  const otherIds = new Set(otherRules.map(rule => rule.eventId));
  const others = [...otherIds].map(id => otherRules.filter(rule => rule.eventId === id));
  const groups = [payroll, salary, ...others].filter(group => group.length);
  const end = Forecast.knowledgeHorizon(input.plan, asOf).end;
  const schedule = scheduledEventsOnRange(input.plan, window.startDate, end)
    .filter(event => event.kind === 'income' && event.amount > 0)
    .sort((left, right) => left.date.localeCompare(right.date));
  const issues = [], unassignedPayroll = new Map();
  const uncertainPaydays = [];
  // A proven second-pay deposit that is not linked to its payday (readSecondPay) counts by itself, in the period it landed.
  // The cash is in the balance, so a payday still to come is left out of the cash walk.
  // Once they use up a payday's plan it is claimed, so the early check below still reads an extra deposit of half the next
  // pay or more as possibly that pay arriving early.
  for (const [tx, deposit] of secondPay.landed) {
    if (!native(tx)) continue;
    unassignedPayroll.set(tx, deposit);
    if (deposit.salaryDepositCovered) claimedKeys.add(deposit.salaryDepositStream + '@' + deposit.salaryDepositPayday);
    uncertainPaydays.push({ id: deposit.salaryDepositStream, date: deposit.salaryDepositPayday,
      earliestPostingDate: tx.date, candidateCount: 1 });
  }
  for (const group of groups) {
    const ids = new Set(group.map(rule => rule.eventId));
    const events = schedule.filter(event => (group === salary ? salaryIds : ids).has(event.id));
    const payrollLmMatched = ids.has('payroll') && (input.transactions || []).some(tx => LM_MATCHED.get(tx)?.eventId === 'payroll');
    if ((group === payroll && !payrollLmMatched) || group === salary) {
      // Keep an employer credit in dated cash when it may be the prior
      // unpaid payday. Beyond the existing late-match window, even a
      // unique credit does not establish an occurrence or use its amount.
      // Only existing employer evidence can put the second salary in doubt.
      // Reuse the approved near-payday exclusions even outside its date window.
      // Grok Q2. An alias on the original deposit or an appended numeric
      // reference can flag duplicate risk. This never earns a settlement.
      const employerAlias = (tx, rule) => {
        const fields = identityPayeeFields(tx).concat(identityOriginalNameFields(tx))
          .filter(value => typeof value === 'string');
        const names = fields.concat(fields.map(value => value.trim().replace(/\s+\d+$/, '')));
        const aliases = nearPaydayRule(rule) ? rule.salaryReceiptPayeePatterns : rulePayeePatterns(rule);
        return Array.isArray(aliases) && aliases.some(alias => anyIdentityFieldMatches(names, alias, 'exact'));
      };
      const salaryCandidate = (tx, rule) => nearPaydayRule(rule)
        ? nearPaydayEarly.some(hit => hit.tx === tx && hit.rule === rule && (hit.salaryEvidence || employerAlias(tx, rule)))
        : rule.transactionKind !== 'transfer' && salaryDescriptionEligible(tx)
          && (['payee', 'original-name'].includes(transactionIdentityEvidence(tx, rule))
            || (!identityEvidenceExcluded(tx, rule) && !ruleOriginalNamePatterns(rule).length
              && !ruleLunchMoneyCategoryIds(rule).length && !ruleLunchMoneyRecurringIds(rule).length
              && !ruleLunchMoneyItemNames(rule).length && employerAlias(tx, rule)));
      const posted = (input.transactions || []).filter(tx => native(tx) && hasPostedReceipt(tx) && !secondPay.landed.has(tx)
        && lunchMoneyDebitAmount(tx.amount) < 0
        && mappingFor(input.accountMap, tx.providerAccountId)?.canonical?.id === 'chequing-a'
        && (group === salary ? group.some(rule => salaryCandidate(tx, rule)) : group.some(rule => matchesIdentityFields(tx, rule))));
      const linkedElsewhere = (tx, due) => {
        const link = String(tx.recurringId ?? '').trim(), listed = LM_FOUND_ITEM.get(tx) || '';
        return (!!link || !!listed) && (group !== payroll || !listed || LM_FOUND_PAYDAY.get(tx) !== due || (!!link && link !== listed)
          || group.some(rule => recurringLinkClaimedElsewhere(rule, listed)));
      };
      for (const [index, event] of events.entries()) {
        const next = events[index + 1];
        if (!next || claimedKeys.has(event.id + '@' + event.date)
            || (ambiguous || []).some(row => row.id === event.id && row.date === event.date)
            || (input.plan.opening?.representedEvents || []).some(row => row?.id === event.id
              && row.date === event.date && (row.effectiveAsOf || input.plan.opening.asOf) <= asOf)) continue;
        // The early-pay note rule declines an unmarked receipt. Once payday
        // arrives, keep the double-count risk on that occurrence only. A hold
        // cannot assign the deposit, change observed cash or settle payroll.
        if (group === payroll && event.date <= asOf) {
          for (const tx of posted) {
            if (tx.date >= event.date || Forecast.businessDaysAfter(tx.date, event.date) !== 1
                || !group.some(rule => rule.earlyPayrollNote === true && matchesIdentityFields(tx, rule))) continue;
            unassignedPayroll.set(tx, { ...unassignedPayroll.get(tx), possibleEarlyPayrollDate: event.date });
          }
        }
        const candidates = posted.filter(tx => tx.date > event.date && tx.date < next.date
          && (group !== salary || event.date >= Forecast.spendingCycle(input.plan, tx.date)?.start
            || Math.abs(lunchMoneyDebitAmount(tx.amount)) >= event.amount / 2 - IDENTITY_AMOUNT_EPSILON));
        // Distinct posted second-earner deposits on different days are
        // dated cash even if none establishes a payday. Keep competing
        // same-day rows and the primary payroll under their existing hold.
        if (!candidates.length || (candidates.length > 1 && (group !== salary
            || new Set(candidates.map(tx => tx.date)).size !== candidates.length))) continue;
        if (candidates.some(tx => !tx.isIncome || tx.isGroup || tx.parentId != null || tx.splitIdentity || tx.isLedgerGroup
            || tx.pendingPostedAmbiguous || tx.pendingPostedDuplicate || tx.pendingReplacementHit
            || tx.coverageCurrencyConflict || transactionIsTransfer(tx) || explicitPersonalOwnerFromTagsNotes(tx)
            || linkedElsewhere(tx, event.date) || noteItemNames(tx.notes).length
            || (group === payroll && Forecast.businessDaysAfter(event.date, tx.date) <= PAYROLL_LATE_BUSINESS_DAYS)
            || (group === salary && (tx.excludeFromTotals || mappingFor(input.accountMap, tx.providerAccountId)?.atlasRole !== 'household-cash'
              || !group.some(rule => rule.eventId === event.id && salaryCandidate(tx, rule))
              || rules.some(rule => !salaryIds.has(rule.eventId) && matchesIdentityFields(tx, rule))))
            || LM_MATCHED.has(tx) || LM_FOUND_AMBIGUOUS.has(tx)
            || (group === payroll && /early pay for scheduled payday/i.test(tx.notes || ''))
            || (input.transactions || []).some(other => other && other !== tx
              && String(other.providerTransactionId) === String(tx.providerTransactionId)))) continue;
        for (const tx of candidates) {
          // At or beyond halfway we cannot rely on another whole salary.
          // Hold the projection only. Neither payday is marked as received.
          const namesNext = group === salary && String(tx.notes || '').split(/\r?\n/)
            .some(line => line.trim().toLowerCase() === 'early pay for scheduled payday ' + next.date);
          const overlapsNext = namesNext || (Forecast.diffDays(event.date, tx.date) >= Forecast.diffDays(tx.date, next.date)
            && (group !== salary || Math.abs(lunchMoneyDebitAmount(tx.amount)) >= next.amount / 2 - IDENTITY_AMOUNT_EPSILON));
          unassignedPayroll.set(tx, { unassignedPayrollPrior: event.date,
            ...(group === salary ? { unassignedSalaryStream: event.id } : {}),
            ...(group === salary && overlapsNext ? { unassignedSalaryNext: next.date } : {}) });
          if (next.date > asOf && overlapsNext) {
            uncertainPaydays.push({ id: next.id, date: next.date, earliestPostingDate: tx.date, candidateCount: candidates.length });
          }
        }
      }
    }
    const futureDate = events.find(event => event.date > asOf)?.date;
    if (!futureDate) continue;
    // Bound overlap by the native preceding income occurrence (both Amanda
    // slots share one employer packet), clipped to complete provider coverage.
    const previous = events.filter(event => event.date <= asOf).map(event => event.date).sort().pop();
    const afterPrevious = tx => !previous || tx.date > previous;
    // A credit right after an occurrence that nothing claimed is that occurrence's LATE
    // posting (income has no after-the-day tolerance, so a deposit one day late, or Friday's
    // landing Monday, is unclaimed), not an early one for the next occurrence. Only the
    // occurrence just before the credit decides: when it IS claimed, an extra credit can be the
    // next one arriving early, whatever older occurrences did. Limited to the other scheduled
    // incomes; payroll has its own narrower one-business-day rule below, and the salary pair keeps its rule.
    const previousEvent = events.filter(event => event.date <= asOf)
      .sort((left, right) => left.date.localeCompare(right.date)).pop();
    const earlierUnclaimed = !!previousEvent && !claimedKeys.has(previousEvent.id + '@' + previousEvent.date);
    // The occurrence just before the credit is read from the income's own schedule, even when it
    // is dated BEFORE the window starts (an Aug 12 occurrence for a window that opens Aug 13).
    // Nothing in the window can claim it, so its claim cannot be seen and it counts as
    // UNCLAIMED: a credit that is its late posting stays live, exactly as before the guard was
    // widened. Only the credit's nearness tells a late posting from an early one for the next
    // occurrence (an Aug 13 credit is one day after Aug 12 and a month before Sep 12; an Aug 20
    // credit is a month after Jul 21 and one day before Aug 21): the credit is late for the
    // earlier occurrence only when strictly nearer to it than to the next, and a tie cannot be
    // proven late, so it is held. Without any occurrence in reach, nothing proves lateness.
    const lookback = Forecast.addDays(window.startDate, -LATE_POSTING_LOOKBACK_DAYS);
    const priorEvent = previousEvent || (otherIds.has(group[0].eventId) && lookback
      ? scheduledEventsOnRange(input.plan, lookback, Forecast.addDays(window.startDate, -1))
        .filter(event => ids.has(event.id) && event.kind === 'income' && event.amount > 0)
        .sort((left, right) => left.date.localeCompare(right.date)).pop() : null);
    const lateOfEarlier = credit => previousEvent ? earlierUnclaimed
      : !!priorEvent && Forecast.diffDays(priorEvent.date, credit.date) < Forecast.diffDays(credit.date, futureDate);
    // Payroll late-posting hold-off (#1290). Since #1325 the matcher itself SETTLES a plain payroll credit one
    // business day late (payrollLatePayday), and a settled credit is in `used`, so it never reaches this check: the
    // matcher is the one path for every late pay it settles. What remains here is narrower and settles nothing: it
    // only keeps the plan live, with the payday still To confirm and the figures estimated, for an exact-amount late
    // credit the matcher declined. Three cases remain (test/test-payroll-late-hold-off-remaining.js): (a) another
    // credit of the same identity competes for the payday (an early one, say), so the matcher's late cover stands
    // down; (b) the credit also fits another income's occurrence, so the matcher leaves it unresolved; (c) a payroll
    // rule that is not the plain shape (it names a posting-date rule or a settlement mode), which the late cover does
    // not read. A posted payroll credit dated within one business day after the payday just before it (Friday's pay
    // landing Monday), when nothing claimed that payday, is that payday's late posting and is never the next pay
    // arriving early. Business days are Forecast's (Monday to Friday, no holiday calendar), so a payday followed
    // by a weekday holiday is two business days to the Tuesday and still holds. At most ONE credit is absorbed per
    // payday: a second qualifying credit is unexplained and holds exactly as before, as does any credit that is not
    // explicitly posted, not of exactly the scheduled amount, not strictly nearer that payday than the next, or later
    // than one business day.
    // A payday whose own receipts already compete (an ambiguous group for that exact occurrence, on any date) is
    // not unclaimed in the sense this needs: its receipt is unresolved, so a later credit stays held as before.
    // Only a credit of EXACTLY the payday's scheduled amount is absorbed (#1290 review): this hold-off settles nothing,
    // so Forecast publishes the payday's scheduled amount, which equals the credit only when the amounts are equal.
    // A short, tiny or oversized late credit the matcher declined holds exactly as before.
    const previousAmbiguous = !!previousEvent && (ambiguous || []).some(group => group
      && String(group.id) === String(previousEvent.id) && String(group.date) === String(previousEvent.date));
    let payrollLateAbsorbed = 0;
    // Q1: when Lunch Money's own pairing took authority over payroll in THIS observation (stampLunchMoneyMatched
    // stamped a payroll deposit, with a payday or with none), LM decides which payday each linked deposit settles,
    // so this hold-off stands aside. When the read is absent, unavailable or inconsistent, nothing is stamped and
    // the hold-off applies as before. Its removal is the closure step once the item is named (BACKLOG), when LM's
    // pairing decides cases (a) to (c) above.
    const payrollLateOfEarlier = credit => !payrollLmMatched && !!previousEvent && earlierUnclaimed && !previousAmbiguous
      && credit.savingsPostingEvidence === 'posted' && credit.date > previousEvent.date
      && Math.abs(Math.abs(lunchMoneyDebitAmount(credit.amount)) - Math.abs(Number(previousEvent.amount))) <= IDENTITY_AMOUNT_EPSILON
      && Forecast.businessDaysAfter(previousEvent.date, credit.date) <= 1
      && Forecast.diffDays(previousEvent.date, credit.date) < Forecast.diffDays(credit.date, futureDate);
    let unresolved = false;
    const unproven = new Set();
    // The early plain-credit hold (U6, boundary (ii) as narrowed by the #1334 review), for the near-amount-and-payday
    // salary rules only. A posted candidate after the previous occurrence, that the matcher did not place, holds the
    // next occurrence when it carries positive salary evidence (salaryEvidence) and is no less than half that
    // occurrence's scheduled amount, on any date in the run-up (an early, possibly off-amount, pay). Otherwise the
    // cash walk counts her early pay as Other Income while the payday is still projected, so the pay is counted twice.
    // A credit within the rule's tolerance and business days of the payday is the matcher's (settled, or competing To
    // confirm), so it is never held here. A credit with no sign of salary never withholds the plan. When the occurrence just
    // before the credit was claimed by nothing, a credit strictly nearer to it than to the next payday is that
    // occurrence's late pay (left To confirm, not relied on), not the next one arriving early, so it holds nothing,
    // as lateOfEarlier reads the other scheduled incomes.
    const futureEvent = events.find(event => event.date > asOf);
    if (futureEvent && group.some(nearPaydayRule)) {
      const scheduled = Math.abs(Number(futureEvent.amount));
      const activeStart = Forecast.spendingCycle(input.plan, asOf)?.start;
      const lateForPrevious = tx => !!previousEvent && earlierUnclaimed
        && Forecast.diffDays(previousEvent.date, tx.date) < Forecast.diffDays(tx.date, futureEvent.date);
      for (const { tx, amount, rule, salaryEvidence } of nearPaydayEarly) if (ids.has(rule.eventId)
        && native(tx) && afterPrevious(tx) && tx.date < futureEvent.date
        // An earlier cycle's receipt cannot take the place of a dated
        // receipt in this period. Keep the existing early hold in that case.
        && !(tx.date >= activeStart && unassignedPayroll.get(tx)?.unassignedSalaryNext === futureEvent.date)
        && salaryEvidence === true && !lateForPrevious(tx) && Math.abs(amount) >= scheduled / 2 - IDENTITY_AMOUNT_EPSILON) unproven.add(tx);
      unresolved = unproven.size > 0;
    }
    for (const credit of unresolved ? [] : input.transactions || []) {
      if (!native(credit) || !afterPrevious(credit) || !(lunchMoneyDebitAmount(credit.amount) < 0)
          || (unassignedPayroll.has(credit) && (group === payroll || group === salary))) continue;
      const mapping = mappingFor(input.accountMap, credit.providerAccountId);
      if (mapping?.atlasRole !== 'household-cash' || mapping.canonical?.id !== 'chequing-a') continue;
      for (const rule of group) {
        // A possible payroll receipt may still justify a hold. A near-amount-and-payday salary rule is never
        // matched by identity (only nearPaydaySalaryHits settles it), so this hold reads the rule's TENNIS INCOME
        // transfer shape directly: a transfer credit with its counterpart and salary source, below. One it did not
        // settle stays held (an early or off-amount pay).
        const holdIdentity = nearPaydayRule(rule)
          ? transactionIsTransfer(credit) && !!ruleCounterpartExternalId(rule)
          : matchesIdentityFields(credit, rule);
        if (!holdIdentity) continue;
        if (rule.eventId === 'payroll') {
          if (payrollLateOfEarlier(credit) && payrollLateAbsorbed === 0) { payrollLateAbsorbed += 1; break; }
          unresolved = true; break;
        }
        // A scheduled income other than payroll and the salary pair holds the plan only on a receipt the
        // provider explicitly states as posted (is_pending === false). An absent, null or non-boolean flag
        // is unknown posting evidence (the sanitizer reads it as not pending but marks it 'unknown'): it
        // never holds anything, so the held note's "already posted" is only said with that proof.
        if (otherIds.has(rule.eventId)) {
          if (credit.savingsPostingEvidence === 'posted' && !lateOfEarlier(credit)) unresolved = true;
          break;
        }
        // Reuse native transfer/amount/account predicates. Competing qualified
        // legs justify withholding; they never earn receipt or settlement.
        if (rule.transactionKind !== 'transfer') continue;
        const debits = transferCounterpartMatches(credit, rule, input, credit.amount).filter(native);
        if (!debits.length) continue;
        const source = (input.transactions || []).find(tx => native(tx) && afterPrevious(tx)
          && tx.isIncome === true && lunchMoneyDebitAmount(tx.amount) < 0 && tx.date <= credit.date
          && amountsMatchExactly(tx.amount, credit.amount)
          && debits.some(debit => String(debit.providerAccountId) === String(tx.providerAccountId))
          && payeeMatchesRule(tx, { payeePatterns: rule.salaryReceiptPayeePatterns,
            payeeMatchMode: 'exact', payeeExcludePatterns: ['REFUND', 'REVERSAL', 'REIMBURSEMENT'] }));
        if (source) { unproven.add(credit); unresolved = true; break; }
      }
      if (unresolved) break;
    }
    const uncertainBefore = uncertainPaydays.length;
    if (unresolved) for (const event of events.filter(event => event.date === futureDate
        && !(otherIds.has(event.id) && ambiguousKeys.has(String(event.id) + '@' + String(event.date))))) {
      // An unproven credit never holds the page for the second pay: the planned pay stays planned, and only the cash
      // walk leaves that payday out, because the credit is already in the balance (amendment 3.3, decisions 1 and 4).
      if (group === salary) {
        uncertainPaydays.push({ id: event.id, date: event.date, earliestPostingDate: asOf, candidateCount: 1 });
        continue;
      }
      issues.push({ id: event.id, date: event.date, reason: 'posted-income-occurrence-unresolved' });
    }
    // An unproven second-pay credit stays out of spending permission until it is identified (amendment 3.3, decision 4).
    // Forecast's weekly search takes marked credits out of the balance and plans the payday they had left out of the cash walk.
    // Besides the credits read above, that is each unproven move from the salary source, and competing on-plan credits of a
    // near-payday rule, since the pay period began or the previous second payday, whichever is earlier.
    if (group !== salary) continue;
    const competing = (ambiguous || []).filter(row => row && salaryIds.has(row.id)
      && (row.hits || []).some(hit => hit.settlesWhen === SETTLES_WHEN_NEAR_AMOUNT_AND_PAYDAY));
    const since = [previous, Forecast.spendingCycle(input.plan, asOf)?.start].filter(Boolean).sort()[0] || window.startDate;
    for (const { tx, fromSalarySource, payerNamed } of nearPaydayEarly) if (fromSalarySource && !payerNamed) unproven.add(tx);
    for (const row of competing) for (const hit of row.hits) for (const tx of input.transactions || []) {
      if (tx && String(tx.providerTransactionId) === String(hit.providerTransactionId)) unproven.add(tx);
    }
    const left = uncertainPaydays.slice(uncertainBefore).concat(competing).map(row => row.id + '@' + row.date)
      .find(key => ![...secondPay.landed.values()].some(row => row.salaryDepositStream + '@' + row.salaryDepositPayday === key));
    for (const tx of unproven) if (native(tx) && tx.date >= since && !unassignedPayroll.has(tx)) {
      unassignedPayroll.set(tx, { unprovenSecondPay: true, ...(left ? { unprovenPayday: left } : {}) });
    }
  }
  return { asOf, status: issues.length ? 'unavailable' : 'ready', issues, unassignedPayroll, uncertainPaydays };
}

function sanitizedEvidenceFingerprint(providerTransactionId) {
  if (providerTransactionId == null || providerTransactionId === '') return null;
  return crypto.hash('sha256', 'atlas-evidence:lunchmoney:tx:' + String(providerTransactionId));
}

function emptyReconciliationCounts() {
  return {
    coveredModeledOccurrences: 0,
    represented: 0,
    upcoming: 0,
    unverified: 0,
    ambiguous: 0,
    outsideCoverage: 0,
    unmatchedCashEvidence: 0,
  };
}

function allowedPostingDatesFor(scheduledDate, rule) {
  const scheduled = parseIsoDate(scheduledDate);
  if (!scheduled) return [];
  const dates = [scheduled];
  if (rule && rule.postingDateRule === WEEKEND_NEXT_BUSINESS_DAY) {
    const weekday = new Date(`${scheduled}T00:00:00Z`).getUTCDay();
    if (weekday === 6) dates.push(Forecast.addDays(scheduled, 2));
    if (weekday === 0) dates.push(Forecast.addDays(scheduled, 1));
  }
  if (rule && rule.postingDateRule === COVER_EARLY_OR_DUE_ON_OR_BEFORE_POSTING) {
    const lookahead = ruleEarlyPayLookaheadDays(rule);
    for (let i = 1; i <= lookahead; i += 1) {
      dates.push(Forecast.addDays(scheduled, -i));
    }
  }
  return dates.filter((date, index) => date && dates.indexOf(date) === index);
}

function identityRulesForEvent(identity, eventId) {
  return ((identity && identity.rules) || []).filter(rule =>
    rule && rule.eventId === eventId);
}

function occurrenceDebtId(plan, id) {
  const row = [].concat((plan && plan.obligations) || [], (plan && plan.bills) || [])
    .find(item => item && item.id === id);
  return row && row.debtId ? row.debtId : null;
}

function earliestEligiblePostingDate(occurrence, identity, plan) {
  if (!occurrence || !occurrence.date) return null;
  const dates = [occurrence.date];
  for (const rule of identityRulesForEvent(identity, occurrence.id)) {
    for (const postingDate of allowedPostingDatesFor(occurrence.date, rule)) {
      if (postingDate) dates.push(postingDate);
    }
    if (rule && rule.postingDateRule === COVER_STATEMENT_CYCLE_OR_LATEST_DUE) {
      const closeDay = statementCloseDayForEvent(plan, {
        id: occurrence.id,
        date: occurrence.date,
        debtId: occurrence.debtId || occurrenceDebtId(plan, occurrence.id),
      });
      const closeDate = closeDay != null
        ? statementCloseDateForDue(occurrence.date, closeDay) : null;
      if (closeDate) dates.push(closeDate);
    }
  }
  dates.sort();
  return dates[0] || null;
}

function carriedOnceJointCashOccurrences(plan, asOf) {
  const out = [];
  if (!plan || !asOf) return out;
  const seen = new Set();
  for (const item of [].concat(plan.obligations || [], plan.bills || [])) {
    if (!item || !item.id || !item.date) continue;
    if (!Forecast.carriedOnceJointCashOutflow(plan, item.id, item.date, asOf)) continue;
    const key = String(item.id) + '@' + String(item.date);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id: item.id, date: item.date });
  }
  return out;
}

// Ordinary current-state posted history stays 14 days. Extend the same
// GET /transactions start, capped at the incumbent 120-day reconcile
// horizon, only far enough to cover either of:
// - an unresolved once joint-cash occurrence whose permitted posting date
//   is older than that window (settlement lookup, not a second observer);
// - the previous Seaspan payday-to-payday start, so Road Ahead can see
//   one completed cycle plus the current cycle. Not a historical store.
function cycleSettlementOccurrences(plan, asOf, identity) {
  const out = carriedOnceJointCashOccurrences(plan, asOf);
  const seen = new Set(out.map(row => String(row.id) + '@' + String(row.date)));
  const cycleIds = new Set(((identity && identity.rules) || [])
    .filter(rule => rule && rule.postingDateRule === COVER_STATEMENT_CYCLE_OR_LATEST_DUE
      && rule.eventId)
    .map(rule => rule.eventId));
  if (!cycleIds.size || !asOf) return out;
  const until = Forecast.addDays(asOf, COVER_DUE_LOOKBACK_DAYS);
  if (!until) return out;
  for (const event of scheduledEventsOnRange(plan, asOf, until)) {
    if (!event || !cycleIds.has(event.id) || event.date < asOf) continue;
    const key = String(event.id) + '@' + String(event.date);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: event.id,
      date: event.date,
      debtId: event.debtId || occurrenceDebtId(plan, event.id),
    });
  }
  return out;
}

function previousSeaspanCycleStart(plan, asOf) {
  if (!plan || !asOf || typeof Forecast.spendingCycle !== 'function') return null;
  const current = Forecast.spendingCycle(plan, asOf);
  if (!current || !current.start) return null;
  const priorDay = Forecast.addDays(current.start, -1);
  if (!priorDay) return null;
  const prior = Forecast.spendingCycle(plan, priorDay);
  if (!prior || !prior.start || prior.start >= current.start) return null;
  return prior.start;
}

// The child benefit is matched by calendar month (Forecast.overlayChildBenefitPairing), and it can reach the bank before the ledger read
// begins. Where its planned day lies in the open or the previous pay period, that month's posted deposits of its exact amount on its own
// account, from the 1st up to the read's first day, join the reading from the 200-day history of the same refresh. Nothing else does, the
// read's first day stays, and the kept copy holds the row, so a replay and both period writers see it too. An incomplete history adds nothing.
function withEarlierBenefitDeposits(payload, plan, accountMap) {
  const stream = (plan?.income || []).find(row => row?.id === 'childBenefit' && row.frequency === 'monthly');
  const asOf = dateOnly(payload?.fetchedAt), start = payload?.transactionWindow?.startDate, { transactions, transactionWindow: window } = payload?.amountHistory || {};
  const since = stream && start && window?.complete === true && window.truncated !== true && window.hasMore !== true && previousSeaspanCycleStart(plan, asOf);
  if (!since) return payload;
  const months = new Set(Forecast.occurrences(stream, since, Forecast.spendingCycle(plan, asOf).end).map(day => day.slice(0, 7)));
  const account = (accountMap?.mappings || []).find(row => row?.canonical?.id === 'chequing-b');
  const early = transactions.filter(raw => raw?.date < start && months.has(raw.date.slice(0, 7)) && raw.is_pending === false
    && account && String(lunchMoneyTransactionAccountId(raw)) === String(account.providerAccountId)
    && Math.round(Number(raw.amount) * -100) === Math.round(Number(stream.amount) * 100));
  return early.length ? { ...payload, transactions: early.concat(payload.transactions) } : payload;
}

// A group in the ledger ties money back to its purchase, also to one from before the read's first day. Of a group with money back in the read, the
// header and the posted members from before that day join the reading from the 200-day history of the same refresh, as above: the running and the
// finished period then judge the same return by the same rows. An incomplete history adds nothing.
function withEarlierGroupMembers(payload) {
  const start = payload?.transactionWindow?.startDate, { transactions, transactionWindow: window } = payload?.amountHistory || {};
  if (!start || !Array.isArray(payload.transactions) || !Array.isArray(transactions) || window?.complete !== true || window.truncated === true || window.hasMore === true) return payload;
  const back = raw => Number(raw?.amount) < 0 && raw.is_pending !== true, read = new Set(payload.transactions.map(raw => String(raw?.id)));
  const groups = new Set(payload.transactions.flatMap(raw => (raw?.group_parent_id != null && back(raw) ? [String(raw.group_parent_id)]
    : raw?.is_group_parent === true && Array.isArray(raw.children) && raw.children.some(back) ? [String(raw.id)] : [])));
  const early = groups.size ? transactions.filter(raw => raw?.date < start && raw.is_pending === false && !read.has(String(raw.id))
    && (groups.has(String(raw.id)) || raw.group_parent_id != null && groups.has(String(raw.group_parent_id)))) : [];
  return early.length ? { ...payload, transactions: early.concat(payload.transactions) } : payload;
}

function postedHistoryDaysForCarriedSettlement(opts) {
  const now = opts && opts.now;
  const ordinary = CURRENT_STATE_HISTORY_DAYS;
  const asOf = dateOnly(now);
  if (!asOf) return ordinary;
  const plan = Object.assign({}, (opts && opts.plan) || {}, {
    debts: (opts && opts.debts) || (opts && opts.plan && opts.plan.debts) || [],
  });
  const ordinaryStart = lunchMoneyTransactionsUrl(now, ordinary).startDate;
  if (!ordinaryStart) return ordinary;
  let earliest = null;
  for (const occurrence of cycleSettlementOccurrences(plan, asOf, opts && opts.identity)) {
    const postingDate = earliestEligiblePostingDate(occurrence, opts && opts.identity, plan);
    if (!postingDate || postingDate >= ordinaryStart) continue;
    if (!earliest || postingDate < earliest) earliest = postingDate;
  }
  const priorCycleStart = previousSeaspanCycleStart(plan, asOf);
  if (priorCycleStart && priorCycleStart < ordinaryStart) {
    if (!earliest || priorCycleStart < earliest) earliest = priorCycleStart;
  }
  // #1801 (OD-061/062): a savings item's tally carries across pay periods, so
  // the read reaches back to each active link's start. Forecast counts a link
  // only when the read starts on or before it. A link is active until its
  // item leaves the card under Forecast's cutoff or its window ends,
  // whichever is later, so the read ends with it.
  let needed = null;
  const need = day => { if (day < ordinaryStart && (!needed || day < needed)) needed = day; };
  const savingsLinks = Array.isArray(opts && opts.savingsLinks) ? opts.savingsLinks : [];
  for (const link of savingsLinks) {
    if (!link || !parseIsoDate(link.effectiveFrom) || !parseIsoDate(link.effectiveThrough)
      || !savingsLinkDate(link.occurrenceDate) || link.effectiveThrough < link.effectiveFrom) continue;
    const ref = link.goalRef;
    const cutoff = savingsOccurrenceCutoff(ref?.id + '@' + link.occurrenceDate, link.occurrenceDate,
      ref?.kind === 'commitment' && savingsCommitmentId(plan, ref.id));
    const shown = link.effectiveThrough >= asOf || asOf <= cutoff;
    if (link.effectiveFrom <= asOf && shown) need(link.effectiveFrom);
  }
  // Card coverage needs the purchases from its confirmed opening day on.
  const coverageOpening = plan.cardPurchaseCoverage && plan.cardPurchaseCoverage.opening;
  if (coverageOpening && coverageOpening.confirmed === true && parseIsoDate(coverageOpening.asOf)) need(coverageOpening.asOf);
  // The dated cash opening: the payday-morning opening is rebuilt from the
  // day after that opening, so the read must start no later than that day
  // (paydayGapCompleteFromEvidence).
  const cashGapStart = cashOpeningFirstGapDay(plan, asOf);
  if (cashGapStart) need(cashGapStart);
  return Math.max(earliest ? readSpanReaching(now, earliest, ordinary, RECONCILE_HISTORY_DAYS) : ordinary,
    needed ? readSpanReaching(now, needed, ordinary, OPENING_HISTORY_DAYS) : ordinary);
}

// First household-cash day the payday-opening proof needs: the day after the
// dated opening, only while the active payday is later than that opening.
function cashOpeningFirstGapDay(plan, asOf) {
  const openingAsOf = plan && plan.opening && plan.opening.asOf;
  if (!parseIsoDate(openingAsOf)) return null;
  const payday = paydayFromPlan(plan, asOf);
  if (!payday || String(openingAsOf) >= String(payday)) return null;
  const first = Forecast.addDays(openingAsOf, 1);
  if (!first || String(first) >= String(payday)) return null;
  return String(first);
}

// Smallest read span (days back from now, at least `floor`) whose start
// date is on or before `earliest`, never above `cap`.
function readSpanReaching(now, earliest, floor, cap) {
  let span = calendarDaysBetween(earliest, dateOnly(now));
  if (span == null || span < floor) span = floor;
  let start = lunchMoneyTransactionsUrl(now, span).startDate;
  while (start && start > earliest && span < cap) {
    span += 1;
    start = lunchMoneyTransactionsUrl(now, span).startDate;
  }
  return span > cap ? cap : span;
}

function occurrenceInsideObservationWindow(scheduledDate, window, rules) {
  const start = window && window.startDate;
  const end = window && window.endDate;
  if (!start || !end || !scheduledDate) return false;
  const applicable = (rules && rules.length) ? rules : [{}];
  for (const rule of applicable) {
    for (const postingDate of allowedPostingDatesFor(scheduledDate, rule)) {
      if (postingDate >= start && postingDate <= end) return true;
    }
  }
  return false;
}

function ambiguousGroupFor(id, date, groups) {
  for (const group of groups || []) {
    if (group.reason === 'multiple-compatible-candidates'
      && group.id === id && group.date === date) return group;
    if (group.reason === 'transaction-consumed-twice'
      && (group.hits || []).some(hit => hit && hit.id === id && hit.date === date)) {
      return group;
    }
  }
  return null;
}

function unmatchedHouseholdCash(report, opts, consumedTxIds) {
  const collapsed = (report && report.collapsedTransactions)
    || (report && report.transactions)
    || [];
  const mapDoc = opts.accountMap;
  const plan = opts.data && opts.data.plan;
  const window = (report && report.transactionWindow) || {};
  const start = window.startDate || null;
  const end = window.endDate || null;
  const unmatched = [];
  for (const tx of collapsed) {
    if (!tx || !tx.date || tx.pending === true || tx.contradictoryEvidence === true) continue;
    if (consumedTxIds.has(String(tx.providerTransactionId))) continue;
    if (start && tx.date < start) continue;
    if (end && tx.date > end) continue;
    const mapping = mapDoc ? mappingFor(mapDoc, tx.providerAccountId) : null;
    if (atlasAccountRole(mapping) !== 'household-cash') continue;
    const amount = lunchMoneyDebitAmount(tx.amount);
    if (amount == null || amount === 0) continue;
    const kindHint = kindHintFromTransaction(tx);
    // Forecast is the classification authority. Stamp the CAN TIRE MC
    // card-payment identity here the same way the sanitized overlay does,
    // because this path does not pass merchant text into the classifier.
    const flags = Forecast.classifyCurrentPeriodTransaction.derivedCardFlags({
      payee: tx.payee,
      original_name: tx.originalName,
      originalName: tx.originalName,
      displayedPayee: tx.payee,
      originalMerchant: tx.originalName || tx.payee,
      notes: tx.notes,
      note: tx.notes || tx.note,
      tags: tx.tags,
      tag: tx.tag || tx.tags,
      kindHint,
      kind: tx.kind,
      mcc: tx.mcc,
      categoryLabel: tx.categoryLabel,
      categoryId: tx.categoryId,
      recurringId: tx.recurringId,
    });
    const own = Forecast.classifyCurrentPeriodTransaction.derivedFlags(currentPeriodTransactionFlagInput(tx, mapping, amount, tx.tags), plan);
    const cls = Forecast.classifyCurrentPeriodTransaction({
      date: tx.date,
      amount,
      pending: false,
      categoryLabel: tx.categoryLabel || null,
      isIncome: tx.isIncome === true,
      excludeFromTotals: tx.excludeFromTotals === true,
      excludeFromBudget: tx.excludeFromBudget === true,
      accountRole: 'household-cash',
      kindHint,
      cardPaymentIdentity: flags.cardPaymentIdentity,
      cardFinanceChargeIdentity: flags.cardFinanceChargeIdentity,
      // What the row itself proves: without it a proved own transfer or noted card payment reads as money that left.
      internalTransferIdentity: own.internalTransferIdentity,
      tfrDirection: own.tfrDirection,
      cardPaymentNoteDestination: own.cardPaymentNoteDestination,
    }, plan);
    if (cls.kind === 'transfer' || cls.kind === 'internal-movement' || cls.kind === 'card-payment'
      || cls.kind === 'business' || cls.kind === 'external'
      || cls.kind === 'interest') continue;
    if (cls.kind === 'income') continue;
    unmatched.push({
      date: tx.date,
      amount: Math.round(amount * 100) / 100,
      accountRole: 'household-cash',
      kind: cls.kind || 'unclassified',
      evidenceFingerprint: sanitizedEvidenceFingerprint(tx.providerTransactionId),
    });
  }
  unmatched.sort((a, b) => String(a.date).localeCompare(String(b.date))
    || String(a.evidenceFingerprint).localeCompare(String(b.evidenceFingerprint)));
  return unmatched;
}

function reconciliationReceiptLooksSanitized(receipt) {
  const blob = JSON.stringify(receipt == null ? {} : receipt);
  return identityProofLooksSanitized(receipt)
    && !/"payee"\s*:/.test(blob)
    && !/"original_name"\s*:/.test(blob)
    && !/"observationId"\s*:/.test(blob)
    && !/"status"\s*:\s*"(MATCH|CHANGE|CONFLICT|MISSING|STALE)"/.test(blob)
    && !/"recommend"\s*:/.test(blob)
    && !/"safeToSpend"\s*:/.test(blob)
    && !/"paydayAllocation"\s*:/.test(blob)
    && !/"weeklyCap"\s*:/.test(blob)
    && !/"spendPermission"\s*:/.test(blob);
}

function emptyObligationReconciliationReceipt(parts) {
  return {
    schema: RECONCILIATION_RECEIPT_SCHEMA,
    observationSchema: RECEIPT_SCHEMA,
    observationFingerprintDigest: parts.observationFingerprintDigest || null,
    observedAt: parts.observedAt || null,
    householdDate: parts.householdDate || null,
    asOf: parts.asOf || parts.householdDate || null,
    writesCanonicalState: false,
    canonicalStateChanged: false,
    forecastPlannerInvoked: false,
    trusted: false,
    observationReadyForReconciliation: parts.observationReadyForReconciliation === true,
    failClosedKind: parts.failClosedKind || null,
    failClosedReasons: parts.failClosedReasons || [],
    counts: emptyReconciliationCounts(),
    oneOccurrenceOneTransaction: true,
    noTransactionConsumedTwice: true,
    occurrences: [],
    unmatchedCashEvidence: [],
  };
}

function reconciliationReceipt(report, opts) {
  opts = opts || {};
  const observation = report && report.observationReceipt;
  const householdDate = (observation && observation.householdDate)
    || dateOnly(report && report.fetchedAt);
  const baseParts = {
    observationFingerprintDigest: observation && observation.fingerprintDigest || null,
    observedAt: (observation && observation.observedAt) || (report && report.fetchedAt) || null,
    householdDate,
    asOf: householdDate,
    observationReadyForReconciliation: !!(observation && observation.readyForReconciliation === true),
  };
  if (!observation || observation.readyForReconciliation !== true) {
    return emptyObligationReconciliationReceipt(Object.assign({}, baseParts, {
      failClosedKind: 'observation-not-ready',
      failClosedReasons: (observation && observation.failClosedReasons && observation.failClosedReasons.length)
        ? observation.failClosedReasons.slice()
        : ['observation-receipt-missing'],
    }));
  }

  const data = opts.data;
  const plan = Object.assign({}, (data && data.plan) || {}, {
    debts: (data && data.debts) || [],
  });
  const identityRules = stampRuleSetClaims(opts.identityRules
    || ((opts.identity && opts.identity.rules) || []));
  stampToleranceBands(identityRules, plan, householdFinancialDate(opts, report && report.observations)); // CORE1-r4 R15 (P3); R21 (D1) asOf
  const mapDoc = opts.accountMap;
  const collapsed = (report && report.collapsedTransactions)
    || (report && report.transactions)
    || [];
  const scheduleTrustAsOf = householdFinancialDate(opts, report && report.observations);
  const groups = representedEventHitGroups({
    transactions: collapsed,
    accountMap: mapDoc,
    plan,
    identityRules,
    transactionWindow: report && report.transactionWindow,
    asOf: scheduleTrustAsOf,
    priorPostedBillReceipts: opts.priorPostedBillReceipts,
    billHistoryTransactions: opts.billHistoryTransactions,
    billPieces: opts.billPieces,
  });
  const uniqueByKey = new Map();
  for (const candidate of groups.unique) {
    if (!candidate || !candidate.id || !candidate.date) continue;
    uniqueByKey.set(candidate.id + '@' + candidate.date, candidate);
  }
  const representedActuals = [];
  for (const candidate of groups.unique) {
    const amt = Number(candidate.observedAmount);
    if (!candidate.id || !candidate.date || !isFinite(amt)) continue;
    representedActuals.push({
      id: candidate.id,
      date: candidate.date,
      actual: Math.round(amt * 100) / 100,
      postedOn: candidate.postingDate || candidate.date,
    });
  }
  const paydayOrigin = Forecast.paydayPeriodOrigin(plan, householdDate);
  const states = Forecast.currentPeriodObligationStates(plan, householdDate, {
    periodOrigin: paydayOrigin,
    preservePaydayPeriodOrigin: true,
    representedEvents: groups.unique.map(c => ({ id: c.id, date: c.date })),
    currentPeriodActuals: {
      schema: 'atlas-current-period-actuals/v1',
      representedActuals,
      transactions: [],
    },
  });
  const rulesByEvent = new Map();
  for (const rule of identityRules) {
    if (!rule || !rule.eventId) continue;
    const list = rulesByEvent.get(rule.eventId) || [];
    list.push(rule);
    rulesByEvent.set(rule.eventId, list);
  }
  const window = (report && report.transactionWindow) || {};
  const occurrences = [];
  const usedEvidence = new Set();
  let oneOccurrenceOneTransaction = true;
  let noTransactionConsumedTwice = groups.ambiguous
    .every(group => group.reason !== 'transaction-consumed-twice');
  // Which payments two bills could claim, each with every day it is about: its own and the due dates it could pay. For income no day is told.
  const rowDates = new Map((report.collapsedTransactions || report.transactions || []).map(tx => [String(tx?.providerTransactionId), tx?.date]));
  const undecidedPayments = groups.ambiguous.filter(group => group.reason === 'transaction-consumed-twice').map(({ hits }) => {
    const ids = [...new Set(hits.flatMap(candidateTransactionIds).map(String))];
    return { evidenceFingerprints: ids.map(id => sanitizedEvidenceFingerprint(id)).sort(),
      dates: hits.some(hit => (plan.income || []).some(row => row.id === hit.id)) ? []
        : [...new Set([...hits.flatMap(hit => [hit.date, hit.postingDate]), ...ids.map(id => rowDates.get(id))])].map(day => day || null).sort() };
  });
  for (const bill of states.bills || []) {
    if (!bill || !bill.id || !bill.date) continue;
    const key = bill.id + '@' + bill.date;
    const ambiguous = ambiguousGroupFor(bill.id, bill.date, groups.ambiguous);
    const candidate = uniqueByKey.get(key);
    let settlement = bill.settlement;
    let evidenceFingerprint = null;
    let evidenceFingerprints = null;
    let postingDateRelationValue = null;
    let atlasAccountId = null;
    let observedAmount = bill.actual;
    let candidateCount = 0;
    if (ambiguous) {
      settlement = 'ambiguous';
      candidateCount = (ambiguous.hits || []).length;
      evidenceFingerprints = (ambiguous.hits || [])
        .map(hit => sanitizedEvidenceFingerprint(hit && hit.providerTransactionId))
        .filter(Boolean)
        .sort();
      observedAmount = null;
    } else if (candidate) {
      settlement = 'represented';
      const fingerprints = candidateTransactionIds(candidate)
        .map(id => sanitizedEvidenceFingerprint(id))
        .filter(Boolean)
        .sort();
      evidenceFingerprint = fingerprints[0] || null;
      if (fingerprints.length > 1) evidenceFingerprints = fingerprints;
      postingDateRelationValue = candidate.postingDateRelation || null;
      atlasAccountId = candidate.atlasAccountId || null;
      const amt = Number(candidate.observedAmount);
      observedAmount = isFinite(amt) ? Math.round(amt * 100) / 100 : null;
      for (const fingerprint of fingerprints) {
        if (usedEvidence.has(fingerprint)) {
          oneOccurrenceOneTransaction = false;
          noTransactionConsumedTwice = false;
        }
        usedEvidence.add(fingerprint);
      }
    } else if (bill.settlement === 'upcoming') {
      settlement = 'upcoming';
      observedAmount = 0;
    } else if (!occurrenceInsideObservationWindow(bill.date, window, rulesByEvent.get(bill.id))) {
      settlement = 'outside-coverage';
      observedAmount = null;
    } else {
      settlement = 'unverified';
      observedAmount = null;
    }
    const row = {
      id: bill.id,
      date: bill.date,
      kind: bill.kind || null,
      settlement,
      plannedAmount: bill.planned,
      observedAmount,
    };
    if (evidenceFingerprint) row.evidenceFingerprint = evidenceFingerprint;
    if (evidenceFingerprints && evidenceFingerprints.length) {
      row.evidenceFingerprints = evidenceFingerprints;
    }
    if (candidateCount) row.candidateCount = candidateCount;
    if (postingDateRelationValue) row.postingDateRelation = postingDateRelationValue;
    if (atlasAccountId) row.atlasAccountId = atlasAccountId;
    occurrences.push(row);
  }
  const listedKeys = new Set(occurrences.map(row => row.id + '@' + row.date));
  const periodStart = states.periodStart;
  const periodEnd = states.periodEnd;
  const inPaydayPeriod = (date) => date && periodStart && periodEnd
    && date >= periodStart && date <= periodEnd;
  for (const candidate of groups.unique) {
    if (!candidate || !candidate.id || !candidate.date) continue;
    if (!inPaydayPeriod(candidate.date)) continue;
    const key = candidate.id + '@' + candidate.date;
    if (listedKeys.has(key)) continue;
    const scheduled = scheduledOccurrence(plan, candidate.id, candidate.date);
    if (scheduled.length !== 1) continue;
    const kind = scheduled[0].kind;
    if (kind !== 'obligation' && kind !== 'bill' && kind !== 'commitment') continue;
    const planned = isFinite(-scheduled[0].amount)
      ? Math.round((-scheduled[0].amount) * 100) / 100 : null;
    const fingerprints = candidateTransactionIds(candidate)
      .map(id => sanitizedEvidenceFingerprint(id))
      .filter(Boolean)
      .sort();
    const amt = Number(candidate.observedAmount);
    const row = {
      id: candidate.id,
      date: candidate.date,
      kind: (scheduled[0] && scheduled[0].kind) || null,
      settlement: 'represented',
      plannedAmount: planned,
      observedAmount: isFinite(amt) ? Math.round(amt * 100) / 100 : null,
    };
    if (fingerprints[0]) row.evidenceFingerprint = fingerprints[0];
    if (fingerprints.length > 1) row.evidenceFingerprints = fingerprints;
    for (const fingerprint of fingerprints) {
      if (usedEvidence.has(fingerprint)) {
        oneOccurrenceOneTransaction = false;
        noTransactionConsumedTwice = false;
      }
      usedEvidence.add(fingerprint);
    }
    if (candidate.postingDateRelation) row.postingDateRelation = candidate.postingDateRelation;
    if (candidate.atlasAccountId) row.atlasAccountId = candidate.atlasAccountId;
    occurrences.push(row);
    listedKeys.add(key);
  }
  for (const group of groups.ambiguous || []) {
    const hits = group && group.hits || [];
    const targets = group && group.reason === 'transaction-consumed-twice'
      ? hits
      : (group && group.id && group.date ? [{ id: group.id, date: group.date, hits }] : []);
    for (const target of targets) {
      if (!target || !target.id || !target.date || !inPaydayPeriod(target.date)) continue;
      const key = target.id + '@' + target.date;
      if (listedKeys.has(key)) continue;
      const scheduled = scheduledOccurrence(plan, target.id, target.date);
      if (scheduled.length !== 1) continue;
      const kind = scheduled[0].kind;
      if (kind !== 'obligation' && kind !== 'bill' && kind !== 'commitment') continue;
      const planned = isFinite(-scheduled[0].amount)
        ? Math.round((-scheduled[0].amount) * 100) / 100 : null;
      const groupHits = target.hits || hits;
      occurrences.push({
        id: target.id,
        date: target.date,
        kind: (scheduled[0] && scheduled[0].kind) || null,
        settlement: 'ambiguous',
        plannedAmount: planned,
        observedAmount: null,
        candidateCount: groupHits.length,
        evidenceFingerprints: groupHits
          .map(hit => sanitizedEvidenceFingerprint(hit && hit.providerTransactionId))
          .filter(Boolean)
          .sort(),
      });
      listedKeys.add(key);
    }
  }
  occurrences.sort((a, b) => String(a.date).localeCompare(String(b.date))
    || String(a.id).localeCompare(String(b.id)));
  const consumedTxIds = new Set();
  for (const candidate of groups.unique) {
    if (!candidate || candidate.providerTransactionId == null) continue;
    const key = candidate.id + '@' + candidate.date;
    const listed = listedKeys.has(key);
    if (inPaydayPeriod(candidate.date) && !listed) {
      const scheduled = scheduledOccurrence(plan, candidate.id, candidate.date);
      const kind = scheduled[0] && scheduled[0].kind;
      if (kind === 'obligation' || kind === 'bill' || kind === 'commitment') continue;
    }
    consumedTxIds.add(String(candidate.providerTransactionId));
  }
  const unmatched = unmatchedHouseholdCash(report, opts, consumedTxIds);
  const counts = emptyReconciliationCounts();
  counts.coveredModeledOccurrences = occurrences.length;
  for (const row of occurrences) {
    if (row.settlement === 'represented') counts.represented += 1;
    else if (row.settlement === 'upcoming') counts.upcoming += 1;
    else if (row.settlement === 'unverified') counts.unverified += 1;
    else if (row.settlement === 'ambiguous') counts.ambiguous += 1;
    else if (row.settlement === 'outside-coverage') counts.outsideCoverage += 1;
  }
  counts.unmatchedCashEvidence = unmatched.length;
  return {
    schema: RECONCILIATION_RECEIPT_SCHEMA,
    observationSchema: RECEIPT_SCHEMA,
    observationFingerprintDigest: baseParts.observationFingerprintDigest,
    observedAt: baseParts.observedAt,
    householdDate,
    asOf: householdDate,
    writesCanonicalState: false,
    canonicalStateChanged: false,
    forecastPlannerInvoked: false,
    trusted: true,
    observationReadyForReconciliation: true,
    failClosedKind: null,
    failClosedReasons: [],
    counts,
    oneOccurrenceOneTransaction,
    noTransactionConsumedTwice,
    ...(undecidedPayments.length ? { undecidedPayments } : {}),
    occurrences,
    unmatchedCashEvidence: unmatched,
  };
}

// N1: a household-cash balance is dated only by a semantic balance date: the legacy
// balance_as_of, else the v2 balance_last_update. The object update time and the
// request time are never a balance date. No (or an invalid) semantic date means the
// date is unknown and the evidence fails closed; it is not repaired from fetch time.
function cashBalanceEvidenceInstant(account) {
  if (!account || typeof account !== 'object') return null;
  if (account.balanceAsOf) return account.balanceAsOf;
  if (Object.prototype.hasOwnProperty.call(account, 'balanceLastUpdate')) {
    return postedBalanceEvidenceInstant({ balanceLastUpdate: account.balanceLastUpdate });
  }
  return null;
}

function observationsFromMappedAccount(account, mapping, fetchedAt) {
  const isCredit = CREDIT_ROLES.has(mapping.atlasRole);
  const isCash = CASH_ROLES.has(mapping.atlasRole);
  const isLoan = mapping.atlasRole === 'heloc' || mapping.atlasRole === 'mortgage';
  const usesPostedDate = isCredit || isCash;
  const dated = isCredit
    ? postedBalanceEvidenceInstant(account)
    : isCash ? cashBalanceEvidenceInstant(account)
      : isLoan ? loanBalanceEvidenceInstant(account) : genericAccountEvidenceInstant(account);
  // Every posted-credit and posted-cash fact shares the semantic-date boundary. A
  // request timestamp cannot repair missing/invalid balance evidence. Savings uses
  // the same helper directly. Mortgage/HELOC are dated by their balance date only
  // (loanBalanceEvidenceInstant) and never borrow the request time: an undated or future-dated loan balance
  // is unknown, not current.
  const observedAt = usesPostedDate || isLoan ? dated : dated || fetchedAt;
  const evidenceDate = dateOnly(observedAt);
  const requestDay = dateOnly(fetchedAt);
  const unqualifiedPostedDate = (usesPostedDate || isLoan)
    && (!evidenceDate || !requestDay || evidenceDate > requestDay);
  const base = {
    provider: account.provider,
    providerAccountId: account.providerAccountId,
    accountLabel: account.displayName,
    observedAsOf: evidenceDate,
    evidenceDate,
    ...(unqualifiedPostedDate ? { unknown: true } : {}),
    ...(unqualifiedPostedDate && (isCash || isLoan)
      ? { unknownReason: evidenceDate ? 'balance-date-after-request' : 'no-semantic-balance-date' } : {}),
    canonical: mapping.canonical,
    source: 'provider-observe:lunchmoney',
  };
  const out = [];
  if (CASH_ROLES.has(mapping.atlasRole) && account.balance != null) {
    out.push({
      ...base,
      observationId: `lm-${account.providerAccountId}-cash`,
      evidenceValue: account.balance,
    });
  }
  if ((mapping.atlasRole === 'heloc' || mapping.atlasRole === 'mortgage')
    && account.balance != null) {
    out.push({
      ...base,
      observationId: `lm-${account.providerAccountId}-debt`,
      evidenceValue: account.balance,
      note: mapping.atlasRole === 'heloc'
        ? 'HELOC balance is not spendable household cash.'
        : 'Mortgage balance is not spendable household cash.',
    });
  }
  if (CREDIT_ROLES.has(mapping.atlasRole) && account.balance != null) {
    out.push({
      ...base,
      observationId: `lm-${account.providerAccountId}-debt`,
      fact: 'posted-balance',
      cardId: mapping.canonical && mapping.canonical.id,
      evidenceValue: account.balance,
    });
  }
  if (CREDIT_ROLES.has(mapping.atlasRole) && account.available != null) {
    out.push({
      ...base,
      observationId: `lm-${account.providerAccountId}-available`,
      fact: 'available-credit',
      cardId: mapping.canonical && mapping.canonical.id,
      evidenceValue: account.available,
      note: 'Available credit is never household cash.',
    });
  }
  if (CREDIT_ROLES.has(mapping.atlasRole) && account.limit != null) {
    out.push({
      ...base,
      observationId: `lm-${account.providerAccountId}-limit`,
      fact: 'limit',
      cardId: mapping.canonical && mapping.canonical.id,
      evidenceValue: account.limit,
      note: 'Credit limit is never household cash.',
    });
  }
  return out;
}

function spendableCashFromObservations(observations, data) {
  let cash = 0;
  for (const obs of observations) {
    if (obs.fact === 'available-credit' || obs.fact === 'limit') continue;
    if (Forecast.savingsEarmarksState(data && data.plan, '9999-12-31').status !== 'setup-unknown'
        && !['chequing-a', 'chequing-b'].includes(obs.canonical && obs.canonical.id)) continue;
    if (obs.canonical && obs.canonical.collection === 'cash' && obs.evidenceValue != null) {
      cash += Number(obs.evidenceValue);
    }
  }
  return Math.round(cash * 100) / 100;
}

// A full instant: day, time and zone. Anything less says nothing about which came first.
function zonedInstant(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/.test(value)
    && realIsoDay(value.slice(0, 10)) ? Date.parse(value) : NaN;
}
// Does this balance hold every posted row of this same read? The provider read it at or after its last update from the bank, and every row
// it has came with that update or an earlier one. Only when the balance is dated by that read, neither time lies after the fetch, each
// withdrawal of the balance's day carries the bank's own transaction id, and no earlier one was entered by hand.
function balanceHoldsPosted(account, normalized) {
  const read = zonedInstant(account.balanceLastUpdate), updated = zonedInstant(account.lastSuccessfulUpdate), day = dateOnly(account.balanceLastUpdate);
  return read >= updated && read <= Date.parse(normalized.acquiredAt) && postedBalanceEvidenceInstant(account) === account.balanceLastUpdate
    && normalized.transactions.every(tx => tx.providerAccountId !== account.providerAccountId || tx.pending || !(tx.amount > 0) || tx.date > day
      || !!tx.plaidTransactionId || tx.date !== day && (tx.isGroup || tx.parentId != null || tx.splitIdentity === true));
}

// Sanitized account observations only. No transaction history, allocation,
// target, inferred purpose or financial calculation enters this packet.
function savingsPoolObservations(data, normalized, accountMap) {
  if (!data || !data.plan || Forecast.savingsEarmarksState(data.plan, '9999-12-31').status === 'setup-unknown') return null;
  const asOf = dateOnly(normalized.fetchedAt);
  const config = Forecast.savingsEarmarksState(data.plan, asOf);
  if (config.status !== 'ready') return { asOf, accounts: [] };
  const ids = new Set(['savings', ...config.pools.map(pool => pool.accountId)]);
  const accounts = [];
  for (const accountId of ids) {
    const maps = (accountMap.mappings || []).filter(m => m && m.canonical
      && m.canonical.collection === 'cash' && m.canonical.id === accountId);
    if (maps.length !== 1) continue;
    const mapping = maps[0];
    if (mapping.atlasRole !== 'household-reserve' && !(accountId === 'savings' && mapping.atlasRole === 'household-cash')) continue;
    if ((accountMap.mappings || []).filter(m => m && String(m.providerAccountId) === String(mapping.providerAccountId)).length !== 1) continue;
    const matches = normalized.accounts.filter(a => a.providerAccountId === String(mapping.providerAccountId));
    if (matches.length !== 1) continue;
    const account = matches[0];
    if (!['cash', 'depository'].includes(String(account.type || '').toLowerCase())) continue;
    if ((data.debts || []).some(debt => debt && debt.id === accountId)) continue;
    const pending = normalized.transactions.some(tx => tx && tx.providerAccountId === account.providerAccountId && tx.pending === true);
    const postingUnknown = normalized.transactions.some(tx => tx && tx.providerAccountId === account.providerAccountId
      && !['posted', 'pending'].includes(tx.savingsPostingEvidence));
    accounts.push({ accountId, value: account.balance, currency: String(account.currency || '').toUpperCase(),
      evidenceDate: dateOnly(postedBalanceEvidenceInstant(account)),
      pendingState: pending ? 'pending' : postingUnknown ? 'unknown' : pendingCoverageIsComplete(normalized.pendingCoverage) ? 'clear' : 'unknown',
      source: 'provider-observe:lunchmoney', ...(balanceHoldsPosted(account, normalized) ? { holdsPosted: true } : {}) });
  }
  return { asOf, accounts };
}

// OD-089: a pending debit the ledger has already sorted to a savings item is not
// an unresolved pool movement. It counts as paid on its item and leaves the pot
// once (Forecast reads the sorted row itself), so it no longer marks the whole
// pool "pending". Anything else pending on the account (an unsorted debit, a
// replaced or mismatch-flagged row, a credit that is not a plain incoming move) keeps the hold, and so does a
// pending row with no evidence entry. Only the observer's own link evidence
// decides; nothing is matched here.
function releaseSortedPendingSavingsState(pools, packet) {
  if (!pools || !Array.isArray(pools.accounts) || !packet || !Array.isArray(packet.transactions)
      || !packet.savingsLinks || !Array.isArray(packet.savingsLinks.evidence)) return;
  const evidence = new Map(packet.savingsLinks.evidence.map(row => [row.transactionRef, row]));
  for (const account of pools.accounts) {
    if (!account || account.pendingState !== 'pending') continue;
    const onAccount = packet.transactions.filter(tx => tx && String(tx.atlasAccountId || tx.accountId || tx.account) === account.accountId);
    const pendingRows = onAccount.filter(tx => tx.pending === true);
    if (!pendingRows.length) continue;
    const sorted = tx => {
      const row = evidence.get(tx.id);
      return !!row && row.state === 'pending' && row.direction === 'charge' && row.reason == null
        && typeof row.occurrenceKey === 'string' && row.occurrenceKey !== '' && tx.amount > 0
        && !tx.pendingPostedAmbiguous && !tx.pendingPostedDuplicate && !tx.isGroup && tx.parentId == null;
    };
    // OD-094 item 3 / #2209: a pending credit INTO the account only adds to a balance the posted stock excludes, so the
    // posted stock stays the safe one (it can understate, never overstate). It is released only when a posted Bills-side
    // debit, paired on account identity, proves it (Forecast.provenPendingSavingsMoves, the one authority).
    const proven = Forecast.provenPendingSavingsMoves(packet.transactions);
    const incoming = tx => tx.pending === true && tx.amount < 0 && Number.isFinite(tx.amount) && proven.has(String(tx.id))
      && !tx.pendingPostedAmbiguous && !tx.pendingPostedDuplicate && !tx.isGroup && tx.parentId == null;
    if (!pendingRows.every(tx => sorted(tx) || incoming(tx))) continue;
    account.pendingState = onAccount.some(tx => !['posted', 'pending'].includes(tx.savingsPostingEvidence)) ? 'unknown'
      : packet.pendingCoverage === 'complete' ? 'clear' : 'unknown';
  }
}

function observe(input) {
  return observeCore(input, null);
}

// A posted bank return is different from a merchant credit. Require
// one unambiguous posted debit, the same account and recurring bill,
// and a qualified occurrence. A retry must earn its own existing proof.
function returnedBillPairs(transactions, hits, plan, rules, window, asOf, nameOnlyByTx = new Map(), nativeReturns = new Map()) {
  const mates = new Map();
  if (!postedWindowIsComplete(window) || !realIsoDay(window.endDate) || !realIsoDay(asOf) || window.endDate < asOf) return mates;
  const returns = transactions.filter(tx => tx?.amount < 0 && typeof tx.originalName === 'string'
    && /^(?:RETURNED ITEM|NSF RETURN|PAD RETURN|PAYMENT RETURNED)(?:\s|$)/i.test(tx.originalName.trim()));
  if (!returns.length) return mates;
  if (!plan || !Array.isArray(plan.bills)) return mates;
  if (!realIsoDay(window.startDate)) return mates;
  const eligible = (tx, native) => hasPostedReceipt(tx) && realIsoDay(tx.date) && tx.date >= window.startDate && tx.date <= asOf
    && tx.currency === 'cad' && !tx.coverageCurrencyConflict && !tx.currencySettlementUnconfirmed
    && !tx.isGroup && !tx.parentId && !tx.splitIdentity && !tx.pendingPostedAmbiguous
    && !tx.minimumCategoryDebt && !transactionIsTransfer(tx) && !provedPayerReceiptClaims.has(tx)
    && Number.isFinite(tx.amount) && !!tx.providerTransactionId && !tx.pendingPostedDuplicate
    && !LM_FOUND_AMBIGUOUS.has(tx) && !conflictingBillLinks.has(tx)
    && (!LM_FOUND_ITEM.has(tx) || LM_FOUND_ITEM.get(tx) === tx.recurringId
      || native?.[NATIVE_BILL_CLAIM] && native.providerTransactionId === tx.providerTransactionId)
    && transactions.filter(row => row.providerTransactionId === tx.providerTransactionId).length === 1;
  for (const credit of returns) {
    if (!eligible(credit) || /\b(?:FEE|REFUND|REBATE)\b/i.test(credit.originalName)) continue;
    if (!credit.recurringId) {
      // An unlinked bank return can identify an earlier bill debit by its
      // entire original bank descriptor, not the common amount or a
      // user-editable display name. The return prefix must be explicit.
      // Pair only an exact, unique debit/credit on the same account within
      // the debit's own period, with a single qualifying bill candidate.
      // This also cancels an unproved name-only payment, without settling
      // its bill or using the credit as income. A generic return still
      // proves nothing about which debit bounced.
      if (LM_FOUND_ITEM.has(credit) || LM_MATCHED.has(credit)) continue;
      const normalize = value => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').toLowerCase() : '';
      const prefix = /^(?:RETURNED ITEM|NSF RETURN|PAD RETURN|PAYMENT RETURNED)\s+(.+)$/i.exec(credit.originalName.trim());
      const bankName = normalize(prefix?.[1]);
      if (!bankName || normalize(credit.payee) !== bankName) continue;
      const earlier = transactions.filter(tx => tx.providerAccountId === credit.providerAccountId
        && tx.amount === -credit.amount && tx.date <= credit.date && normalize(tx.originalName) === bankName);
      if (earlier.length !== 1 || earlier[0].date === credit.date) continue;
      const debit = earlier[0], start = paydayFromPlan(plan, debit.date);
      const [native, otherNative] = [...nativeReturns.values()].filter(hit => hit[NATIVE_BILL_CLAIM]
        && hit.providerTransactionId === debit.providerTransactionId && hit.providerAccountId === debit.providerAccountId
        && hit.observedAmount === debit.amount && hit.postingDate === debit.date
        && ['chequing-a', 'chequing-b'].includes(hit.atlasAccountId));
      if (otherNative || !eligible(debit,native)) continue;
      if (!start || window.startDate > start || paydayFromPlan(plan, credit.date) !== start
        || Forecast.diffDays(debit.date, credit.date) > 3 || normalize(debit.payee) !== bankName) continue;
      const competing = returns.filter(tx => tx.providerAccountId === credit.providerAccountId && tx.amount === credit.amount
        && normalize(/^(?:RETURNED ITEM|NSF RETURN|PAD RETURN|PAYMENT RETURNED)\s+(.+)$/i.exec(tx.originalName.trim())?.[1]) === bankName);
      if (competing.length !== 1) continue;
      const named = nameOnlyByTx.get(String(debit.providerTransactionId)) || [];
      const ownHits = hits.filter(hit => String(hit.providerTransactionId) === String(debit.providerTransactionId)
        && candidateTransactionIds(hit).length === 1 && hit.observedAmount === debit.amount
        && ['chequing-a', 'chequing-b'].includes(hit.atlasAccountId));
      const qualifying = native ? [native] : ownHits.length ? ownHits : named.filter(hit => hit.postingDate === hit.date && hit.observedAmount === debit.amount);
      if (qualifying.length !== 1 || named.length > 1 || (native
        ? [...named, ...ownHits].some(hit => hit.id !== native.id || hit.date !== native.date)
        : ownHits.length && named.some(hit => hit.id !== ownHits[0].id))) continue;
      const hit = qualifying[0];
      const owner = rules.filter(rule => rule?.eventId === hit.id && rule.direction === 'debit' && !rule.transactionKind);
      if (owner.length !== 1 || !plan.bills.some(row => row?.id === hit.id) || paydayFromPlan(plan, hit.date) !== start) continue;
      // An exact, uniquely owned debit link proves the identity of the
      // debit, not the unlinked credit. The credit still requires the
      // complete, unique bank-descriptor pair above and no conflicting note.
      const [occurrence] = scheduledOccurrence(plan, hit.id, hit.date);
      const exact = occurrence?.kind === 'bill' && Number.isFinite(occurrence.amount) && occurrence.amount < 0 && !hit.aboveRangeTie
        && (billDebitWithinRange(owner[0], debit.amount, occurrence.amount) || hit.tiedShort);
      const debitLink = String(debit.recurringId ?? '').trim();
      const exactLinkedDebit = exact && debitLink && ruleLunchMoneyRecurringIds(owner[0]).includes(debitLink)
        && owner[0][RULE_SET_RECURRING_OWNERS]?.get(debitLink)?.size === 1
        && exactLinkedBillNoteRank(owner[0], debit, plan, rules) != null;
      if (aboveRangeIdentityConflict(owner[0], credit)
        || aboveRangeIdentityConflict(owner[0], debit) && !exactLinkedDebit
        || (!native && !exactLinkedDebit && (!payeeMatchesRule(debit,owner[0]) || !payeeMatchesRule(credit,owner[0])))) continue;
      // The same merchant cannot be a second bill or a second claimant.
      if (rules.some(rule => rule.eventId !== hit.id && rule.direction === 'debit'
        && (matchesIdentityFields(debit, rule) || matchesIdentityFields(credit, rule))
        && plan.bills.some(row => row?.id === rule.eventId))) continue;
      mates.set(debit.providerTransactionId, credit.providerTransactionId);
      mates.set(credit.providerTransactionId, debit.providerTransactionId);
      continue;
    }
    const same = tx => tx.providerAccountId === credit.providerAccountId && tx.recurringId === credit.recurringId;
    const owner = rules.filter(rule => rule && ruleLunchMoneyRecurringIds(rule).includes(credit.recurringId));
    if (owner.length !== 1 || owner[0].direction !== 'debit' || owner[0].transactionKind
        || !plan.bills?.some(bill => bill?.id === owner[0].eventId)) continue;
    if (returns.filter(tx => same(tx) && tx.amount === credit.amount).length !== 1) continue;
    const earlier = transactions.filter(tx => same(tx) && tx.amount === -credit.amount && tx.date <= credit.date);
    if (earlier.length !== 1 || !eligible(earlier[0]) || earlier[0].date === credit.date) continue;
    const debit = earlier[0];
    // Use the original debit's pay period on every refresh. A later
    // return affects that occurrence only, never a new-period bill.
    const start = paydayFromPlan(plan, debit.date);
    if (!start || window.startDate > start) continue;
    const accepted = hits.filter(hit => hit.id === owner[0].eventId && hit.date >= start
      && paydayFromPlan(plan, hit.date) === start
      && hit.providerAccountId === debit.providerAccountId && hit.observedAmount === debit.amount
      && ['chequing-a', 'chequing-b'].includes(hit.atlasAccountId) && candidateTransactionIds(hit).length === 1);
    // Paid again at the same amount: the receipt that came back is this debit's own.
    const own = accepted.filter(hit => hit.providerTransactionId === debit.providerTransactionId), [hit, other] = own.length ? own : accepted;
    if (!hit || other) continue;
    const [occurrence] = scheduledOccurrence(plan, hit.id, hit.date);
    const exact = occurrence?.kind === 'bill' && Number.isFinite(occurrence.amount) && occurrence.amount < 0 && !hit.aboveRangeTie
      && (billDebitWithinRange(owner[0], debit.amount, occurrence.amount) || hit.tiedShort);
    if ([debit, credit].some(row => aboveRangeIdentityConflict(owner[0], row)
      && (!exact || exactLinkedBillNoteRank(owner[0], row, plan, rules) == null))) continue;
    if (hit.providerTransactionId !== debit.providerTransactionId
        && (hit.postingDateRelation !== LM_MATCHED_RELATION || hit.postingDate <= credit.date
          || debit.date !== hit.date)) continue;
    mates.set(debit.providerTransactionId, credit.providerTransactionId);
    mates.set(credit.providerTransactionId, debit.providerTransactionId);
  }
  return mates;
}

// The incumbent observation execution. When `capture` is an object, the
// sanitizer pass inside this execution additionally records its same-pass
// crosswalk provenance into it (see acquireSettlementCrosswalk); with a
// null capture the execution — and every output — is exactly the shipped
// behaviour.
function observeCore(input, capture) {
  const outer = [ruleLists, schedules, identityReadings, parsedNotes];
  parsedNotes = new Map();
  ruleLists = new WeakMap(); schedules = []; identityReadings = new WeakMap(); lastStamped = null;
  try { return Forecast.withCardNoteReads(() => observeOnce(input, capture)); } finally { [ruleLists, schedules, identityReadings, parsedNotes] = outer; lastStamped = null; }
}
function observeOnce(input, capture) {
  provedPayerReceiptClaims = new WeakSet();
  const provider = input.provider;
  if (provider !== 'lunchmoney') fail(`Unsupported provider: ${provider || '(missing)'}.`);
  const fetchedAt = input.fetchedAt || new Date().toISOString();
  const savingsMarkerAccountIds = new Set((input.accountMap?.mappings || [])
    .filter(mapping => mapping?.atlasRole === 'heloc' && mapping.canonical?.collection === 'debts'
      && mapping.canonical.id === 'heloc').map(mapping => String(mapping.providerAccountId)));
  const normalized = normalizeLunchMoneyPayload(input.payload, fetchedAt, {
    savingsLinks: input.accountMap?.savingsLinks?.links?.length > 0, savingsMarkerAccountIds,
  });
  const mapDoc = input.accountMap;
  if (!mapDoc || mapDoc.provider !== 'lunchmoney') fail('Account map is missing or is not a lunchmoney map.');
  // S2: reviewed recurring-item timing applies BEFORE any occurrence matching,
  // so payment evidence and Forecast read the same occurrence dates (Codex P1,
  // #1281). Only day and dateConfidence of a mapper-supplied bill change, on
  // this observation's working copy of the plan; data.json is never written.
  // Cadence too (#1289), and only with the item's own expected amount.
  const recurringReview = recurringBillScheduleReview(
    sanitizedRecurringEvidence(input.payload && input.payload.recurringItems,
      { identityRules: input.identityRules || (input.identity && input.identity.rules) || [],
        accountMap: mapDoc, existingLocalId: () => null }),
    input.identityRules || (input.identity && input.identity.rules) || [],
    input.data && input.data.plan, dateOnly(normalized.fetchedAt),
    { amounts: recurringItemAmounts(input.payload && input.payload.recurringItems) });
  const recurringSchedules = recurringReview.schedules;
  const obligationSchedules = recurringSchedules.filter(schedule => schedule.obligationId);
  if (obligationSchedules.length && input.data && input.data.plan && Array.isArray(input.data.plan.obligations)) {
    const byId = new Map(obligationSchedules.map(schedule => [schedule.obligationId, schedule]));
    input = { ...input, data: { ...input.data, plan: { ...input.data.plan, obligations: input.data.plan.obligations.map(row =>
      row && byId.has(row.id) ? applyRecurringObligationSchedule(row, byId.get(row.id)) : row) } } };
  }
  if (recurringSchedules.some(schedule => schedule.billId) && input.data && input.data.plan && Array.isArray(input.data.plan.bills)) {
    const byBill = new Map(recurringSchedules.filter(schedule => schedule.billId).map(schedule => [schedule.billId, schedule]));
    input = { ...input, data: { ...input.data, plan: { ...input.data.plan, bills: input.data.plan.bills.map(bill => {
      const schedule = bill && byBill.get(bill.id);
      return schedule ? applyRecurringAmount(applyRecurringSchedule(bill, schedule), schedule) : bill;
    }) } } };
  }
  // CORE1-r4 R9 (B5a): a reviewed, unnamed recurring item with a posted, bill-verified linked charge is a working plan
  // bill with its one recurring-link rule (recurringItemBillsFrom). This observation's copy only; live-plan serves it.
  // The packet's recurring evidence still reads the owner's own rules, so the item stays listed as unnamed there.
  const ownerIdentityRules = input.identityRules || (input.identity && input.identity.rules) || [];
  const recurringItemBills = recurringItemBillsFrom(input.payload && input.payload.recurringItems,
    input.identityRules || (input.identity && input.identity.rules) || [], input.data && input.data.plan, mapDoc,
    normalized.transactions, normalized.transactionWindow);
  if (recurringItemBills.length) {
    input = { ...input,
      identityRules: ownerIdentityRules.concat(recurringItemBills.map(x => x.rule)),
      data: { ...input.data, plan: { ...input.data.plan, bills: input.data.plan.bills.concat(recurringItemBills.map(x => x.bill)) } } };
  }
  const mapped = [];
  const unmapped = [];
  const observations = [];
  const postedByCard = new Map();
  const limitByCard = new Map();
  for (const account of normalized.accounts) {
    const mapping = mappingFor(mapDoc, account.providerAccountId);
    if (mapping && mapping.atlasRole === EXTERNAL_LIVE_ROLE) {
      mapped.push({
        providerAccountId: account.providerAccountId,
        displayName: account.displayName,
        atlasId: null,
        collection: null,
        atlasRole: EXTERNAL_LIVE_ROLE,
      });
      continue;
    }
    if (!mapping || !mapping.canonical || !mapping.canonical.id) {
      unmapped.push({
        providerAccountId: account.providerAccountId,
        displayName: account.displayName,
        reason: 'unmapped-provider-account',
      });
      continue;
    }
    mapped.push({
      providerAccountId: account.providerAccountId,
      displayName: account.displayName,
      ledgerName: account.ledgerName || null,
      atlasId: mapping.canonical.id,
      collection: mapping.canonical.collection,
      atlasRole: mapping.atlasRole,
    });
    const accountObs = observationsFromMappedAccount(account, mapping, normalized.fetchedAt);
    observations.push(...accountObs);
    if (CREDIT_ROLES.has(mapping.atlasRole)) {
      // A posted balance the observer marked unknown (dated after the request
      // day, or with no usable balance date) is not posted evidence for the
      // diagnostic inference either: the card keeps its entry, unknown.
      const posted = accountObs.find(o => o.fact === 'posted-balance');
      if (account.balance != null) postedByCard.set(mapping.canonical.id, posted && posted.unknown ? null : account.balance);
      if (account.limit != null) limitByCard.set(mapping.canonical.id, account.limit);
    }
  }
  // Unusable pending rows are counted from the normalized rows, before any
  // collapse: a pending copy that a posted twin or a settlement mate would
  // otherwise replace still keeps the card's pending exposure unknown.
  const preCollapseTransactions = normalized.transactions;
  const collapsed = collapseByProviderTransactionId(normalized.transactions);
  const identityRules = stampRuleSetClaims(input.identityRules
    || ((input.identity && input.identity.rules) || []));
  stampIdentityDescriptors(preCollapseTransactions, identityRules, mapDoc);
  stampIdentityDescriptors(collapsed.transactions, identityRules, mapDoc);
  const billPaymentPayees = input.billPaymentPayees
    || ((input.identity && input.identity.billPaymentPayees) || []);
  const settlementOpts = {
    plan: input.data && input.data.plan,
    billPaymentPayees,
    accountMap: mapDoc,
    cardPendingExcess: new Map(),
  };
  const settlementCollapsed = collapsePendingPostedBySettlementIdentity(
    collapsed.transactions,
    dateOnly(normalized.fetchedAt),
    settlementOpts
  );
  if (settlementCollapsed !== collapsed.transactions) {
    const kept = new Set(settlementCollapsed);
    for (const tx of collapsed.transactions) {
      if (!tx || tx.pending !== true || kept.has(tx)) continue;
      collapsed.identityEvidence.push({
        transition: 'pending-to-posted',
        pendingCount: 1,
        postedCount: 1,
        ghostPending: false,
        doubleCounted: false,
        linkage: 'plaid-directed',
      });
    }
  }
  collapsed.transactions = settlementCollapsed;
  const pendingObs = pendingObservationsFromTransactions({
    transactions: collapsed.transactions,
    unusablePendingSource: preCollapseTransactions,
    accountMap: mapDoc,
    asOf: dateOnly(normalized.fetchedAt),
    fetchedAt: normalized.fetchedAt,
    plan: input.data && input.data.plan,
    billPaymentPayees,
    pendingCoverage: normalized.pendingCoverage,
    cardPendingExcess: settlementOpts.cardPendingExcess,
  });
  observations.push(...pendingObs);
  const cardInferences = [];
  for (const obs of pendingObs) {
    const inference = inferredCardState(
      postedByCard.has(obs.cardId) ? postedByCard.get(obs.cardId) : null,
      obs.unknown ? null : obs.evidenceValue,
      limitByCard.has(obs.cardId) ? limitByCard.get(obs.cardId) : null
    );
    cardInferences.push(Object.assign({ cardId: obs.cardId }, inference));
  }
  for (const [cardId, posted] of postedByCard) {
    if (cardInferences.some(c => c.cardId === cardId)) continue;
    if (!limitByCard.has(cardId)) continue;
    cardInferences.push(Object.assign({ cardId }, inferredCardState(posted, null, limitByCard.get(cardId))));
  }
  const openingAsOf = openingAsOfFromData(input.data);
  const planForIdentity = Object.assign({}, (input.data && input.data.plan) || {}, {
    debts: (input.data && input.data.debts) || [],
  });
  stampToleranceBands(identityRules, planForIdentity, householdFinancialDate(input, observations)); // CORE1-r4 R15 (P3); R21 (D1) asOf
  claimProvedPayerReceipts(collapsed.transactions, input.provedPayerReceipts, mapDoc, input.data && input.data.plan);
  stampRecurringFoundTransactions(collapsed.transactions, input.payload && input.payload.recurringItems, identityRules, planForIdentity);
  const scheduleTrustAsOf = householdFinancialDate(input, observations);
  const matchingRules = withPrivatePayrollItem(identityRules, input.payload?.payrollRecurringItemId);
  stampLunchMoneyMatched(collapsed.transactions, matchingRules, planForIdentity, mapDoc,
    input.payload && input.payload.recurringItems, normalized.transactionWindow, recurringSchedules,
    preCollapseTransactions, scheduleTrustAsOf);
  const billHistoryTransactions = billHistoryTransactionsFor(input.payload, normalized);
  const billPieces = storedBillPieces(input.payload, collapsed.transactions), refusals = billHistoryTransactions.length ? [] : null;
  stampPendingReplacementHits(normalized.transactions, collapsed.transactions, {
    accountMap: mapDoc,
    plan: planForIdentity,
    identityRules,
    transactions: normalized.transactions,
    billHistory: { billHistoryTransactions, billPieces, refusals },
  });
  // Observation has no selected current salary identity. Derive a diagnostic
  // target only if the incumbent native schedule provides one occurrence for
  // the slot in complete, current household-dated coverage. A broad history
  // containing several cycles cannot choose a latest one on the user's behalf.
  const salaryWindow = normalized.transactionWindow;
  const salaryCoverage = salaryWindow.complete === true && parseIsoDate(salaryWindow.startDate)
    && parseIsoDate(salaryWindow.endDate) && salaryWindow.startDate <= salaryWindow.endDate
    && parseIsoDate(scheduleTrustAsOf) && salaryWindow.endDate === scheduleTrustAsOf;
  const salaryDiagnostic = input.salaryDiagnostic === false ? null : SalaryDiagnostic.create(salaryCoverage
    ? { startDate: salaryWindow.startDate, endDate: salaryWindow.endDate,
      occurrences: scheduledEventsOnRange(planForIdentity, salaryWindow.startDate, salaryWindow.endDate) }
    : undefined);
  const matcherInput = {
    transactions: collapsed.transactions,
    billHistoryTransactions,
    billPieces,
    refusals,
    rowLinksOnly: input.payload?.recurringItems == null,
    // CORE1-r4 R4 (B4): read only by addRecurringVerifiedBillHits.
    recurringItems: input.payload?.recurringItems,
    preCollapseTransactions,
    accountMap: mapDoc,
    plan: planForIdentity,
    identityRules: matchingRules,
    transactionWindow: normalized.transactionWindow,
    asOf: scheduleTrustAsOf,
    salaryDiagnostic,
    priorPostedBillReceipts: input.priorPostedBillReceipts,
    provedPayerReceipts: input.provedPayerReceipts,
    captureRetainedBillOverlaps: true,
  };
  const hitGroups = representedEventHitGroups(matcherInput);
  matcherInput.answers = hitGroups.billPieces ||= [];
  const represented = hitGroups.unique.map(c => classifyRepresentedCandidate(c, openingAsOf));
  const explicitlyPostedCounts = new Map();
  for (const raw of input.payload?.transactions || []) if (raw.is_pending === false && raw.id != null) {
    const id = String(raw.id);
    explicitlyPostedCounts.set(id, (explicitlyPostedCounts.get(id) || 0) + 1);
  }
  const cardMinimumCategoryEvidence = MinimumCategory.observe({
    plan: planForIdentity, accountMap: mapDoc, asOf: scheduleTrustAsOf,
    transactions: collapsed.transactions, transactionWindow: normalized.transactionWindow,
    pendingCoverage: normalized.pendingCoverage,
    cycleOpensOn: (due, day) => statementCloseDateForDue(due, day) || due,
    statementCloseForDue: statementCloseDateForDue,
    isExplicitlyPosted: tx => explicitlyPostedCounts.get(tx.providerTransactionId) === 1,
    coverageReference: cardCoverageReference,
    // The served row's payee card, by the same derivation and identity flags.
    payeeCardDestination: tx => payeeCardDestination(tx, mappingFor(mapDoc, tx.providerAccountId),
      Forecast.classifyCurrentPeriodTransaction.derivedFlags({ payee: tx.payee, displayedPayee: tx.payee,
        originalName: tx.originalName, original_name: tx.originalName, originalMerchant: tx.originalName || tx.payee,
        notes: tx.notes, note: tx.notes || tx.note, kind: tx.kind, date: tx.date, amount: tx.amount },
      planForIdentity)),
    alreadyAllocated: tx => (planForIdentity.cardPurchaseCoverage?.payments || []).some(p =>
      p.confirmed === true && (p.debitRef === cardCoverageReference(tx) || p.creditRef === cardCoverageReference(tx))),
    matchesIdentity: (tx, row) => identityRules.some(rule => rule.eventId === row.id
      && ruleMatchesTransactionIdentity(tx, rule)),
    // Payment pending only: the same identity fields without the posted-receipt
    // requirement (as pending-bill disclosure reads them). Never settles.
    matchesPendingIdentity: (tx, row) => identityRules.some(rule => rule.eventId === row.id
      && matchesIdentityFields(tx, rule)),
    // Reversal evidence uses the same payment aliases. Exclusions prevent a
    // reversal from confirming a payment, but must not hide its withdrawal.
    matchesReversalIdentity: (tx, row) => identityRules.some(rule => rule.eventId === row.id
      && ruleMatchesTransactionIdentity(tx, { ...rule, payeeExcludePatterns: [] })),
  });
  // Historical transaction-identity hits are evidence, not current-opening
  // posting comparisons. The live overlay may consume one only for an exact
  // once joint-cash outflow that Forecast is still carrying.
  const postingObservations = represented
    .filter(c => c.currentOpeningImpact)
    .map(c => postingObservationFromCandidate(c, normalized.fetchedAt));
  const compareObs = observations.filter(o => !R.CARD_FACTS.has(o.fact));
  const cardObs = observations.filter(o => R.CARD_FACTS.has(o.fact));
  const result = R.reconcile({
    data: input.data,
    map: input.balanceMap || { mappings: [] },
    observations: compareObs,
    cardObservations: cardObs,
    postingObservations,
  });
  const sameDay = sameDayDiscrepancies(result);
  const incomeUncertainty = futureIncomeUncertainty({ transactions: collapsed.transactions,
    accountMap: mapDoc, plan: planForIdentity, identityRules: matchingRules,
    transactionWindow: normalized.transactionWindow, asOf: scheduleTrustAsOf }, hitGroups.unique, hitGroups.ambiguous);
  const assembled = {
    writesCanonicalState: false,
    provider: 'lunchmoney',
    fetchedAt: normalized.fetchedAt,
    ...(normalized.ambiguousAccountIds.size ? {
      ambiguousProviderAccount: true,
      ambiguousCashTargets: (mapDoc.mappings || []).filter(mapping => mapping?.canonical?.collection === 'cash'
        && normalized.ambiguousAccountIds.has(String(mapping.providerAccountId)))
        .map(mapping => mapping.canonical.id),
    } : {}),
    pendingCoverage: normalized.pendingCoverage,
    transactionWindow: normalized.transactionWindow,
    mapped,
    unmapped,
    transactions: normalized.transactions,
    collapsedTransactions: collapsed.transactions,
    identityEvidence: collapsed.identityEvidence,
    observations,
    spendableCash: spendableCashFromObservations(observations, input.data),
    savingsPools: savingsPoolObservations(input.data, { ...normalized, transactions: collapsed.transactions }, mapDoc),
    cardCapacityIsCash: R.householdCashFromCardCapacity(),
    cardInferences,
    representedEventCandidates: represented,
    ...(hitGroups.nameOnlyBillPayments && hitGroups.nameOnlyBillPayments.length ? { nameOnlyBillPayments: hitGroups.nameOnlyBillPayments } : {}),
    cardMinimumCategoryEvidence,
    ...(incomeUncertainty.status === 'unavailable' ? { incomeReconciliation: {
      asOf: incomeUncertainty.asOf, status: incomeUncertainty.status, issues: incomeUncertainty.issues } } : {}),
    sameDayInboundAmbiguity: sanitizedSameDayInboundAmbiguity(hitGroups.ambiguous),
    ...(incomeUncertainty.uncertainPaydays?.length ? { uncertainPaydays: incomeUncertainty.uncertainPaydays } : {}),
    sameDayDiscrepancies: sameDay,
    reconciliation: result,
  };
  assembled.identityProof = identityFingerprint(assembled);
  assembled.observationReceipt = observationReceipt(assembled, { accountMap: mapDoc,
    salaryMatcherDiagnostic: salaryDiagnostic?.finish(hitGroups) });
  assembled.obligationReconciliationReceipt = reconciliationReceipt(assembled, {
    data: input.data,
    accountMap: mapDoc,
    identityRules: matchingRules,
    priorPostedBillReceipts: input.priorPostedBillReceipts,
    billHistoryTransactions,
    billPieces,
  });
  // A qualified previous-day view evaluates cash at the balance instant.
  // Its complete pending list was acquired on the original provider request.
  const pendingListAcquiredAt = input.pendingListAcquiredAt ?? normalized.fetchedAt;
  const absentPendingIds = new Set((input.payload.transactions || [])
    .filter(tx => tx?.is_pending === true && tx.atlasPendingAbsentAt === pendingListAcquiredAt)
    .map(tx => String(tx.id)));
  const pendingPayments = pendingBillPayments(matcherInput, hitGroups.unique, absentPendingIds);
  const heldAnswers = refusals || [];
  const actualsPass = sanitizedCurrentPeriodActualsPass(assembled, {
    billPieces,
    heldAnswers,
    billReturns: hitGroups.billReturns,
    accountMap: mapDoc,
    transactionsPresent: normalized.transactionsPresent,
    plan: input.data && input.data.plan,
    planForIdentity,
    identityRules,
    billPaymentPayees,
    ambiguousBillGroups: hitGroups.ambiguous,
    billHistoryTransactions,
    openAnswers: { stored: billPieces, found: hitGroups.billPieces },
    asOf: dateOnly(normalized.fetchedAt),
    // N2: account sync fields reach the coverage stamp without joining the public report.
    accounts: normalized.accounts,
    bankNamedMoves: new Map((input.payload?.transactions || []).filter(raw => raw?.atlasNamedMove != null)
      .map(raw => [String(raw.id), String(raw.atlasNamedMove)])),
    ambiguousAccountTransactions: normalized.ambiguousAccountTransactions,
    recurringItems: recurringWithoutPrivatePayroll(input.payload?.recurringItems,
      matchingRules !== identityRules ? input.payload.payrollRecurringItemId : null),
    lunchMoneyBudgets: input.payload && input.payload.lunchMoneyBudgets,
    lunchMoneyCategories: input.payload && input.payload.categories,
    // Part (b): the refusals of this observation's one review, never re-derived.
    recurringRefused: recurringReview.refused,
    // CORE1-r4 R9 (B5a): the owner's own rules, never the working recurring-link rules.
    recurringEvidenceRules: ownerIdentityRules,
    onCoverageDiagnostic: input.onCoverageDiagnostic,
    provedPayerReceipts: input.provedPayerReceipts,
    retainedBillOverlaps: hitGroups.retainedBillOverlaps,
    unassignedPayroll: incomeUncertainty.unassignedPayroll,
    absentPendingIds,
    pendingBillPayments: pendingPayments,
  });
  assembled.currentPeriodActuals = actualsPass.packet;
  if (actualsPass.otherIncomeReceipts && actualsPass.otherIncomeReceipts.length) assembled.otherIncomeReceipts = actualsPass.otherIncomeReceipts;
  releaseSortedPendingSavingsState(assembled.savingsPools, actualsPass.packet);
  if (actualsPass.packet?.transactionCoverage === 'complete' && hitGroups.postedBillReceipts.length) {
    assembled.postedBillReceipts = hitGroups.postedBillReceipts;
  }
  // Internal to the report, for the saved copy only (live-plan).
  const billPiecesFound = (hitGroups.billPieces || []).concat(pendingPayments.flatMap(hit => hit.pieces),
    [...new Map(heldAnswers.map(row => [openAnswerKey(row.ids[0], row.billId, row.date), { ...row, seal: billPiecesSeal(row, collapsed.transactions) }])).values()].filter(row => row.seal));
  if (billPiecesFound.length) assembled.billPieces = billPiecesFound;
  // U4: an ordinary note requires a paired credit. A whole set of equivalent
  // posted legs may prove one household minimum without an individual link.
  if (assembled.cardMinimumCategoryEvidence) {
    const packet = actualsPass.packet;
    const groups = [];
    const receipts = (assembled.cardMinimumCategoryEvidence.payments || []).some(p => p?.evidence === 'card-payment-note')
      && packet && Array.isArray(packet.transactions)
      ? Forecast.cardNotePaymentReceipts(packet.transactions, { plan: input.data && input.data.plan, onMinimumGroup: group => groups.push(group),
        asOf: packet.observationAsOf, packet, debts: input.data && input.data.debts }) : [];
    assembled.cardMinimumCategoryEvidence = MinimumCategory.qualifyNotePayments(assembled.cardMinimumCategoryEvidence, receipts, groups);
    // The packet's ownership marks follow the qualified evidence, never the provisional.
    restampCardMinimumOwnership(packet, actualsPass.join, input.data && input.data.plan,
      assembled.cardMinimumCategoryEvidence);
  }
  // S2: the timing applied above, for live-plan to apply to the served plan.
  // Internal to the report; never served.
  // Present only when a schedule applies, so every other report keeps its shape.
  if (recurringSchedules.length) assembled.recurringBillSchedules = recurringSchedules;
  // CORE1-r4 R9 (B5a): the reviewed-item bills, for live-plan to add to the served plan. Internal to the report; the served
  // plan carries each bill's digest id, display name, expected amount, account and schedule only.
  if (recurringItemBills.length) assembled.recurringItemBills = recurringItemBills.map(x => x.bill);
  if (recurringReview.fallbacks.length) assembled.recurringBillDateFallbacks = recurringReview.fallbacks;
  // The separate bill history read must not attribute a colliding debit.
  let amountHistory = input.payload.amountHistory;
  if (normalized.ambiguousAccountIds.size && Array.isArray(amountHistory?.transactions)
      && amountHistory.transactions.some(raw => raw
        && normalized.ambiguousAccountIds.has(String(lunchMoneyTransactionAccountId(raw))))) {
    amountHistory = { transactions: [], transactionWindow: { ...amountHistory.transactionWindow, complete: false } };
  }
  // The fixed-amount derivation, for live-plan to apply to the served plan.
  // Internal to the report; present only when the history read was asked for.
  if (amountHistory !== undefined) {
    // Read the live history once, with the observation's own day. Never share
    // it with replay, which sees only the two separately projected records.
    Object.assign(assembled, historyProjections(amountHistory, {
      asOf: assembled.currentPeriodActuals && assembled.currentPeriodActuals.observationAsOf,
      plan: input.data && input.data.plan, debts: input.data && input.data.debts, accountMap: mapDoc, identityRules,
      categories: input.payload.categories, tags: input.payload.tags, fetchedAt: normalized.fetchedAt }));
  } else if (input.payload && input.payload.amountFixedDerivation !== undefined) {
    // A replay from observation memory carries the live derivation's outcome
    // (ObservationMemory.sourceInputs keeps only that record, never the rows).
    // Memory is bound to the same canonical context, so it derives the same.
    assembled.derivedAmountFixed = ObservationMemory.amountFixedDerivation(input.payload.amountFixedDerivation);
  }
  // The bill sheet's payment history (Dale, 2026-11-18), from the same read and
  // identification; a replay carries the live series through its clean record.
  if (amountHistory === undefined && input.payload && input.payload.billPaymentHistory !== undefined) {
    assembled.billPaymentHistory = ObservationMemory.billPaymentHistory(input.payload.billPaymentHistory);
  }
  if (capture) {
    capture.packet = actualsPass.packet;
    capture.join = actualsPass.join;
    capture.qualified = actualsPass.qualified;
  }
  for (const tx of collapsed.transactions || []) {
    if (tx && Object.prototype.hasOwnProperty.call(tx, 'pendingReplacementHit')) {
      delete tx.pendingReplacementHit;
    }
  }
  return assembled;
}

const RAW_TX_METADATA_KEYS = [
  'payee',
  'original_name',
  'originalName',
  'original_merchant',
  'displayed_payee',
  'notes',
  'note',
  'tags',
  'tag',
  'tag_ids',
  'tagIds',
  'providerTransactionId',
  'providerAccountId',
  'provider_transaction_id',
  'provider_account_id',
  'merchant',
  'merchantName',
  'merchant_name',
  'external_id',
  'externalId',
  'pending_transaction_id',
  'pendingTransactionId',
  'plaid_id',
  'plaidId',
  'plaid_metadata',
  'plaidMetadata',
  'plaidTransactionId',
  'plaidPendingTransactionId',
  'transaction_id',
  'identity',
];
const RAW_TX_METADATA_KEY_RE = new RegExp(
  '"(' + RAW_TX_METADATA_KEYS.join('|') + ')"\\s*:'
);

// Display-only Lunch Money note (owner-confirmed by Dale, 2026-10-31): a note
// is published only when it is deliberately marked with this prefix. Payee
// renames on recurring-linked rows revert, so the real purchase goes in the
// note instead (for example "item: Disney+"). A PayPal purchase names its shop
// the same way ("PayPal: Corner Books", #2739). Any other note stays hidden.
const DISPLAYED_NOTE_PREFIXES = Object.freeze(['item:', 'paypal:']);
const DISPLAYED_NOTE_MAX_CHARS = 60;

// Only a line that starts with a prefix can publish: the first "item:" line that
// names something, on whichever line of the note it stands, because it says what
// was bought (owner, Dale, 2026-12-31). Without one, a shop ("PayPal:") on the
// first line alone (as since 2026-11-02). Every other
// line is never displayed. Any Unicode line break ends a line: CRLF, LF, CR,
// VT, FF, NEL, LINE and PARAGRAPH SEPARATOR.
const DISPLAYED_NOTE_LINE_BREAK_RE = /\r\n|[\n\r\u000b\u000c\u0085\u2028\u2029]/;

// Bounded value for the `displayedNote` field, computed from the raw note
// before stripRawTransactionMetadata removes it. Returns null when the note is
// not a string, or no line of it starts with a prefix (case-insensitive,
// leading spaces and tabs allowed) with an item behind it. The raw note itself is
// never published, and nothing in Forecast classification or math reads this.
// The item of a line ends at " (owner decision", at ";", at " - " and at a
// bracket that never closes; a last bracket about a receipt, an order or a bank
// descriptor is left out (#2739). The page's one naming rule cuts the same.
function closedBrackets(text) {
  const open = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') open.push(i);
    else if (text[i] === ')') open.pop();
  }
  return open.length ? text.slice(0, open[0]).trim() : text;
}
function boundedDisplayText(text) {
  const chars = Array.from(text);
  return chars.length <= DISPLAYED_NOTE_MAX_CHARS ? text
    : chars.slice(0, DISPLAYED_NOTE_MAX_CHARS - 1).join('').trimEnd() + '\u2026';
}
function displayedItemNote(rawNote) {
  if (typeof rawNote !== 'string') return null;
  let shop = null;
  for (const [index, line] of rawNote.split(DISPLAYED_NOTE_LINE_BREAK_RE).entries()) {
    const lead = line.trimStart();
    const prefix = DISPLAYED_NOTE_PREFIXES.find(value => lead.slice(0, value.length).toLowerCase() === value);
    if (!prefix || (index > 0 && prefix !== 'item:')) continue;
    const whole = lead.slice(prefix.length).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    const item = closedBrackets(whole.split(/ \((?=\s*owner[\s-]+decision\b)|;| [-\u2013\u2014] /i, 1)[0])
      .replace(/(?:\s*\([^()]*\b(?:receipt|order|descriptor)\b[^()]*\))+\s*$/i, '').trim();
    const text = closedBrackets(boundedDisplayText(item));
    if (text && prefix === 'item:') return text;
    if (text) shop = text;
  }
  return shop;
}

// #962 C1 (Grok Bot, rule 17; lead conditions 2026-11-16): the bank's own
// description of a refund, as written (Lunch Money original_name), shown only
// when the row has no display name. Control characters stripped, capped like
// the item note. No payee or category fallback. Kept only on rows Forecast
// links to a named household category (#1234); every other row strips it.
// Invisible text-direction marks (ALM, LRM, RLM, the embeddings and overrides
// U+202A-202E, the isolates U+2066-2069) and zero-width characters (U+200B-200D,
// the word joiner U+2060, the BOM U+FEFF). They are removed outright, never
// replaced, so the visible text stays exactly as the bank wrote it: case and
// punctuation untouched (Grok Bot, rule 17, 2026-11-17).
const BANK_DESCRIPTION_INVISIBLE_RE = /[\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g;
const BANK_DESCRIPTION_INVISIBLE_TEST_RE = /[\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/;

function bankDescriptionText(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.replace(BANK_DESCRIPTION_INVISIBLE_RE, '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const chars = Array.from(text);
  if (chars.length <= DISPLAYED_NOTE_MAX_CHARS) return text;
  return chars.slice(0, DISPLAYED_NOTE_MAX_CHARS - 1).join('').trimEnd() + '\u2026';
}

function sanitizedMerchantIdentity(value) {
  if (value == null) return null;
  if (typeof value === 'number' && isFinite(value)) value = String(value);
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text || null;
}

function stripRawTransactionMetadata(tx) {
  if (!tx || typeof tx !== 'object') return tx;
  for (const key of RAW_TX_METADATA_KEYS) {
    if (Object.prototype.hasOwnProperty.call(tx, key)) delete tx[key];
  }
  return tx;
}

function transactionLooksSanitized(tx) {
  if (!tx || typeof tx !== 'object') return false;
  if (Object.hasOwn(tx, 'bankPayeeSeal') && (tx.originalDescriptionKnown !== true
      || typeof tx.bankPayeeSeal !== 'string' || !/^[0-9a-f]{64}$/.test(tx.bankPayeeSeal))) return false;
  if (Object.hasOwn(tx, 'lateListedSecondPay') && (tx.lateListedSecondPay !== true || tx.pending !== false
      || tx.accountRole !== 'household-cash' || tx.savingsPostingEvidence !== 'posted' || !(tx.amount < 0)
      || typeof tx.lateSecondPayListedAt !== 'string' || !Number.isFinite(Date.parse(tx.lateSecondPayListedAt))
      || new Date(tx.lateSecondPayListedAt).toISOString() !== tx.lateSecondPayListedAt)) return false;
  if (Object.hasOwn(tx, 'lateSecondPayListedAt') && tx.lateListedSecondPay !== true) return false;
  if (Object.hasOwn(tx, 'tfrCounterpartyAccountId')
      && (typeof tx.tfrCounterpartyAccountId !== 'string'
        || !/^[a-z][a-z0-9-]{0,63}$/.test(tx.tfrCounterpartyAccountId))) return false;
  if (Object.hasOwn(tx, 'annualFeeReversalOf') && (typeof tx.annualFeeReversalOf !== 'string'
      || !/^pc-[0-9a-f]{24}$/.test(tx.annualFeeReversalOf) || tx.accountRole !== 'revolving-credit'
      || tx.pending !== false || tx.savingsPostingEvidence !== 'posted' || !(tx.amount < 0))) return false;
  if (Object.hasOwn(tx, 'billReturnMate') && (typeof tx.billReturnMate !== 'string' || !/^tx-[1-9]\d*$/.test(tx.billReturnMate)
      || tx.billReturnMate === tx.id || tx.pending !== false || tx.savingsPostingEvidence !== 'posted')) return false;
  if (Object.hasOwn(tx, 'bankTfrReceipt') && tx.bankTfrReceipt !== true) return false;
  if (Object.hasOwn(tx, 'categoryRef') && !(typeof tx.categoryRef === 'string' && CATEGORY_REF_RE.test(tx.categoryRef))) return false;
  if (Object.hasOwn(tx, 'possibleEarlyPayrollDate') && (!parseIsoDate(tx.possibleEarlyPayrollDate)
      || tx.possibleEarlyPayrollDate <= tx.date || tx.atlasAccountId !== 'chequing-a'
      || tx.pending !== false || tx.savingsPostingEvidence !== 'posted' || !(Number(tx.amount) < 0))) return false;
  if (Object.hasOwn(tx, 'unassignedPayrollPrior') && (!parseIsoDate(tx.unassignedPayrollPrior)
      || tx.unassignedPayrollPrior >= tx.date || tx.atlasAccountId !== 'chequing-a'
      || tx.pending !== false || tx.savingsPostingEvidence !== 'posted' || !(Number(tx.amount) < 0))) return false;
  if (Object.hasOwn(tx, 'unassignedSalaryStream') && (!tx.unassignedPayrollPrior || tx.isIncome !== true
      || !['amandaSalary15', 'amandaSalaryMonthEnd'].includes(tx.unassignedSalaryStream))) return false;
  if (Object.hasOwn(tx, 'unassignedSalaryNext') && (!tx.unassignedSalaryStream
      || !parseIsoDate(tx.unassignedSalaryNext) || tx.unassignedSalaryNext <= tx.date)) return false;
  for (const key of RAW_TX_METADATA_KEYS) {
    if (Object.prototype.hasOwnProperty.call(tx, key)) return false;
  }
  if (Object.hasOwn(tx, 'helocRecurringBillOverlap')) {
    const overlap = tx.helocRecurringBillOverlap;
    if (!overlap || typeof overlap.id !== 'string' || !overlap.id || !parseIsoDate(overlap.date)
      || Object.keys(overlap).length !== 2 || tx.atlasAccountId !== 'chequing-a'
      || tx.pending !== false || tx.savingsPostingEvidence !== 'posted'
      || tx.provedPayerReceipt?.cardId !== 'heloc') return false;
  }
  // #962 C1: a bank description survives only on a refund (a credit), bounded
  // and free of control, invisible text-direction and zero-width characters. Any other row carrying one is unsanitized.
  if (Object.prototype.hasOwnProperty.call(tx, 'bankDescription')) {
    const text = tx.bankDescription;
    if (typeof text !== 'string' || !text || /[\u0000-\u001f\u007f]/.test(text)
      || BANK_DESCRIPTION_INVISIBLE_TEST_RE.test(text)
      || Array.from(text).length > DISPLAYED_NOTE_MAX_CHARS || !(Number(tx.amount) < 0)) return false;
  }
  return !RAW_TX_METADATA_KEY_RE.test(JSON.stringify(tx));
}

function currentPeriodActualsLooksSanitized(packet) {
  if (packet == null) return true;
  const blob = JSON.stringify(packet);
  if (RAW_TX_METADATA_KEY_RE.test(blob)) return false;
  if (/Bearer\s+\S+/.test(blob)) return false;
  if (Object.hasOwn(packet, 'salarySourceReceipts')) {
    const receipts = packet.salarySourceReceipts;
    if (!receipts || typeof receipts !== 'object' || Array.isArray(receipts)) return false;
    for (const [key, receipt] of Object.entries(receipts)) {
      const parts = /^([a-zA-Z][a-zA-Z0-9_-]*)@(\d{4}-\d{2}-\d{2})$/.exec(key);
      if (!parts || dateOnly(parts[2]) !== parts[2] || !receipt || Object.keys(receipt).some(field => !['actual', 'postedOn', 'lateListedParts'].includes(field))
        || !Number.isFinite(receipt.actual) || receipt.actual >= 0 || typeof receipt.postedOn !== 'string'
        || !/^\d{4}-\d{2}-\d{2}$/.test(receipt.postedOn) || dateOnly(receipt.postedOn) !== receipt.postedOn) return false;
      if (Object.hasOwn(receipt, 'lateListedParts')) {
        const late = receipt.lateListedParts;
        if (!Array.isArray(late) || !late.length || late.some(part => !part || Object.keys(part).length !== 2
          || !Number.isFinite(part.amount) || part.amount <= 0 || typeof part.listedAt !== 'string'
          || !Number.isFinite(Date.parse(part.listedAt)) || new Date(part.listedAt).toISOString() !== part.listedAt)
          || Math.round(late.reduce((sum, part) => sum + part.amount, 0) * 100) > Math.round(-receipt.actual * 100)) return false;
      }
    }
  }
  const txs = packet.transactions;
  if (Array.isArray(txs) && txs.some(tx => tx && !transactionLooksSanitized(tx))) {
    return false;
  }
  return recurringEvidenceLooksSanitized(packet.lunchMoneyRecurring)
    && budgetEvidenceLooksSanitized(packet.lunchMoneyBudgets)
    && categoryDiscoveryLooksSanitized(packet.categoryDiscovery);
}

function householdCashIdsFromPlan(plan) {
  const rows = (plan && plan.startingCash && plan.startingCash.breakdown) || [];
  // Match Forecast.openingCashState / gapMovementAffectsSpendableOpening:
  // when canonical chequing identities exist, only those rows open spendable
  // cash. A correctly mapped Savings reserve is not a missing cash mapping.
  // A plan without those ids has no ready opening in Forecast (the gate is
  // unavailable), so no figure rests on this; the stricter generic-row
  // mapping requirement is kept for it.
  const chequingIds = ['chequing-a', 'chequing-b'];
  const hasChequing = rows.some(row => row && chequingIds.includes(row.id));
  const ids = [];
  const seen = new Set();
  for (const row of rows) {
    if (!row || !row.id) continue;
    const id = String(row.id);
    if (hasChequing && !chequingIds.includes(id)) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function mappedHouseholdCashIds(accountMap) {
  const ids = new Set();
  for (const mapping of (accountMap && accountMap.mappings) || []) {
    if (!mapping || mapping.atlasRole !== 'household-cash') continue;
    const id = mapping.canonical && mapping.canonical.id;
    if (id) ids.add(String(id));
  }
  return ids;
}

function paydayFromPlan(plan, asOf) {
  const cycle = Forecast.spendingCycle(plan, asOf);
  return cycle && cycle.start ? String(cycle.start) : null;
}

// Earn paydayGapComplete from incumbent observation evidence. A
// paginated-complete current-period window is not enough: the posted
// window must cover every household-cash day from the dated opening
// through payday morning, required household-cash identities in the
// opening breakdown must be mapped, amounts must be trusted, pending
// coverage must be complete, and no pending-unproven household-cash
// movement may sit in that gap. Caller-supplied truth flags are ignored.
function paydayGapCompleteFromEvidence(opts) {
  const plan = opts && opts.plan;
  const asOf = opts && opts.asOf;
  const window = (opts && opts.window) || {};
  const txs = (opts && opts.transactions) || [];
  const pendingCoverage = opts && opts.pendingCoverage;
  const accountMap = opts && opts.accountMap;
  if (!plan || !asOf) return false;
  const openingAsOf = plan.opening && plan.opening.asOf;
  if (!openingAsOf) return false;
  const paydayDate = paydayFromPlan(plan, asOf);
  if (!paydayDate) return false;
  if (String(openingAsOf) === String(paydayDate)) return true;
  const firstGapDay = !Object.hasOwn(plan.opening, 'cashReconstructionAnchor')
    && plan.opening.paydaySnapshot?.periodStart === openingAsOf ? openingAsOf : Forecast.addDays(openingAsOf, 1);
  const lastGapDay = Forecast.addDays(paydayDate, -1);
  if (!firstGapDay || !lastGapDay) return false;
  if (String(lastGapDay) < String(firstGapDay)) return true;
  if ((opts.ambiguousCashDates || []).some(day => !day || (day >= firstGapDay && day <= lastGapDay))) return false;
  if (!postedWindowIsComplete(window)) return false;
  const coverageStart = window.startDate || null;
  const coverageThrough = window.endDate || null;
  if (!coverageStart || !coverageThrough) return false;
  if (String(coverageStart) > String(firstGapDay)) return false;
  if (String(coverageThrough) < String(lastGapDay)) return false;
  if (pendingCoverage !== 'complete') return false;
  const needed = householdCashIdsFromPlan(plan);
  if (needed.length) {
    const mapped = mappedHouseholdCashIds(accountMap);
    if (needed.some(id => !mapped.has(id))) return false;
  }
  for (const tx of txs) {
    if (!tx) continue;
    if (tx.accountRole === 'unmapped') return false;
    const inGap = tx.date
      && String(tx.date) >= String(firstGapDay)
      && String(tx.date) < String(paydayDate);
    if (tx.accountRole === 'household-cash'
      && tx.pending === true
      && (tx.pendingPostedDuplicate !== true || tx.pendingBillCopy === true)
      && inGap) {
      return false;
    }
    if (tx.accountRole === 'household-cash' && tx.pending !== true
      && !Number.isFinite(Number(tx.amount))) {
      return false;
    }
  }
  return true;
}

// The payee identity's card (MBNA, CAN TIRE MC as Triangle) for a household
// cash or Savings (reserve) debit, or null: money onto the card counts from
// either (owner rule). The generic TD "TFR-TO C/C" names no card. The one
// derivation, read by the served row and by the card-minimum observer. The bank's own text decides; a typed payee speaks only where there is none.
const CARD_ISSUER_TEXTS = [/\bmbna\b/i, /\bcan(?:adian)? tire\b|\btriangle\b/i, /\btravel visa\b|\bcash ?back\b|\bemerald\b|\btd personal credit\b|\bc\/c\b/i];
function payeeCardDestination(tx, mapping, flags) {
  if (!tx || !['household-cash', 'household-reserve'].includes(atlasAccountRole(mapping))) return null;
  if (isMbnaCardPayment(tx.originalName ? { ...tx, payee: null, displayedPayee: null } : tx)) return 'mbna';
  return flags && flags.cardPaymentIdentity === true && flags.tdCardPaymentIdentity !== true ? 'triangle' : null;
}

function atlasAccountRole(mapping) {
  if (!mapping || !mapping.atlasRole) return 'unmapped';
  if (mapping.atlasRole === 'household-cash') return 'household-cash';
  if (mapping.atlasRole === 'household-reserve') return 'household-reserve';
  if (CREDIT_ROLES.has(mapping.atlasRole)) return 'revolving-credit';
  if (mapping.atlasRole === 'heloc' || mapping.atlasRole === 'mortgage') return mapping.atlasRole;
  if (mapping.atlasRole === EXTERNAL_LIVE_ROLE) return EXTERNAL_LIVE_ROLE;
  return 'unmapped';
}

function kindHintFromTransaction(tx) {
  const raw = tx && tx.kind ? String(tx.kind).toLowerCase() : '';
  if (raw === 'payment' || raw === 'bill-payment' || raw === 'card-payment') return 'payment';
  if (raw === 'transfer' || raw === 'internal-transfer') return 'transfer';
  if (raw === 'gas' || raw === 'fuel' || raw === 'petrol') return 'gas';
  return null;
}

// Use the same merchant and account fields for receipt qualification and the
// movement flags on the served transaction.
function currentPeriodTransactionFlagInput(tx, mapping, amount, tags) {
  const atlasAccountId = mapping?.canonical?.id || null;
  return {
    payee: tx.payee,
    original_name: tx.originalName,
    originalName: tx.originalName,
    displayedPayee: tx.payee,
    originalMerchant: tx.originalName || tx.payee,
    notes: tx.notes,
    note: tx.notes || tx.note,
    tags,
    tag: tags,
    kindHint: kindHintFromTransaction(tx) || (isMbnaCardPayment(tx) ? 'card-payment' : null),
    kind: tx.kind,
    mcc: tx.mcc,
    categoryLabel: tx.categoryLabel,
    ...(atlasAccountRole(mapping) === 'heloc' ? { accountRole: 'heloc' } : {}),
    atlasAccountId,
    account: atlasAccountId,
    accountId: atlasAccountId,
    date: tx.date,
    amount,
    ownerConfirmedFuel: tx.ownerConfirmedFuel === true,
  };
}

function explicitPersonalOwnerFromTagsNotes(tx) {
  if (!tx) return null;
  const parts = [];
  const push = value => {
    if (value == null || value === '') return;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item == null) continue;
        if (typeof item === 'object') parts.push(item.name || item.label || '');
        else parts.push(item);
      }
      return;
    }
    if (typeof value === 'object') {
      parts.push(value.name || value.label || '');
      return;
    }
    parts.push(value);
  };
  push(tx.notes);
  push(tx.note);
  push(tx.tags);
  push(tx.tag);
  const blob = parts.filter(Boolean).join(' ');
  const dale = /\bdale\b/i.test(blob);
  const amanda = /\bamanda\b/i.test(blob);
  if (dale && amanda) return null;
  if (dale) return 'dale';
  if (amanda) return 'amanda';
  return null;
}

function isMbnaCardPayment(tx) {
  if (!tx) return false;
  const payee = [tx.payee, tx.originalName, tx.displayedPayee]
    .filter(Boolean).map(v => String(v)).join(' ');
  if (!/\bmbna\b/i.test(payee)) return false;
  if (/\bamazon\b|\bamzn\b/i.test(payee) && !/payment|pay\b|autopay|\bpmt\b/i.test(payee)) {
    return false;
  }
  const label = String(tx.categoryLabel || tx.category_name || '').toLowerCase();
  if (tx.excludeFromTotals === true) return true;
  if (/payment|transfer/.test(label)) return true;
  if (/payment|pay\b|autopay|\bpmt\b/i.test(payee)) return true;
  return /^\s*mbna\s*$/i.test(payee);
}

function parsePlaidMetadataObject(meta) {
  if (meta == null || meta === '') return null;
  let obj = meta;
  if (typeof meta === 'string') {
    try { obj = JSON.parse(meta); }
    catch (e) { return null; }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  return obj;
}

function plaidFieldsFromMetadata(meta, keys) {
  const obj = parsePlaidMetadataObject(meta);
  if (!obj) return [];
  const sources = [obj];
  if (obj.transaction && typeof obj.transaction === 'object' && !Array.isArray(obj.transaction)) {
    sources.push(obj.transaction);
  }
  return sources.flatMap(source => keys.map(key => source[key]));
}

function consistentPlaidIdentity(raw, directKeys, metadataKeys) {
  if (!raw || typeof raw !== 'object') return null;
  const values = directKeys.map(key => raw[key])
    .concat([raw.plaid_metadata, raw.plaidMetadata].flatMap(meta => plaidFieldsFromMetadata(meta, metadataKeys)))
    .filter(value => value != null && value !== '');
  const [first] = values;
  return typeof first === 'string' && /^\S+$/.test(first) && values.every(value => value === first) ? first : null;
}

function plaidTransactionIdFromRaw(raw) {
  return consistentPlaidIdentity(raw, ['plaidTransactionId'], ['transaction_id', 'transactionId']);
}

function plaidPendingTransactionIdFromRaw(raw) {
  return consistentPlaidIdentity(raw, ['plaidPendingTransactionId', 'pending_transaction_id', 'pendingTransactionId'],
    ['pending_transaction_id', 'pendingTransactionId']);
}

function plaidTransactionIdOf(tx) {
  if (tx?.provider === 'lunchmoney' && Object.hasOwn(tx, 'plaidTransactionId')) return tx.plaidTransactionId;
  return plaidTransactionIdFromRaw(tx);
}

function plaidPendingTransactionIdOf(tx) {
  if (tx?.provider === 'lunchmoney' && Object.hasOwn(tx, 'plaidPendingTransactionId')) return tx.plaidPendingTransactionId;
  return plaidPendingTransactionIdFromRaw(tx);
}

function directedPlaidSettlementMate(posted, pending) {
  const want = plaidPendingTransactionIdOf(posted);
  const have = plaidTransactionIdOf(pending);
  if (!want || !have) return false;
  return want === have;
}

function postedForPendingSettlement(tx) {
  // Normalized provider rows always carry explicit posting evidence.
  // Older normalized fixtures carry the affirmative boolean directly.
  return tx.pending === false && tx.contradictoryEvidence !== true
    && (!Object.hasOwn(tx, 'savingsPostingEvidence') || tx.savingsPostingEvidence === 'posted');
}

// Follows the posted row's named predecessor through pending rows in this
// pass (by transaction id only) and reports whether the chain reaches the
// held row's authorization id. A loop, a missing id, an ambiguous id, a
// non-pending or contradictory link, or a different terminal id does not reach it.
function plaidPredecessorChainReaches(posted, authorization, predecessorChain) {
  if (!predecessorChain || !predecessorChain.byTransactionId || !authorization) return false;
  let current = plaidPendingTransactionIdOf(posted);
  const seen = new Set();
  while (current && current !== authorization) {
    if (!isTrustworthyTransactionId(current) || seen.has(current) || seen.size > 32
      || (predecessorChain.ambiguous && predecessorChain.ambiguous.has(current))) return false;
    seen.add(current);
    const row = predecessorChain.byTransactionId.get(current);
    if (!row || row.pending !== true || row.contradictoryEvidence === true) return false;
    const next = plaidPendingTransactionIdOf(row);
    if (!next || next === current) return false;
    current = next;
  }
  return current === authorization;
}

function hasDifferentPlaidPredecessor(posted, pending, predecessorChain) {
  if (!postedForPendingSettlement(posted) || pending.contradictoryEvidence === true) return false;
  const predecessor = plaidPendingTransactionIdOf(posted);
  const authorization = plaidTransactionIdOf(pending);
  const postedIdentity = plaidTransactionIdOf(posted);
  if (!predecessor || !authorization || predecessor === authorization
    || postedIdentity === authorization || postedIdentity === predecessor) return false;
  // A predecessor chain through pending rows that reaches this held row's own
  // authorization is this held row's settlement chain, not a different purchase.
  if (plaidPredecessorChainReaches(posted, authorization, predecessorChain)) return false;
  return true;
}

function sameSettlementAccount(pending, posted, opts) {
  const pendingAccount = settlementAccountId(pending, opts);
  const postedAccount = settlementAccountId(posted, opts);
  if (pendingAccount == null || postedAccount == null
      || pendingAccount === '' || postedAccount === '') {
    return true;
  }
  return String(pendingAccount) === String(postedAccount);
}

function sameNativeSettlementAccount(pending, posted) {
  // A Plaid predecessor needs the provider account recorded on both legs.
  const pendingAccount = pending.providerAccountId;
  const postedAccount = posted.providerAccountId;
  return isTrustworthyTransactionId(pendingAccount) && isTrustworthyTransactionId(postedAccount)
    && String(pendingAccount) === String(postedAccount);
}

function settlementAccountId(tx, opts) {
  const mapping = opts && opts.accountMap
    ? mappingFor(opts.accountMap, tx && tx.providerAccountId) : null;
  return mapping && mapping.canonical && mapping.canonical.id
    ? mapping.canonical.id
    : (tx && (tx.atlasAccountId || tx.account || tx.providerAccountId));
}

// Owner-confirmed 2026-09-02: this exact pending+posted pair is one Travel
// Visa Shopify purchase (live overlay tx-103 → tx-113). Not a merchant-digit
// heuristic and not a general date+account+amount+merchant rule.
const OWNER_CONFIRMED_SHOPIFY_SETTLEMENT = Object.freeze({
  date: '2026-08-31',
  amount: '54.88',
  originalMerchant: 'SHOPIFY INC/578523914',
});

function isTravelVisaAccount(accountId) {
  if (accountId == null || accountId === '') return false;
  return String(accountId).trim().toLowerCase().replace(/[\s_-]+/g, '') === 'travelvisa';
}

function ownerConfirmedShopifyMerchant(tx) {
  if (!tx) return false;
  const want = OWNER_CONFIRMED_SHOPIFY_SETTLEMENT.originalMerchant;
  return [tx.originalMerchant, tx.originalName, tx.original_name]
    .some(v => v === want);
}

function matchesOwnerConfirmedShopifySettlement(tx, accountId) {
  if (!tx || tx.date !== OWNER_CONFIRMED_SHOPIFY_SETTLEMENT.date) return false;
  if (!isTravelVisaAccount(accountId)) return false;
  if (!ownerConfirmedShopifyMerchant(tx)) return false;
  const amt = lunchMoneyDebitAmount(tx.amount);
  return amt != null && Number(amt).toFixed(2) === OWNER_CONFIRMED_SHOPIFY_SETTLEMENT.amount;
}

function collapseOwnerConfirmedShopifySettlement(pending, posted, drop, accountConflicts, opts) {
  const confirmedPending = pending.filter(tx =>
    !drop.has(tx) && matchesOwnerConfirmedShopifySettlement(tx, settlementAccountId(tx, opts)));
  const confirmedPosted = posted.filter(tx =>
    !drop.has(tx) && matchesOwnerConfirmedShopifySettlement(tx, settlementAccountId(tx, opts)));
  // Exactly one unresolved pending and one confirmed-settled posted of this
  // identity. Two such 4-tuples stay uncollapsed — that would be a general rule.
  if (confirmedPending.length === 1 && confirmedPosted.length === 1
    && !accountConflicts.has(confirmedPending[0]) && !accountConflicts.has(confirmedPosted[0])
    && !hasDifferentPlaidPredecessor(confirmedPosted[0], confirmedPending[0])) {
    drop.add(confirmedPending[0]);
  }
}

function collapsePendingPostedBySettlementIdentity(transactions, asOf, opts) {
  const list = (transactions || []).filter(tx => tx && tx.date);
  if (list.length < 2) return list;
  const treat = tx => pendingForecastTreatment(tx, asOf, opts);
  const pending = [];
  const posted = [];
  for (const tx of list) {
    const treatment = treat(tx);
    if (tx.pending === true && treatment.treatment === 'unresolved') pending.push(tx);
    else if (postedForPendingSettlement(tx)) posted.push(tx);
  }
  if (!pending.length || !posted.length) return list;
  const drop = new Set();
  const links = [];
  const accountConflicts = new Set();
  const localCardGroups = [];
  for (const pend of pending) {
    for (const post of posted) {
      if (!directedPlaidSettlementMate(post, pend)) continue;
      if (!sameNativeSettlementAccount(pend, post)) {
        accountConflicts.add(pend);
        accountConflicts.add(post);
        pend.pendingPostedAmbiguous = true;
        post.pendingPostedAmbiguous = true;
        continue;
      }
      links.push({ pend, post });
    }
  }
  for (const pend of pending) {
    const mates = [];
    for (const link of links) {
      if (link.pend === pend && !mates.includes(link.post)) mates.push(link.post);
    }
    if (mates.length === 1) {
      const claimedByOtherPending = links.some(link => (
        link.post === mates[0] && link.pend !== pend
      ));
      if (claimedByOtherPending || accountConflicts.has(pend) || accountConflicts.has(mates[0])) {
        pend.pendingPostedAmbiguous = true;
        mates[0].pendingPostedAmbiguous = true;
      } else if (opts?.accountMap && atlasAccountRole(mappingFor(opts.accountMap, pend.providerAccountId)) === 'revolving-credit'
        && pend.currency === 'cad' && mates[0].currency === 'cad'
        && lunchMoneyDebitAmount(mates[0].amount) > 0
        && lunchMoneyDebitAmount(pend.amount) > lunchMoneyDebitAmount(mates[0].amount)) {
        // Dec 17: retain the authorization while both legs are present.
        // Keep the posted receipt intact. Only its uncovered excess is pending.
        opts.cardPendingExcess?.set(pend, mates[0]);
      } else if (pend.currency === 'cad' && mates[0].currency !== 'cad') {
        // LANE-F F4 (mirror of F2): a CAD authorization whose linked posted mate is not CAD evidence stays counted. That mate never reaches
        // the packet, so dropping the pending as "replaced" would count the purchase nowhere (Surplus high by the whole authorization).
      } else {
        drop.add(pend);
      }
    } else if (mates.length > 1) {
      pend.pendingPostedAmbiguous = true;
      for (const post of mates) post.pendingPostedAmbiguous = true;
      // Display provenance only: the observer's native directed links all
      // stay inside this exact mapped card. None of the conflicting posted
      // candidates wins, and no pending or posted row is removed.
      const members = [pend, ...mates];
      if (opts?.nativeCardReplacementGroups && !members.some(row => accountConflicts.has(row) || row.contradictoryEvidence === true)
        && !mates.some(post => links.some(link => link.post === post && link.pend !== pend))) {
        const mapping = mappingFor(opts.accountMap, pend.providerAccountId);
        const identities = members.map(plaidTransactionIdOf);
        if (mapping?.canonical?.collection === 'debts' && atlasAccountRole(mapping) === 'revolving-credit'
          && identities.every(Boolean) && new Set(identities).size === members.length) {
          localCardGroups.push(members);
        }
      }
    }
  }
  // Transitive directed settlement: a posted row's direct pending mate may itself
  // name an intermediate pending row, which may name another, to a terminal root
  // pending row. On a unique, same-account, loop-free, depth-limited chain
  // (identity by transaction id only, never amount or description) the whole
  // pending chain collapses to the posted row, terminal root included: the
  // posted row is this purchase's settlement, so keeping the root would count
  // one purchase twice whenever no later description pairing removes it. A
  // predecessor id that no pending row carries (missing, or naming a posted
  // row) ends the chain at that root. Branching, ambiguous ids, a self-loop
  // root, or a cross-account step fail closed: nothing is dropped for that link.
  {
    const pendingByTransactionId = new Map();
    const ambiguousPendingIds = new Set();
    for (const pend of pending) {
      const tid = plaidTransactionIdOf(pend);
      if (!isTrustworthyTransactionId(tid)) continue;
      if (pendingByTransactionId.has(tid) && pendingByTransactionId.get(tid) !== pend) {
        if (plaidPendingTransactionIdOf(pendingByTransactionId.get(tid)) !== plaidPendingTransactionIdOf(pend)) {
          ambiguousPendingIds.add(tid);
        }
        continue;
      }
      pendingByTransactionId.set(tid, pend);
    }
    const successorCounts = new Map();
    for (const row of [...pending, ...posted]) {
      const pred = plaidPendingTransactionIdOf(row);
      if (isTrustworthyTransactionId(pred)) successorCounts.set(pred, (successorCounts.get(pred) || 0) + 1);
    }
    for (const link of links) {
      if (links.filter(other => other.pend === link.pend).length !== 1) continue;
      if (links.some(other => other.post === link.post && other.pend !== link.pend)) continue;
      if (accountConflicts.has(link.pend) || accountConflicts.has(link.post)) continue;
      const seen = new Set();
      const intermediates = [];
      let successor = link.post;
      let current = link.pend;
      let valid = true;
      for (;;) {
        const currentId = plaidTransactionIdOf(current);
        if (!isTrustworthyTransactionId(currentId) || seen.has(currentId) || ambiguousPendingIds.has(currentId)) {
          valid = false;
          break;
        }
        seen.add(currentId);
        const pred = plaidPendingTransactionIdOf(current);
        if (!isTrustworthyTransactionId(pred)) break;
        const ancestor = pendingByTransactionId.get(pred);
        if (!ancestor) break;
        if (ancestor === current) { valid = false; break; }
        if (!sameNativeSettlementAccount(ancestor, successor)) { valid = false; break; }
        const ancestorId = plaidTransactionIdOf(ancestor);
        if (seen.has(ancestorId) || ambiguousPendingIds.has(ancestorId)) { valid = false; break; }
        const ancestorPred = plaidPendingTransactionIdOf(ancestor);
        const ancestorIsTerminal = !isTrustworthyTransactionId(ancestorPred)
          || !pendingByTransactionId.has(ancestorPred)
          || pendingByTransactionId.get(ancestorPred) === ancestor;
        if (ancestorIsTerminal && pendingByTransactionId.get(ancestorPred) === ancestor) { valid = false; break; }
        if (successorCounts.get(ancestorId) !== 1 || accountConflicts.has(ancestor)
          || ancestor.pendingPostedAmbiguous === true
          || links.some(other => other.pend === ancestor && other.post !== link.post)) { valid = false; break; }
        intermediates.push(ancestor);
        if (intermediates.length > 32) { valid = false; break; }
        successor = current;
        current = ancestor;
        if (ancestorIsTerminal) break;
      }
      if (valid) for (const row of intermediates) drop.add(row);
    }
  }
  collapseOwnerConfirmedShopifySettlement(pending, posted, drop, accountConflicts, opts);
  for (const members of localCardGroups) {
    if (members.every(row => !drop.has(row))) opts.nativeCardReplacementGroups.push(members);
  }
  const remaining = drop.size ? list.filter(tx => !drop.has(tx)) : list;
  // Predecessor chain over the pre-collapse rows, so a chain through a pending
  // row this pass dropped still reaches its root when the duplicate flag below
  // judges the surviving root/posted pair. Pending rows only: a predecessor id
  // naming a posted row is not in the map and ends the chain there.
  const chainByTransactionId = new Map();
  const chainAmbiguous = new Set();
  for (const row of list) {
    if (!row || row.pending !== true) continue;
    const tid = plaidTransactionIdOf(row);
    if (!isTrustworthyTransactionId(tid)) continue;
    if (chainByTransactionId.has(tid) && chainByTransactionId.get(tid) !== row) {
      if (plaidPendingTransactionIdOf(chainByTransactionId.get(tid)) !== plaidPendingTransactionIdOf(row)) {
        chainAmbiguous.add(tid);
      }
      continue;
    }
    chainByTransactionId.set(tid, row);
  }
  flagUnresolvedPendingPostedDuplicates(remaining, asOf, opts,
    { byTransactionId: chainByTransactionId, ambiguous: chainAmbiguous });
  return remaining;
}

const distinctPendingByPosted = new WeakMap();

function pendingPostedSurfaceKey(tx, opts) {
  const accountId = settlementAccountId(tx, opts);
  const amount = lunchMoneyDebitAmount(tx && tx.amount);
  const merchant = [
    tx && tx.originalMerchant,
    tx && tx.originalName,
    tx && tx.original_name,
    tx && tx.payee,
  ].find(v => v != null && String(v).trim() !== '');
  if (!tx || amount == null) return null;
  return Forecast.classifyCurrentPeriodTransaction.spendDuplicateKey({
    date: tx.date, account: accountId, amount, originalMerchant: merchant,
  });
}

function flagUnresolvedPendingPostedDuplicates(transactions, asOf, opts, predecessorChain) {
  const treat = tx => pendingForecastTreatment(tx, asOf, opts);
  const pendingByKey = new Map();
  const postedByKey = new Map();
  for (const tx of transactions || []) {
    if (!tx) continue;
    distinctPendingByPosted.delete(tx);
    const key = pendingPostedSurfaceKey(tx, opts);
    if (!key) continue;
    const treatment = treat(tx);
    if (tx.pending === true && treatment.treatment === 'unresolved') {
      const list = pendingByKey.get(key) || [];
      list.push(tx);
      pendingByKey.set(key, list);
    } else if (tx.pending !== true && treatment.treatment === 'confirmed-settled') {
      const list = postedByKey.get(key) || [];
      list.push(tx);
      postedByKey.set(key, list);
    }
  }
  for (const [key, pendings] of pendingByKey) {
    const posted = postedByKey.get(key) || [];
    if (pendings.length !== 1 || posted.length !== 1) continue;
    if (pendings[0].pendingPostedAmbiguous !== true && posted[0].pendingPostedAmbiguous !== true
      && hasDifferentPlaidPredecessor(posted[0], pendings[0], predecessorChain)) {
      distinctPendingByPosted.set(posted[0], pendings[0]);
      continue;
    }
    // No directed settlement survived collapse. Similar card debits
    // alone do not establish a replacement. Leave income checks intact.
    if (opts?.accountMap && atlasAccountRole(mappingFor(opts.accountMap, pendings[0].providerAccountId)) === 'revolving-credit'
      && lunchMoneyDebitAmount(pendings[0].amount) > 0
      && [pendings[0], posted[0]].every(row => !row.pendingPostedAmbiguous && !row.contradictoryEvidence)) continue;
    pendings[0].pendingPostedDuplicate = true;
    posted[0].pendingPostedDuplicate = true;
  }
}

const {
  RECURRING_AMOUNT_EXCLUDED_BILL_IDS,
  RECURRING_CUTOVER_FIELDS,
  RECURRING_DROP_REASONS,
  RECURRING_ITEM_KEYS,
  RECURRING_OBLIGATION_FIELDS,
  RECURRING_REFUSAL_CODES,
  RECURRING_REFUSAL_KEYS,
  RECURRING_TIMING_FIELDS,
  RECURRING_UNNAMED_ROLES,
  applyRecurringAmount,
  applyRecurringObligationSchedule,
  applyRecurringSchedule,
  billPaymentHistory,
  historyProjections,
  derivedAmountFixedBills,
  linkedBillMisfitIds,
  nearDueBillCandidateIds,
  pendingBillCopyIds,
  pendingCardPaidBillLocalIds,
  pendingOnlyBillActuals,
  realIsoDay,
  recurringBillScheduleReview,
  recurringBillSchedules,
  recurringItemAmounts,
  recurringItemTiming,
  recurringRefusalPlanId,
  recurringUnnamedEntryLooksSanitized,
  sanitizedRecurringEvidence,
} = require('./provider-observe-bills.js')({
  BILL_IDENTITY_AMOUNT_SHARE,
  EXTERNAL_LIVE_ROLE,
  Forecast,
  IDENTITY_AMOUNT_EPSILON,
  SETTLES_WHEN_AMOUNT_AT_LEAST,
  SETTLES_WHEN_EXACT_SCHEDULED_AMOUNT,
  SETTLES_WHEN_SCHEDULE_TRUST_ON_DUE,
  atlasAccountRole,
  billCandidateConflicts,
  billDebitAmountConsistent,
  billDebitPlausibleForRule,
  billPaymentIsItsOwn,
  NOT_HELD,
  withKeptNo,
  calendarDaysBetween,
  candidateTransactionIds,
  categoryNameConfirmed,
  collectIdentityHits,
  confirmedCategoryName,
  coveringScheduledDates,
  isBillOrObligationEvent,
  lunchMoneyDebitAmount,
  mappingFor,
  matchesIdentityFields,
  normalizeLunchMoneyPayload,
  noteItemNames,
  occurrenceBillPaidTie,
  transactionIdentityEvidence,
  parseIsoDate,
  postingDateRelation,
  ruleCategoryClaims,
  ruleCurrencyQualified,
  ruleHasIdentity,
  ruleLunchMoneyItemNames,
  ruleLunchMoneyRecurringIds,
  ruleMatchesTransactionIdentity,
  rulePayeePatterns,
  scheduledEventsOnRange,
  scheduledOccurrence,
  stampRuleSetClaims,
});

// #2491. An issuer fee reversal is evidence about one charge only.
// Keep the bank descriptor private. The page gets only the existing
// opaque purchase reference, never a new settlement or payment.
function linkAnnualFeeCredits(packet, source, localId, plan) {
  if (packet.transactionCoverage !== 'complete' || !postedWindowIsComplete(packet.transactionWindow)) return;
  const descriptor = row => typeof row.originalName === 'string' ? row.originalName.trim().toUpperCase() : '';
  const credits = source.filter(row => row.amount < 0 && descriptor(row) === 'ANNUAL FEE REVERSAL');
  if (!credits.length) return;
  const rows = new Map(packet.transactions.map(row => [row.id, row]));
  const eligible = tx => hasPostedReceipt(tx) && realIsoDay(tx.date) && tx.date >= packet.coverageStart
    && tx.date <= packet.coverageThrough && tx.date <= packet.observationAsOf
    && tx.currency === 'cad' && !tx.isGroup && !tx.isLedgerGroup && !tx.parentId && !tx.splitIdentity
    && !tx.pendingPostedAmbiguous && !tx.pendingPostedDuplicate && !tx.coverageCurrencyConflict
    && !tx.currencySettlementUnconfirmed && !transactionIsTransfer(tx) && !conflictingBillLinks.has(tx);
  for (const credit of credits) {
    if (!credit[issuerFeeReversal] || !eligible(credit) || credit.recurringId || credit.minimumCategoryDebt
        || noteItemNames(credit.notes).length || billPaidNoteNames(credit.notes).length) continue;
    const same = row => row.providerAccountId === credit.providerAccountId;
    if (credits.filter(same).length !== 1) continue;
    const fees = source.filter(row => same(row) && row.amount > 0 && row.date <= credit.date
      && descriptor(row) === 'ANNUAL FEE');
    if (fees.length !== 1) continue;
    const [fee] = fees;
    if (!eligible(fee) || fee.date >= credit.date || -credit.amount > fee.amount) continue;
    const charge = rows.get(localId(fee.providerTransactionId));
    const refund = rows.get(localId(credit.providerTransactionId));
    if (!charge?.coverageRef || !charge.representedBill || !refund?.coverageRef || refund.representedBill
        || charge.accountRole !== 'revolving-credit' || refund.atlasAccountId !== charge.atlasAccountId
        || refund.cardPaymentIdentity || refund.tdRewardsRedemptionCredit || refund.cardPaymentNoteDestination) continue;
    const matches = packet.representedActuals.filter(row => row.transactionId === charge.id && !row.pending
      && row.actual === charge.amount && row.postedOn === charge.date);
    if (matches.length !== 1 || !plan?.bills?.some(bill => bill?.id === matches[0].id
        && bill.frequency === 'yearly' && bill.payingAccount === charge.atlasAccountId)) continue;
    refund.annualFeeReversalOf = charge.coverageRef;
  }
}

// A proved posted second-pay credit listed after its assigned pay period: only this purpose may carry a timestamp.
function secondPayListing(tx, amount, mapping, plan, assignedDate) {
  if (!tx.createdAt || tx.pending !== false || !(amount < 0) || atlasAccountRole(mapping) !== 'household-cash' || !parseIsoDate(assignedDate)) return {};
  const date = assignedDate < tx.date ? assignedDate : tx.date;
  const day = Forecast.financialDate(tx.createdAt), end = day >= tx.date && Forecast.spendingCycle(plan, date)?.end;
  return end && day > end ? { lateSecondPayListedAt: tx.createdAt, lateListedSecondPay: true } : {};
}
// Money that left a cash account in a pay period, or came back to it, and that the ledger listed only after that period had ended: the time it was listed.
// The period may have been saved without it. Every other row keeps its shape.
function firstListedAt(tx, amount, mapping, plan) {
  if (!tx.createdAt || tx.pending !== false || !amount || atlasAccountRole(mapping) !== 'household-cash') return {};
  const day = Forecast.financialDate(tx.createdAt), end = day > tx.date && Forecast.spendingCycle(plan, tx.date)?.end;
  return end && day > end ? { firstListedAt: tx.createdAt } : {};
}

function cardCoverageReference(tx, excess = false) {
  if (!tx || !tx.providerAccountId || !tx.providerTransactionId) return null;
  const native = plaidPendingTransactionIdOf(tx) || plaidTransactionIdOf(tx);
  const source = excess === true ? 'pending-excess:' + tx.providerTransactionId
    : native ? 'plaid:' + native : 'lunchmoney:' + tx.providerTransactionId;
  return 'pc-' + crypto.hash('sha256', 'atlas-card-coverage/v1|' + tx.providerAccountId + '|' + source).slice(0, 24);
}

// The structural check for that block: exact keys, value types and no
// free text. Anything else marks the packet unsanitized.
// Lunch Money budgets, reduced for the packet (owner decision #821
// 2026-11-18; lead rulings Q1-Q5, and the 2026-11-18 group-id ruling).
// Each plan budget row names its Lunch Money category group by numeric id
// (plan.budget.categories[].lunchMoneyCategoryGroupId, an integer: the one
// authority; an id survives a rename in Lunch Money). The id is checked
// against this observation's own /categories read. An id the read does not
// carry, or carries archived, fails closed for that row
// (group-id-missing); an id that is a category rather than a group fails
// closed too (group-id-not-group). The packet is keyed by Atlas row id, so
// no Lunch Money id leaves.
// Per Lunch Money budget period, each resolved row gets one `budgeted`:
//   - the budget Lunch Money holds on the group itself, when it holds one
//     (level 'group'); otherwise
//   - the sum of the budgets on the group's own categories, skipping
//     categories with none (level 'children'); otherwise
//   - null (no budget set for that period; level null).
// Only `budgeted` (the user's primary currency) is kept: activity,
// available, notes and currency text are dropped. The planned-amount rules
// (cadence, carry-forward) are Forecast's, not this reader's.
const BUDGET_GRANULARITIES = new Set(['day', 'week', 'month', 'year', 'twice a month']);
const BUDGET_UNAVAILABLE_REASONS = new Set(['budget-read-failed', 'budget-settings-invalid', 'budget-summary-invalid']);
const BUDGET_ROW_UNAVAILABLE_REASONS = new Set(['group-id-missing', 'group-id-not-group', 'group-id-invalid',
  'group-id-duplicate', 'row-id-duplicate', 'categories-read-failed']);
// An Atlas row id: lower-case words and hyphens, never all digits (the shape
// of a Lunch Money id).
const BUDGET_ROW_ID = /^(?=[a-z0-9-]*[a-z])[a-z0-9][a-z0-9-]{0,63}$/;
// Atlas row id -> the Lunch Money group id it reads, or the reason it reads
// none, from the plan (lead rulings 2026-11-18). A row that names a group
// (an id or a label) but whose id is not a positive integer is
// group-id-invalid; an Atlas row id used twice is row-id-duplicate; a group
// id two rows share is group-id-duplicate on every sharing row. Each fails
// closed for its own row(s) only. A row naming no group is left out.
function budgetRowGroupIds(plan) {
  const named = [];
  const seenRow = new Map();
  for (const row of (plan && plan.budget && Array.isArray(plan.budget.categories)) ? plan.budget.categories : []) {
    if (!row || typeof row.id !== 'string' || !BUDGET_ROW_ID.test(row.id)) continue;
    seenRow.set(row.id, (seenRow.get(row.id) || 0) + 1);
    const id = row.lunchMoneyCategoryGroupId;
    const names = id !== undefined || row.lunchMoneyCategoryGroupLabel !== undefined;
    if (!names) continue;
    named.push({ rowId: row.id, groupId: Number.isSafeInteger(id) && id > 0 ? String(id) : null });
  }
  const groupUses = new Map();
  for (const n of named) if (n.groupId) groupUses.set(n.groupId, (groupUses.get(n.groupId) || 0) + 1);
  const out = new Map();
  for (const n of named) {
    if (seenRow.get(n.rowId) > 1) out.set(n.rowId, { reason: 'row-id-duplicate' });
    else if (!n.groupId) out.set(n.rowId, { reason: 'group-id-invalid' });
    else if (groupUses.get(n.groupId) > 1) out.set(n.rowId, { reason: 'group-id-duplicate' });
    else out.set(n.rowId, { groupId: n.groupId });
  }
  // A labelled row without an id is only waiting for its id; it names nothing
  // yet and is not published (the shipped plan carries labels before ids).
  for (const row of (plan && plan.budget && Array.isArray(plan.budget.categories)) ? plan.budget.categories : []) {
    if (row && typeof row.id === 'string' && out.has(row.id) && row.lunchMoneyCategoryGroupId === undefined
      && seenRow.get(row.id) === 1) out.delete(row.id);
  }
  return out;
}
// #1878 (rule 17, OD-018): the category label a sanitized row carries, after
// the category's read group membership is applied. Forecast classifies by
// label, so the membership crosses as the Atlas row's own label, never as a
// Lunch Money id. A category known to belong to a group the plan names is
// labelled with that row, so its purchases follow the category when it
// moves groups; a category known to belong to no group is labelled with
// nothing, so it reaches Other spending even when an old plan alias matches
// its name. A group the plan names no row for, and a category whose
// membership the read did not carry, keep the incumbent category name.
// The translation applies only to ordinary budget-spend rows (Grok Reviewer
// blocker on #1933, 7299607927): Forecast keys many non-budget
// classifications on the same label, so any category whose name carries one
// of those identities keeps its Lunch Money name exactly, whatever group
// the read puts it in. That is income, transfer / payment and debt-payment
// labels, bill and Mortgage labels, revolving finance-charge labels, the
// owner guilt-free names, the exact Fuel identity, the uncategorised names
// (whose merchant rules must still see an uncategorised row), rows the plan
// excludes as Business, and any row flagged income or exclude-from-totals /
// exclude-from-budget by the category itself.
const NON_BUDGET_CATEGORY_LABELS = new Set([
  'transfer', 'payment', 'payment, transfer', 'credit card payment', 'cc payment',
  'personal loan payment',
  'mortgage', 'bills', 'bill', 'subscription', 'subscriptions',
  'insurance', 'telecom', 'telephone', 'natural gas',
  'interest charge', 'purchase interest', 'cash advance interest',
  'cash-advance interest', 'balance transfer interest', 'bt interest',
  'retail interest', 'cash interest', 'finance charge',
  'dale', 'amanda', 'fuel', 'uncategorised', 'uncategorized',
]);
// A category known to belong to no group is still a categorised row: an empty
// label would read as uncategorised and re-enable the merchant rules (dog
// food, grocery, fuel) that an explicit category suppresses. This fixed
// Atlas-owned label matches no plan row alias and no label-keyed identity, so
// Forecast's existing unmatched-label path puts the purchase in Other
// spending. It is not a mapping: it says only that the ledger put the
// category in no group.
const NO_GROUP_PACKET_LABEL = 'No budget group';
// Forecast matches packet labels against the plan's configurable budget
// aliases, so a fixed literal could be configured as an alias and then pull a
// known-ungrouped purchase into that row (Terra blocker on #1933, 7314231334).
// The label is therefore chosen per plan: any string anywhere under
// plan.budget (row ids, labels, aliases, exclusions, nested config) and any
// label-keyed identity is avoided by suffixing until it is unique, so no
// configured row or identity can ever read it.
function noGroupLabelForPlan(plan) {
  const taken = new Set(NON_BUDGET_CATEGORY_LABELS);
  const norm = v => String(v == null ? '' : v).trim().toLowerCase();
  const seen = new Set();
  const walk = v => {
    if (typeof v === 'string') { taken.add(norm(v)); return; }
    if (!v || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    for (const k of Object.keys(v)) { taken.add(norm(k)); walk(v[k]); }
  };
  walk(plan && plan.budget);
  let label = NO_GROUP_PACKET_LABEL;
  for (let n = 2; taken.has(norm(label)); n += 1) label = NO_GROUP_PACKET_LABEL + ' (' + n + ')';
  return label;
}
function groupRowIdsForPlan(plan) {
  const rowIdByGroup = new Map();
  for (const [rowId, named] of budgetRowGroupIds(plan)) {
    if (named && named.groupId) rowIdByGroup.set(named.groupId, rowId);
  }
  return rowIdByGroup;
}
function categoryLabelForPacket(tx, plan, rowIdByGroup, noGroupLabel) {
  if (!tx || !Object.prototype.hasOwnProperty.call(tx, 'categoryGroupId')) {
    return tx && tx.categoryLabel || null;
  }
  // Non-budget identities keep their Lunch Money name (see above): the
  // category's own income / exclude flags, a label-keyed identity name, or
  // a label the plan excludes as Business.
  if (tx.isIncome === true || tx.excludeFromTotals === true || tx.excludeFromBudget === true) {
    return tx.categoryLabel || null;
  }
  const label = String(tx.categoryLabel == null ? '' : tx.categoryLabel).trim().toLowerCase();
  if (NON_BUDGET_CATEGORY_LABELS.has(label)) return tx.categoryLabel || null;
  const excluded = ((plan && plan.budget && plan.budget.excluded) || []);
  if (label && excluded.some(row => {
    const from = String((row && (row.from || row.label)) == null ? '' : (row.from || row.label)).trim().toLowerCase();
    return from && from === label;
  })) return tx.categoryLabel || null;
  if (tx.categoryGroupId == null) return noGroupLabel || noGroupLabelForPlan(plan);
  const rowId = (rowIdByGroup || groupRowIdsForPlan(plan)).get(String(tx.categoryGroupId));
  if (!rowId) return tx.categoryLabel || null;
  const row = ((plan && plan.budget && plan.budget.categories) || [])
    .find(cat => cat && cat.id === rowId);
  return row && typeof row.label === 'string' && row.label ? row.label : tx.categoryLabel || null;
}
// Lunch Money's budget summary and category catalog, indexed once for the readers below: each category's budgeted
// amount per period, each group's live children, what every id is (group, category or archived) and the periods seen.
function budgetIndexOf(rows, rawCategories) {
  // category id -> (period key -> budgeted number | null); every period seen.
  const byCategory = new Map();
  const periods = new Map();
  for (const row of rows) {
    if (!row || !Number.isSafeInteger(row.category_id) || !Array.isArray(row.occurrences)) continue;
    const occ = new Map();
    for (const o of row.occurrences) {
      const start = o && parseIsoDate(o.start_date);
      const end = o && parseIsoDate(o.end_date);
      if (!start || !end || end < start) continue;
      const key = start + '|' + end;
      periods.set(key, { start, end });
      const value = typeof o.budgeted === 'number' && Number.isFinite(o.budgeted) ? o.budgeted : null;
      occ.set(key, value);
    }
    byCategory.set(String(row.category_id), occ);
  }
  // group id -> its own category ids, from the categories catalog (nested
  // children, or a child's group_id); every id the read carries -> whether it
  // is a live group, an archived one, or a category.
  const children = new Map();
  const kinds = new Map();
  const addChild = (groupId, childId) => {
    if (groupId == null || childId == null) return;
    const key = String(groupId);
    if (!children.has(key)) children.set(key, new Set());
    children.get(key).add(String(childId));
  };
  const archived = cat => cat.archived === true || cat.is_archived === true;
  const note = (cat, kind) => { if (!kinds.has(String(cat.id)) || kind === 'group') kinds.set(String(cat.id), kind); };
  for (const cat of Array.isArray(rawCategories) ? rawCategories : []) {
    if (!cat || cat.id == null) continue;
    // An archived category is not part of its group's budget (lead ruling).
    if (cat.is_group === true && Array.isArray(cat.children)) {
      for (const child of cat.children) {
        if (child && child.id != null) {
          if (!archived(child)) addChild(cat.id, child.id);
          note(child, archived(child) ? 'archived' : 'category');
        }
      }
    }
    if (cat.group_id != null && !archived(cat)) addChild(cat.group_id, cat.id);
    note(cat, archived(cat) ? 'archived' : cat.is_group === true ? 'group' : 'category');
  }
  const ordered = [...periods.values()].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  return { byCategory, children, kinds, ordered };
}
// raw.request = { start_date, end_date } (YYYY-MM-DD) is the fetch layer's exact /summary query bounds (fetchBudgetEvidence).
// Monthly quantity-1 only: periods fully inside the window that no occurrence row names (explicit unknown, never 0).
// Both bounds must be calendar-valid YYYY-MM-DD (same test as server-observation-memory.js budgets()), so replay equals live.
// A window touching more than GAP_WINDOW_MAX_MONTHS calendar months fills nothing (same as no request).
const GAP_WINDOW_MAX_MONTHS = 120;
function isoCalendarDay(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const t = Date.parse(v + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v;
}
// Plausibility clamp: a request bound must also be in years 1900..2200 (inclusive), identical to server-observation-memory.js.
// The fetch layer cannot produce others; Date.UTC maps years 0-99 to 1900+ and year 9999 overflows iso(), so those fill nothing.
function plausibleRequestDay(v) {
  if (!isoCalendarDay(v)) return false;
  const y = Number(v.slice(0, 4));
  return y >= 1900 && y <= 2200;
}
function monthlyGapPeriods(request, anchor) {
  const ws = request && plausibleRequestDay(request.start_date) ? request.start_date : null;
  const we = request && plausibleRequestDay(request.end_date) ? request.end_date : null;
  if (!ws || !we || we < ws) return [];
  const y0 = Number(ws.slice(0, 4)), m0 = Number(ws.slice(5, 7)) - 1;
  const total = (Number(we.slice(0, 4)) - y0) * 12 + (Number(we.slice(5, 7)) - 1 - m0);
  if (total + 1 > GAP_WINDOW_MAX_MONTHS) return [];
  const iso = ms => new Date(ms).toISOString().slice(0, 10);
  const startOf = i => {
    const y = new Date(Date.UTC(y0, m0 + i, 1));
    const dim = new Date(Date.UTC(y.getUTCFullYear(), y.getUTCMonth() + 1, 0)).getUTCDate();
    return iso(Date.UTC(y.getUTCFullYear(), y.getUTCMonth(), Math.min(Number(anchor.slice(8, 10)), dim)));
  };
  const out = [];
  for (let i = -1; i <= total + 1; i++) {
    const start = startOf(i);
    const end = iso(Date.parse(startOf(i + 1) + 'T00:00:00Z') - 86400000);
    if (start >= ws && end <= we) out.push({ start, end });
  }
  return out;
}
function sanitizedBudgetEvidence(raw, rawCategories, plan) {
  if (raw == null) return null;
  const unavailable = reason => ({ source: 'provider-observe:lunchmoney', status: 'unavailable', reason });
  if (raw.status !== 'read') return unavailable('budget-read-failed');
  const settings = raw.settings || {};
  const granularity = settings.budget_period_granularity;
  const quantity = settings.budget_period_quantity;
  const anchorDate = parseIsoDate(settings.budget_period_anchor_date);
  if (!BUDGET_GRANULARITIES.has(granularity) || !Number.isSafeInteger(quantity) || quantity < 1 || !anchorDate) {
    return unavailable('budget-settings-invalid');
  }
  const rows = raw.summary && raw.summary.categories;
  if (!Array.isArray(rows)) return unavailable('budget-summary-invalid');
  const { byCategory, children, kinds, ordered } = budgetIndexOf(rows, rawCategories);
  if (raw.request && granularity === 'month' && quantity === 1) {
    for (const g of monthlyGapPeriods(raw.request, anchorDate)) {
      if (ordered.some(e => e.start <= g.end && e.end >= g.start)) continue;
      ordered.push(g);
    }
    ordered.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  }
  const byRow = {};
  const categoriesRead = Array.isArray(rawCategories);
  for (const [rowId, named] of [...budgetRowGroupIds(plan)].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    if (named.reason) { byRow[rowId] = { status: 'unavailable', reason: named.reason }; continue; }
    if (!categoriesRead) { byRow[rowId] = { status: 'unavailable', reason: 'categories-read-failed' }; continue; }
    const groupId = named.groupId;
    const kind = kinds.get(groupId);
    if (kind === 'category') { byRow[rowId] = { status: 'unavailable', reason: 'group-id-not-group' }; continue; }
    if (kind !== 'group') { byRow[rowId] = { status: 'unavailable', reason: 'group-id-missing' }; continue; }
    const own = byCategory.get(groupId);
    const kids = [...(children.get(groupId) || [])];
    byRow[rowId] = { status: 'read', periods: ordered.map(({ start, end }) => {
      const key = start + '|' + end;
      const groupValue = own ? own.get(key) : null;
      if (typeof groupValue === 'number') return { start, end, budgeted: round2(groupValue), level: 'group' };
      const values = kids.map(id => byCategory.get(id)).filter(Boolean)
        .map(occ => occ.get(key)).filter(v => typeof v === 'number');
      if (values.length) return { start, end, budgeted: round2(values.reduce((a, b) => a + b, 0)), level: 'children' };
      return { start, end, budgeted: null, level: null };
    }) };
  }
  return { source: 'provider-observe:lunchmoney', status: 'read', granularity, quantity, anchorDate, byRow };
}

// Structural check for the packet's budget block: exactly the keys above,
// dates as dates, numbers as numbers, Atlas row ids, closed reasons.
// Anything else fails the packet's sanitization and the block is withheld.
function budgetEvidenceLooksSanitized(block) {
  if (block == null) return true;
  if (typeof block !== 'object' || Array.isArray(block)) return false;
  const keys = Object.keys(block).sort().join(',');
  if (block.status === 'unavailable') {
    return keys === 'reason,source,status' && block.source === 'provider-observe:lunchmoney'
      && BUDGET_UNAVAILABLE_REASONS.has(block.reason);
  }
  if (block.status !== 'read' || keys !== 'anchorDate,byRow,granularity,quantity,source,status') return false;
  if (block.source !== 'provider-observe:lunchmoney' || !BUDGET_GRANULARITIES.has(block.granularity)
    || !Number.isSafeInteger(block.quantity) || block.quantity < 1 || !parseIsoDate(block.anchorDate)) return false;
  if (!block.byRow || typeof block.byRow !== 'object' || Array.isArray(block.byRow)) return false;
  for (const [rowId, entry] of Object.entries(block.byRow)) {
    if (!BUDGET_ROW_ID.test(rowId) || !entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const entryKeys = Object.keys(entry).sort().join(',');
    if (entry.status === 'unavailable') {
      if (entryKeys !== 'reason,status' || !BUDGET_ROW_UNAVAILABLE_REASONS.has(entry.reason)) return false;
      continue;
    }
    if (entry.status !== 'read' || entryKeys !== 'periods,status' || !Array.isArray(entry.periods)) return false;
    for (const p of entry.periods) {
      if (!p || typeof p !== 'object' || Object.keys(p).sort().join(',') !== 'budgeted,end,level,start') return false;
      if (!parseIsoDate(p.start) || !parseIsoDate(p.end) || p.end < p.start) return false;
      if (p.budgeted === null ? p.level !== null
        : !(typeof p.budgeted === 'number' && Number.isFinite(p.budgeted) && (p.level === 'group' || p.level === 'children'))) return false;
    }
  }
  return true;
}

// New Lunch Money categories appear in Budget without a PR (owner decision OD-091, #2141 design note).
// Names are display labels only: a category or group is found by its stable Lunch Money id and its type, and
// published under an Atlas reference ('cat-' plus a digest) so no raw id leaves this module. Three facts, each with
// one owner:
//   - a category the plan already covers (its group has a plan row, or its name is a configured Atlas row) keeps its
//     incumbent row and is never listed again;
//   - every other eligible category or group is listed by name as a detail under Other spending, active or not, with no
//     target of its own;
//   - the owner-approved private map (accountMap.categoryRows: { version, rows: [{ rowId, label?, class?,
//     categoryIds }] }) gives chosen ids a dedicated row. Its raw ids stay in that map. A row's class stays
//     unclassified until the owner names one.
// A dedicated row's target is the group's own budget when Lunch Money holds one, else the sum of the eligible
// children's budgets, never both; a plain category uses its own. Nothing here moves a purchase: the packet only
// labels each row with the reference of its category, and Forecast files it under its row, once.
const CATEGORY_REF_RE = /^cat-[0-9a-f]{12}$/;
const MANAGED_ROW_RESERVED = new Set(['other-spending', 'other-spend', 'shopping', 'uncategorised']);
const MANAGED_ROW_CLASSES = new Set(['essential', 'discretionary']);
const CATEGORY_LABEL_MAX = 80;
const categoryRefOf = (type, id) =>
  'cat-' + crypto.hash('sha256', 'atlas-category-ref/v1|' + type + '|' + String(id)).slice(0, 12);
const categoryLabelOk = value => typeof value === 'string' && value.trim() === value && value.length > 0
  && Array.from(value).length <= CATEGORY_LABEL_MAX && !/[\u0000-\u001f\u007f]/.test(value)
  && !BANK_DESCRIPTION_INVISIBLE_TEST_RE.test(value);

function assertCategoryRows(mapDoc, plan) {
  const block = mapDoc && mapDoc.categoryRows;
  if (block == null) return [];
  const isObject = v => v && typeof v === 'object' && !Array.isArray(v);
  const keys = (row, allowed) => isObject(row) && Object.keys(row).every(key => allowed.includes(key));
  if (!keys(block, ['version', 'rows']) || !Number.isSafeInteger(block.version) || block.version < 1
      || !Array.isArray(block.rows)) fail('category-rows-invalid');
  const planIds = new Set(((plan && plan.budget && plan.budget.categories) || []).map(cat => cat && cat.id));
  const rowIds = new Set();
  const ids = new Set();
  for (const row of block.rows) {
    if (!keys(row, ['rowId', 'label', 'class', 'categoryIds']) || typeof row.rowId !== 'string'
        || !BUDGET_ROW_ID.test(row.rowId) || MANAGED_ROW_RESERVED.has(row.rowId) || planIds.has(row.rowId)
        || rowIds.has(row.rowId) || !Array.isArray(row.categoryIds) || !row.categoryIds.length
        || (row.class !== undefined && !MANAGED_ROW_CLASSES.has(row.class))
        || (row.label !== undefined ? !categoryLabelOk(row.label) : row.categoryIds.length > 1)) fail('category-rows-invalid');
    rowIds.add(row.rowId);
    for (const id of row.categoryIds) {
      if (!Number.isSafeInteger(id) || id <= 0 || ids.has(id)) fail('category-rows-invalid');
      ids.add(id);
    }
  }
  return block.rows;
}

// The names the plan's own rows answer to, in two kinds. A row's label, owner line and aliases: when the row is found
// by its name alone ("nameOnly"), a category answering to one of them is that incumbent row's, never a new category;
// when the row is owned by a Lunch Money group id ("groupOwned"), the group is the owner and a name that merely matches
// is a label, not ownership.
function planConfiguredCategoryNames(plan, groupOwnedRowIds) {
  const nameOnly = new Set(), groupOwned = new Set();
  const norm = v => (typeof v === 'string' && v.trim() ? v.trim().toLowerCase() : null);
  const budget = (plan && plan.budget) || {};
  for (const row of (Array.isArray(budget.categories) ? budget.categories : [])) {
    if (!row) continue;
    const into = groupOwnedRowIds.has(row.id) ? groupOwned : nameOnly;
    for (const v of [row.id, row.label, row.ownerLine, ...(Array.isArray(row.from) ? row.from : [])]) { const n = norm(v); if (n) into.add(n); }
  }
  return { nameOnly, groupOwned };
}

// Would a purchase in a category with this name reach Other spending? Asked of Forecast's own classifier, as the
// dropped-row test does, so no name list is kept here. A name an incumbent rule already owns (a budget row, income,
// a transfer, a bill, a card payment) is not discovered.
function reachesOtherSpending(label, plan, asOf) {
  // Asked on a household cash account only. A category is a name and an id, not an account: whether a purchase in it
  // is an exclusion (a card's interest, a card payment) is decided later, per purchase, by the account and evidence it
  // carries, and such a purchase never reaches Other or a dedicated row. Asking about a hypothetical card here would
  // hide an eligible cash category whose name merely resembles one.
  return reachesOtherSpendingOn(label, plan, asOf, { role: 'household-cash', id: 'chequing-b' });
}
function reachesOtherSpendingOn(label, plan, asOf, where) {
  const asCharge = { payee: '', original_name: '', originalName: '', displayedPayee: '', originalMerchant: '',
    notes: '', note: '', tags: [], tag: [], kindHint: null, kind: null, mcc: null, categoryLabel: label,
    atlasAccountId: where.id, account: where.id, accountId: where.id, date: asOf, amount: 1 };
  const flags = Forecast.classifyCurrentPeriodTransaction.derivedFlags({ ...asCharge, categoryId: null, recurringId: null }, plan);
  if (flags.cardPaymentIdentity === true || flags.tdCardPaymentIdentity === true
    || flags.internalTransferIdentity === true || flags.tfrReference
    || flags.cardFinanceChargeIdentity === true || flags.helocFinanceChargeIdentity === true
    || flags.cashWithdrawalIdentity === true || flags.externalCashDeposit === true) return false;
  const cls = Forecast.classifyCurrentPeriodTransaction({ ...asCharge, ...flags, currency: 'cad', pending: false,
    isIncome: false, excludeFromTotals: false, excludeFromBudget: false, accountRole: where.role }, plan, {});
  if (!cls) return false;
  if (cls.kind === 'unclassified' || cls.needsConfirmation === true) return cls.kind !== 'held-outflow';
  // A household spend no Budget row prints (a named category with no calendar row, or one the plan does not name) is
  // filed in Other spending; a spend an incumbent row prints is that row's.
  return cls.kind === 'spend' && cls.householdSpending === true
    && !Forecast.classifyCurrentPeriodTransaction.householdBudgetSupportingSpendEligible(cls);
}

// { block, refs, neutral }: the packet's categoryDiscovery block (null when the read carries no catalog), for each
// discovered category id the reference its purchases carry, and the ids whose purchases must not be read by their name
// (see below).
function sanitizedCategoryDiscovery(rawCategories, rawBudgets, plan, mapDoc, asOf) {
  const mapped = assertCategoryRows(mapDoc, plan);
  const refs = new Map();
  const neutral = new Set();
  if (!Array.isArray(rawCategories) || !asOf) return { block: null, refs, neutral };
  const catalog = categoryIndexFromPayload({ categories: rawCategories });
  const rowIdByGroup = groupRowIdsForPlan(plan);
  // A row is owned by its group only while that group is in the catalog read. A row naming a group the ledger does not
  // have cannot be resolved by id, so it keeps being found by its name, as before.
  const groupOwnedRows = new Set([...rowIdByGroup].filter(([groupId]) => catalog.has(groupId) && catalog.get(groupId).isGroup).map(([, rowId]) => rowId));
  const configuredNames = planConfiguredCategoryNames(plan, groupOwnedRows);
  const neutralLabel = noGroupLabelForPlan(plan);
  const rowOfId = new Map();
  for (const row of mapped) for (const id of row.categoryIds) rowOfId.set(String(id), row.rowId);
  const eligible = cat => !cat.isIncome && !cat.excludeFromTotals && !cat.excludeFromBudget;
  const planClaimed = cat => cat.isGroup ? rowIdByGroup.has(cat.id) : cat.groupId != null && rowIdByGroup.has(cat.groupId);
  const entries = [];
  const groupEntries = new Map();
  const kids = [];
  for (const cat of catalog.values()) {
    if (!eligible(cat) || planClaimed(cat) || !categoryLabelOk(cat.name)) continue;
    if (cat.isGroup) { groupEntries.set(cat.id, cat); continue; }
    // A card's minimum-payment category is native evidence, never a new category. Every name-keyed identity Forecast
    // owns (income, transfers, bills, interest, the owners' own names, what the plan excludes) is settled by Forecast's
    // own classifier below, not by a list kept here: a category named like one is listed only when its purchases would
    // reach Other spending, so a real exclusion stays out and a label that merely collides, and classifies as an
    // ordinary unclassified purchase, is discovered and can be mapped by its id. A row found by its name alone is its
    // category's incumbent, unless the owner mapped that id: ownership by id decides, so the mapped id keeps its
    // identity and row if it is renamed to an incumbent's name. A name that merely matches a group-owned row's label is
    // not that row's; the category is read by its id.
    const known = cat.name.trim().toLowerCase();
    if (MinimumCategory.categoryDebt(cat)) continue;
    // Documented limit (LEAD 15 ruling, option A): a plan row with no stored category id is found by its name alone, so
    // the data cannot tell its category from a new id with the same name in an unclaimed group; both stay with the row
    // and no figure moves. An owner-approved list of the ids such a row owns is not built.
    // A category whose group the read did not carry says nothing about membership, so the incumbent label path stays in
    // charge (#1878): every name an incumbent row answers to is that row's, unless the owner mapped the id.
    const membershipKnown = Object.hasOwn(cat, 'groupId');
    if (!rowOfId.has(cat.id) && (configuredNames.nameOnly.has(known) || (!membershipKnown && configuredNames.groupOwned.has(known)))) continue;
    // Forecast files a purchase by the label it reads, so a purchase in a category whose name an incumbent row answers
    // to is published under the plan's neutral label (the one a category known to be in no group already gets, OD-018)
    // and reaches Other spending, or the dedicated row, as the id says; the entry keeps the category's own name.
    const collides = configuredNames.nameOnly.has(known) || configuredNames.groupOwned.has(known);
    if (!reachesOtherSpending(collides ? neutralLabel : cat.name, plan, asOf)) continue;
    if (collides) neutral.add(cat.id);
    kids.push(cat);
  }
  const usedGroups = new Set(kids.map(cat => cat.groupId).filter(id => id != null && groupEntries.has(id)));
  const hasChildren = new Set([...catalog.values()].filter(c => !c.isGroup && c.groupId != null).map(c => c.groupId));
  for (const [id, cat] of groupEntries) {
    // A live group with nothing in it yet is listed before it has any activity; one whose children all belong to an
    // incumbent is not (its children are listed or owned elsewhere), and an archived empty one is not.
    const emptyLive = cat.archived !== true && !hasChildren.has(id);
    if (!usedGroups.has(id) && !rowOfId.has(id) && !emptyLive) continue;
    entries.push({ ref: categoryRefOf('group', id), label: cat.name, kind: 'group', parentRef: null,
      archived: cat.archived === true, row: rowOfId.get(id) || null });
  }
  for (const cat of kids) {
    const parent = cat.groupId != null && groupEntries.has(cat.groupId) ? cat.groupId : null;
    const ref = categoryRefOf('category', cat.id);
    refs.set(cat.id, ref);
    entries.push({ ref, label: cat.name, kind: 'category', parentRef: parent == null ? null : categoryRefOf('group', parent),
      archived: cat.archived === true,
      row: rowOfId.get(cat.id) || (parent != null && rowOfId.get(parent)) || null });
  }
  // A group's own mapping moves its children with it; a child listed on its own row inside a mapped group keeps its row.
  const rows = [];
  const budgets = rawBudgets && rawBudgets.status === 'read' && rawBudgets.settings
    && rawBudgets.settings.budget_period_granularity === 'month' && rawBudgets.settings.budget_period_quantity === 1
    && Array.isArray(rawBudgets.summary && rawBudgets.summary.categories)
    ? budgetIndexOf(rawBudgets.summary.categories, rawCategories) : null;
  for (const row of mapped) {
    const members = row.categoryIds.map(String).filter(id => catalog.has(id) && !planClaimed(catalog.get(id))
      && entries.some(entry => entry.ref === categoryRefOf(catalog.get(id).isGroup ? 'group' : 'category', id)));
    if (!members.length) continue;
    const named = row.label !== undefined ? row.label : catalog.get(members[0]).name;
    const live = members.filter(id => !catalog.get(id).archived);
    const groupIds = new Set(live.filter(id => catalog.get(id).isGroup));
    // A category inside a mapped group is already in that group's figure.
    const counted = live.filter(id => catalog.get(id).isGroup || !groupIds.has(catalog.get(id).groupId));
    // A group's children count toward its target only while the row owns them: a child on its own row, or one that is
    // not listed at all (a name-keyed identity, a card minimum, archived), is no part of this row's figure.
    const ownedRefs = new Set(entries.filter(entry => entry.kind === 'category' && entry.row === row.rowId && !entry.archived)
      .map(entry => entry.ref));
    const periods = budgets && counted.length ? budgets.ordered.map(({ start, end }) => {
      const key = start + '|' + end;
      const values = counted.map(id => {
        const own = (budgets.byCategory.get(id) || new Map()).get(key);
        if (typeof own === 'number') return own;
        if (!catalog.get(id).isGroup) return null;
        const childValues = [...(budgets.children.get(id) || [])].filter(child => ownedRefs.has(categoryRefOf('category', child))).map(child => (budgets.byCategory.get(child) || new Map()).get(key))
          .filter(v => typeof v === 'number');
        return childValues.length ? childValues.reduce((a, b) => a + b, 0) : null;
      }).filter(v => typeof v === 'number');
      return { start, end, budgeted: values.length ? round2(values.reduce((a, b) => a + b, 0)) : null };
    }) : null;
    rows.push({ id: row.rowId, label: named, class: row.class || 'unclassified', archived: live.length === 0,
      target: periods && periods.some(p => p.budgeted !== null) ? { periods } : null });
  }
  return { block: { source: 'provider-observe:lunchmoney', status: 'read', entries, rows }, refs, neutral };
}

function categoryDiscoveryLooksSanitized(block) {
  if (block == null) return true;
  const isObject = v => v && typeof v === 'object' && !Array.isArray(v);
  const keysAre = (obj, keys) => isObject(obj) && Object.keys(obj).sort().join(',') === keys;
  if (!keysAre(block, 'entries,rows,source,status') || block.source !== 'provider-observe:lunchmoney'
      || block.status !== 'read' || !Array.isArray(block.entries) || !Array.isArray(block.rows)) return false;
  const rowIds = new Set(block.rows.map(row => row && row.id));
  const refs = new Set();
  for (const entry of block.entries) {
    if (!keysAre(entry, 'archived,kind,label,parentRef,ref,row') || !CATEGORY_REF_RE.test(entry.ref) || refs.has(entry.ref)
        || !categoryLabelOk(entry.label) || !['category', 'group'].includes(entry.kind) || typeof entry.archived !== 'boolean'
        || !(entry.parentRef === null || CATEGORY_REF_RE.test(entry.parentRef))
        || !(entry.row === null || (typeof entry.row === 'string' && rowIds.has(entry.row)))) return false;
    refs.add(entry.ref);
  }
  return block.rows.every(row => keysAre(row, 'archived,class,id,label,target') && BUDGET_ROW_ID.test(row.id)
    && categoryLabelOk(row.label) && ['unclassified', ...MANAGED_ROW_CLASSES].includes(row.class)
    && typeof row.archived === 'boolean'
    && (row.target === null || (keysAre(row.target, 'periods') && Array.isArray(row.target.periods)
      && row.target.periods.every(p => keysAre(p, 'budgeted,end,start') && parseIsoDate(p.start) && parseIsoDate(p.end)
        && p.end >= p.start && (p.budgeted === null || (typeof p.budgeted === 'number' && Number.isFinite(p.budgeted)))))));
}

function recurringEvidenceLooksSanitized(block) {
  if (block === undefined) return true;
  if (!block || typeof block !== 'object' || Array.isArray(block)) return false;
  const keysAre = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj)
    && Object.keys(obj).length === keys.length && keys.every(key => Object.hasOwn(obj, key));
  const date = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
  if (block.source !== 'provider-observe:lunchmoney') return false;
  if (block.status === 'unavailable') {
    return keysAre(block, ['source', 'status', 'reason']) && block.reason === 'recurring-read-failed';
  }
  if (block.status !== 'read' || !keysAre(block, ['source', 'status', 'window', 'items', 'dropped', 'refused', 'unnamed'])) return false;
  if (!Array.isArray(block.unnamed) || !block.unnamed.every(recurringUnnamedEntryLooksSanitized)) return false;
  // A refusal is an Atlas plan row id (never a Lunch Money id, which is all
  // digits) or null, and one closed reason code; nothing else.
  const planId = v => v === null || recurringRefusalPlanId(v);
  if (!Array.isArray(block.refused) || !block.refused.every(r => keysAre(r, RECURRING_REFUSAL_KEYS)
    && planId(r.billId) && planId(r.obligationId) && !(r.billId && r.obligationId)
    && RECURRING_REFUSAL_CODES.includes(r.reasonCode))) return false;
  if (!keysAre(block.window, ['startDate', 'endDate'])
    || !(block.window.startDate === null || date(block.window.startDate))
    || !(block.window.endDate === null || date(block.window.endDate))) return false;
  if (!keysAre(block.dropped, RECURRING_DROP_REASONS)
    || !RECURRING_DROP_REASONS.every(r => Number.isSafeInteger(block.dropped[r]) && block.dropped[r] >= 0)) return false;
  return Array.isArray(block.items) && block.items.every(item => keysAre(item, RECURRING_ITEM_KEYS)
    && typeof item.recurringId === 'string' && /^\d+$/.test(item.recurringId)
    && ['day', 'week', 'month', 'year'].includes(item.granularity)
    && Number.isSafeInteger(item.quantity) && item.quantity >= 1
    && date(item.anchorDate)
    && (item.startDate === null || date(item.startDate)) && (item.endDate === null || date(item.endDate))
    && typeof item.currency === 'string' && /^[a-z]{3}$/.test(item.currency)
    && (item.accountRole === null || ['household-cash', 'household-reserve', 'revolving-credit', 'heloc',
      'mortgage', EXTERNAL_LIVE_ROLE, 'unmapped'].includes(item.accountRole))
    && Array.isArray(item.expectedDates) && item.expectedDates.every(date)
    && Array.isArray(item.foundTransactionLocalIds)
    && item.foundTransactionLocalIds.every(id => typeof id === 'string' && /^tx-\d+$/.test(id)));
}

// The card-minimum owner's export (Forecast.cardMinimumOwnedDebits, the one
// authority), read here so the debit identities stay server-side (lead ruling
// on #1149, 2026-11-17): a row the owner counts carries only a boolean, and the
// packet carries the export's status and what it could not read (an obligation
// label and a word). Refresh-time: a durable record added later is read on the
// next refresh.
function cardMinimumOwnership(plan, evidence, asOf) {
  const owned = Forecast.cardMinimumOwnedDebits(Object.assign({}, plan || {},
    evidence !== undefined ? { cardMinimumCategoryEvidence: evidence } : {}), asOf);
  const sets = owned.status === 'available' ? {
    owned: new Set(owned.debitIds), unknown: new Set(owned.unknownDebitIds || []),
    disagreed: new Set(owned.disagreementDebitIds || []) } : null;
  const hasMarks = sets && (sets.owned.size || sets.unknown.size || sets.disagreed.size);
  return {
    status: owned.status === 'available' ? 'available' : 'unavailable',
    unreadable: (owned.unreadable || []).map(item => ({ label: item.label || null, what: item.what })),
    // 'owned' | 'unknown' | 'disagreement' | null for one provider transaction id.
    mark(providerTransactionId) {
      if (!hasMarks || providerTransactionId == null || providerTransactionId === '') return null;
      const id = crypto.hash('sha256', MinimumCategory.SOURCE + ':' + providerTransactionId);
      return sets.owned.has(id) ? 'owned' : sets.unknown.has(id) ? 'unknown'
        : sets.disagreed.has(id) ? 'disagreement' : null;
    },
  };
}
function cardMinimumFlags(mark) {
  return mark === 'owned' ? { cardMinimumOwned: true } : mark === 'unknown' ? { cardMinimumUnknown: true }
    : mark === 'disagreement' ? { cardMinimumDisagreement: true } : {};
}
const CARD_MINIMUM_FLAGS = ['cardMinimumOwned', 'cardMinimumUnknown', 'cardMinimumDisagreement'];
// Re-mark the packet's rows from the QUALIFIED minimum evidence (Codex P1 on
// #1388): the pass marks rows before qualifyNotePayments drops a noted minimum
// card coverage did not pair, so a dropped candidate must not stay owned. Rows
// are found through the pass's own join (local id -> provider transaction id).
function restampCardMinimumOwnership(packet, join, plan, evidence) {
  if (!packet || !Array.isArray(packet.transactions)) return packet;
  const ownership = cardMinimumOwnership(plan, evidence, packet.observationAsOf);
  const providerIds = new Map((Array.isArray(join) ? join : []).map(row => [row.localId, row.transactionId]));
  for (const tx of packet.transactions) {
    if (!tx) continue;
    for (const flag of CARD_MINIMUM_FLAGS) delete tx[flag];
    if (!(Number(tx.amount) > 0) || tx.pending === true) continue;
    const providerId = providerIds.get(tx.id);
    const mark = ownership.mark(providerId);
    Object.assign(tx, cardMinimumFlags(mark));
    // A partial payment can have a qualified ordinary note and receipt
    // without owning a whole minimum. Let the usual progress reader count
    // only that proven debit. Never remove a conflict or pending hold.
    if (tx.cardMinimumBeforeClose === true && !mark && ownership.status === 'available'
        && providerId != null && providerId !== '') {
      const debit = crypto.hash('sha256', MinimumCategory.SOURCE + ':' + providerId);
      if (evidence?.payments?.some(p => p.debitId === debit && p.evidence === 'card-payment-note'))
        delete tx.cardMinimumBeforeClose;
    }
  }
  packet.cardMinimumOwnership = ownership.status;
  if (ownership.unreadable.length) packet.cardMinimumUnreadable = ownership.unreadable;
  else delete packet.cardMinimumUnreadable;
  return packet;
}

// #2622: both rows of a move the bank names on each side (bankNamedMoves) get what a transfer with a reference has: one reference of their
// own and the direction. Forecast's own pairing then decides, by the rules it has for every transfer. Where it does not join the two (a bill,
// a card note, an account that is not the household's), both rows go back to what they were. A move out of the Bills account is left alone:
// around a payday Forecast reads such a transfer as the finished period's Surplus, and this small move is not that.
function stampBankNamedMoves(txs, moves, providerIdOf) {
  if (!moves?.size) return;
  const byProviderId = new Map(txs.map(row => [String(providerIdOf(row)), row]));
  const used = new Set(txs.map(row => row.tfrReference).filter(Boolean));
  for (const [id, otherId] of moves) {
    const debit = byProviderId.get(id), credit = byProviderId.get(otherId);
    if (!debit || !credit || moves.get(otherId) !== id || !(debit.amount > 0) || debit.atlasAccountId === 'chequing-a' || debit.tfrReference || credit.tfrReference) continue;
    // Steady from one reading to the next: made from the two rows, not from their place in the list.
    const start = parseInt(crypto.hash('sha256', id + '/' + otherId).slice(0, 8), 16);
    const reference = Array.from({ length: 1000 }, (_, i) => 'ZZ' + String((start + i) % 1000).padStart(3, '0')).find(code => !used.has(code));
    if (!reference) continue;
    const before = [debit, credit].map(row => ({ internalTransferIdentity: row.internalTransferIdentity, tfrReference: row.tfrReference, tfrDirection: row.tfrDirection }));
    Object.assign(debit, { internalTransferIdentity: true, tfrReference: reference, tfrDirection: 'TO' });
    Object.assign(credit, { internalTransferIdentity: true, tfrReference: reference, tfrDirection: 'FR', bankTfrReceipt: true });
    const joined = Forecast.householdInternalMovements(null, { currentPeriodActuals: { transactions: txs.slice() } })
      .some(move => move.sourceTransactionId === String(debit.id) && move.destinationTransactionId === String(credit.id));
    if (joined) used.add(reference);
    else { Object.assign(debit, before[0]); Object.assign(credit, before[1]); delete credit.bankTfrReceipt; }
  }
}

function sanitizedCurrentPeriodActuals(report, opts) {
  return sanitizedCurrentPeriodActualsPass(report, opts).packet;
}

// The sanitizer pass itself. Alongside the packet it returns the pass's
// own crosswalk provenance (`join`): one entry per packet row actually
// emitted, captured from the exact surviving transaction at emission, in
// emission order — { localId, providerAccountId, transactionId }. Rows the
// pass drops (undated, amount-less, currency-unqualified, collapsed
// predecessors) earn no entry even when the pass assigned them a local id
// for a diagnostic, and linkage-only ids (parent references) earn none
// either. `qualified` reports whether the final packet passed the pass's
// own sanitation check; when it did not, the packet's transactions are
// emptied by the incumbent failure path and the join is not usable.
// N2: per-account sync evidence. Only sync fields count: a statement, balance or
// object-update date is never evidence that the account's transactions arrived.
// Owner 2026-11-10: sync age is informational, never a coverage failure or
// caution. Explicit provider failure and wholly unreadable sync fields still
// fail. Valid sync fields retain the incumbent qualifier without claiming that
// all institutions supplied today's activity. ABSENT when there is no
// usable sync field: that stays as on main (it does not degrade coverage) until the
// production shape is proven. Keep raw sync timestamps and status values private.
const SYNC_FAILURE_STATUSES = new Set(['error', 'relink', 'inactive', 'not found', 'not supported']);
function accountSyncEvidence(accounts, mapDoc, endDay) {
  const out = [];
  for (const account of Array.isArray(accounts) ? accounts : []) {
    if (!account || typeof account !== 'object') continue;
    const mapping = mapDoc ? mappingFor(mapDoc, account.providerAccountId) : null;
    const role = atlasAccountRole(mapping);
    if (!COVERAGE_ACCOUNT_ROLES.has(role) || !(mapping.canonical && mapping.canonical.id)) continue;
    const has = key => Object.prototype.hasOwnProperty.call(account, key)
      && account[key] != null && account[key] !== '';
    // The last successful update outranks the last fetch. A present field that does not
    // parse falls back to the next one; if sync fields are present and none parses, the
    // account is failed with a named reason rather than silently absent.
    let syncDay = null;
    for (const key of ['lastSuccessfulUpdate', 'lastFetch']) {
      if (!has(key)) continue;
      syncDay = dateOnly(account[key]);
      if (syncDay) break;
    }
    const syncFieldPresent = has('lastSuccessfulUpdate') || has('lastFetch');
    const status = has('syncStatus') ? String(account.syncStatus).trim().toLowerCase() : null;
    let syncEvidence = 'absent';
    let reason = null;
    if (status && SYNC_FAILURE_STATUSES.has(status)) {
      syncEvidence = 'failed'; reason = 'sync-status-failure';
    } else if (syncFieldPresent && !syncDay) {
      syncEvidence = 'failed'; reason = 'sync-field-unparseable';
    } else if (syncDay && endDay) {
      syncEvidence = 'proven';
    }
    out.push({
      id: String(mapping.canonical.id),
      role,
      syncEvidence,
      // A close needs the bank sync day, separately from the balance date.
      ...(syncEvidence === 'proven' && syncDay <= endDay ? { transactionSyncDay: syncDay } : {}),
      // The card's age, in household calendar days, is display evidence
      // only. Preserve the existing qualification and never send raw times.
      ...(role === 'revolving-credit' && syncEvidence === 'proven' && syncDay < endDay
        ? { cardLagDays: calendarDaysBetween(syncDay, endDay) } : {}),
      ...(reason ? { reason } : {}),
      fields: { last_fetch: has('lastFetch'), plaid_last_successful_update: has('lastSuccessfulUpdate'), status: has('syncStatus') },
    });
  }
  return out;
}

// Display metadata only: the OLDEST successful institution contact among the
// household accounts the page relies on (cash, reserve, cards, HELOC, mortgage).
// "Last updated" can never be fresher than the stalest balance it covers: a card
// that synced today does not make a chequing feed from days ago read as today.
// A fetch request is not success. Never borrow request time or invent a clock
// for a date-only field; invalid/future values earn no display instant. Accounts
// outside the relied-on roles never move it; a relied-on account with no valid
// success time is simply not dated (sync age never blanks a figure).
function lastSuccessfulSyncAt(accounts, mapDoc, fetchedAt) {
  const fetched = Date.parse(fetchedAt);
  let oldest = null;
  for (const account of Array.isArray(accounts) ? accounts : []) {
    if (!account) continue;
    const mapping = mappingFor(mapDoc || {}, account.providerAccountId);
    if (!mapping?.canonical?.id || !COVERAGE_ACCOUNT_ROLES.has(atlasAccountRole(mapping))) continue;
    const value = account.lastSuccessfulUpdate;
    if (typeof value !== 'string' || !value.includes('T') || !dateOnly(value)) continue;
    const instant = Date.parse(value);
    if (!Number.isFinite(instant) || !Number.isFinite(fetched) || instant > fetched) continue;
    if (oldest == null || instant < oldest) oldest = instant;
  }
  return oldest == null ? null : new Date(oldest).toISOString();
}

// A dropped row degrades the window's coverage unless its date proves it lies outside the
// window. An undated row cannot be scoped, so it always counts.
function droppedRowInCoverage(date, window) {
  // The existing date parser decides: a malformed, impossible or non-ISO date cannot be
  // scoped to the window, so it counts exactly like an undated row.
  const day = dateOnly(date);
  if (!day) return true;
  if (window && window.startDate && day < window.startDate) return false;
  if (window && window.endDate && day > window.endDate) return false;
  return true;
}

// Rule 17, OD-073 rank 3. The dated household-cash fallback also serves
// #1748, where both copies have the same Savings tag and the later pending
// read proves the authorization is gone. The tag scopes the affected rows.
// The existing same-day and native paths keep their own rules.
const CASH_PURCHASE_REPLACEMENT_DAYS = 3;
function qualifyCashPurchaseReplacements(rows, plan, packet, { window, pendingCoverage, asOf, linkHits, absentPendingIds }) {
  const days = CASH_PURCHASE_REPLACEMENT_DAYS * 86400000;
  const complete = postedWindowIsComplete(window) && pendingCoverageIsComplete(pendingCoverage)
    && dateOnly(window.endDate) >= asOf;
  const idCounts = new Map();
  for (const row of packet.transactions) idCounts.set(row.id, (idCounts.get(row.id) || 0) + 1);

  const buckets = new Map();
  for (const [row, raw] of rows) {
    if (row.amount <= 0 || row.currency !== 'cad' || !row.atlasAccountId
        || !raw.providerAccountId || !savingsLinkDate(row.date) || row.date > asOf) continue;
    const cls = Forecast.classifyCurrentPeriodTransaction(row, plan, { packet });
    const hits = linkHits.get(row.id) || [];
    const tag = hits.length === 1 && Object.hasOwn(hits[0], 'tagId') ? hits[0].ref : null;
    const cashPurchase = cls.householdSpending === true && ['spend', 'unclassified'].includes(cls.kind)
      && !row.representedBill && !row.nearDueBillCandidate && !row.linkedBillMisfit && !row.pendingBillCopy
      && !row.provedPayerReceipt && !row.cardPaymentIdentity && !row.internalTransferIdentity
      && !row.outgoingETransferIdentity && !row.cashWithdrawalIdentity && !row.excludeFromTotals && !row.excludeFromBudget
      && row.isGroup !== true && row.parentId == null && !raw.splitIdentity;
    const ordinary = cashPurchase && !hits.length;
    const tagged = cashPurchase && tag != null;
    const retail = (ordinary || tagged) && cls.categoryId !== 'fuel' && !row.confirmedFuel && !row.fuelEvidence;
    if (ordinary && row.pending && row.pendingPostedAmbiguous) {
      for (const [posted, other] of rows) {
        if (!posted.pending && posted.pendingPostedAmbiguous && posted.date !== row.date
            && posted.atlasAccountId === row.atlasAccountId && other.providerAccountId === raw.providerAccountId
            && directedPlaidSettlementMate(other, raw)) {
          row.cashPurchaseReplacement = 'unresolved';
          row.pendingPostedDuplicate = false;
          break;
        }
      }
    }
    const cents = Math.round(raw.amount * 100);
    if (typeof raw.originalName !== 'string' || !raw.originalName.trim() || !Number.isSafeInteger(cents)
        || cents <= 0 || Math.abs(raw.amount * 100 - cents) > 1e-7) continue;
    const key = JSON.stringify([row.atlasAccountId, raw.providerAccountId, raw.originalName, cents]);
    const group = buckets.get(key) || [];
    const reliable = retail && row.id != null && idCounts.get(row.id) === 1 && !row.coverageCurrencyConflict
      && !row.pendingPostedAmbiguous && !row.contradictoryEvidence;
    group.push({ row, raw, tag, at: Date.parse(row.date + 'T00:00:00Z'), reliable,
      sameDayDuplicate: row.pendingPostedDuplicate === true });
    buckets.set(key, group);
  }

  for (const group of buckets.values()) {
    for (const pending of group) {
      if (!pending.reliable || !pending.row.pending || pending.row.savingsPostingEvidence !== 'pending'
          || pending.row.pendingTreatment !== 'unresolved') continue;
      if (pending.tag != null && !absentPendingIds?.has(pending.raw.providerTransactionId)) continue;
      const within = group.filter(other => other.at >= pending.at && other.at - pending.at <= days);
      const posted = within.filter(other => other.reliable && other.tag === pending.tag && !other.row.pending
        && other.row.savingsPostingEvidence === 'posted' && other.row.pendingTreatment === 'confirmed-settled'
        && other.raw.pendingTransactionId == null && !plaidPendingTransactionIdOf(other.raw)
        && !plaidFieldsFromMetadata(other.raw.plaidMetadata, ['pending_transaction_id', 'pendingTransactionId'])
          .some(value => value != null && value !== ''));
      const competitors = posted.flatMap(final => group.filter(other => other !== pending && other.row.pending
        && other.at <= final.at && final.at - other.at <= days));
      // A group with only same-day evidence stays on the incumbent path.
      if (!posted.some(final => final.at > pending.at) && !competitors.some(other => other.at < pending.at)) continue;
      if (!complete || !dateOnly(window.startDate) || pending.row.date < dateOnly(window.startDate)
          || within.length !== 2 || posted.length !== 1 || competitors.length
          || pending.sameDayDuplicate || posted[0].sameDayDuplicate) {
        if (pending.tag != null) continue;
        pending.row.cashPurchaseReplacement = 'unresolved';
        pending.row.pendingPostedDuplicate = false;
        // Keep the hold conservative when the cross-date case also contains
        // a same-day look-alike. No posted row gets paired in that group.
        for (const final of posted) {
          if (final.at !== pending.at) continue;
          final.row.pendingPostedDuplicate = false;
          final.row.cashPurchaseReplacement = 'checked';
        }
        continue;
      }
      pending.row.pendingPostedDuplicate = true;
      pending.row.cashPurchaseReplacement = 'checked';
      posted[0].row.pendingPostedDuplicate = true;
      posted[0].row.cashPurchaseReplacement = 'checked';
    }
  }
}

function sanitizedCurrentPeriodActualsPass(report, opts) {
  opts = opts || {};
  const asOf = dateOnly(opts.asOf || (report && report.fetchedAt));
  const window = (report && report.transactionWindow) || {};
  const cardPendingExcess = new Map();
  const nativeCardReplacementGroups = [];
  const emittedNativeCardRows = new Map();
  const nativeCardMember = new Set();
  const collapsed = collapsePendingPostedBySettlementIdentity(
    (report && report.collapsedTransactions)
      || (report && report.transactions)
      || [],
    asOf,
    {
      plan: opts.plan,
      billPaymentPayees: opts.billPaymentPayees,
      accountMap: opts.accountMap,
      cardPendingExcess,
      nativeCardReplacementGroups,
    }
  );
  for (const members of nativeCardReplacementGroups) for (const row of members) nativeCardMember.add(row);
  const tagsById = tagIndexFromPayload(report);
  const groupRowIds = groupRowIdsForPlan(opts.plan);
  const noGroupLabel = noGroupLabelForPlan(opts.plan);
  const mapDoc = opts.accountMap;
  assertSavingsLinks(mapDoc);
  const discovery = sanitizedCategoryDiscovery(opts.lunchMoneyCategories, opts.lunchMoneyBudgets, opts.plan, mapDoc, asOf);
  // The card-minimum owner's export (cardMinimumOwnership below). The pass marks
  // rows with the evidence it is given; the observer assembly re-marks them once
  // the minimum evidence is qualified (restampCardMinimumOwnership).
  const minimumOwnership = cardMinimumOwnership(opts.plan, report && report.cardMinimumCategoryEvidence, asOf);
  const cardMinimumMark = tx => minimumOwnership.mark(tx && tx.providerTransactionId);
  const retainedBillOverlaps = new Map(opts.retainedBillOverlaps);
  const linkBlock = mapDoc?.savingsLinks;
  const linksOnce = {};
  const privateLinks = (linkBlock?.links || []).map((link, i) => ({ ...link, ref: 'link-' + (i + 1),
    target: Forecast.savingsLinkTarget(opts.plan, link.goalRef, link.occurrenceDate, linkBlock.anchorRevision, asOf, linksOnce) }));
  const savingsLinks = privateLinks.length ? { source: 'provider-observe:lunchmoney', mode: 'foundation',
    asOf, version: linkBlock.version, anchorRevision: linkBlock.anchorRevision,
    links: privateLinks.map(link => ({ ref: link.ref, type: Object.hasOwn(link, 'categoryId') ? 'category' : 'tag',
      ...link.target, occurrenceDate: link.occurrenceDate, effectiveFrom: link.effectiveFrom,
      ...(!link.target.goalRef && Object.hasOwn(link, 'tagId') ? { tagGoalRef: { ...link.goalRef } } : {}),
      effectiveThrough: link.effectiveThrough })), evidence: [] } : null;
  const linkHits = new Map();
  // #2755: the from-pay tag wins over every goal link. The row stays ordinary spending of its pay period and never is Savings evidence.
  const fromPayLink = privateLinks.find(link => Object.hasOwn(link, 'fromPayTagId')), paidFromPay = new Map();
  const localByProvider = new Map();
  let localSeq = 0;
  const localIdFor = providerId => {
    if (providerId == null || providerId === '') return null;
    const key = String(providerId);
    if (localByProvider.has(key)) return localByProvider.get(key);
    localSeq += 1;
    const local = 'tx-' + localSeq;
    localByProvider.set(key, local);
    return local;
  };
  const existingLocalId = providerId => {
    if (providerId == null || providerId === '') return null;
    return localByProvider.get(String(providerId)) || null;
  };
  const txs = [];
  const unknownCardNoteRows = new Map(); // CORE1-r4 R16 (C7)
  const distinctPendingRows = [];
  const cashPurchaseRawRows = new Map();
  // Emitted row -> the normalized provider row it came from. Internal to this pass; never emitted.
  const providerRowOfEmitted = new Map();
  // U5: emitted group-parent id -> the child provider ids Lunch Money lists for
  // it; emitted row id -> its provider id. Internal to this pass; never emitted.
  const groupChildIds = new Map(), providerIdOfRow = new Map();
  const bankDescriptions = new Map();
  const atmNoteIds = new Set();
  const transferDescriptors = new Map();
  const join = [];
  const currencyUnconfirmed = [];
  let droppedCoverageRows = 0;
  // Count affected source identities once for diagnostics only. The incumbent
  // coverage counter and every financial/qualification predicate stay intact.
  const diagnosticDroppedRows = new Set();
  const noteDroppedRow = tx => diagnosticDroppedRows.add(tx?.providerTransactionId ?? tx);
  // #2433: positive, non-identifying proof that a row feeding a coverage gap is NOT on the Bills account. Only a mapped household
  // account whose canonical id is known and is not the Bills account counts; a missing, unmapped or unknown account is not proof.
  // Each gap row that lacks that proof is tallied here; no id, amount, date or descriptor is kept.
  let gapRowsNotProvedOutsideBills = 0;
  const rowOutsideBills = tx => {
    const mapping = mapDoc ? mappingFor(mapDoc, tx && tx.providerAccountId) : null;
    return COVERAGE_ACCOUNT_ROLES.has(atlasAccountRole(mapping)) && typeof mapping?.canonical?.id === 'string'
      && mapping.canonical.id !== 'chequing-a';
  };
  const noteGapRow = tx => { if (!rowOutsideBills(tx)) gapRowsNotProvedOutsideBills += 1; };
  // C1 (acceptance 7.6): a dropped row whose household budget category is
  // certain withholds that category only (droppedCategoryRows, published
  // below); every other dropped row withholds coverage globally, as before.
  const droppedCategoryRows = [];
  const localizedDropIds = new Set();
  const rawAmountDrops = [];
  const cardCoverageUnconfirmed = [];
  // #2473. Keep the owner of a rejected purchase inside this pass. The
  // packet may say that every such gap is elsewhere for a given card,
  // but never links a rejected row to an account, amount or descriptor.
  const isolatedPurchases = new Map();
  const outgoingETransferUnconfirmed = [];
  // Outgoing e-transfer descriptor identity: outgoingETransferDescriptorIdentity (module level), shared by the
  // surviving-row boolean below, the unprocessable-candidate diagnostic in the amount guard and the above-range bill
  // tie's exclusions (aboveRangeTiedBillDebit).
  const postingByProviderId = new Map();
  const sourceTransactions = report && report.transactions || [];
  const provenPostingTransitions = new Set((report && report.identityEvidence || []).filter(row => {
    const members = sourceTransactions.filter(tx => String(tx?.providerTransactionId) === String(row?.providerTransactionId));
    return row?.transition === 'pending-to-posted' && row.postedCount === 1 && row.pendingCount > 0
      && row.ghostPending === false && row.doubleCounted === false && members.length > 0
      && members.every(tx => tx.providerAccountId === members[0].providerAccountId && tx.currency === 'cad');
  }).map(row => String(row.providerTransactionId)));
  for (const tx of sourceTransactions) if (tx?.providerTransactionId != null) {
    const id = String(tx.providerTransactionId), evidence = ['posted', 'pending'].includes(tx.savingsPostingEvidence)
      ? tx.savingsPostingEvidence : 'unknown', prior = postingByProviderId.get(id);
    postingByProviderId.set(id, evidence === 'unknown' || prior === 'unknown' ? 'unknown'
      : prior == null || prior === evidence ? evidence : provenPostingTransitions.has(id) ? 'transition' : 'unknown');
  }
  // Only canonical Savings account identity and fixed reasons may cross this
  // boundary. A discarded provider row is not evidence of no movement.
  const savingsMovementUnconfirmed = [];
  const markSavingsUnconfirmed = (mapping, reason) => {
    const accountId = mapping && mapping.canonical && mapping.canonical.id;
    if (mapping?.canonical?.collection !== 'cash'
      || !['savings', 'savings-dont-touch'].includes(accountId)) return;
    if (!savingsMovementUnconfirmed.some(row => row.accountId === accountId && row.reason === reason)) {
      savingsMovementUnconfirmed.push({ accountId, reason });
    }
  };
  const ambiguousCashDates = [];
  for (const tx of opts.ambiguousAccountTransactions || []) {
    const mapping = mapDoc ? mappingFor(mapDoc, tx.providerAccountId) : null;
    const role = atlasAccountRole(mapping);
    markSavingsUnconfirmed(mapping, 'transaction-amount-or-date-unconfirmed');
    if (role === 'household-cash') ambiguousCashDates.push(dateOnly(tx.date));
    if (COVERAGE_ACCOUNT_ROLES.has(role) && droppedRowInCoverage(tx.date, window)) {
      noteDroppedRow(tx);
      droppedCoverageRows += 1;
      noteGapRow(tx);
    }
  }
  const movementEvidenceRole = mapping => ['revolving-credit', 'heloc'].includes(atlasAccountRole(mapping));
  // Collapse omits undated rows; keep card and HELOC evidence unknown.
  for (const tx of report && report.transactions || []) {
    if (tx && tx.savingsPostingEvidence === 'unknown') {
      markSavingsUnconfirmed(mapDoc ? mappingFor(mapDoc, tx.providerAccountId) : null,
        'transaction-posting-status-unconfirmed');
    }
    if (tx && (!dateOnly(tx.date) || lunchMoneyDebitAmount(tx.amount) == null)) {
      markSavingsUnconfirmed(mapDoc ? mappingFor(mapDoc, tx.providerAccountId) : null,
        'transaction-amount-or-date-unconfirmed');
      // C1: collapse omits undated rows, so they are counted here as well.
      // A dated row with an unreadable amount is counted after the collapsed
      // pass below, unless that pass localised it to one category.
      if (COVERAGE_ACCOUNT_ROLES.has(atlasAccountRole(mapDoc ? mappingFor(mapDoc, tx.providerAccountId) : null))
          && droppedRowInCoverage(tx.date, window)) {
        noteDroppedRow(tx);
        if (dateOnly(tx.date)) rawAmountDrops.push(tx);
        else { droppedCoverageRows += 1; noteGapRow(tx); }
      }
    }
    if (tx && tx.currency !== 'cad') {
      markSavingsUnconfirmed(mapDoc ? mappingFor(mapDoc, tx.providerAccountId) : null,
        'native-plan-currency-unconfirmed');
    }
    if (tx && !dateOnly(tx.date) && movementEvidenceRole(mapDoc ? mappingFor(mapDoc, tx.providerAccountId) : null)) {
      cardCoverageUnconfirmed.push({ ref: cardCoverageReference(tx), date: null,
        reason: 'transaction-amount-or-date-unconfirmed' });
    }
  }
  // Astra A3 / upstream finding 3: a duplicate-identity group (posted or
  // pending, identical or disagreeing copies) is counted as a dropped row:
  // coverage is incomplete for any household account any copy names inside the
  // window, Savings movement is unknown, and affected card coverage is flagged.
  for (const row of report && report.identityEvidence || []) {
    if (!row || !['posted-duplicate', 'posted-duplicate-conflict',
      'pending-duplicate', 'pending-duplicate-conflict'].includes(row.transition)) continue;
    const isPendingDup = row.transition === 'pending-duplicate' || row.transition === 'pending-duplicate-conflict';
    const members = sourceTransactions.filter(tx => tx && (isPendingDup ? tx.pending === true : tx.pending !== true)
      && String(tx.providerTransactionId) === String(row.providerTransactionId));
    let counted = false;
    const flaggedCardKeys = new Set();
    for (const tx of members) {
      const mapping = mapDoc ? mappingFor(mapDoc, tx.providerAccountId) : null;
      markSavingsUnconfirmed(mapping, 'transaction-amount-or-date-unconfirmed');
      if (isPendingDup && movementEvidenceRole(mapping)) {
        const ref = cardCoverageReference(tx);
        const d = dateOnly(tx.date) || null;
        const key = `${ref || ''}|${d || ''}`;
        if (!flaggedCardKeys.has(key)) {
          flaggedCardKeys.add(key);
          cardCoverageUnconfirmed.push({ ref, date: d, reason: 'transaction-amount-or-date-unconfirmed' });
        }
      }
      if (!counted && COVERAGE_ACCOUNT_ROLES.has(atlasAccountRole(mapping)) && droppedRowInCoverage(tx.date, window)) {
        noteDroppedRow(tx);
        droppedCoverageRows += 1;
        counted = true;
      }
    }
    // #2433: a refused identity counts once for coverage, but EVERY copy (mapped or not, in a coverage role or not) must be proved
    // outside Bills before the fact can be stamped; a copy with no known account is not proof.
    if (counted) for (const tx of members) noteGapRow(tx);
  }
  // C1 guard: the one named household budget category a dropped row would
  // have counted in, by Forecast's own classifier on the row as a charge
  // (the G3a rule), or null. Only a dated, posted, CAD row on a household
  // cash or card account, with a provider category, no payment / transfer /
  // income / split identity, and a stable provider id qualifies.
  // #1715: with `foreign`, the same test for a dated, posted row on a
  // household cash account in a named currency other than CAD, whose amount
  // is readable but not in plan currency. It is held out the same way.
  const droppedRowCategory = (tx, mapping, amount, { foreign = false, cardPurchase = false } = {}) => {
    const role = atlasAccountRole(mapping);
    if (!dateOnly(tx.date)) return null;
    if (foreign ? role !== (cardPurchase ? 'revolving-credit' : 'household-cash')
      : amount != null || !['household-cash', 'revolving-credit'].includes(role)) return null;
    if (tx.providerTransactionId == null || tx.providerTransactionId === '' || tx.pending === true) return null;
    if (foreign ? !(typeof tx.currency === 'string' && /^[a-z]{3}$/.test(tx.currency) && tx.currency !== 'cad')
      : tx.currency !== 'cad') return null;
    if (tx.coverageCurrencyConflict === true) return null;
    if (tx.isIncome === true || tx.excludeFromTotals === true || tx.excludeFromBudget === true) return null;
    if (tx.isGroup === true || tx.parentId != null || tx.splitIdentity === true) return null;
    if (kindHintFromTransaction(tx) || isMbnaCardPayment(tx) || outgoingETransferDescriptorIdentity(tx.originalName)) return null;
    // #2213: a row with no provider category lands in Other spending (never a named row), so only that row is held.
    const noCategory = typeof tx.categoryLabel !== 'string' || !tx.categoryLabel.trim();
    const atlasAccountId = mapping && mapping.canonical && mapping.canonical.id ? mapping.canonical.id : null;
    const resolvedTags = resolveRawTags(tx, tagsById);
    const asCharge = { payee: tx.payee, original_name: tx.originalName, originalName: tx.originalName,
      displayedPayee: tx.payee, originalMerchant: tx.originalName || tx.payee, notes: tx.notes,
      note: tx.notes || tx.note, tags: resolvedTags, tag: resolvedTags, kindHint: null, kind: tx.kind,
      mcc: tx.mcc, categoryLabel: tx.categoryLabel, atlasAccountId, account: atlasAccountId,
      accountId: atlasAccountId, date: dateOnly(tx.date), amount: 1, ownerConfirmedFuel: tx.ownerConfirmedFuel === true };
    const flags = Forecast.classifyCurrentPeriodTransaction.derivedFlags({ ...asCharge,
      categoryId: tx.categoryId, recurringId: tx.recurringId }, opts.plan);
    if (flags.cardPaymentIdentity === true || flags.tdCardPaymentIdentity === true
      || flags.internalTransferIdentity === true || flags.tfrReference
      || flags.cardFinanceChargeIdentity === true || flags.helocFinanceChargeIdentity === true
      || flags.cashWithdrawalIdentity === true || flags.externalCashDeposit === true) return null;
    const cls = Forecast.classifyCurrentPeriodTransaction({ ...asCharge, ...flags,
      currency: 'cad', pending: false, isIncome: false, excludeFromTotals: false, excludeFromBudget: false,
      accountRole: role }, opts.plan, {});
    if (noCategory) {
      return cls && cls.kind === 'unclassified' && cls.householdSpending === true && cls.categoryId === 'uncategorised'
        && cls.needsConfirmation === true ? 'other-spending' : null;
    }
    const categoryId = cls && cls.kind === 'spend' && cls.householdSpending === true
      && !cls.needsConfirmation ? cls.categoryId : null;
    const named = ((opts.plan && opts.plan.budget && opts.plan.budget.categories) || [])
      .some(cat => cat && cat.id === categoryId);
    return categoryId && categoryId !== 'uncategorised' && categoryId !== 'other-spend' && named
      ? categoryId : null;
  };
  for (const tx of collapsed) {
    if (!tx) continue;
    const mapping = mapDoc ? mappingFor(mapDoc, tx.providerAccountId) : null;
    const amount = lunchMoneyDebitAmount(tx.amount);
    // The existing date parser decides, not truthiness: a malformed, impossible or non-ISO date
    // is as unusable as a missing one, whatever the amount.
    if (!dateOnly(tx.date) || amount == null) {
      markSavingsUnconfirmed(mapping, 'transaction-amount-or-date-unconfirmed');
      if (movementEvidenceRole(mapping)
        || (atlasAccountRole(mapping) === 'household-cash'
          && (kindHintFromTransaction(tx) === 'card-payment' || isMbnaCardPayment(tx)))) {
        cardCoverageUnconfirmed.push({ ref: cardCoverageReference(tx),
          date: dateOnly(tx.date) || null, reason: 'transaction-amount-or-date-unconfirmed' });
      }
      // P1 4253396900 diagnostic: a dated household-cash SEND E-TFR row
      // whose amount cannot be qualified is dropped here, before identity
      // detection — retain dates-only evidence so Forecast can withhold
      // the outgoing e-transfer all-clear for the row's period. The row
      // stays omitted; no descriptor, provider id or amount is retained,
      // and global coverage and classification are untouched.
      if (tx.date && amount == null
        && atlasAccountRole(mapping) === 'household-cash'
        && outgoingETransferDescriptorIdentity(tx.originalName)) {
        outgoingETransferUnconfirmed.push({ date: tx.date,
          reason: 'transaction-amount-unconfirmed' });
      }
      // C1: a row dropped for an unusable amount or date is spending the packet
      // can no longer see. For any account that feeds household figures, the
      // period's transaction coverage is no longer complete. When the row's
      // one household budget category is certain, only that category is
      // withheld (droppedCategoryRows); any doubt withholds globally.
      if (COVERAGE_ACCOUNT_ROLES.has(atlasAccountRole(mapping)) && droppedRowInCoverage(tx.date, window)) {
        noteDroppedRow(tx);
        const categoryId = droppedRowCategory(tx, mapping, amount);
        if (categoryId) {
          droppedCategoryRows.push({ date: dateOnly(tx.date), categoryId, reason: 'amount-unreadable' });
          localizedDropIds.add(String(tx.providerTransactionId));
          noteGapRow(tx);
        } else {
          droppedCoverageRows += 1;
          noteGapRow(tx);
        }
      }
      continue;
    }
    // #1715: a dated, posted household-cash row in another currency is
    // spending the packet cannot count in plan currency. When its one
    // household budget category is certain it is held out and only that
    // category is withheld, as for an unreadable amount; otherwise it stays
    // in the packet and the global withhold below stands.
    if (atlasAccountRole(mapping) === 'household-cash' && tx.currency !== 'cad'
        && droppedRowInCoverage(tx.date, window)) {
      const categoryId = droppedRowCategory(tx, mapping, amount, { foreign: true });
      // #2213: a no-category row that a bill identity rule also reads keeps the currency diagnostic below (settlement evidence).
      if (categoryId && !(categoryId === 'other-spending'
          && currencyRulesForTransaction(tx, mapDoc, opts.identityRules, opts.planForIdentity || opts.plan).length)) {
        markSavingsUnconfirmed(mapping, 'native-plan-currency-unconfirmed');
        noteDroppedRow(tx);
        droppedCategoryRows.push({ date: dateOnly(tx.date), categoryId, reason: 'currency-unconfirmed' });
        localizedDropIds.add(String(tx.providerTransactionId));
        noteGapRow(tx);
        continue;
      }
    }
    const currencyRules = currencyRulesForTransaction(tx, mapDoc, opts.identityRules,
      opts.planForIdentity || opts.plan);
    if (tx.coverageCurrencyConflict === true) markSavingsUnconfirmed(mapping, 'native-plan-currency-unconfirmed');
    if (tx.currencySettlementUnconfirmed === true
      || currencyRules.some(rule => !ruleCurrencyQualified(tx, rule))) {
      markSavingsUnconfirmed(mapping, 'native-plan-currency-unconfirmed');
      currencyUnconfirmed.push({ id: localIdFor(tx.providerTransactionId), currency: tx.currency || null });
      continue;
    }
    const treatment = pendingForecastTreatment(tx, asOf, {
      plan: opts.plan,
      billPaymentPayees: opts.billPaymentPayees,
    });
    const derivedInput = currentPeriodTransactionFlagInput(tx, mapping, amount, resolveRawTags(tx, tagsById));
    const { atlasAccountId, kindHint } = derivedInput;
    const explicitOwner = explicitPersonalOwnerFromTagsNotes(derivedInput);
    // Raw Lunch Money ids reach Forecast's flag stamp only; the emitted row
    // carries the resulting booleans, never the ids.
    const flags = Forecast.classifyCurrentPeriodTransaction.derivedFlags({ ...derivedInput,
      categoryId: tx.categoryId, recurringId: tx.recurringId }, opts.plan);
    // CORE1-r4 R25 (D2d, VERC-S14): the plan's labels for the spend cards are aliases too (opts.plan carries no debts). Read
    // the note again with them: a definite card becomes 'unknown' when the note also mentions another card. Only ever vetoes.
    if (flags.cardPaymentNoteDestination && flags.cardPaymentNoteDestination !== 'unknown' && opts.planForIdentity
      && Forecast.cardPaymentNoteDestination(derivedInput, opts.planForIdentity) === 'unknown') {
      flags.cardPaymentNoteDestination = 'unknown';
      delete flags.cardPaymentNoteByAmount;
    }
    // Outgoing e-transfer identity: the shared descriptor test above,
    // stamped as one boolean — only this boolean enters the packet.
    const outgoingETransferIdentity = outgoingETransferDescriptorIdentity(tx.originalName);
    // Rule 17 (#1702): include e-transfer fees and explicit Interac wording
    // for the card minimum veto. The outgoing transfer review keeps its own
    // narrower population.
    const bankDescriptor = typeof tx.originalName === 'string' ? tx.originalName.trim() : '';
    const eTransferDescriptor = amount > 0 && (outgoingETransferIdentity
      || /^(?:SEND\s+E-TFR\s+FEE|(?:INTERAC\s+)?E[-\s]?TRANSFER)(?=$|[^A-Z0-9])/i.test(bankDescriptor));
    const coverageRelevant = movementEvidenceRole(mapping)
      || (atlasAccountRole(mapping) === 'household-cash'
        && (kindHint === 'card-payment' || flags.cardPaymentIdentity === true));
    if (coverageRelevant && (tx.currency !== 'cad' || tx.coverageCurrencyConflict === true)) {
      const marker = { ref: cardCoverageReference(tx), date: tx.date, reason: 'native-plan-currency-unconfirmed' };
      cardCoverageUnconfirmed.push(marker);
      if (marker.ref && atlasAccountId && mapping?.canonical?.collection === 'debts'
          && atlasAccountRole(mapping) === 'revolving-credit' && amount > 0
          && tx.pending === false && tx.status === 'reviewed' && tx.savingsPostingEvidence === 'posted'
          && !tx.contradictoryEvidence && !tx.pendingPostedDuplicate && !tx.pendingPostedAmbiguous
          && !tx.minimumCategoryDebt && !tx.recurringId && !flags.cardPaymentNoteDestination
          && !flags.cardPaymentIdentity && !flags.tdCardPaymentIdentity && !kindHint && !tx.kind
          && tx.date >= window.startDate && tx.date <= asOf && tx.date <= window.endDate
          && sourceTransactions.filter(row => row && String(row.providerTransactionId) === String(tx.providerTransactionId)).length === 1
          && mapDoc.mappings.filter(m => m?.canonical?.id === atlasAccountId
            || String(m?.providerAccountId) === String(tx.providerAccountId)).length === 1) {
        const category = droppedRowCategory(tx, mapping, amount, { foreign: true, cardPurchase: true });
        if (category && category !== 'other-spending') isolatedPurchases.set(marker.ref, atlasAccountId);
      }
      continue;
    }
    const ownerFuel = Forecast.classifyCurrentPeriodTransaction.ownerConfirmedFuel(derivedInput) === true;
    const ownerSpotify = Forecast.classifyCurrentPeriodTransaction.ownerConfirmedSpotify(derivedInput) === true;
    const ownerNoble = Forecast.classifyCurrentPeriodTransaction.ownerConfirmedNoble(derivedInput) === true;
    // Dale 2026-09-02: Cursor merchant is Dale. Stamp before overlay strip
    // so an Amanda tag cannot reassign it after payee/tags are removed.
    // Dale 2026-09-03: Amazon + travelvisa is Amanda. Stamp before strip so
    // a Dale-style incidental tag cannot reassign it, and so Forecast can
    // still apply the standing rule after raw merchant text is gone.
    const personalOwner = flags.daleGuiltFreeMerchant
      ? 'dale'
      : (flags.amazonMerchant && flags.personalOwner === 'amanda'
        ? 'amanda'
        : (explicitOwner || flags.personalOwner));
    const localId = localIdFor(tx.providerTransactionId);
    if (savingsLinks) linkHits.set(localId, privateLinks.filter(link => savingsLinkDate(tx.date) && tx.date >= link.effectiveFrom
      && tx.date <= link.effectiveThrough && tx.date <= asOf
      && (Object.hasOwn(link, 'categoryId') ? tx.categoryId === String(link.categoryId)
        : (tx.tagIds || []).includes(String(link.tagId)))));
    const tags = tx.tagIds || [];
    const legacyPay = fromPayLink && tags.includes(String(fromPayLink.fromPayTagId)) ? fromPayLink : null;
    let payGoal = legacyPay;
    // The global tag supplies payment source, never item identity. Only the exact item tag, in its own window, may name it.
    // A category is not an item tag. Multiple candidate item links (including a conflicting legacy identity) stay with the ordinary
    // link ambiguity gate; do not put this purchase in any from-pay tally.
    if (linkBlock?.paidByUsTagId != null && tags.includes(String(linkBlock.paidByUsTagId))) {
      const hits = linkHits.get(localId) || [], itemTags = hits.filter(link => Object.hasOwn(link, 'tagId'));
      if (itemTags.length) {
        const candidates = [...new Set([...itemTags, ...(legacyPay ? [legacyPay] : [])])];
        payGoal = candidates.length === 1 ? candidates[0] : null;
        if (!payGoal) linkHits.set(localId, [...new Set([...hits, ...candidates])]);
      }
    }
    if (payGoal) {
      paidFromPay.set(localId, payGoal);
      linkHits.set(localId, []);
    }
    // Bounded display-only note, computed before the raw note is stripped.
    const displayedNote = displayedItemNote(tx.notes || tx.note);
    if ((tx.notes || tx.note) === 'ATM Cash Withdrawal') atmNoteIds.add(localId);
    const bankDescription = bankDescriptionText(tx.originalName);
    if (bankDescription) bankDescriptions.set(localId, bankDescription);
    const payeeDestination = payeeCardDestination(tx, mapping, flags);
    const posting = postingByProviderId.get(String(tx.providerTransactionId));
    const savingsPostingEvidence = posting === 'transition'
      ? tx.pending === false && tx.savingsPostingEvidence === 'posted' ? 'posted' : 'unknown'
      : posting || 'unknown';
    // A note withdrawal still decides. The exact tag qualifies only on a proved posted debit.
    const billVerified = tx.pending !== true && (lastBillVerification(tx.notes || tx.note)
      ?? (savingsPostingEvidence === 'posted' && amount > 0 && exactBillVerifiedTag(derivedInput.tags)));
    const { lateListingPayerProved, ...payrollEvidence } = opts.unassignedPayroll?.get(tx) || {};
    const listing = lateListingPayerProved === true && payrollEvidence.salaryDepositAtPayday && savingsPostingEvidence === 'posted'
      ? secondPayListing(tx, amount, mapping, opts.plan, payrollEvidence.salaryDepositPayday) : {};
    const emittedRow = {
      id: localId,
      coverageRef: cardCoverageReference(tx),
      date: tx.date,
      amount,
      ...listing,
      ...firstListedAt(tx, amount, mapping, opts.plan),
      currency: tx.currency || null,
      coverageCurrencyConflict: tx.coverageCurrencyConflict === true,
      pending: tx.pending === true,
      savingsPostingEvidence,
      // Only this boolean reaches Forecast; a posted row can still be unsorted.
      ...(savingsLinks ? { savingsSpendReviewUncertain: tx.status !== 'reviewed' } : {}),
      currency: tx.currency || null,
      pendingTreatment: treatment.treatment,
      categoryLabel: tx.categoryId != null && discovery.neutral.has(tx.categoryId) ? noGroupLabel
        : categoryLabelForPacket(tx, opts.plan, groupRowIds, noGroupLabel),
      ...(tx.categoryId != null && discovery.refs.has(tx.categoryId) ? { categoryRef: discovery.refs.get(tx.categoryId) } : {}),
      displayedPayee: sanitizedMerchantIdentity(tx.payee),
      ...(displayedNote ? { displayedNote } : {}),
      originalMerchant: sanitizedMerchantIdentity(tx.originalName || tx.payee),
      // #1711: originalMerchant falls back to the payee. Forecast pairs a card hold with its posted charge only on
      // the bank's own original description, so it must know the description is the bank's (Grok Bot, rank 3).
      ...(sanitizedMerchantIdentity(tx.originalName) ? { originalDescriptionKnown: true } : {}),
      // Private close-wait evidence only: compare the bank's own untouched
      // description, never the edited payee or a normalized/fallback name.
      ...(typeof tx.originalName === 'string' && tx.originalName.trim() ? {
        bankPayeeSeal: crypto.hash('sha256', 'atlas-open-row-bank-payee/v1:' + tx.originalName),
      } : {}),
      isIncome: tx.isIncome === true,
      excludeFromTotals: tx.excludeFromTotals === true,
      excludeFromBudget: tx.excludeFromBudget === true,
      accountRole: atlasAccountRole(mapping),
      atlasAccountId,
      account: atlasAccountId,
      kindHint,
      dogFood: flags.dogFood,
      ...(flags.dogFoodLunchMoneyLink === true ? { dogFoodLunchMoneyLink: true } : {}),
      convenienceStore: flags.convenienceStore,
      canadianTire: flags.canadianTire,
      groceryUncertain: flags.groceryUncertain,
      groceryMixed: flags.groceryMixed,
      merchantKnown: flags.merchantKnown,
      fuelEvidence: flags.fuelEvidence,
      confirmedGrocery: flags.confirmedGrocery,
      confirmedFuel: flags.confirmedFuel || ownerFuel,
      ownerConfirmedFuel: ownerFuel,
      ownerConfirmedSpotify: ownerSpotify,
      ownerConfirmedNobleOccurrence: ownerNoble,
      daleGuiltFreeMerchant: flags.daleGuiltFreeMerchant,
      amazonMerchant: flags.amazonMerchant,
      cardPaymentIdentity: flags.cardPaymentIdentity,
      ...(amount > 0 && tx.pending !== true ? cardMinimumFlags(cardMinimumMark(tx)) : {}),
      // Only a veto travels with the debit, never the requested statement date.
      ...(amount > 0 && tx.pending === false && savingsPostingEvidence === 'posted'
        && atlasAccountRole(mapping) === 'household-cash'
        && MinimumCategory.precedesMarkedStatement(tx, flags.cardPaymentNoteDestination, payeeDestination)
        ? { cardMinimumBeforeClose: true } : {}),
      ...(amount > 0 && MinimumCategory.namesOlderStatement(tx, flags.cardPaymentNoteDestination) ? { cardMinimumOlderStatement: true } : {}),
      // Which statement that is: only its own minimum, while it is open, is met by the payment (forecast-card-rule.js).
      ...(amount > 0 && MinimumCategory.statementNamed(tx, flags.cardPaymentNoteDestination || payeeDestination) ? { cardMinimumStatement: MinimumCategory.statementNamed(tx, flags.cardPaymentNoteDestination || payeeDestination) } : {}),
      ...(amount > 0 && MinimumCategory.namesStatement(tx, flags.cardPaymentNoteDestination) ? { cardMinimumNamed: true } : {}),
      // The note speaks of the minimum in other words: no statement to settle, but not a note that names only the card.
      ...(amount > 0 && flags.cardPaymentNoteDestination && /\bminimum\b/i.test(tx.notes || '') && !MinimumCategory.namesStatement(tx, flags.cardPaymentNoteDestination) ? { cardMinimumMentioned: true } : {}),
      ...payrollEvidence,
      outgoingETransferIdentity,
      ...(eTransferDescriptor ? { eTransferDescriptor: true } : {}),
      ...(flags.tdCardPaymentIdentity === true ? { tdCardPaymentIdentity: true } : {}),
      // TD "PAYMENT - THANK YOU" card credit (Grok Bot ruling): only the
      // boolean enters the packet, never the bank description.
      ...(flags.tdCardPaymentCredit === true ? { tdCardPaymentCredit: true } : {}),
      // A positive issuer row with the exact bank payment wording is not
      // a payment by itself. Preserve only its boolean proof so the card
      // rule may recognize a separately proved same-card bank return.
      ...(amount > 0 && tx.pending === false && savingsPostingEvidence === 'posted'
        && atlasAccountRole(mapping) === 'revolving-credit'
        && /^payment - thank you$/i.test(String(tx.originalName || '').trim())
        ? { issuerPositivePaymentWords: true } : {}),
      ...(amount > 0 && tx.pending === false && savingsPostingEvidence === 'posted'
        && atlasAccountRole(mapping) === 'revolving-credit' && MinimumCategory.paymentReversal(tx)
        ? { cardPaymentReversal: true,
          // The broad veto can also come from the editable payee. Only
          // the bank's explicit return can override a spending category.
          ...(/^payment reversed$/i.test(String(tx.originalName || '').trim())
            ? { issuerReturnEvidence: (tx.tags?.length || tx.tagIds?.length || String(tx.notes || tx.note || '').trim()
                || tx.contradictoryEvidence || tx.isGroup || tx.parentId != null) ? 'conflict' : 'posted' }
            : {}) } : {}),
      // TD rewards redemption card credit (Grok Bot ruling): only the boolean.
      ...(flags.tdRewardsRedemptionCredit === true ? { tdRewardsRedemptionCredit: true } : {}),
      // The note's named card (Grok Bot ruling), never the note text itself.
      ...(flags.cardPaymentNoteDestination ? { cardPaymentNoteDestination: flags.cardPaymentNoteDestination } : {}),
      // Card-specific payment identity from the existing payee identities
      // (MBNA, CAN TIRE MC) on a household cash or Savings (reserve) debit:
      // money onto the card counts from either (owner rule). The generic TD
      // "TFR-TO C/C" names no card and never sets this.
      ...(amount > 0 && payeeDestination ? { cardPaymentDestination: payeeDestination } : {}),
      // The bank's words can be read as two cards (MBNA and Canadian Tire): they name neither for sure.
      ...(amount > 0 && payeeDestination === 'mbna' && /\bcan(adian)? tire\b/i.test(tx.originalName || tx.payee || '') ? { cardPaymentWordsUnclear: true } : {}),
      ...(CARD_ISSUER_TEXTS.filter(issuer => issuer.test(tx.originalName || tx.payee || '')).length > 1 ? { payeeNamesTwoCards: true } : {}),
      cardFinanceChargeIdentity: flags.cardFinanceChargeIdentity,
      ...(flags.helocFinanceChargeIdentity === true ? { helocFinanceChargeIdentity: true } : {}),
      internalTransferIdentity: flags.internalTransferIdentity,
      externalCashDeposit: flags.externalCashDeposit,
      cashWithdrawalIdentity: flags.cashWithdrawalIdentity,
      tfrReference: flags.tfrReference || null,
      tfrDirection: flags.tfrDirection || null,
      ...(flags.bankTfrReceipt === true ? { bankTfrReceipt: true } : {}),
      personalOwner,
      // The ledger's own tag or note naming one person (#1760); the raw tags and notes never leave this reader.
      ...(explicitOwner === 'dale' || explicitOwner === 'amanda' ? { ownerTag: explicitOwner } : {}),
      isGroup: tx.isGroup === true,
      ...(tx.isLedgerGroup === true ? { isLedgerGroup: true } : {}),
      parentId: localIdFor(tx.parentId),
      pendingPostedDuplicate: tx.pendingPostedDuplicate === true,
      pendingPostedAmbiguous: tx.pendingPostedAmbiguous === true,
      // Only the existing verification boolean leaves the observer. The field name is retained for existing readers.
      ...(billVerified ? { billVerifiedNote: true } : {}),
      // The posted minimum category's card, present only on such a row, so the
      // held reader can see a category/note conflict (cardPaymentDestinationConflict).
      ...(typeof tx.minimumCategoryDebt === 'string' ? { minimumCategoryDebt: tx.minimumCategoryDebt } : {}),
    };
    if (typeof tx.originalName === 'string' && emittedRow.tfrReference) {
      transferDescriptors.set(emittedRow, tx.originalName);
    }
    // On a posted credit, retain the payee destination only when it exposes contradictory card evidence.
    if (amount < 0 && emittedRow.savingsPostingEvidence === 'posted' && payeeDestination
      && Forecast.cardPaymentDestinationConflict({ ...emittedRow, cardPaymentDestination: payeeDestination })) {
      emittedRow.cardPaymentDestination = payeeDestination;
    }
    // Owner rule (#2126): a qualifying interest charge on a pay-down-only card counts on that card only, never in the Budget.
    // The card matcher's own marker decides; it is carried as the existing finance-charge flag so every later reading (the Budget
    // classifier, and the matcher after the description text is dropped) sees the same row as interest.
    if (emittedRow.cardFinanceChargeIdentity !== true
      && Forecast.classifyCurrentPeriodTransaction.payDownCardInterest(emittedRow, opts.plan)) emittedRow.cardFinanceChargeIdentity = true;
    // Server-held proof only. A provider field on the raw row never reaches this list.
    const carried = Forecast.carriedPayerReceipt(emittedRow, opts.provedPayerReceipts);
    if (carried) emittedRow.provedPayerReceipt = carried;
    const overlap = retainedBillOverlaps.get(String(tx.providerTransactionId));
    if (overlap && carried?.cardId === 'heloc' && hasPostedReceipt(tx) && !emittedRow.pendingPostedAmbiguous
      && Forecast.payingSidePayment(emittedRow)?.cardId === 'heloc') {
      emittedRow.helocRecurringBillOverlap = overlap;
    }
    // The negative proof only travels on this existing typed HELOC interest
    // observation. The source row, not its redacted display, supplies it.
    if (emittedRow.accountRole === 'heloc' && emittedRow.helocFinanceChargeIdentity === true
        && amount > 0 && savingsPostingEvidence === 'posted' && !tx.recurringId
        && !LM_FOUND_ITEM.has(tx) && !LM_FOUND_AMBIGUOUS.has(tx) && !tx.isGroup && !tx.parentId
        && !tx.splitIdentity && !tx.contradictoryEvidence && !tx.confirmedSettlement && !tx.kind
        && tx[savingsMarkerInput] instanceof Set
        && !privateLinks.some(link => (Object.hasOwn(link, 'tagId') && tx[savingsMarkerInput].has(String(link.tagId)))
          || (Object.hasOwn(link, 'categoryId') && tx.categoryId === String(link.categoryId)))) {
      emittedRow.savingsItemMarkersAbsent = true;
    }
    const explicitCardKind = kindHint === 'payment' && String(tx.kind).toLowerCase() === 'card-payment';
    if (amount !== 0 && emittedRow.savingsPostingEvidence === 'posted' && (flags.cardPaymentNoteDestination || explicitCardKind)) {
      const payment = Forecast.payingSidePayment(emittedRow);
      // #2573: a guess the bank's own words contradict says that it is a guess, so that a posted receipt can beat it.
      // One from an own account outside household cash and savings says it too: the page counts it only when the note is sure.
      if (amount > 0 && typeof flags.cardPaymentNoteByAmount === 'boolean' && (payment?.cardId || emittedRow.accountRole === 'household-external'
        || (flags.cardPaymentNoteByAmount && payeeDestination && payment?.reason === 'card-payment-destination-conflict'))) {
        emittedRow.cardPaymentNoteByAmount = flags.cardPaymentNoteByAmount;
      } else if (!payment && explicitCardKind && Forecast.payingSidePayment({ ...emittedRow, kindHint: 'card-payment' })) {
        // The generic hint also covers ordinary bills. Keep the explicit kind if the category and note lost that distinction.
        emittedRow.payingSideCardPaymentKind = true;
      }
    }
    // CORE1-r4 R16 (C7): a note naming a card the fixed table does not know; its provenance, for the cautious pair rule below.
    if (emittedRow.cardPaymentNoteDestination === 'unknown') unknownCardNoteRows.set(emittedRow,
      /(s*bys+amounts*)/i.test(String(tx.notes ?? tx.note ?? '')));
    // #2755: the ledger says that this money was paid from pay, so its posted refund is linked as a grouped one is (Forecast, linkedCategoryRefund).
    if (paidFromPay.has(localId) && amount < 0 && savingsPostingEvidence === 'posted' && !emittedRow.isGroup) emittedRow.refundPaidFromPay = true;
    txs.push(emittedRow);
    providerRowOfEmitted.set(emittedRow, tx);
    if (nativeCardMember.has(tx)) emittedNativeCardRows.set(tx, emittedRow);
    if (emittedRow.accountRole === 'household-cash') cashPurchaseRawRows.set(emittedRow, tx);
    const distinctPending = distinctPendingByPosted.get(tx);
    if (distinctPending) distinctPendingRows.push([emittedRow, distinctPending.providerTransactionId]);
    if (emittedRow.id != null) {
      providerIdOfRow.set(String(emittedRow.id), tx.providerTransactionId == null ? null : String(tx.providerTransactionId));
      if (Array.isArray(tx.groupChildIds)) groupChildIds.set(String(emittedRow.id), tx.groupChildIds);
    }
    // Same-pass crosswalk capture: the exact surviving transaction that
    // produced this emitted row. Strings are copied at emission, so later
    // row mutation (linkage stamps, metadata stripping, merchant
    // removal) cannot reach back into the provenance.
    if (localId != null && tx.providerTransactionId != null && tx.providerTransactionId !== '') {
      join.push({
        localId,
        providerAccountId: tx.providerAccountId != null ? String(tx.providerAccountId) : null,
        transactionId: String(tx.providerTransactionId),
      });
    }
  }
  // Only net against a posted debit that actually reached this packet.
  // A separate local coverage reference prevents reusing the posted receipt.
  if (cardPendingExcess.size) {
    const emitted = new Map(txs.map(row => [providerRowOfEmitted.get(row), row]));
    for (const [authorization, settlement] of cardPendingExcess) {
      const pending = emitted.get(authorization), posted = emitted.get(settlement);
      if (!pending || !posted || !pending.id || !posted.id || pending.id === posted.id
        || pending.account !== posted.account || posted.savingsPostingEvidence !== 'posted') continue;
      pending.amount = (Math.round(pending.amount * 100) - Math.round(posted.amount * 100)) / 100;
      pending.cardPendingExcess = true;
      pending.coverageRef = cardCoverageReference(authorization, true);
    }
  }
  // CORE1-r4 R16 (C7, tech lead case (a)): the cautious pair rule. An unknown-card noted payment is assigned to the one card
  // whose posted PAYMENT - THANK YOU credit matches it exactly (same cents, same day or one day later), only when that pair is
  // the only one on both sides; everything else stays Unassigned as today.
  {
    const cents = row => Math.round(Number(row.amount) * 100);
    // The TD cards of the fixed note table (the cards a TD PAYMENT - THANK YOU credit and a TD transfer note can name).
    const tdNoteCards = new Set(['TD Cash Back Visa', 'Travel Visa', 'TD Personal Credit Card']
      .map(name => Forecast.cardPaymentNoteDestination({ notes: 'Card payment: ' + name })).filter(id => id && id !== 'unknown'));
    const posted = row => row && row.pending === false && row.savingsPostingEvidence === 'posted' && row.contradictoryEvidence !== true
      && row.pendingPostedAmbiguous !== true && row.pendingPostedDuplicate !== true && row.isGroup !== true && row.parentId == null
      && typeof row.date === 'string' && row.date <= asOf;
    const payerRole = row => row.accountRole === 'household-cash' || row.accountRole === 'household-reserve';
    const cardEvidence = row => (typeof row.cardPaymentNoteDestination === 'string' && row.cardPaymentNoteDestination !== '')
      || row.tdCardPaymentIdentity === true || row.cardPaymentIdentity === true || row.kindHint === 'card-payment'
      || row.payingSideCardPaymentKind === true || !!row.provedPayerReceipt
      || (typeof row.cardPaymentDestination === 'string' && row.cardPaymentDestination !== '')
      || (typeof row.minimumCategoryDebt === 'string' && row.minimumCategoryDebt !== '');
    const credits = txs.filter(row => posted(row) && row.accountRole === 'revolving-credit' && row.tdCardPaymentCredit === true
      && cents(row) < 0 && tdNoteCards.has(row.atlasAccountId));
    // CORE1-r4 R21 (D2, VERC-S10): any rival payer, POSTED OR PENDING, blocks (a pending copy of a posted payment is not a rival).
    const payers = txs.filter(row => payerRole(row) && cents(row) > 0 && cardEvidence(row)
      && (posted(row) || (row.pending === true && row.pendingPostedDuplicate !== true && typeof row.date === 'string' && row.date <= asOf)));
    // CORE1-r4 R21 (D2, VERC-S10): the card the note names. Its card words (case and punctuation ignored) must fit exactly one card:
    // a card's name in the fixed note table, or its label in the plan, contains them or is contained in them, as whole words.
    const cardWords = value => String(value == null ? '' : value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const cardNames = new Map();
    const nameCard = (id, name) => { const words = cardWords(name); if (id && words) (cardNames.get(id) || cardNames.set(id, new Set()).get(id)).add(words); };
    for (const name of ['TD Cash Back Visa', 'Travel Visa', 'TD Personal Credit Card']) {
      const id = Forecast.cardPaymentNoteDestination({ notes: 'Card payment: ' + name });
      if (id && id !== 'unknown') nameCard(id, name);
    }
    for (const debt of (opts.planForIdentity && Array.isArray(opts.planForIdentity.debts) ? opts.planForIdentity.debts : [])) {
      if (debt && typeof debt.id === 'string') nameCard(debt.id, debt.label);
    }
    const noteCardWords = row => {
      const named = new Set();
      const source = providerRowOfEmitted.get(row) || row; // the note is read on the provider row (an emitted row carries no note text)
      for (const segment of String(source.notes ?? source.note ?? '').split(/[;\n\r]/)) {
        const m = /^\s*card payment:\s*(.*)$/i.exec(segment);
        if (!m) continue;
        const cut = m[1].search(/\s\(/); // CORE1-r4 R22 (D2b, VERC-S11): "TD - Cash Back" is the card's words, not a comment
        const words = cardWords((cut === -1 ? m[1] : m[1].slice(0, cut)).replace(/\s*\.{3}\s*\d+\s*$/, ''));
        if (words) named.add(words);
      }
      return named.size === 1 ? [...named][0] : null;
    };
    const within = (part, whole) => (' ' + whole + ' ').includes(' ' + part + ' ');
    // CORE1-r4 R24 (D2c, VERC-S12): a card named ANYWHERE in the note (inside or outside parentheses, in any segment) counts
    // toward the two-card rule: the whole note's words are searched for every card's full name, as whole words. A parenthetical
    // that names no card adds nothing, so it still pairs.
    const noteCardsAnywhere = row => {
      const source = providerRowOfEmitted.get(row) || row;
      const all = cardWords(source.notes ?? source.note ?? '');
      const named = all ? [...cardNames].filter(([, names]) => [...names].some(name => within(name, all))).map(([cardId]) => cardId) : [];
      // CORE1-r4 R25 (D2d, VERC-S14): plus every alias the shared reading finds (e.g. "(TD Personal Credit)"); only ever adds.
      return [...new Set([...named, ...Forecast.cardPaymentNoteMentions(source, cardNames)])];
    };
    const noteNamesOnly = (row, id) => {
      const words = noteCardWords(row);
      if (!words) return false;
      const fits = [...cardNames].filter(([, names]) => [...names].some(name => within(words, name) || within(name, words))).map(([cardId]) => cardId);
      return fits.length === 1 && fits[0] === id && noteCardsAnywhere(row).every(cardId => cardId === id); // CORE1-r4 R24 (D2c)
    };
    for (const [row, byAmount] of unknownCardNoteRows) {
      if (byAmount !== false || !posted(row) || !payerRole(row) || !(cents(row) > 0) || row.provedPayerReceipt
        || (typeof row.cardPaymentDestination === 'string' && row.cardPaymentDestination !== '')
        || (typeof row.minimumCategoryDebt === 'string' && row.minimumCategoryDebt !== '')
        || Forecast.cardPaymentDestinationConflict(row)) continue;
      const near = (debit, credit) => -cents(credit) === cents(debit)
        && Forecast.diffDays(debit.date, credit.date) >= 0 && Forecast.diffDays(debit.date, credit.date) <= 1;
      const mine = credits.filter(credit => near(row, credit));
      if (mine.length !== 1) continue;
      const credit = mine[0];
      if (!noteNamesOnly(row, credit.atlasAccountId)) continue; // CORE1-r4 R21 (D2)
      if (payers.some(other => other !== row && near(other, credit))) continue;
      row.cardPaymentNoteDestination = credit.atlasAccountId;
      row.cardPaymentNoteByAmount = false;
      row.cardPaymentCreditPair = true;
    }
  }
  // End-to-end closure: if an input member was withheld by the packet
  // emitter, this is not local proof. Rows carry only the size of their
  // admitted group, never a raw account, transaction or predecessor ID.
  for (const members of nativeCardReplacementGroups) {
    const rows = members.map(row => emittedNativeCardRows.get(row));
    const account = rows[0]?.atlasAccountId;
    if (!account || !rows.every(row => row?.id && row.atlasAccountId === account
      && row.accountRole === 'revolving-credit') || new Set(rows.map(row => row.id)).size !== members.length) continue;
    for (const row of rows) row.nativeCardReplacementCount = members.length;
  }
  // Project only a link within this packet. Plaid IDs and raw provider
  // transaction IDs stay in the observer.
  const emittedIds = new Set(txs.map(tx => tx.id));
  for (const [posted, providerId] of distinctPendingRows) {
    const pendingId = existingLocalId(providerId);
    if (pendingId && pendingId !== posted.id && emittedIds.has(pendingId)) posted.distinctPendingId = pendingId;
  }
  const representedActuals = [];
  const linkedLocalIds = new Set();
  // CORE1-r4 R4 (B4): local ids of payments settled by addRecurringVerifiedBillHits (internal to this pass).
  const recurringVerifiedLocalIds = new Set();
  const pendingPayments = opts.pendingBillPayments || [];
  for (const candidate of ((report && report.representedEventCandidates) || []).concat(pendingPayments)) {
    if (!candidate || !candidate.id || !candidate.date) continue;
    const amt = Number(candidate.observedAmount);
    if (!isFinite(amt)) continue;
    const row = {
      id: candidate.id,
      date: candidate.date,
      actual: Math.round(amt * 100) / 100,
      postedOn: candidate.postingDate || candidate.date,
      ...(pendingPayments.includes(candidate) ? { pending: true, ...(candidate[EXACT_UNRULED_BILL_NOTE] === true ? { unsortedPending: true } : { sortedPending: true }) } : {}),
    };
    const localIds = [];
    const seenLocal = new Set();
    for (const rawId of candidateTransactionIds(candidate)) {
      const localId = existingLocalId(rawId);
      if (!localId || seenLocal.has(localId)) continue;
      seenLocal.add(localId);
      localIds.push(localId);
    }
    if (localIds.length) {
      row.transactionId = localIds[0];
      if (localIds.length > 1) row.transactionIds = localIds;
      for (const localId of localIds) linkedLocalIds.add(localId);
      // Only affirmative second-pay qualification may add a posted credit listing timestamp; ordinary card/debit rows stay byte-shaped as before.
      if (amt < 0 && ['amandaSalary15', 'amandaSalaryMonthEnd'].includes(candidate.id)
          && (candidate.lateListingPayerProved === true || candidate.settlesWhen === 'salary-receipt-and-paired-transfer')) {
        for (const rawId of candidateTransactionIds(candidate)) {
          const tx = collapsed.find(row => String(row.providerTransactionId) === String(rawId));
          const emitted = txs.find(row => row.id === existingLocalId(rawId));
          if (tx && emitted?.savingsPostingEvidence === 'posted' && emitted.pending === false) {
            Object.assign(emitted, secondPayListing(tx, emitted.amount, mappingFor(mapDoc, tx.providerAccountId), opts.plan, candidate.date));
          }
        }
      }
      if (candidate[RECURRING_VERIFIED_BILL] === true && localIds.length === 1) recurringVerifiedLocalIds.add(localIds[0]);
      // H2-6 (Grok Bot, Plan #6, 2026-11-23; desk adoption): a closed provenance label, set only when this tie is
      // the provider's own matched occurrence: the candidate's relation is Lunch Money's unique, qualified match for
      // this exact occurrence (stampLunchMoneyMatched, LM_MATCHED_RELATION) with exactly one payment. Never on a rule
      // opt-in, a recurring item id alone, or Atlas's payee or date inference. It carries no provider id.
      if (candidate.postingDateRelation === LM_MATCHED_RELATION && localIds.length === 1) row.occurrenceLink = 'provider-matched';
      // The bill-paid tie on every linked row (billPaidTie): Forecast then counts the occurrence paid in full at the
      // posted amount. The boolean only.
      // An occurrence linked through an above-range debit (aboveRangeTiedBillDebit) carries no paidTie: it counts once at
      // the posted amount. The existing posted verification marker decides the check (OD-071 rank 1, #1698; #2097).
      // D136: with fewer pieces than the bill usually takes, the rest of the plan stays held (no tie: Forecast keeps the plan).
      const short = candidate.tiedShort;
      if (candidate[NATIVE_BILL_CLAIM] === true && candidate.nativeExactRemainder === true
        || short && localIds.length < short.usual && amt + BILL_SETTLE_ROUNDING < short.need) row.morePieces = true;
      else if (candidate[NATIVE_BILL_CLAIM] === true || candidate[EXACT_UNRULED_BILL_NOTE] === true && !pendingPayments.includes(candidate) || short || (occurrenceBillPaidTie(candidate.id, candidateTransactionIds(candidate), collapsed, opts.identityRules)
        && occurrenceWithinBillRange(candidate.id, candidate.date, candidateTransactionIds(candidate), collapsed,
          opts.plan, opts.identityRules))) row.paidTie = true;
    } else if (candidate.settlesWhen === SETTLES_WHEN_SCHEDULE_TRUST_ON_DUE) {
      // The owner's rule settles this occurrence on its due date at the
      // scheduled amount; no bank transaction was seen. Say so on the
      // entry so every reader can tell "trusted on due date" from "seen".
      row.settlementBasis = SETTLES_WHEN_SCHEDULE_TRUST_ON_DUE;
    }
    representedActuals.push(row);
  }
  const ambiguousPendingBillIds = new Set();
  for (const row of pendingOnlyBillActuals(collapsed, {
    transactionWindow: window,
    identityRules: opts.identityRules,
    planForIdentity: opts.planForIdentity,
    plan: opts.plan,
    accountMap: mapDoc,
    absentPendingIds: opts.absentPendingIds,
    ambiguousPendingBillIds,
  }, representedActuals, existingLocalId)) {
    representedActuals.push(row);
    if (row.transactionId) linkedLocalIds.add(row.transactionId);
  }
  // Named at two bill occurrences: represented so it is not spent, and linked to neither occurrence.
  for (const localId of ambiguousPendingBillIds) linkedLocalIds.add(localId);
  const pendingCardPaid = pendingCardPaidBillLocalIds(collapsed, {
    transactionWindow: window,
    identityRules: opts.identityRules,
    planForIdentity: opts.planForIdentity,
    plan: opts.plan,
    accountMap: mapDoc,
  }, existingLocalId, representedActuals);
  const pendingCardPaidIds = new Set(pendingCardPaid.ids);
  const nearDueBills = nearDueBillCandidateIds(collapsed, {
    transactionWindow: window,
    identityRules: opts.identityRules,
    planForIdentity: opts.planForIdentity,
    plan: opts.plan,
    accountMap: mapDoc,
    asOf,
    ambiguousGroups: opts.ambiguousBillGroups,
    billHistoryTransactions: opts.billHistoryTransactions,
    billPieces: opts.billPieces,
    heldAnswers: opts.heldAnswers,
  }, linkedLocalIds, existingLocalId, representedActuals);
  // A posted debit that matches one still-due bill by payee, account, amount and date window, but has no qualifying
  // payment history, does not settle it (owner rule 2: a name alone never settles). It is that bill's candidate: held
  // To confirm on the bill like any near-due candidate, so its dollars count once (the bill stays reserved) and never
  // again as Other spending. Only a debit no other path already named; the bill is still due and unpaid.
  for (const row of (report && report.nameOnlyBillPayments) || []) {
    if (!row || !row.id || !row.date) continue;
    const localId = existingLocalId(row.providerTransactionId);
    if (!localId || linkedLocalIds.has(localId) || nearDueBills.has(localId)) continue;
    nearDueBills.set(localId, { id: row.id, date: row.date, offsetDays: Forecast.diffDays(row.date, row.postingDate || row.date),
      nameOnlyPayment: true });
  }
  // Held on the bill it is near, only because the history knows its payee: the copy keeps that answer and holds the payment too.
  const { stored, found } = opts.openAnswers || {}, near = [...nearDueBills].filter(([, held]) => Object.keys(held).length === 3);
  if (found && near.length && (opts.billHistoryTransactions || []).length) {
    const bare = nearDueBillCandidateIds(collapsed, { transactionWindow: window, identityRules: opts.identityRules, planForIdentity: opts.planForIdentity,
      plan: opts.plan, accountMap: mapDoc, asOf, ambiguousGroups: opts.ambiguousBillGroups }, linkedLocalIds, existingLocalId, representedActuals);
    for (const [localId, held] of near) if (!bare.has(localId)) {
      const tx = collapsed.find(row => existingLocalId(row.providerTransactionId) === localId);
      const answer = { billId: NEAR + held.id, date: held.date, usual: null, paid: null, ids: [String(tx.providerTransactionId)] }, seal = billPiecesSeal(answer, collapsed);
      if (seal) found.push({ ...answer, seal });
    }
  }
  for (const answer of stored?.values() || []) if (openAnswerKind(answer) === NEAR) {
    const tx = collapsed.find(row => String(row.providerTransactionId) === answer.ids[0]);
    nearDueBills.set(existingLocalId(answer.ids[0]), { id: answer.billId.slice(NEAR.length), date: answer.date, offsetDays: Forecast.diffDays(answer.date, tx.date) });
  }
  // A newly admitted holiday date is not evidence to hold an unidentified debit
  // against a due bill. Apply the same proof gate to the near-due display/hold.
  const householdBillsPlan = opts.planForIdentity || opts.plan;
  for (const [localId, held] of nearDueBills) {
    const row = collapsed.find(tx => existingLocalId(tx.providerTransactionId) === localId);
    if (!row || !householdOnlyReopeningDate(held.date, row.date)) continue;
    const rules = (opts.identityRules || []).filter(rule => rule?.eventId === held.id
      && rule.postingDateRule === WEEKEND_NEXT_BUSINESS_DAY);
    if (rules.length && !rules.some(rule => householdReopeningBillProof(row, rule, householdBillsPlan))) nearDueBills.delete(localId);
  }
  const pendingBillCopies = pendingBillCopyIds(collapsed, {
    transactionWindow: window,
    identityRules: opts.identityRules,
    planForIdentity: opts.planForIdentity,
    plan: opts.plan,
    accountMap: mapDoc,
    asOf,
  }, linkedLocalIds, existingLocalId, representedActuals, nearDueBills);
  for (const [id, mate] of opts.billReturns || []) {
    const row = txs.find(t => t.id === existingLocalId(id));
    const other = txs.find(t => t.id === existingLocalId(mate));
    if (row && other) row.billReturnMate = other.id;
  }
  const linkedMisfits = linkedBillMisfitIds(collapsed, {
    conflictingBillLinks,
    identityRules: opts.identityRules,
    planForIdentity: opts.planForIdentity,
    plan: opts.plan,
    accountMap: mapDoc,
  }, linkedLocalIds, existingLocalId);
  // A posted debit with a bill's name and no link or verified mark is not known to pay it (Amendment 3.1). While the pay period of both
  // runs, one near the due date is held on the bill. Once it is over, the debit is spending and the bill stays unpaid with its whole plan.
  const nameOnly = tx => tx.pending !== true && tx.billVerifiedNote !== true && !nearDueBills.linked.has(tx.id);
  const heldNoLonger = (tx, bill) => {
    const plan = opts.planForIdentity || opts.plan, cycle = plan && nameOnly(tx) ? Forecast.spendingCycle(plan, tx.date) : null;
    return !!cycle && cycle.end < asOf && bill.date >= cycle.start && bill.date <= cycle.end && bill.pendingOnlyOccurrence !== true
      && (plan.bills || []).some(row => row?.id === bill.id);
  };
  // A pending debit that no bill counts yet, but whose own Lunch Money item or item note belongs to a planned bill's rule: that bill's, whenever
  // it is due. The ledger's tie only, never a name or an amount.
  const planned = new Set(['bills', 'obligations'].flatMap(key => (Array.isArray(opts.plan?.[key]) ? opts.plan[key] : []).map(row => row?.id)));
  const planRules = (Array.isArray(opts.identityRules) ? opts.identityRules : []).filter(rule => rule?.direction === 'debit' && planned.has(rule.eventId));
  const pendingBillLinks = new Set(collapsed.filter(tx => tx?.pending === true && tx.amount > 0 && planRules.some(rule =>
    (tx.recurringId != null && ruleLunchMoneyRecurringIds(rule).includes(String(tx.recurringId).trim()))
    || noteItemNames(tx.notes).some(name => ruleLunchMoneyItemNames(rule).includes(name)))).map(tx => existingLocalId(tx.providerTransactionId)));
  for (const tx of txs) {
    if (tx && linkedLocalIds.has(tx.id)) tx.representedBill = true;
    else if (tx) tx.representedBill = false;
    if (tx && !tx.billReturnMate && tx.representedBill !== true && nearDueBills.has(tx.id) && !heldNoLonger(tx, nearDueBills.get(tx.id))) {
      tx.nearDueBillCandidate = { ...nearDueBills.get(tx.id) };
    }
    if (tx && tx.pending === true && tx.representedBill !== true && pendingBillLinks.has(tx.id)) tx.pendingBillLink = true;
    if (tx && tx.pending === true && pendingBillCopies.has(tx.id)) {
      tx.pendingPostedDuplicate = true;
      tx.pendingBillCopy = true;
    }
    // A near-due candidate is already named on its bill; one naming only.
    if (tx && !tx.billReturnMate && tx.representedBill !== true && !tx.nearDueBillCandidate && linkedMisfits.has(tx.id)) {
      tx.linkedBillMisfit = { ...linkedMisfits.get(tx.id) };
    }
    if (tx && !tx.billReturnMate && tx.representedBill !== true && nearDueBills.named.has(tx.id)) {
      tx.billNames = nearDueBills.named.get(tx.id);
      if (nameOnly(tx)) tx.billNameOnly = true;
    }
    if (tx) {
      tx.pendingMatchingCardPaidBill = tx.pending === true
        && pendingCardPaidIds.has(tx.id)
        && tx.representedBill !== true;
      const possibleBillId = tx.pending === true && tx.representedBill !== true
        && !tx.pendingMatchingCardPaidBill ? pendingCardPaid.possible.get(tx.id) : null;
      if (possibleBillId) {
        const bill = (((opts.planForIdentity || opts.plan) || {}).bills || [])
          .find(row => row && row.id === possibleBillId);
        tx.pendingPossibleCardPaidBill = { id: possibleBillId,
          label: bill && typeof bill.label === 'string' && bill.label.trim() ? bill.label.trim() : null };
      }
    }
    stripRawTransactionMetadata(tx);
  }
  // OD-044 (Amendments 3.3 and 3.11, manual 12.3): a Bills debit whose other side the bank posted to the line of credit is read as
  // the line's payment, as if noted by amount (estimated, never the ledger's own note). The rule is Forecast's (lineOfCreditPayments).
  // The pair marker keeps it to this reading: no stored proof, so a later note naming another card still wins.
  const linePayments = Forecast.classifyCurrentPeriodTransaction.lineOfCreditPayments(txs);
  // OD-044, Amendment 3.3(2): an earlier transfer proved this number another own account, yet the line answers this debit. Two proofs
  // that disagree move nothing and release nothing: it counts once, unresolved. A number two payments put on the line proves no account.
  const earlier = Forecast.observeTdTransferCounterparties(txs.filter(tx => tx.accountRole !== 'heloc'), transferDescriptors);
  const sentTo = tx => String(transferDescriptors.get(tx) || '').trim().split(/\s+/).slice(2).join(' ').toUpperCase();
  const onLine = txs.filter(tx => tx && linePayments.has(tx.id)).map(sentTo);
  const disputed = new Set(txs.filter(tx => tx && linePayments.has(tx.id) && earlier.has(tx.id)
    && onLine.filter(number => number === sentTo(tx)).length === 1).map(tx => tx.id));
  for (const tx of txs) {
    if (tx && linePayments.has(tx.id) && !disputed.has(tx.id)) Object.assign(tx, { cardPaymentNoteDestination: linePayments.get(tx.id), cardPaymentNoteByAmount: true, cardPaymentCreditPair: true });
  }
  // CORE1-r4 R4, B4 (tech lead, B4C): once the posted row of a same-day pending/posted pair is the payment of a plan bill,
  // settled by the bill's own reviewed recurring item and marked bill verified (addRecurringVerifiedBillHits), the pending
  // row is that payment's pending copy: the pendingBillCopy treatment, as pendingBillCopyIds gives a Bills-account copy.
  // The posted payment counts once, in Bills; the pending copy stays listed as a possible replacement, never spent and
  // never dropped; the posted payment is not flagged. Exactly one such pending row (same account, date, currency and
  // amount to the cent, not ambiguous, not contradicted, not itself represented) and no second posted row in the pair;
  // anything else is left as it was.
  for (const posted of txs) {
    if (!posted || posted.pending === true || posted.representedBill !== true || posted.pendingPostedDuplicate !== true
      || posted.pendingPostedAmbiguous === true || posted.contradictoryEvidence === true
      || !recurringVerifiedLocalIds.has(posted.id)) continue;
    const sameCharge = row => row && row !== posted && row.pendingPostedDuplicate === true
      && row.atlasAccountId === posted.atlasAccountId && row.date === posted.date && row.currency === posted.currency
      && Math.abs(Number(row.amount) - Number(posted.amount)) <= IDENTITY_AMOUNT_EPSILON;
    const copies = txs.filter(row => sameCharge(row) && row.pending === true && row.pendingPostedAmbiguous !== true
      && row.contradictoryEvidence !== true && row.representedBill !== true);
    if (copies.length !== 1 || txs.some(row => sameCharge(row) && row.pending !== true)) continue;
    copies[0].pendingBillCopy = true;
    posted.pendingPostedDuplicate = false;
  }
  // C1: a raw dated row with an unreadable amount that the collapsed pass
  // did not localise (or never saw) withholds coverage globally.
  for (const tx of rawAmountDrops) {
    if (tx.providerTransactionId == null || !localizedDropIds.has(String(tx.providerTransactionId))) {
      droppedCoverageRows += 1;
      noteGapRow(tx);
    }
  }
  const pending = report && report.pendingCoverage;
  let pendingCoverage = 'unknown';
  if (pending && pending.complete === true) pendingCoverage = 'complete';
  else if (pending && pending.status === 'bounded-window') pendingCoverage = 'partial';
  const syncEvidence = accountSyncEvidence((opts && opts.accounts) || (report && report.accounts), mapDoc, dateOnly(window.endDate) || asOf);
  // A1: the stamp is earned by positive evidence, never by the absence of a
  // named failure. Each gap below withholds 'complete'.
  const sourceRole = tx => atlasAccountRole(mapDoc ? mappingFor(mapDoc, tx && tx.providerAccountId) : null);
  const evidenceRows = Array.isArray(report && report.transactions) ? report.transactions
    : (report && report.collapsedTransactions) || [];
  const inWindowCoverageRows = evidenceRows.filter(tx => tx
    && COVERAGE_ACCOUNT_ROLES.has(sourceRole(tx)) && droppedRowInCoverage(tx.date, window));
  const collectionPresent = Object.hasOwn(opts, 'transactionsPresent')
    ? opts.transactionsPresent === true
    : Array.isArray(report && report.transactions) || Array.isArray(report && report.collapsedTransactions);
  // A2: Forecast suppresses a split parent once any child is present, so the
  // present children must reconcile to the parent to the cent.
  // U5 (lead dispatch): a cross-account group parent has no account of its own
  // (#1306) and every consumer skips it once its children are present
  // (skipSplitParent). It is not an unmapped-account gap when exactly the
  // children Lunch Money lists for it (by id, each once) are present as rows
  // and every one of them is individually mapped. A parent with any child
  // missing, duplicated, unlisted or unmapped, or with no listed children,
  // stays a gap.
  const completeGroupParent = parent => {
    if (!parent || parent.isGroup !== true || parent.id == null) return false;
    const expected = groupChildIds.get(String(parent.id));
    if (!Array.isArray(expected) || !expected.length || expected.some(id => id == null)
      || new Set(expected).size !== expected.length) return false;
    const children = txs.filter(child => child && child !== parent && child.parentId != null
      && String(child.parentId) === String(parent.id));
    const present = children.map(child => providerIdOfRow.get(String(child.id)));
    return children.length === expected.length && new Set(present).size === present.length
      && present.every(id => id != null && expected.includes(id))
      && children.every(child => child.accountRole && child.accountRole !== 'unmapped');
  };
  // A parent-only response can already represent a group. When members are
  // returned as rows, carry the existing membership check to Budget so an
  // incomplete group can be identified without sending raw provider IDs.
  const parentsWithChildRows = new Set(txs.filter(row => row?.parentId != null).map(row => String(row.parentId)));
  for (const parent of txs) {
    if (parent?.isGroup !== true || parent.id == null) continue;
    const id = String(parent.id);
    // #2458: only whether the header declared members, never which (no ids or counts leave the observer). Only on
    // the qualified rewards credit, so every other group row is served exactly as before.
    if (parent.tdRewardsRedemptionCredit === true && groupChildIds.get(id)?.length) parent.groupDeclaresMembers = true;
    if (parentsWithChildRows.has(id) && groupChildIds.has(id) && !completeGroupParent(parent)) {
      parent.groupMembersIncomplete = true;
    }
  }
  const splitUnreconciled = txs.some(parent => {
    if (!parent || parent.isGroup !== true || !COVERAGE_ACCOUNT_ROLES.has(parent.accountRole)) return false;
    const children = txs.filter(child => child && child !== parent && child.parentId != null
      && (parent.id == null || String(child.parentId) === String(parent.id)));
    if (!children.length) return false;
    if (parent.id == null) return true;
    const cents = v => Math.round(Number(v) * 100);
    return children.reduce((sum, child) => sum + cents(child.amount), 0) !== cents(parent.amount);
  });
  const positiveEvidenceGap = window.complete !== true
    || !collectionPresent
    // The Bills account identity, as the incumbent salary attribution reads it.
    || !((mapDoc && mapDoc.mappings) || []).some(m => atlasAccountRole(m) === 'household-cash'
      && m.canonical && m.canonical.id === 'chequing-a')
    || !dateOnly(window.startDate) || !dateOnly(window.endDate)
    || inWindowCoverageRows.some(tx => !['posted', 'pending'].includes(tx.savingsPostingEvidence))
    // Rule 6 reads the rows that survive pending/posted replacement: a
    // superseded pending leg does not feed any figure.
    || collapsed.some(tx => tx && ['household-cash', 'household-reserve'].includes(sourceRole(tx))
      && droppedRowInCoverage(tx.date, window) && tx.currency !== 'cad'
      && !(tx.providerTransactionId != null && localizedDropIds.has(String(tx.providerTransactionId))))
    || splitUnreconciled;
  let transactionCoverage = 'complete';
  // C1: every gap except a localised category drop. The stamp itself still
  // reads 'incomplete' for a localised drop, so every consumer that reads it
  // alone keeps withholding as before; only the category actuals path reads
  // droppedCategoryRows (Forecast actualsCoverageState, localizedDrops opt-in).
  const otherCoverageGap = cardCoverageUnconfirmed.length || currencyUnconfirmed.length || droppedCoverageRows > 0
      || syncEvidence.some(row => row.syncEvidence === 'failed')
      || txs.some(tx => tx && tx.accountRole === 'unmapped' && !completeGroupParent(tx))
      || positiveEvidenceGap;
  if (window.truncated === true || window.complete === false || window.hasMore === true) {
    transactionCoverage = 'truncated';
  } else if (otherCoverageGap || droppedCategoryRows.length) {
    transactionCoverage = 'incomplete';
  }
  const coverageExceptCategories = transactionCoverage === 'incomplete' && !otherCoverageGap
    && droppedCategoryRows.length > 0;
  // #2433 (Dot's FINISH, #2307 7612159946): one non-identifying boolean. True only when the stamp reads 'incomplete' and EVERY cause is
  // a row that is positively proved to sit on a household account other than Bills: the dropped rows counted above, plus the two
  // row-attributable clauses of the positive-evidence gap (a row with no posted/pending proof, a foreign-currency row). Any other gap
  // (truncation, unmapped rows, card coverage, currency unconfirmed, a failed sync, an unrelated positive-evidence clause) or any row
  // without that proof (Bills-side, mixed, conflicting, missing or unknown account) leaves it absent, and the existing hold stands.
  // It is not a completeness signal: the stamp itself still reads 'incomplete' and every other consumer keeps withholding.
  const unprovenPostingRows = inWindowCoverageRows.filter(tx => !['posted', 'pending'].includes(tx.savingsPostingEvidence));
  const foreignCurrencyGapRows = collapsed.filter(tx => tx && ['household-cash', 'household-reserve'].includes(sourceRole(tx))
    && droppedRowInCoverage(tx.date, window) && tx.currency !== 'cad'
    && !(tx.providerTransactionId != null && localizedDropIds.has(String(tx.providerTransactionId))));
  const unrelatedPositiveGap = window.complete !== true || splitUnreconciled;
  const gapRowsAttributable = droppedCoverageRows > 0 || droppedCategoryRows.length > 0
    || unprovenPostingRows.length > 0 || foreignCurrencyGapRows.length > 0;
  const coverageOutsideBills = transactionCoverage === 'incomplete' && gapRowsAttributable
    && gapRowsNotProvedOutsideBills === 0 && unprovenPostingRows.every(rowOutsideBills)
    && foreignCurrencyGapRows.every(rowOutsideBills)
    && !cardCoverageUnconfirmed.length && !currencyUnconfirmed.length
    && !syncEvidence.some(row => row.syncEvidence === 'failed')
    && !txs.some(tx => tx && tx.accountRole === 'unmapped' && !completeGroupParent(tx))
    && !unrelatedPositiveGap;
  // #1727 item 4: why the stamp is not complete, so a withheld history can say
  // which check failed. Fixed words only (scripts/transaction-coverage-causes.js):
  // no account, row, date or amount. Present only when the stamp is not complete.
  const transactionCoverageCauses = transactionCoverage === 'complete' ? [] : CoverageCauses.transactionCoverageCauses([
    ...(window.truncated === true || window.complete === false || window.hasMore === true ? ['window-truncated'] : []),
    ...(cardCoverageUnconfirmed.length ? ['card-row-unconfirmed'] : []),
    ...(currencyUnconfirmed.length ? ['currency-unconfirmed'] : []),
    ...(droppedCoverageRows > 0 ? ['row-dropped'] : []),
    ...(droppedCategoryRows.length ? ['category-row-dropped'] : []),
    ...(syncEvidence.some(row => row.syncEvidence === 'failed') ? ['account-sync-failed'] : []),
    ...(txs.some(tx => tx && tx.accountRole === 'unmapped' && !completeGroupParent(tx)) ? ['row-unmapped'] : []),
    ...(positiveEvidenceGap ? ['evidence-unproven'] : []),
  ]) || [];
  // Only the other cards' display may use this positive proof. Do not
  // relax the transaction stamp, allocations, cash or capture admission.
  if (transactionCoverage === 'incomplete' && transactionCoverageCauses.length === 1
      && transactionCoverageCauses[0] === 'card-row-unconfirmed' && pendingCoverage === 'complete'
      && isolatedPurchases.size && isolatedPurchases.size === cardCoverageUnconfirmed.length
      && !txs.some(row => isolatedPurchases.has(row?.coverageRef))) {
    const affected = new Set(isolatedPurchases.values());
    const uniqueCard = id => syncEvidence.filter(row => row.id === id && row.role === 'revolving-credit').length === 1;
    if ([...affected].every(uniqueCard)) {
      for (const row of syncEvidence) if (row.role === 'revolving-credit' && row.syncEvidence === 'proven'
        && !affected.has(row.id) && uniqueCard(row.id)) row.otherCardPurchasesOnly = true;
    }
  }
  // Reuse the settled coverage decision before handing any suffix to Forecast.
  // A dropped or unresolved row could be the one that contradicts the suffix.
  if (transactionCoverage === 'complete' && pendingCoverageIsComplete(pending)
      && !savingsMovementUnconfirmed.length && window.startDate <= asOf && asOf <= window.endDate) {
    const inWindow = txs.filter(tx => tx.date >= window.startDate && tx.date <= asOf);
    const rawCoverageReady = collapsed.every(tx => !tx || !droppedRowInCoverage(tx.date, window)
      || (dateOnly(tx.date) && lunchMoneyDebitAmount(tx.amount) != null && tx.currency === 'cad'
        && !tx.coverageCurrencyConflict && ['posted', 'pending'].includes(tx.savingsPostingEvidence)));
    if (rawCoverageReady && inWindow.every(tx => !tx.pendingPostedAmbiguous && !tx.pendingPostedDuplicate)) {
      const counterparties = Forecast.observeTdTransferCounterparties(inWindow, transferDescriptors);
      for (const tx of inWindow) {
        if (counterparties.has(tx.id) && !disputed.has(tx.id)) tx.tfrCounterpartyAccountId = counterparties.get(tx.id);
      }
    }
  }
  stampBankNamedMoves(txs, opts.bankNamedMoves, row => providerRowOfEmitted.get(row)?.providerTransactionId);
  const classifyPacket = { transactions: txs, representedActuals };
  qualifyCashPurchaseReplacements(cashPurchaseRawRows, opts.plan, classifyPacket, {
    window, pendingCoverage: report?.pendingCoverage, asOf, linkHits,
    absentPendingIds: transactionCoverage === 'complete' ? opts.absentPendingIds : null,
  });
  // The one hold/posted-final pairing Forecast already resolves (pendingHoldReleases, rank 3: the bank's identical
  // description, an exactly equal amount, one candidate each side) needs both bank descriptions, and the loop below
  // redacts the held row's. So the resolved pair crosses the boundary as the posted row's local id on the held row
  // (supersededByPostedId), with the held row's id back on the posted row (supersedesPendingId): no description, no new
  // matching. The page reader counts the pair once only when both pointers agree.
  // Pending predecessor chain for this pass, by transaction id only. Rows the
  // settlement collapse already dropped are included from the pre-collapse
  // lists, so a chain through a dropped intermediate pending row still resolves.
  const predecessorChainByTransactionId = new Map();
  const ambiguousPredecessorIds = new Set();
  for (const row of new Set([
    ...((report && report.transactions) || []),
    ...((report && report.collapsedTransactions) || []),
    ...collapsed,
    ...providerRowOfEmitted.values(),
  ])) {
    if (!row || row.pending !== true) continue;
    const tid = plaidTransactionIdOf(row);
    if (!isTrustworthyTransactionId(tid)) continue;
    if (predecessorChainByTransactionId.has(tid) && predecessorChainByTransactionId.get(tid) !== row) {
      if (plaidPendingTransactionIdOf(predecessorChainByTransactionId.get(tid)) !== plaidPendingTransactionIdOf(row)) {
        ambiguousPredecessorIds.add(tid);
      }
      continue;
    }
    predecessorChainByTransactionId.set(tid, row);
  }
  const predecessorChain = { byTransactionId: predecessorChainByTransactionId, ambiguous: ambiguousPredecessorIds };
  for (const pair of Forecast.pendingHoldReleases(classifyPacket).superseded) {
    const held = txs.find(tx => tx && tx.id === pair.pendingId);
    const posted = txs.find(tx => tx && tx.id === pair.postedId);
    // A posted row that names a DIFFERENT provider predecessor than this held row's own authorization is that other purchase's
    // settlement: equal amount and description never make it this held row's twin (identity is the transaction id, never the amount).
    // A predecessor chain through pending rows that reaches this held row is this held row's own settlement chain.
    if (held && posted && !hasDifferentPlaidPredecessor(providerRowOfEmitted.get(posted), providerRowOfEmitted.get(held), predecessorChain)) {
      held.supersededByPostedId = pair.postedId; posted.supersedesPendingId = pair.pendingId;
    }
  }
  // #2536: a goal tag on a Lunch Money group speaks for the purchases and returns in it (OD-062: Atlas only reads the tag). The group counts
  // for a goal when the tag is on the group or on ALL its members (tech lead's ruling, December 27, 2026), and no member names another goal.
  // The list gives a group as its members' rows, which take the tag, or as one posted line that stands for them. Income, transfers and the
  // like never take it. Any other group is read as before: a member's own tag counts for that member's row alone.
  // Neither does a member paid to one of the plan's bills: the group hides that it is that bill, and a bill is no goal's.
  const taggedGroupLines = new Set(), plainName = text => typeof text === 'string' ? text.trim().replace(/\s+/g, ' ').toUpperCase() : '';
  const billNames = new Set([].concat(opts.plan?.bills || [], opts.plan?.obligations || []).flatMap(bill => [plainName(bill?.payee), plainName(bill?.label)]).filter(Boolean));
  const paidToBill = (...names) => names.some(name => billNames.has(plainName(name)));
  // Nor does what the from-pay tag marks (#2755), or the one for every item (#2836): that tag wins over every goal link, and so over the group's.
  const payTags = [fromPayLink?.fromPayTagId, linkBlock?.paidByUsTagId].filter(id => id != null).map(String), childPaidFromPay = ids => (ids || []).some(id => payTags.includes(String(id)));
  const goalMovement = row => {
    if (paidFromPay.has(row.id) || childPaidFromPay(providerRowOfEmitted.get(row)?.tagIds) || paidToBill(row.displayedPayee, row.originalMerchant)) return false;
    const cls = Forecast.classifyCurrentPeriodTransaction(row, opts.plan, { packet: classifyPacket, currentPeriodActuals: classifyPacket });
    return row.isIncome !== true && row.currency === 'cad' && !row.excludeFromTotals && !row.excludeFromBudget && !row.representedBill
      && cls.kind !== 'unmapped' && cls.kind !== 'external' && (row.amount > 0 ? cls.householdSpending || cls.kind === 'savings-paid'
        : row.amount < 0 && cls.kind === 'refund' && cls.reason === 'refund' && !row.kindHint);
  };
  if (savingsLinks) for (const group of txs) {
    const source = group?.isLedgerGroup === true ? providerRowOfEmitted.get(group) : null;
    if (!source || paidFromPay.has(group.id) || (source.groupChildTagIds || []).some(childPaidFromPay)) continue;
    const tagLinks = ids => privateLinks.filter(link => Object.hasOwn(link, 'tagId') && ids.includes(String(link.tagId)));
    const goals = links => new Set(links.map(link => String(link.tagId)));
    const inWindow = (links, date) => links.filter(link => savingsLinkDate(date) && date >= link.effectiveFrom && date <= link.effectiveThrough && date <= asOf);
    const onGroup = tagLinks(source.tagIds || []), members = txs.filter(row => row && row !== group && row.parentId === group.id);
    if (!members.length) {
      const own = (source.groupChildTagIds || []).map(ids => ids && tagLinks(ids));
      if (group.pending || !own.length || own.includes(null) || !onGroup.length && own.some(links => !links.length)) continue;
      const links = onGroup.length ? onGroup : own[0];
      if (goals([...links, ...own.flat()]).size !== 1) continue;
      if (group.amount > 0) {
        if (!onGroup.length) linkHits.set(group.id, [...(linkHits.get(group.id) || []), ...inWindow(links, group.date)]);
        taggedGroupLines.add(group.id);
      }
      if (group.amount === 0) linkHits.delete(group.id); // bought and wholly returned: nothing moved
      continue;
    }
    const tagged = row => (linkHits.get(row.id) || []).filter(link => Object.hasOwn(link, 'tagId'));
    if (!onGroup.length || !completeGroupParent(group) || goals([...onGroup, ...members.flatMap(tagged)]).size !== 1) continue;
    const taking = members.filter(goalMovement);
    if (taking.reduce((sum, row) => sum + Math.round(row.amount * 100), 0) < 0) continue; // more came back than was bought
    for (const row of taking) if (!tagged(row).length) linkHits.set(row.id, [...(linkHits.get(row.id) || []), ...inWindow(onGroup, row.date)]);
  }
  // An inbound row with no item link of its own that shares its account and
  // merchant with a linked charge may be that charge's refund (a refund
  // posted without the purchase's tag or category). Atlas cannot tell which
  // item it reverses, so the item's evidence becomes unresolved and Forecast
  // does not net the row into a household category. Built before the loop
  // below strips merchant text from rows that are not household spend.
  const linkedChargeKey = row => {
    const merchant = row && (row.originalMerchant || row.displayedPayee);
    if (!row || !row.atlasAccountId || typeof merchant !== 'string' || !merchant.trim()) return null;
    return row.atlasAccountId + '|' + merchant.trim().replace(/\s+/g, ' ').toUpperCase();
  };
  // The evidence loop below skips a split parent whose children are present
  // and a pending row replaced by its posted successor; so do both sides here.
  // The loop below may put a redacted copy in a row's place, never with another parent: where each parent's children stand is read once.
  const childPlaces = new Map();
  txs.forEach((child, place) => {
    if (!child) return;
    if (!childPlaces.has(child.parentId)) childPlaces.set(child.parentId, []);
    childPlaces.get(child.parentId).push(place);
  });
  const isSplitParent = row => row.isGroup === true && (childPlaces.get(row.id) || []).some(place => txs[place] !== row);
  // Also replaced: a held row Forecast's own hold/posted pairing resolved (pendingHoldReleases: one candidate each side,
  // the bank's identical description, an exactly equal amount) whose posted successor names it back, and the successor
  // is itself linked to an item. The posted row counts; the lingering pending twin contributes nothing. A successor
  // with no link of its own leaves the pending row as it was (unresolved), so a purchase is never dropped.
  const isSupersededPending = row => row.pending === true && typeof row.supersededByPostedId === 'string'
    && row.pendingPostedAmbiguous !== true && txs.some(post => post && post.id === row.supersededByPostedId
      && post.pending !== true && post.supersedesPendingId === row.id && (linkHits.get(post.id) || []).length > 0);
  const isReplacedPending = row => row.pending === true && row.pendingPostedAmbiguous !== true
    && (row.pendingPostedDuplicate === true || isSupersededPending(row));
  const linkedChargeRefs = new Map();
  for (const row of txs) {
    if (row && row.provedPayerReceipt) continue;
    const hits = row && savingsLinks ? linkHits.get(row.id) || [] : [];
    const key = hits.length && row.amount > 0 && !isSplitParent(row) && !isReplacedPending(row) ? linkedChargeKey(row) : null;
    if (!key) continue;
    // Only the item the charge itself resolves to; every candidate when the
    // charge cannot be resolved (conservative).
    const resolution = Forecast.savingsLinkTarget.resolve(hits.map(link => ({
      type: Object.hasOwn(link, 'categoryId') ? 'category' : 'tag', ...link.target })));
    const own = resolution.status === 'linked'
      ? hits.filter(link => link.target && link.target.occurrenceKey === resolution.occurrenceKey) : hits;
    const refs = linkedChargeRefs.get(key) || new Set();
    for (const link of own) refs.add(link.ref);
    linkedChargeRefs.set(key, refs);
  }
  // A return often carries another bank text than its purchase, or comes back on another account. What a goal tag marks was paid by Savings
  // and never was in the Budget (Amendment 3.5), so its return must not lower a category there. A posted credit that nothing ties to an
  // ordinary purchase of the same shop, and that some shop's tagged purchases before it could cover, may be such a return: it stays out of
  // the Budget (moneyBackReading). The mark says nothing about the goal: neither its Spent nor its funding reads it.
  // Where the rows of each shop stand, so that a question about one shop looks at its rows only. The loop below can give a row another
  // shop text, or none: its place is then added under the new one, and each row found here is judged as it stands when it is asked about.
  const shopPlaces = new Map();
  const noteShop = (row, place) => {
    const key = linkedChargeRefs.size ? linkedChargeKey(row) : null;
    if (key) shopPlaces.set(key, (shopPlaces.get(key) || new Set()).add(place));
  };
  txs.forEach(noteShop);
  const boughtUntil = (key, day, tagged) => [...shopPlaces.get(key) || []].map(place => txs[place]).reduce((sum, row) => sum + (row && row.amount > 0 && row.date <= day && !row.provedPayerReceipt
    && (linkHits.get(row.id) || []).some(link => Object.hasOwn(link, 'tagId')) === tagged && !isSplitParent(row) && !isReplacedPending(row)
    && linkedChargeKey(row) === key ? Math.round(row.amount * 100) : 0), 0);
  const possibleGoalReturn = (row, cls) => {
    if (!linkedChargeRefs.size || !(row.amount < 0) || cls.kind !== 'refund' || row.pending !== false || row.parentId != null || row.isGroup === true) return false;
    const cents = Math.round(-row.amount * 100), own = linkedChargeKey(row);
    return !(own && boughtUntil(own, row.date, false) >= cents) && [...linkedChargeRefs.keys()].some(key => boughtUntil(key, row.date, true) >= cents);
  };
  // The one rule for money that comes back (moneyBackReading, public/forecast-ledger-reading.js) needs to know which earlier purchases were made at the
  // shop a credit comes from. That is read here, where the names still are; Forecast gets the ids of those purchases, never a name. The same shop: the
  // same payee or, failing that, the same bank text, without store numbers, codes and words such as "refund". Where one payee stands before two different
  // names in the bank texts (a payment service), those are two shops. A credit in the bank's own words, a transfer, or money from a person is from no shop.
  // "Thank you" is the bank's own only when the text says nothing else: a shop may end its refund with it, and a card payment says "payment" as well.
  const PLAIN_WORDS = new Set(['POINT', 'SALE', 'PURCHASE', 'CARD', 'TRANSACTION', 'VISA', 'MASTERCARD', 'DEBIT', 'CREDIT', 'INTERAC', 'RETAIL', 'POS', 'REFUND', 'REFUNDS', 'RETURN', 'RETURNS',
    'RETURNED', 'ONLINE', 'WEB', 'THE']);
  const NO_SHOP = /\b(E ?-?(?:TRANSFER|TFR|TRF)S?|TFR|TRANSFERS?|DEPOSIT|PAYROLL|SALARY|WAGES|PAYOUT|NSF|STATEMENT CREDIT|CASH ?BACK)\b/, BANK_WORD = /\b(REWARDS?|REDEMPTION|PAYMENTS?|INTEREST)\b|^[^\p{L}\p{N}]*THANK YOU[^\p{L}\p{N}]*$/u;
  const filedPayment = Forecast.classifyCurrentPeriodTransaction.filedAsPayment;
  const shopWords = text => text.replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter(word => word.length > 2 && !/\d/.test(word) && !PLAIN_WORDS.has(word));
  const shopOf = row => {
    const texts = [row.displayedPayee, bankDescriptions.get(row.id) || row.originalMerchant].map(text => typeof text === 'string' ? text.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase() : '');
    return { texts, payee: shopWords(texts[0]), bank: shopWords(texts[1]) };
  };
  const sameWords = (a, b) => a.length > 0 && a.join(' ') === b.join(' '), within = (a, b) => a.length > 0 && a.every(word => b.includes(word));
  const sameShop = (a, b) => {
    if (sameWords(a.payee, b.payee)) {
      const beyond = shop => within(shop.payee, shop.bank) ? shop.bank.filter(word => !shop.payee.includes(word)) : [], [mine, other] = [beyond(a), beyond(b)];
      return !mine.length || !other.length || mine.some(word => other.includes(word));
    }
    return sameWords(a.bank, b.bank) && (!a.payee.length || !b.payee.length || within(a.payee, b.payee) || within(b.payee, a.payee));
  };
  const shopPurchases = txs.filter(row => row && row.amount > 0 && row.pending === false && row.id != null && !row.provedPayerReceipt && !isSplitParent(row) && !filedPayment(row)).map(row => ({ row, shop: shopOf(row),
    tagged: (linkHits.get(row.id) || []).some(link => Object.hasOwn(link, 'tagId')) }));
  // { never } for a credit no shop gave back, or the purchases before it at its shop.
  const moneyBackShop = row => {
    const shop = shopOf(row), word = shop.texts.map(text => BANK_WORD.exec(text)?.[0]).find(Boolean);
    if (shop.texts.some(text => NO_SHOP.test(text))) return { never: true, from: [] };
    if (filedPayment(row)) return { never: false, from: [] };
    // A shop may have such a word in its own name: then its purchases carry it too.
    const from = shopPurchases.filter(buy => buy.row.date <= row.date && sameShop(buy.shop, shop) && (!word || buy.shop.texts.some(text => text.includes(word))));
    return { never: !!word && !from.length, from };
  };
  const unassignedCashIds = Forecast.classifyCurrentPeriodTransaction.postedUnassignedCashIds(opts.plan, {
    ...classifyPacket, observationAsOf: asOf, cardMinimumOwnership: minimumOwnership.status,
  }, asOf);
  const otherIncomeReceipts = [];
  // A member is a distinct row: a header that names itself as its own parent is not evidence for itself.
  const groupParentsWithMemberRows = new Set(txs.filter(member => member && member.parentId != null
    && String(member.parentId) !== String(member.id)).map(member => String(member.parentId)));
  for (let index = 0; index < txs.length; index++) {
    let row = txs[index];
    if (!row) continue;
    const cls = Forecast.classifyCurrentPeriodTransaction(row, opts.plan, {
      packet: classifyPacket,
      currentPeriodActuals: classifyPacket,
    });
    const hits = row.provedPayerReceipt ? [] : (linkHits.get(row.id) || []);
    // Same date bound as the link hits above: Forecast refuses the whole
    // link publication for evidence dated after the observation.
    const ownPay = paidFromPay.get(row.id);
    const unlinkedRefundRefs = !hits.length && !ownPay && savingsLinkDate(row.date) && row.date <= asOf
      && !isSplitParent(row) && !isReplacedPending(row) && row.amount < 0 && !row.kindHint && row.isIncome !== true
      && row.excludeFromTotals !== true && !['transfer', 'internal-movement', 'card-payment', 'income'].includes(cls.kind)
      ? linkedChargeRefs.get(linkedChargeKey(row)) : null;
    const back = row.amount < 0 && cls.kind === 'refund' && row.isIncome !== true && !row.kindHint && row.isGroup !== true ? moneyBackShop(row) : null;
    if (back?.never && row.pending === false) row.moneyBackNever = true;
    if (back?.from.length) row.moneyBackFrom = back.from.map(buy => buy.row.id);
    if (!hits.length && !unlinkedRefundRefs && possibleGoalReturn(row, cls)) row.possibleGoalReturn = true;
    if (unlinkedRefundRefs) {
      row.linkedItemRefundUnresolved = true;
      savingsLinks.evidence.push({ transactionRef: row.id, date: row.date,
        linkRefs: [...unlinkedRefundRefs].sort(), direction: 'refund',
        state: 'unresolved', reason: 'refund-unlinked', occurrenceKey: null });
    }
    // A4b: a split parent whose children are in this packet is excluded, as
    // every consumer excludes it (skipSplitParent); the qualified children
    // decide. A pending row replaced by its unique posted successor (the
    // household's own pendingPostedDuplicate pairing) is not evidence; the
    // successor counts once. Ambiguous pairs and childless groups stay
    // unresolved, so their item stays Unknown.
    // JOB43: a skipped, tagged group header cannot supply settlement or Spent,
    // but it can identify a competing occurrence for a Savings cash movement.
    // Preserve only local refs for that ambiguity check, not a second charge.
    if (savingsLinks && hits.length && row.amount > 0 && isSplitParent(row) && !isReplacedPending(row)) {
      (savingsLinks.routeClaims ||= []).push({ transactionRef: row.id, date: row.date, linkRefs: hits.map(link => link.ref) });
    }
    if ((hits.length || ownPay) && !isSplitParent(row) && !isReplacedPending(row)) {
      // One resolution authority; category and tag agreeing is one link.
      const resolution = Forecast.savingsLinkTarget.resolve(hits.map(link => ({
        type: Object.hasOwn(link, 'categoryId') ? 'category' : 'tag', ...link.target })));
      // Signed: a classified refund nets against its item. Income, transfers
      // and other credits stay nonconsumption; zero is never evidence. A
      // debit in an income category is unconfirmed spending, never item
      // evidence: it stays nonconsumption here too.
      const refund = row.amount < 0 && cls.kind === 'refund' && cls.reason === 'refund' && !row.kindHint;
      let postingReason = null;
      if (!(row.amount > 0 || refund) || row.isIncome === true || row.currency !== 'cad' || row.excludeFromTotals
          || row.excludeFromBudget || row.isGroup && !taggedGroupLines.has(row.id) || txs.some(child => child.parentId === row.id)
          || row.representedBill || !(cls.householdSpending || cls.kind === 'savings-paid' || refund) || ['unmapped', 'external'].includes(cls.kind))
        postingReason = 'nonconsumption';
      else if (row.pendingPostedAmbiguous || row.pendingPostedDuplicate && row.pending === true) postingReason = 'replacement-unresolved';
      else if (!['posted', 'pending'].includes(row.savingsPostingEvidence)) postingReason = 'posting-unconfirmed';
      const reason = resolution.status === 'linked' ? postingReason : 'conflicting-links';
      // No creation-date or anchor cutoff: a pre-item purchase in the
      // covered history is evidence (blueprint section 3).
      // A from-pay row stands beside that evidence, never in it: only the goal's displayed Spent and list read it (Forecast, displaySpend).
      if (ownPay) (savingsLinks.fromPay ||= []).push({ transactionRef: row.id, date: row.date, linkRef: ownPay.ref,
        state: postingReason ? 'unresolved' : row.savingsPostingEvidence });
      else savingsLinks.evidence.push({ transactionRef: row.id, date: row.date,
        linkRefs: hits.map(link => link.ref), direction: row.amount < 0 ? 'refund' : 'charge',
        state: reason ? 'unresolved' : row.savingsPostingEvidence,
        reason, occurrenceKey: reason ? null : resolution.occurrenceKey,
        // Reuse the same posting and replacement judgment for the exact-tag
        // readout when the legacy target cannot establish settlement.
        ...(reason === 'conflicting-links' && !postingReason && hits.some(link => Object.hasOwn(link, 'tagId'))
          ? { tagPostingState: row.savingsPostingEvidence } : {}) });
    }
    // Receipt-only identity (display only): the one narrow exception to the redaction below. A row is projected only when
    // it is an income-flagged credit that Forecast's own positive Other income classification accepts (household cash or
    // reserve account, an inflow, not scheduled pay, a transfer, a card row, a refund or an expense credit). The projection
    // carries the row's id with the already-sanitized display name and first-line item description, nothing else; it never
    // rides on the transaction row, which is redacted exactly as before. Undecided or throwing means no identity.
    if (row.isIncome === true && Number(row.amount) < 0 && row.id != null) {
      const receiptEligible = Forecast.otherIncomeReceiptEligible(row, opts.plan,
        { packet: classifyPacket, currentPeriodActuals: classifyPacket }) === true;
      // Bounded here, per candidate: control characters removed, at most 61 characters, so one odd payee affects only itself.
      const boundedReceiptText = value => (typeof value === 'string'
        ? Array.from(value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()).slice(0, 61).join('').trim() : '');
      const receiptName = boundedReceiptText(row.displayedPayee);
      const receiptNote = boundedReceiptText(row.displayedNote);
      if (receiptEligible && (receiptName || receiptNote)) {
        otherIncomeReceipts.push({ id: String(row.id), ...(receiptName ? { name: receiptName } : {}),
          ...(receiptNote ? { note: receiptNote } : {}) });
      }
    }
    // A Savings-paid purchase is still listed on the Budget (Savings audit PR 1),
    // and so is a held outflow under To confirm (rank 18; it was listed as
    // Other spending before, so it keeps the same identity fields).
    // A row the Budget moves under Other spending (D6) shows only a closed
    // label, so it is redacted here even though its kind is a held outflow.
    if (unassignedCashIds.has(row.id) || (!Forecast.classifyCurrentPeriodTransaction.householdBudgetSupportingSpendEligible(cls)
        && cls.kind !== 'savings-paid' && cls.kind !== 'held-outflow')) {
      // Build the public shape directly. Deleting interior properties leaves
      // dictionary-mode rows for every subsequent validation and Forecast read.
      const { displayedPayee, originalMerchant, displayedNote, ...redacted } = row;
      // CORE1-r4 R4, B3: a purchase in a named household category that has no Budget row of its own (Health, Sport, ...)
      // is listed under Other spending (Forecast's non-calendar-category-spend residual: kind spend, household spending,
      // a debit). It keeps its displayed payee, exactly as a row in a mapped category does; apart from the bounded item
      // text below nothing else is kept (no original merchant, no other note, no bank description). Every other redacted row is unchanged.
      // The kept payee never changes how the row is classified: the row as published (payee, no merchant) must classify
      // exactly as the full row did, or the payee is removed as before.
      if (!unassignedCashIds.has(row.id) && cls.kind === 'spend' && cls.householdSpending === true && Number(row.amount) > 0
        && typeof displayedPayee === 'string' && displayedPayee) {
        const kept = Forecast.classifyCurrentPeriodTransaction({ ...redacted, displayedPayee }, opts.plan,
          { packet: classifyPacket, currentPeriodActuals: classifyPacket });
        if (kept && kept.kind === cls.kind && kept.categoryId === cls.categoryId && kept.atlasRow === cls.atlasRow
          && kept.householdSpending === true && kept.needsConfirmation === cls.needsConfirmation
          && kept.reason === cls.reason) redacted.displayedPayee = displayedPayee;
      }
      // CORE1-r4 R8 (L1): a debit on a card (revolving-credit) that the card's sheet lists as a charge (Forecast's kind bill or
      // savings item: a card-paid bill, a savings-tagged purchase) keeps its displayed payee, so the sheet names it instead of
      // "Card transaction". Exactly the B3 rule: the displayed payee only (no merchant, note or bank description), and only when
      // the row as published classifies exactly as the full row did. Every other redacted row is unchanged.
      else if (!unassignedCashIds.has(row.id) && row.accountRole === 'revolving-credit' && ['bill', 'savings-item'].includes(cls.kind)
        && Number(row.amount) > 0 && typeof displayedPayee === 'string' && displayedPayee) {
        const kept = Forecast.classifyCurrentPeriodTransaction({ ...redacted, displayedPayee }, opts.plan,
          { packet: classifyPacket, currentPeriodActuals: classifyPacket });
        if (kept && kept.kind === cls.kind && kept.categoryId === cls.categoryId && kept.atlasRow === cls.atlasRow
          && kept.householdSpending === cls.householdSpending && kept.needsConfirmation === cls.needsConfirmation
          && kept.reason === cls.reason) redacted.displayedPayee = displayedPayee;
      }
      // CORE1-r4 R10b (L1b): any other redacted row on a card (revolving-credit) whose ledger has a payee carries that payee for the
      // card's Credit sheet only, as cardSheetPayee: the displayed payee alone (never the merchant, a note or the bank description),
      // control characters removed, at most 60 characters. Display only: no classifier, matcher or figure reads this field; only
      // forecast-card-period.js names the card's published row from it. The card's interest charge is named by its closed label.
      if (!unassignedCashIds.has(row.id) && row.accountRole === 'revolving-credit' && cls.kind !== 'interest'
        && redacted.displayedPayee === undefined && typeof displayedPayee === 'string') {
        const sheetPayee = Array.from(displayedPayee.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim())
          .slice(0, 60).join('').trim();
        if (sheetPayee) redacted.cardSheetPayee = sheetPayee;
      }
      // #2739 (owner, Dale, 2026-12-29): a purchase a list shows says what was bought. The redacted kinds that are listed, the B3
      // purchase and the unassigned cash debit (Budget) and a purchase that pays a bill or a savings item (its card, the Bills
      // account), keep the bounded item text (displayedItemNote), never another note. Display only: no classifier reads it.
      if (displayedNote && Number(row.amount) > 0
        && (unassignedCashIds.has(row.id) || (cls.kind === 'spend' && cls.householdSpending === true) || ['bill', 'savings-item'].includes(cls.kind))) {
        redacted.displayedNote = displayedNote;
      }
      // Money back that Budget lists, in a category or as the return of one purchase (moneyBackExpected), says who sent it: its item
      // text, else the ledger's payee. Display only, in a
      // field no classifier reads. A group header without its members stays without a name (#2459, below).
      const refundName = cls.kind === 'refund' && Number(row.amount) < 0
        && !(row.isGroup === true && !groupParentsWithMemberRows.has(String(row.id)))
        && (Forecast.classifyCurrentPeriodTransaction.moneyBackExpected(row, classifyPacket, opts.plan)
          || Forecast.classifyCurrentPeriodTransaction.identifiedCategoryRefund(row, cls, opts.plan,
          { packet: classifyPacket, currentPeriodActuals: classifyPacket }))
        ? displayedNote || boundedDisplayText(typeof displayedPayee === 'string' ? displayedPayee.replace(/\s+/g, ' ').trim() : '') : '';
      if (refundName) redacted.refundName = refundName;
      // Only the exact authorized ledger note may supply this closed label.
      if (atmNoteIds.has(row.id) && unassignedCashIds.has(row.id)) redacted.unassignedCashAtm = true;
      // Forecast re-reads this row from the packet and a configured cancelled-service match needs a merchant.
      // Keep the plan's own configured key for that match (plan text, never ledger text), so removing the
      // ledger text never changes how the row is classified.
      if (unassignedCashIds.has(row.id)) {
        const service = Forecast.classifyCurrentPeriodTransaction.cancelledServiceForTransaction(row, opts.plan);
        const key = service && (service.merchantKeys || []).find(value => Forecast.classifyCurrentPeriodTransaction
          .cancelledServiceForTransaction({ ...row, originalMerchant: value }, opts.plan) === service);
        if (key) redacted.originalMerchant = key;
      }
      txs[index] = redacted;
      row = redacted;
      noteShop(row, index);
    }
    delete row.bankDescription;
    // Only a refund Forecast links to one named household category (#1234), the only refund the page lists
    // by name. A standalone refund prints only in the "Refunds not linked" total, so it keeps no bank text;
    // nor does any other credit, such as payroll, an e-transfer or an unclassified deposit.
    // #2459: a native group header (is_group / is_group_parent) with no member rows in this packet has no proved
    // purchase behind it, so Budget lists it as an unmatched credit and strips the source text. The packet is the
    // enforcement point: it never carries that text for such a header, pending or posted, whether the ledger
    // returned no members or only member references. A header with its member rows present and a standalone
    // named refund keep the existing rule.
    if (cls.kind === 'refund' && bankDescriptions.has(row.id)
      && !(row.isGroup === true && row.isLedgerGroup === true && !groupParentsWithMemberRows.has(String(row.id)))
      && Forecast.classifyCurrentPeriodTransaction.linkedCategoryRefund(row, cls, opts.plan,
        { packet: classifyPacket, currentPeriodActuals: classifyPacket })) row.bankDescription = bankDescriptions.get(row.id);
  }
  let coverageStart = window.startDate || null;
  let coverageThrough = window.endDate || null;
  if (!coverageStart || !coverageThrough) {
    for (const tx of txs) {
      if (!tx || !tx.date) continue;
      if (!coverageStart || tx.date < coverageStart) coverageStart = tx.date;
      if (!coverageThrough || tx.date > coverageThrough) coverageThrough = tx.date;
    }
  }
  const lastSyncedAt = lastSuccessfulSyncAt((opts && opts.accounts) || (report && report.accounts), mapDoc, report && report.fetchedAt);
  let lunchMoneyRecurring = sanitizedRecurringEvidence(opts.recurringItems,
    { identityRules: opts.recurringEvidenceRules || opts.identityRules, accountMap: mapDoc, existingLocalId, refused: opts.recurringRefused });
  // A block that fails its own structural check is replaced, so it can never
  // empty the packet's transactions below.
  if (lunchMoneyRecurring && !recurringEvidenceLooksSanitized(lunchMoneyRecurring)) {
    lunchMoneyRecurring = { source: 'provider-observe:lunchmoney', status: 'unavailable', reason: 'recurring-read-failed' };
  }
  let lunchMoneyBudgets = sanitizedBudgetEvidence(opts.lunchMoneyBudgets, opts.lunchMoneyCategories, opts.plan);
  if (lunchMoneyBudgets && !budgetEvidenceLooksSanitized(lunchMoneyBudgets)) {
    lunchMoneyBudgets = { source: 'provider-observe:lunchmoney', status: 'unavailable', reason: 'budget-read-failed' };
  }
  const sourceReceipts = salarySourceReceipts({ transactions: sourceTransactions, transactionWindow: window,
    accountMap: mapDoc, plan: opts.planForIdentity || opts.plan, asOf }, opts.identityRules);
  // The line's payment out of pay that is income already: read as the line's payment, by amount (estimated), for this reading only.
  for (const id of keptBackLinePayments({ transactions: sourceTransactions, transactionWindow: window,
    accountMap: mapDoc, plan: opts.planForIdentity || opts.plan,
    namesCard: tx => CARD_ISSUER_TEXTS.some(text => text.test(tx.originalName || '') || text.test(tx.payee || '')) }, opts.identityRules, sourceReceipts)) {
    const debit = txs.find(tx => tx && tx.id === existingLocalId(id));
    if (debit) Object.assign(debit, { cardPaymentNoteDestination: 'heloc', cardPaymentNoteByAmount: true, cardPaymentCreditPair: true, keptBackLinePayment: true });
  }
  const packet = {
    schema: 'atlas-current-period-actuals/v1',
    observationAsOf: asOf,
    coverageStart,
    coverageThrough,
    // The window bounds themselves, not only the coverage dates derived
    // from them: when the window is absent those dates fall back to the
    // transactions' own min/max, which manufactures bounds. Downstream
    // provenance checks (the outgoing e-transfer publication) read the
    // window from here; dates and booleans only, never raw descriptors.
    transactionWindow: {
      startDate: window.startDate || null,
      endDate: window.endDate || null,
      complete: window.complete === true ? true : window.complete === false ? false : null,
      hasMore: window.hasMore === true ? true : window.hasMore === false ? false : null,
      truncated: window.truncated === true,
    },
    pendingCoverage,
    transactionCoverage,
    ...(transactionCoverageCauses.length ? { transactionCoverageCauses } : {}),
    syncEvidence,
    ...(lastSyncedAt ? { lastSuccessfulSyncAt: lastSyncedAt } : {}),
    cardCoverageUnconfirmed,
    outgoingETransferUnconfirmed,
    cardCoverageRequired: ((mapDoc && mapDoc.mappings) || []).some(m => atlasAccountRole(m) === 'revolving-credit'),
    currencyUnconfirmed,
    savingsMovementUnconfirmed,
    savingsFetchCoverage: window.savingsFetchCoverage || { complete: false, startDate: null, endDate: null },
    paydayGapComplete: paydayGapCompleteFromEvidence({
      plan: opts.plan,
      ambiguousCashDates,
      asOf,
      window,
      transactions: txs,
      pendingCoverage,
      accountMap: mapDoc,
    }),
    ...(Object.keys(sourceReceipts).length ? { salarySourceReceipts: sourceReceipts } : {}),
    representedActuals,
    transactions: txs,
    cardMinimumOwnership: minimumOwnership.status,
    // What the card-minimum owner could not read: obligation label and a word, never an identity.
    ...(minimumOwnership.unreadable.length ? { cardMinimumUnreadable: minimumOwnership.unreadable } : {}),
    ...(savingsLinks ? { savingsLinks } : {}),
    ...(lunchMoneyRecurring ? { lunchMoneyRecurring } : {}),
    ...(lunchMoneyBudgets ? { lunchMoneyBudgets } : {}),
    ...(discovery.block ? { categoryDiscovery: discovery.block } : {}),
    // C1: present only when the sole coverage gap is dropped rows whose one
    // budget category is certain. Dates and category ids only: no amount,
    // payee, merchant or provider id.
    // #2433: see coverageOutsideBills above. One boolean, no account, row, date or amount.
    // The isolated purchase proof also establishes that every rejected
    // row is on a revolving card. Bills movements stay independently known.
    ...(coverageOutsideBills || syncEvidence.some(row => row.otherCardPurchasesOnly === true)
      ? { coverageOutsideBills: true } : {}),
    ...(coverageExceptCategories ? {
      coverageExceptCategories: true,
      droppedCategoryRows: droppedCategoryRows.map(row => ({ date: row.date, categoryId: row.categoryId, reason: row.reason })),
    } : {}),
  };
  linkAnnualFeeCredits(packet, collapsed, existingLocalId, opts.plan);
  let qualified = true;
  if (!currentPeriodActualsLooksSanitized(packet)) {
    qualified = false;
    for (const tx of txs) {
      markSavingsUnconfirmed({ canonical: { collection: 'cash', id: tx.atlasAccountId } },
        'transaction-evidence-sanitization-failed');
    }
    packet.transactions = [];
    delete packet.salarySourceReceipts;
    packet.representedActuals = representedActuals.map(row => ({
      id: row.id,
      date: row.date,
      actual: row.actual,
      postedOn: row.postedOn,
      transactionId: row.transactionId || undefined,
      settlementBasis: row.settlementBasis || undefined,
      pending: row.pending === true ? true : undefined,
    }));
    packet.transactionCoverage = 'incomplete';
    packet.transactionCoverageCauses = ['sanitization-failed'];
    delete packet.lunchMoneyRecurring;
    delete packet.lunchMoneyBudgets;
    delete packet.categoryDiscovery;
    delete packet.coverageExceptCategories;
    delete packet.coverageOutsideBills;
    delete packet.droppedCategoryRows;
    packet.paydayGapComplete = false;
  }
  // Use this pass's actual counters and predicates. Do not infer dropped rows
  // from differences in collection size: legitimate replacement also shrinks it.
  const diagnostics = {};
  const count = (code, value) => CoverageDiagnostics.merge(diagnostics, { [code]: value });
  for (const code of ['posted-duplicate', 'posted-duplicate-conflict']) {
    count(code, (report?.identityEvidence || []).filter(row => row?.transition === code).length);
  }
  count('sync-evidence-failed', syncEvidence.filter(row => row.reason === 'sync-status-failure').length);
  count('sync-evidence-invalid', syncEvidence.filter(row => row.reason === 'sync-field-unparseable').length);
  count('currency-unconfirmed', currencyUnconfirmed.length);
  count('cash-currency-unconfirmed', collapsed.filter(tx => tx
    && ['household-cash', 'household-reserve'].includes(sourceRole(tx))
    && droppedRowInCoverage(tx.date, window) && tx.currency !== 'cad').length);
  count('card-coverage-unconfirmed', cardCoverageUnconfirmed.length);
  count('dropped-row', diagnosticDroppedRows.size);
  count('unmapped-account', txs.filter(tx => tx?.accountRole === 'unmapped' && !completeGroupParent(tx)).length);
  count('posting-status-unconfirmed', inWindowCoverageRows.filter(tx => !['posted', 'pending'].includes(tx.savingsPostingEvidence)).length);
  count('split-unreconciled', splitUnreconciled ? 1 : 0);
  count('transactions-missing', collectionPresent ? 0 : 1);
  count('window-bounds-missing', !dateOnly(window.startDate) || !dateOnly(window.endDate) ? 1 : 0);
  count('window-completion-unproven', window.complete === true ? 0 : 1);
  count('window-truncated', window.truncated === true || window.complete === false || window.hasMore === true ? 1 : 0);
  count('pending-coverage-incomplete', pendingCoverage === 'complete' ? 0 : 1);
  count('sanitization-failed', qualified ? 0 : 1);
  try { opts.onCoverageDiagnostic?.(diagnostics); } catch (_) { /* Diagnostics cannot change the packet. */ }
  // One entry per receipt id: an id seen twice cannot be joined uniquely, so neither copy is projected.
  const receiptIds = new Map();
  for (const entry of otherIncomeReceipts) receiptIds.set(entry.id, (receiptIds.get(entry.id) || 0) + 1);
  const receiptProjection = qualified ? otherIncomeReceipts.filter(entry => receiptIds.get(entry.id) === 1) : [];
  return { packet, join, qualified, otherIncomeReceipts: receiptProjection };
}

// Deep copy of plain data for acquisition ownership: arrays and plain
// objects are rebuilt, primitives (including undefined) pass through, and
// anything else — functions, class instances, Maps, cycles — is rejected
// so an acquisition never aliases a caller-owned graph it cannot own.
function cloneOwnedPlainData(value, seen) {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
      throw new Error('settlement crosswalk acquisition requires plain data');
    }
    return value;
  }
  if (seen.has(value)) throw new Error('settlement crosswalk acquisition requires acyclic data');
  if (Array.isArray(value)) {
    seen.add(value);
    const copy = value.map(item => cloneOwnedPlainData(item, seen));
    seen.delete(value);
    return copy;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new Error('settlement crosswalk acquisition requires plain data');
  }
  seen.add(value);
  const copy = {};
  for (const key of Object.keys(value)) copy[key] = cloneOwnedPlainData(value[key], seen);
  seen.delete(value);
  return copy;
}

// ATLAS-080 — the production same-pass crosswalk exporter (addendum
// section A.8). Takes already-supplied observe() input ({ provider,
// payload, data, accountMap, ... }) and runs ONE incumbent observation /
// sanitization execution, returning the owned coherent acquisition
// { packet, join, plan, map } of that single pass for the settlement
// resolver. It has no production caller, performs no fetch, persistence
// or activation, and observe()'s own outputs are untouched. Returns null
// — no usable acquisition — when the pass's final sanitation check fails
// or the captured provenance fails integrity validation (a missing or
// malformed tuple component, an orphan entry, or an emitted row without
// provenance). Input conditions observe() itself rejects (unsupported
// provider, missing map, untrustworthy transaction id) keep observe()'s
// incumbent failure behaviour.
function acquireSettlementCrosswalk(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const capture = {};
  observeCore(input, capture);
  return settlementAcquisitionFromCapture(input, capture);
}

// The paired private entry for the refresh acquisition composition:
// ONE observeCore execution returns both the incumbent report and the
// same-pass acquisition validated from that execution's own capture, so
// a consumer can qualify the report and use the acquisition without a
// second observation/sanitization. observe()'s outputs are untouched
// (this entry returns the very object observeCore produced), and the
// acquisition is exactly what acquireSettlementCrosswalk returns for
// the same input. Input observe() itself rejects keeps observe()'s
// incumbent failure behaviour; a non-object input yields nulls.
function observeWithSettlementCrosswalk(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { report: null, acquisition: null };
  }
  const capture = {};
  const report = observeCore(input, capture);
  return { report, acquisition: settlementAcquisitionFromCapture(input, capture) };
}

// Validates one executed pass's capture and builds the owned
// acquisition from it, or returns null when the pass did not qualify
// or the captured provenance fails integrity validation.
function settlementAcquisitionFromCapture(input, capture) {
  if (capture.qualified !== true || !Array.isArray(capture.join)) return null;
  const packet = capture.packet;
  if (!packet || !Array.isArray(packet.transactions)) return null;
  const rowIds = new Set();
  for (const row of packet.transactions) {
    if (!row || typeof row.id !== 'string' || row.id === '') return null;
    rowIds.add(row.id);
  }
  // Integrity validation with structural tuple identity (nested Maps,
  // never a delimited string): malformed components and orphan entries
  // fail closed; exact duplicate tuples from the incumbent string/number
  // identity merge are recorded once.
  const join = [];
  const byLocalId = new Map();
  for (const entry of capture.join) {
    if (!entry || typeof entry.localId !== 'string' || entry.localId === ''
      || typeof entry.providerAccountId !== 'string' || entry.providerAccountId === ''
      || typeof entry.transactionId !== 'string' || entry.transactionId === '') return null;
    if (!rowIds.has(entry.localId)) return null;
    let byAccount = byLocalId.get(entry.localId);
    if (!byAccount) {
      byAccount = new Map();
      byLocalId.set(entry.localId, byAccount);
    }
    let seenTransactions = byAccount.get(entry.providerAccountId);
    if (!seenTransactions) {
      seenTransactions = new Set();
      byAccount.set(entry.providerAccountId, seenTransactions);
    }
    if (seenTransactions.has(entry.transactionId)) continue;
    seenTransactions.add(entry.transactionId);
    join.push({
      localId: entry.localId,
      providerAccountId: entry.providerAccountId,
      transactionId: entry.transactionId,
    });
  }
  const joinedIds = new Set(join.map(entry => entry.localId));
  for (const id of rowIds) {
    if (!joinedIds.has(id)) return null;
  }
  let packetCopy;
  let planCopy;
  let mapCopy;
  try {
    packetCopy = cloneOwnedPlainData(packet, new Set());
    planCopy = input.data && input.data.plan != null
      ? cloneOwnedPlainData(input.data.plan, new Set()) : null;
    mapCopy = cloneOwnedPlainData(input.accountMap, new Set());
  } catch {
    return null;
  }
  return { packet: packetCopy, join, plan: planCopy, map: mapCopy };
}

function loadIdentity(file) {
  if (!file || !fs.existsSync(file)) return { rules: [], billPaymentPayees: [] };
  return loadJson(file);
}

// The in-process receipt candidate list (display names and item notes, before it is scoped to counted receipts) never
// leaves the process: the command-line report prints without it.
function withoutReceiptCandidates(report) {
  if (!report || typeof report !== 'object' || !(Object.hasOwn(report, 'otherIncomeReceipts') || report.billPieces)) return report;
  const { otherIncomeReceipts: _candidates, billPieces: _private, ...printable } = report;
  return printable;
}
async function run(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(
      'Usage: node scripts/provider-observe.js --provider lunchmoney --fixture <file>\n'
      + '       node scripts/provider-observe.js --provider lunchmoney --live [--mode current-state|reconcile] [--history-days N]\n'
      + '       [--identity-proof | --receipt | --reconciliation-receipt]\n'
    );
    return 0;
  }
  if (args.provider !== 'lunchmoney') fail('Only --provider lunchmoney is implemented in this spike.');
  if (args.live && args.fixture) fail('Use either --fixture or --live, not both.');
  if (!args.live && !args.fixture) fail('Pass --fixture <file> or --live.');
  if ([args.identityProof, args.receipt, args.reconciliationReceipt].filter(Boolean).length > 1) {
    fail('Use only one of --identity-proof, --receipt, or --reconciliation-receipt.');
  }
  if (args.mode && args.mode !== 'current-state' && args.mode !== 'reconcile') {
    fail('Mode must be current-state or reconcile.');
  }
  const data = loadJson(args.data);
  const accountMap = loadJson(resolveMapPath(args));
  if (args.live) {
    await resolveLiveToken();
    assertLiveMap(accountMap, { data });
  }
  const identity = loadIdentity(DEFAULT_IDENTITY);
  const now = new Date().toISOString();
  let historyDays = historyDaysFromArgs(args);
  if (args.live && args.historyDays == null && args.mode !== 'reconcile') {
    historyDays = postedHistoryDaysForCarriedSettlement({
      now,
      plan: data.plan,
      debts: data.debts,
      identity,
      savingsLinks: accountMap && accountMap.savingsLinks && accountMap.savingsLinks.links,
    });
  }
  let payload;
  if (args.live) {
    payload = await fetchLunchMoneyLive(
      await resolveLiveToken(),
      now,
      historyDays
    );
  } else {
    payload = loadJson(args.fixture);
  }
  const report = observe({
    provider: 'lunchmoney',
    payload,
    accountMap,
    data,
    identity,
    fetchedAt: payload.fetchedAt,
  });
  const printed = args.reconciliationReceipt
    ? report.obligationReconciliationReceipt
    : (args.receipt
      ? report.observationReceipt
      : (args.identityProof ? report.identityProof : withoutReceiptCandidates(report)));
  process.stdout.write(JSON.stringify(printed, null, 2) + '\n');
  return 0;
}

const api = {
  cardCoverageReference,
  TOKEN_ENV,
  MAP_JSON_ENV,
  MAP_PATH_ENV,
  API_BASE_ENV,
  LIVE_MAP_SCHEMA,
  RECEIPT_SCHEMA,
  RECONCILIATION_RECEIPT_SCHEMA,
  REQUEST_TIMEOUT_MS,
  LIVE_BASE,
  DEFAULT_MAP,
  LOCAL_MAP,
  FIXTURE_MAP,
  DEFAULT_IDENTITY,
  CURRENT_STATE_HISTORY_DAYS,
  RECONCILE_HISTORY_DAYS,
  OPENING_HISTORY_DAYS,
  BILL_PAYMENT_PENDING_DAYS,
  PENDING_COVERAGE_BASIS,
  PENDING_COVERAGE_REQUIRED_EVIDENCE,
  REQUIRED_LIVE_CASH_IDS,
  EXTERNAL_LIVE_ROLE,
  parseArgs,
  historyDaysFromArgs,
  postedHistoryDaysForCarriedSettlement,
  withEarlierBenefitDeposits,
  withEarlierGroupMembers,
  resolveMapPath,
  lunchMoneyApiBase,
  loadLiveAccountMap,
  assertLiveMap,
  mappingFor,
  lunchMoneyTransactionsUrl,
  lunchMoneyPendingUniverseUrl,
  fetchLunchMoneyTransactionsPaged,
  classifyPendingCoverage,
  lunchMoneyDebitAmount,
  calendarDaysBetween,
  isBillOrPaymentTransaction,
  pendingForecastTreatment,
  collapseByProviderTransactionId,
  pendingObservationsFromTransactions,
  inferredCardState,
  representedEventHitGroups,
  representedEventCandidates,
  transactionIsTransfer,
  uniqueTransferCounterpart,
  countTransferCounterparts,
  ruleHasIdentity,
  ruleMatchesTransactionIdentity,
  duplicatedRuleCategoryIds,
  stampIdentityDescriptors,
  ruleEarlyPayLookaheadDays,
  openingAsOfFromData,
  classifyRepresentedCandidate,
  postingObservationFromCandidate,
  sameDayDiscrepancies,
  observationIdentityKey,
  identityFingerprint,
  identityProofLooksSanitized,
  compareIdentityFingerprints,
  postedWindowIsComplete,
  pendingCoverageIsComplete,
  observationReceiptLooksSanitized,
  observationFingerprintFromParts,
  observationFingerprintDigest,
  householdDateFromProviderEvidence,
  householdFinancialDate,
  observationReceipt,
  sanitizedEvidenceFingerprint,
  reconciliationReceiptLooksSanitized,
  reconciliationReceipt,
  normalizeLunchMoneyAccount,
  billVerifiedMarker,
  billPaidNoteNames,
  __ruleAccountAccepts: ruleAccountAccepts,
  __aboveRangeTiedBillDebit: aboveRangeTiedBillDebit,
  postedBalanceEvidenceInstant,
  cashBalanceEvidenceInstant,
  genericAccountEvidenceInstant,
  loanBalanceEvidenceInstant,
  savingsCashRequired,
  normalizeLunchMoneyTransaction,
  collectLunchMoneyAccounts,
  normalizeLunchMoneyPayload,
  observationsFromMappedAccount,
  spendableCashFromObservations,
  sanitizedCurrentPeriodActuals,
  acquireSettlementCrosswalk,
  observeWithSettlementCrosswalk,
  paydayGapCompleteFromEvidence,
  currentPeriodActualsLooksSanitized,
  recurringBillSchedules,
  RECURRING_AMOUNT_EXCLUDED_BILL_IDS,
  applyRecurringAmount,
  recurringBillScheduleReview,
  derivedAmountFixedBills,
  billPaymentHistory,
  AMOUNT_HISTORY_DAYS,
  BUDGET_READ_LOOKBACK_DAYS,
  BUDGET_READ_LOOKAHEAD_DAYS,
  recurringItemAmounts,
  applyRecurringSchedule,
  applyRecurringObligationSchedule,
  RECURRING_OBLIGATION_FIELDS,
  RECURRING_REFUSAL_CODES,
  sanitizedRecurringEvidence,
  RECURRING_UNNAMED_ROLES,
  RECURRING_TIMING_FIELDS,
  RECURRING_CUTOVER_FIELDS,
  transactionLooksSanitized,
  DISPLAYED_NOTE_PREFIXES,
  DISPLAYED_NOTE_MAX_CHARS,
  displayedItemNote,
  observe,
  fetchLunchMoneyLive,
  liveParallelReads,
  sanitizedBudgetEvidence,
  budgetEvidenceLooksSanitized,
  resolveLiveToken,
  resolveLiveCredential,
  run,
};

if (require.main === module) {
  run(process.argv.slice(2)).then((code) => {
    process.exit(code);
  }).catch((err) => {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  });
} else {
  module.exports = api;
}
