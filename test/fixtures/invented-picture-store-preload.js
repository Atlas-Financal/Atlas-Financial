'use strict';
// Loaded into a real server before its own files: the one kept picture lies with the test that started it (ATLAS_INVENTED_STORE), so that it
// is there again for the next server. The archive of finished pay periods is answered as having none.
const at = process.env.ATLAS_INVENTED_STORE, Pg = require('../../scripts/private-period-history-postgres');
Pg.openRetainedPicturePostgres = async () => ({
  readPicture: async () => (await (await fetch(at)).json()).record,
  writePicture: async picture => { await fetch(at, { method: 'POST', body: JSON.stringify(picture) }); return 'written'; },
  retire: async () => {},
});
Pg.openPeriodHistoryPostgres = async () => ({ read: async () => [], retire: async () => {} });
