'use strict';
// Resolves when a refresh is done with a worker: the worker has ended, or it stays loaded for the next refresh (scripts/refresh-engine.js
// lets go of it then, so that it never keeps the process open).
module.exports = worker => new Promise(resolve => {
  const { unref } = worker;
  worker.once('exit', resolve);
  worker.unref = function () { resolve(); return unref.call(this); };
});
