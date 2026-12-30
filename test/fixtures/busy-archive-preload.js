'use strict';
// Loaded into a real server before its own files: the archive of saved pay periods and the server's pauses between two tries are answered by the
// test that started it (ATLAS_INVENTED_ARCHIVE), so that ten seconds or five minutes are the test's own and nobody waits for them.
const at = process.env.ATLAS_INVENTED_ARCHIVE;
const ask = async path => (await fetch(at + path)).json();
const Read = require('../../scripts/period-history-read');
if (Read.waits) Read.waits.pause = ms => ask('/pause?ms=' + ms);
require('../../scripts/private-period-history-postgres').openPeriodHistoryPostgres = async () => {
  const { list } = await ask('/open');
  if (!list) throw Object.assign(new Error('invented'), { code: 'history-store-unavailable' });
  return { read: async () => list, retire: async () => {} };
};
