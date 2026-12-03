'use strict';

const { createHash, randomUUID } = require('node:crypto');
const z = require('zod/v4');
const { exact, opaque, normalizeRecord, KINDS } = require('./record-evidence-store');

const SCOPE = 'atlas.evidence.record';
const TOOL = 'record_evidence';
const TTL = 5 * 60 * 1000;
const tools = new WeakSet();
const errors = new Set(['record-evidence-invalid', 'record-evidence-grant-unavailable',
  'record-evidence-confirmation-required', 'record-evidence-preview-unavailable', 'record-evidence-busy',
  'record-evidence-operation-conflict', 'record-evidence-revision-conflict',
  'record-evidence-commit-uncertain', 'record-evidence-read-unavailable']);

function fail(reason) { throw new Error(reason); }

function validRequest(args) {
  if (!args || typeof args !== 'object') return false;
  const action = Object.getOwnPropertyDescriptor(args, 'action')?.value;
  if (action === 'apply' || action === 'receipt') return exact(args, ['action', 'operationId']) && opaque(args.operationId);
  if (action !== 'prepare' || !exact(args, ['action', 'record'], ['eventId', 'expectedRevision'])) return false;
  if (Object.hasOwn(args, 'eventId') || Object.hasOwn(args, 'expectedRevision')) {
    if (!opaque(args.eventId) || !Number.isInteger(args.expectedRevision)
        || args.expectedRevision < 1 || args.expectedRevision >= 2147483647) return false;
  }
  try { normalizeRecord(args.record); return true; } catch { return false; }
}

// SDK parse errors may repeat invalid property names. Replace only malformed
// D9 calls with a fixed, incomplete prepare that the handler will refuse.
function safeBody(body) {
  function safe(message) {
    if (message?.method !== 'tools/call' || message.params?.name !== TOOL || validRequest(message.params.arguments)) return message;
    return { ...message, params: { ...message.params, arguments: { action: 'prepare' } } };
  }
  return Array.isArray(body) ? body.map(safe) : safe(body);
}

function eligible(command) {
  const { record, expectedRevision } = command;
  if (expectedRevision !== 0 || record.confidence !== 'high' || !record.note) return false;
  return record.sourceKind !== 'invoice' || (record.kind === 'purchase' && record.note === 'completed-purchase');
}

// Production supplies no handle. A future authority provider must serialize
// grant revocation with this callback through the append. Confirmation is read
// from owner-controlled state; no tool argument or preview token grants it.
function createRecordEvidenceTool({ enabled = false, binding, store, withGrant, readConfirmation, now = Date.now } = {}) {
  if (enabled !== true) return null;
  if (!exact(binding, ['principal', 'clientId', 'resource', 'callerRef']) || !opaque(binding.callerRef)
      || ![binding.principal, binding.clientId, binding.resource].every(s => typeof s === 'string' && s.trim().length)
      || binding.clientId === 'oauth-client' || store?.callerRef !== binding.callerRef
      || !['prepare', 'append', 'readReceipt'].every(name => typeof store[name] === 'function')
      || typeof withGrant !== 'function' || typeof readConfirmation !== 'function' || typeof now !== 'function') {
    fail('record-evidence-unconfigured');
  }
  const owner = Object.freeze({ ...binding });
  const previews = new Map();

  function permits(auth) {
    return auth?.principal === owner.principal && auth.clientId === owner.clientId && auth.resource === owner.resource
      && auth.evidenceCaller === owner.callerRef && Array.isArray(auth.scopes)
      && auth.scopes.includes('atlas.current.read') && auth.scopes.includes(SCOPE);
  }

  function validGrant(grant) {
    return grant?.active === true && opaque(grant.id) && grant.scope === SCOPE
      && grant.callerRef === owner.callerRef && grant.principal === owner.principal
      && grant.clientId === owner.clientId && grant.resource === owner.resource
      && Number.isSafeInteger(grant.expiresAt) && grant.expiresAt > now()
      && typeof grant.automatic === 'boolean' && Array.isArray(grant.kinds) && grant.kinds.length > 0
      && grant.kinds.every(kind => KINDS.includes(kind));
  }

  function prepare(args, grant) {
    if (!grant.kinds.includes(args.record.kind)) fail('record-evidence-grant-unavailable');
    const command = store.prepare({ eventId: args.eventId ?? randomUUID(), operationId: randomUUID(),
      expectedRevision: args.expectedRevision ?? 0, record: args.record });
    const expiresAt = Math.min(now() + TTL, grant.expiresAt);
    for (const [id, entry] of previews) if (entry.expiresAt <= now()) previews.delete(id);
    if (previews.size >= 128) fail('record-evidence-busy');
    const digest = createHash('sha256').update(JSON.stringify([owner.callerRef, grant.id, command, expiresAt])).digest('hex');
    previews.set(command.operationId, { command, digest, expiresAt, grantId: grant.id, uncertain: false });
    setTimeout(() => previews.delete(command.operationId), Math.max(0, expiresAt - now())).unref();
    return { status: 'prepared', ...command, record: { ...command.record }, expiresAt,
      confirmationRequired: !(grant.automatic && eligible(command)), digest };
  }

  async function apply(operationId, grant) {
    const entry = previews.get(operationId);
    if (!entry || entry.expiresAt <= now() || entry.grantId !== grant.id
        || !grant.kinds.includes(entry.command.record.kind)) fail('record-evidence-preview-unavailable');
    if (!(grant.automatic && eligible(entry.command))) {
      const expected = { callerRef: owner.callerRef, grantId: grant.id, operationId, digest: entry.digest };
      const decision = await readConfirmation(expected);
      if (decision?.approved !== true || !Object.entries(expected).every(([k, v]) => decision[k] === v)
          || !Number.isSafeInteger(decision.expiresAt) || decision.expiresAt <= now()) fail('record-evidence-confirmation-required');
    }
    if (entry.expiresAt <= now() || !validGrant(grant)) fail('record-evidence-preview-unavailable');
    if (entry.uncertain) fail('record-evidence-commit-uncertain');
    // Identical in-flight applies share one attempt. An uncertain result can
    // only be recovered through receipt lookup, including after a restart.
    entry.pending ??= store.append(entry.command, grant.kinds)
      .then(receipt => ({ status: 'recorded', receipt }))
      .catch(error => {
        if (error.code === 'record-evidence-commit-uncertain') entry.uncertain = true;
        throw error;
      }).finally(() => { entry.pending = null; });
    return entry.pending;
  }

  async function invoke(args, auth) {
    try {
      if (!permits(auth)) fail('record-evidence-grant-unavailable');
      if (!validRequest(args)) fail('record-evidence-invalid');
      const request = args.action === 'prepare' ? { ...args, record: normalizeRecord(args.record) } : { ...args };
      let outcome;
      // Only our callback can produce a response. An unavailable authority
      // provider or a callback it declines to run cannot return private data.
      await withGrant(owner, async grant => {
        if (!validGrant(grant)) fail('record-evidence-grant-unavailable');
        if (request.action === 'prepare') outcome = prepare(request, grant);
        else if (request.action === 'apply') outcome = await apply(request.operationId, grant);
        else {
          const receipt = await store.readReceipt(request.operationId, grant.kinds);
          outcome = receipt ? { status: 'recorded', receipt } : { status: 'no-receipt' };
        }
      });
      if (!outcome) fail('record-evidence-grant-unavailable');
      return outcome;
    } catch (error) {
      return { status: 'unavailable', reason: errors.has(error?.message) ? error.message : 'record-evidence-grant-unavailable' };
    }
  }
  const tool = Object.freeze({ permits, invoke });
  tools.add(tool);
  return tool;
}

function available(tool, auth) { return tools.has(tool) && tool.permits(auth); }

function register(server, tool, auth) {
  if (!available(tool, auth)) return;
  server.registerTool(TOOL, {
    title: 'Record evidence',
    description: 'Prepare an exact private purchase, bill payment or named-card repayment. Apply only by its operationId. Use receipt after an uncertain write. A correction requires eventId, expectedRevision and exact owner confirmation.',
    inputSchema: z.strictObject({ action: z.enum(['prepare', 'apply', 'receipt']), eventId: z.string().optional(),
      expectedRevision: z.number().int().optional(), operationId: z.string().optional(),
      record: z.strictObject({ kind: z.enum(KINDS), targetRef: z.string(), amountCents: z.number().int(),
        currency: z.literal('CAD'), date: z.string(), description: z.string(), sourceKind: z.string(),
        confidence: z.string(), note: z.string().optional() }).optional() }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['atlas.current.read', SCOPE] }] },
  }, async args => {
    const result = await tool.invoke(args, auth);
    return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result,
      isError: result.status === 'unavailable' };
  });
}

module.exports = { SCOPE, createRecordEvidenceTool, available, register, safeBody };
