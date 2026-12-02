'use strict';
/* Forecast module registry (A3 step 6a). Wiring only, no figure logic.

   Forecast and each of its modules register their exports here by name. A
   module's factory receives `lookup`, an object that resolves each name the
   factory destructures when the factory reads it, so a module that needs one
   more registered helper names it in its own parameter list and nothing in
   public/forecast.js changes. Forecast's public object is assembled from the
   names registered as public.

   Every value is read through its getter at the moment it is looked up, never
   copied earlier, so a module sees exactly the binding Forecast holds at that
   point. An unknown or twice-registered name throws: a wiring mistake fails
   loudly instead of passing `undefined` to the engine. */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports && typeof require === 'function') module.exports = factory();
  else root.ForecastRegistry = factory();
})(typeof window !== 'undefined' ? window : globalThis, function createForecastRegistryModule() {
  // The public signatures that accept a positional list. Other public entry
  // points carry the list in a named debts property on data or options.
  const positionalDebtLists = {
    baselineTrajectory: 1,
    cardPeriodMovements: 1,
    compactSnapshot: 0,
    debtPriority: 1,
    projectDebts: 1,
    resolveActions: 1,
    resolveFundingSources: 3,
    savingsDailyFunding: 1,
    savingsFundingTimeline: 1,
    utilisation: 0,
    withCardBalanceFreshness: 0,
  };
  const debtAmountFields = ['balance', 'pending', 'limit'];

  function admitDebtList(debts, knownAmount) {
    if (!Array.isArray(debts)) return debts;
    let admitted = debts;
    debts.forEach((debt, index) => {
      if (!debt || typeof debt !== 'object') return;
      let row = debt;
      for (const field of debtAmountFields) {
        if (typeof debt[field] !== 'string') continue;
        const amount = knownAmount(debt[field]);
        if (amount === null) continue;
        if (row === debt) row = { ...debt };
        row[field] = amount;
      }
      if (row === debt) return;
      if (admitted === debts) admitted = debts.slice();
      admitted[index] = row;
    });
    return admitted;
  }

  function withAdmittedDebtInputs(name, fn, knownAmount) {
    const position = positionalDebtLists[name];
    return new Proxy(fn, {
      apply(target, receiver, args) {
        for (let index = 0; index < args.length; index++) {
          const arg = args[index];
          if (index === position && Array.isArray(arg)) {
            args[index] = admitDebtList(arg, knownAmount);
          } else if (arg && typeof arg === 'object' && Object.hasOwn(arg, 'debts')) {
            const source = arg.debts;
            const debts = admitDebtList(source, knownAmount);
            if (debts !== source) args[index] = { ...arg, debts };
          }
        }
        return Reflect.apply(target, receiver, args);
      },
    });
  }

  function admitPublicDebtInputs(exports, knownAmount) {
    for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(exports))) {
      if (descriptor.writable && typeof descriptor.value === 'function') {
        exports[name] = withAdmittedDebtInputs(name, descriptor.value, knownAmount);
      }
    }
  }

  function createRegistry() {
    const entries = Object.create(null);
    const publicNames = [];

    // Register each own property of `source` by name. An accessor stays lazy
    // (its getter runs on every lookup); a data property is read on lookup.
    function provide(source, options) {
      for (const name of Object.keys(source)) {
        if (name in entries) throw new Error('Forecast registry: "' + name + '" is already registered');
        const descriptor = Object.getOwnPropertyDescriptor(source, name);
        entries[name] = descriptor.get ? () => descriptor.get.call(source) : () => source[name];
        if (options && options.public === true) publicNames.push(name);
      }
    }

    function read(name) {
      if (!(name in entries)) throw new Error('Forecast registry: nothing is registered as "' + name + '"');
      return entries[name]();
    }

    // What a module factory destructures. Symbol keys (inspection, coercion)
    // are not names and read as undefined.
    const lookup = new Proxy(Object.create(null), {
      get(target, name) { return typeof name === 'string' ? read(name) : undefined; },
      has(target, name) { return typeof name === 'string' && name in entries; },
    });

    // Run a module factory against the registry, then register what it
    // returns: every export by name, and the ones the module declares public
    // (`factory.publicExports`) as part of Forecast's public object.
    function useModule(factory) {
      const api = factory(lookup);
      if (api && typeof api === 'object') {
        const declared = new Set(Array.isArray(factory.publicExports) ? factory.publicExports : []);
        for (const name of declared) {
          if (!Object.prototype.hasOwnProperty.call(api, name)) {
            throw new Error('Forecast registry: a module declares "' + name + '" public but does not export it');
          }
        }
        const internal = {}, shown = {};
        for (const name of Object.keys(api)) Object.defineProperty(declared.has(name) ? shown : internal, name,
          { enumerable: true, get: () => api[name] });
        provide(internal);
        provide(shown, { public: true });
      }
      return api;
    }

    // Forecast's public object: each public name's value at assembly time.
    function publicExports() {
      const out = {};
      for (const name of publicNames) out[name] = read(name);
      return out;
    }

    return { provide, lookup, useModule, publicExports, admitPublicDebtInputs };
  }

  return { createRegistry };
});
