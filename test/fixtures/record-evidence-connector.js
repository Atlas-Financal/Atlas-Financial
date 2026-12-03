'use strict';

// The registered MCP tool, the existing JWT verifier and step-up middleware
// run against a loopback listener. Signing keys exist only for this fixture.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const jose = require('jose');
const Mcp = require('../../scripts/assistant-mcp');
const OAuth = require('../../scripts/assistant-oauth');
const Evidence = require('../../scripts/record-evidence-tool');

async function proveConnector(store, record) {
  const config = OAuth.readConfig({ ATLAS_MCP_RESOURCE_URL: 'https://example.invalid/assistant/mcp',
    ATLAS_OAUTH_ISSUER: 'https://issuer.example.invalid', ATLAS_OAUTH_JWKS_URI: 'https://issuer.example.invalid/keys' });
  const binding = { callerRef: store.callerRef, principal: 'fixture-owner', clientId: 'fixture-client', resource: config.resource.href };
  let clock = Date.now(), decision = null, calls = 0, active = null, loseAck = false, attempts = 0;
  let grant = { ...binding, id: randomUUID(), scope: Evidence.SCOPE, active: true, automatic: true,
    kinds: ['purchase', 'bill-payment', 'card-repayment'], expiresAt: clock + 3600000 };
  const proof = { enabled: true, binding, store: { ...store, async append(...args) {
    attempts++;
    const receipt = await store.append(...args);
    if (loseAck) throw Object.assign(Error('record-evidence-commit-uncertain'), { code: 'record-evidence-commit-uncertain' });
    return receipt;
  } },
    withGrant: async (bound, work) => { calls++; assert.deepEqual(bound, binding); return work(grant); },
    readConfirmation: async () => decision, now: () => clock };
  assert.equal(Evidence.createRecordEvidenceTool(), null);
  assert.throws(() => Evidence.createRecordEvidenceTool({ ...proof, binding: { ...binding, callerRef: randomUUID() } }),
    /record-evidence-unconfigured/);
  const tool = Evidence.createRecordEvidenceTool(proof);
  const keys = await jose.generateKeyPair('ES256');
  async function token(change = {}) {
    const payload = { sub: binding.principal, client_id: binding.clientId, atlas_evidence_caller: binding.callerRef,
      scope: [Mcp.REQUIRED_SCOPE, Evidence.SCOPE].join(' '), ...change };
    return new jose.SignJWT(payload).setProtectedHeader({ alg: 'ES256' }).setIssuer(config.issuer)
      .setAudience(config.resource.href).setExpirationTime('5m').sign(keys.privateKey);
  }
  const permitted = await token();
  const app = express();
  app.post('/assistant/mcp', OAuth.createBearerMiddleware(config, { jose, jwks: keys.publicKey }),
    express.json({ limit: '32kb', inflate: false }), OAuth.createWriteStepUp(config), (req, res) => {
      Mcp.handleHttp(req, res, { getPacket: () => { throw Error('packet was accessed'); }, recordEvidence: active,
        // handleHttp must always derive identity from req.auth, regardless of options.
        auth: { ...binding, evidenceCaller: binding.callerRef, scopes: [Mcp.REQUIRED_SCOPE, Evidence.SCOPE] },
      }).catch(() => { if (!res.headersSent) res.status(500).end(); });
    });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let sequence = 0;
  function envelope(method, params) { return { jsonrpc: '2.0', id: ++sequence, method, params }; }
  function callMessage(args) { return envelope('tools/call', { name: 'record_evidence', arguments: args }); }
  async function send(body, bearer = permitted) {
    const reply = await fetch('http://127.0.0.1:' + server.address().port + '/assistant/mcp', { method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + bearer },
      body: JSON.stringify(body) });
    assert.equal(reply.status, 200);
    return reply.json();
  }
  async function call(args, bearer) { return (await send(callMessage(args), bearer)).result; }
  async function discover(bearer) { return (await send(envelope('tools/list', {}), bearer)).result.tools.map(t => t.name); }
  const content = result => result.structuredContent;
  const denied = (result, reason) => { assert.equal(result.isError, true); assert.equal(content(result).reason, reason); };
  try {
    assert.ok(!(await discover()).includes('record_evidence'));
    assert.equal((await call({ action: 'prepare', record })).isError, true);
    active = tool;
    for (const claims of [{ scope: Mcp.REQUIRED_SCOPE }, { scope: Mcp.REQUIRED_SCOPE + ' atlas.transactions.write' },
      { sub: 'fixture-other' }, { client_id: 'fixture-other' }, { atlas_evidence_caller: undefined },
      { atlas_evidence_caller: randomUUID() }, { client_id: undefined }, { azp: 'fixture-other' }]) {
      const wrong = await token(claims);
      assert.ok(!(await discover(wrong)).includes('record_evidence'));
      assert.equal((await call({ action: 'prepare', record }, wrong)).isError, true);
    }
    assert.equal(calls, 0);
    assert.ok((await discover()).includes('record_evidence'));
    assert.equal(OAuth.protectedResourceMetadata(config).scopes_supported.includes(Evidence.SCOPE), false);

    // Reject even unsafe *keys* privately, before SDK validation diagnostics.
    const raw = 'private-fixture@example.invalid';
    const batch = await send([callMessage({ action: 'prepare', record: { ...record, [raw]: raw } }),
      callMessage({ action: 'prepare', record, [raw]: raw }), envelope('ping', {})]);
    assert.ok(!JSON.stringify(batch).includes(raw));
    for (const msg of batch.slice(0, 2)) denied(msg.result, 'record-evidence-invalid');
    assert.deepEqual(batch[2].result, {});
    assert.equal(calls, 0);
    const create = () => call({ action: 'prepare', record });
    for (const fields of [{ active: false }, { expiresAt: clock }, { scope: 'atlas.transactions.write' },
      { callerRef: randomUUID() }, { clientId: 'fixture-other' }, { principal: 'fixture-other' },
      { resource: 'https://other.example.invalid' }, { kinds: ['bill-payment'] }]) {
      const previous = grant;
      grant = { ...grant, ...fields };
      denied(await create(), 'record-evidence-grant-unavailable');
      grant = previous;
    }
    active = Evidence.createRecordEvidenceTool({ ...proof, withGrant: async () => ({ private: 'ignored' }) });
    denied(await create(), 'record-evidence-grant-unavailable');
    active = tool;
    const preview = content(await create());
    assert.equal(preview.status, 'prepared');
    assert.equal(preview.confirmationRequired, false);
    assert.deepEqual(preview.record, record);
    assert.equal(await store.readReceipt(preview.operationId), null);
    const apply = id => call({ action: 'apply', operationId: id });
    const lookup = id => call({ action: 'receipt', operationId: id });
    for (const extra of [{ confirmed: true }, { record: { ...record, amountCents: 1 } }, { callerRef: binding.callerRef }]) {
      denied(await call({ action: 'apply', operationId: preview.operationId, ...extra }), 'record-evidence-invalid');
    }
    grant.active = false;
    denied(await apply(preview.operationId), 'record-evidence-grant-unavailable');
    grant.active = true;
    assert.equal(content(await lookup(preview.operationId)).status, 'no-receipt');
    const result = content(await apply(preview.operationId));
    assert.equal(result.status, 'recorded');
    assert.equal(result.receipt.eventId, preview.eventId);
    assert.equal(result.receipt.revision, 1);
    assert.deepEqual(content(await apply(preview.operationId)), result);
    assert.deepEqual(content(await lookup(preview.operationId)), result);
    grant.kinds = ['card-repayment'];
    assert.equal(content(await lookup(preview.operationId)).status, 'no-receipt');
    grant.kinds = ['purchase', 'bill-payment', 'card-repayment'];

    const correction = content(await call({ action: 'prepare', eventId: preview.eventId, expectedRevision: 1,
      record: { ...record, amountCents: record.amountCents + 3 } }));
    assert.equal(correction.confirmationRequired, true);
    denied(await apply(correction.operationId), 'record-evidence-confirmation-required');
    const exact = { approved: true, callerRef: binding.callerRef, grantId: grant.id,
      operationId: correction.operationId, digest: correction.digest, expiresAt: correction.expiresAt };
    for (const wrong of [{ digest: preview.digest }, { callerRef: randomUUID() }, { grantId: randomUUID() },
      { approved: false }, { expiresAt: clock }, { operationId: randomUUID() }]) {
      decision = { ...exact, ...wrong };
      denied(await apply(correction.operationId), 'record-evidence-confirmation-required');
    }
    assert.equal(await store.readReceipt(correction.operationId), null);
    decision = exact;
    assert.equal(content(await apply(correction.operationId)).receipt.revision, 2);

    const uncertain = content(await call({ action: 'prepare', record: { ...record, confidence: 'low' } }));
    assert.equal(uncertain.confirmationRequired, true);
    denied(await apply(uncertain.operationId), 'record-evidence-confirmation-required');
    grant.automatic = false;
    assert.equal(content(await create()).confirmationRequired, true);
    grant.automatic = true;
    const interrupted = content(await create());
    const beforeAttempts = attempts;
    loseAck = true;
    denied(await apply(interrupted.operationId), 'record-evidence-commit-uncertain');
    loseAck = false;
    denied(await apply(interrupted.operationId), 'record-evidence-commit-uncertain');
    assert.equal(attempts, beforeAttempts + 1);
    assert.equal(content(await lookup(interrupted.operationId)).receipt.eventId, interrupted.eventId);
    const fresh = content(await create());
    grant = { ...grant, id: randomUUID() };
    denied(await apply(fresh.operationId), 'record-evidence-preview-unavailable');
    const expiring = content(await create());
    clock = expiring.expiresAt;
    denied(await apply(expiring.operationId), 'record-evidence-preview-unavailable');
    active = Evidence.createRecordEvidenceTool(proof);
    denied(await apply(expiring.operationId), 'record-evidence-preview-unavailable');
    assert.deepEqual(content(await lookup(preview.operationId)), result);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

module.exports = { proveConnector };
