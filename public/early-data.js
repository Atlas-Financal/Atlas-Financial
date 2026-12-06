/* Starts the page's first /data.json request as soon as the page begins to load, instead of after every script has
 * downloaded (#2221). The request is exactly the one app.js makes today: the same URL, a plain GET, same-origin
 * credentials. app.js takes it once (take) for the ordinary first load and builds its own request for everything else.
 * Any failure here (no fetch, a thrown error, a network error, a response that is not usable) leaves the page to make
 * its own request, as before. Nothing here reads or stores household data: the response goes only to app.js.
 */
(function (root) {
  'use strict';
  var handle = null;
  function discard() {
    if (!handle) return;
    var spent = handle;
    handle = null;
    try { root.AtlasEarlyData = undefined; } catch (_) { /* nothing to clear */ }
    try { spent.abort.abort(); } catch (_) { /* the request is already finished */ }
  }
  // Resolves the early response when it is usable (ok, or 401 so app.js can send the household to sign in), else null so
  // the caller makes its own request. Rejects when the caller's own signal aborts before the headers arrive; after that the
  // same abort still cancels the early request, so a stalled body read ends with the caller's Cancel or timeout.
  function take(signal) {
    var mine = handle;
    if (!mine) return null;
    handle = null;
    try { root.AtlasEarlyData = undefined; } catch (_) { /* nothing to clear */ }
    return new Promise(function (resolve, reject) {
      function aborted() { try { mine.abort.abort(); } catch (_) { /* finished */ } reject(abortError()); }
      if (signal && signal.aborted) return aborted();
      var listens = signal && typeof signal.addEventListener === 'function';
      var unlistens = signal && typeof signal.removeEventListener === 'function';
      if (listens) signal.addEventListener('abort', aborted, { once: true });
      mine.request.then(function (response) {
        var usable = response && (response.ok || response.status === 401);
        // A usable response keeps its abort link: Cancel and the load timeout must still reach the body app.js reads next
        // (the request was made with this controller's own signal before). Aborting a finished request is harmless.
        if (!usable && unlistens) signal.removeEventListener('abort', aborted);
        resolve(usable ? response : null);
      }, function () {
        if (unlistens) signal.removeEventListener('abort', aborted);
        resolve(null);
      });
    });
  }
  function abortError() {
    var err = new Error('The operation was aborted.');
    err.name = 'AbortError';
    return err;
  }
  try {
    if (typeof root.fetch !== 'function' || !root.performance || typeof root.AbortController !== 'function') return;
    var abort = new root.AbortController();
    var request = root.fetch('/data.json', { credentials: 'same-origin', signal: abort.signal });
    request.catch(function () { /* app.js falls back to its own request */ });
    handle = { request: request, abort: abort, startedAt: root.performance.now() };
    root.AtlasEarlyData = {
      startedAt: handle.startedAt,
      take: take,
      discard: discard,
    };
  } catch (_) { /* the page makes its own request */ }
})(typeof window !== 'undefined' ? window : this);
