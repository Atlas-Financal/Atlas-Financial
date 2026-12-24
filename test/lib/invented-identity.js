'use strict';
// The registered simulator gate forbids reading the household's transaction-identity file, and the shared card fixtures read it as
// their default. This loads such a fixture with an invented, empty identity in its place and leaves the module cache as it was found,
// so any other loader still meets the gate's guard. Invented data only.
const IDENTITY = Object.freeze({ schema: 'atlas-provider-transaction-identity/v1', rules: [], billPaymentPayees: [] });
const REGISTRY = require.resolve('../../docs/connectivity/transaction-identity.json');
const FIXTURES = ['card-backfill-data', 'card-coverage-aggregate-world', 'card-purchase-coverage-data']
  .map(name => require.resolve('../fixtures/' + name));

function loadWithInventedIdentity(name) {
  const file = require.resolve('../fixtures/' + name), modules = [REGISTRY, ...FIXTURES];
  const prior = modules.map(id => require.cache[id]);
  modules.forEach(id => { delete require.cache[id]; });
  require.cache[REGISTRY] = { id: REGISTRY, loaded: true, exports: structuredClone(IDENTITY) };
  try { return require(file); }
  finally { modules.forEach((id, i) => { if (prior[i]) require.cache[id] = prior[i]; else delete require.cache[id]; }); }
}

module.exports = { IDENTITY, loadWithInventedIdentity };
