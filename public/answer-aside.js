'use strict';
/* Forecast's answer for a changed reading that arrives while the page is open. The server works one out only for the next opening
 * (scripts/page-answer.js), so the page asked Forecast itself, and on a phone it neither scrolled nor typed for seconds. Now a worker
 * asks. This one file runs in both places: in the page, where it starts the worker, and in the worker, where it puts the page's own
 * question (stack-shell.js StackBlocks.question) to the page's own Forecast scripts. The answer goes with the reading as the server's
 * does, named by its question and build, and the page uses it by that same rule. Whatever fails here leaves the page to ask Forecast
 * itself, as before. No figure is read or worked out in this file. */
(function () {
  const LIMIT_MS = 30000;
  const LABEL = /class="running-build"[^>]*>([^<]*)</;
  // Parts of the answer no page script reads, as in scripts/page-answer.js.
  const UNREAD = 'simOptions planOptions pastPeriodViews savingsFunding defaultView sim zero weekViews'.split(' ');

  // The reading with its answer, or the reading as it came.
  function withAnswer(data, periods, signal) {
    const build = document.querySelector('.running-build')?.textContent;
    if (typeof Worker !== 'function' || data.forecastAnswers || !/\d/.test(build)) return Promise.resolve(data);
    return new Promise(resolve => {
      let worker = null, limit = null;
      const end = answer => {
        clearTimeout(limit);
        worker?.terminate();
        let answers = null;
        try { answers = answer && [{ key: answer.key, advice: JSON.parse(answer.advice) }]; } catch (_) { /* the page asks Forecast */ }
        resolve(answers ? { ...data, forecastAnswers: { build, answers } } : data);
      };
      signal?.addEventListener('abort', () => end(null), { once: true });
      limit = setTimeout(() => end(null), LIMIT_MS);
      try {
        const scripts = [...document.scripts].map(script => script.getAttribute('src'))
          .filter(src => /^\/(?:display-name|forecast[a-z-]*|stack-shell)\.js$/.test(src));
        worker = new Worker('/answer-aside.js');
        worker.onmessage = event => end(event.data);
        worker.onerror = worker.onmessageerror = () => end(null);
        worker.postMessage({ data, periods, build, scripts });
      } catch (_) { end(null); }
    });
  }

  // In the worker. The scripts are asked for first and the label after them: when it is still this page's, so are they.
  async function askForecastAside({ data, periods, build, scripts }) {
    self.window = self;
    importScripts(...scripts);
    const page = await (await fetch('/index.html', { credentials: 'same-origin', cache: 'no-store', redirect: 'error' })).text();
    if (LABEL.exec(page)?.[1] !== build) return null;
    const { Forecast, StackBlocks: { question } } = self;
    const { key, inputs } = question(Forecast, data, periods);
    const advice = { ...Forecast.recommend(data.plan, data.meta.asOf, inputs) };
    for (const name of UNREAD) delete advice[name];
    return { key, advice: JSON.stringify(advice) };
  }

  if (typeof document !== 'undefined') window.AtlasAnswerAside = withAnswer;
  else if (typeof importScripts === 'function') self.onmessage = event => askForecastAside(event.data).then(postMessage, () => postMessage(null));
})();
