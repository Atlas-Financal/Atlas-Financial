'use strict';
// Plays the table against the checkout it stands in. `node test/lib/cards-one-rule/play.js <results.jsonl> [part of a name]` goes on where the file ends;
// `node test/lib/cards-one-rule/play.js --show <results.jsonl>` prints it. Commit public/ and scripts/ first, or no period is saved.
// A row is right when all five figures are as by hand. 'not saved' and 'no figure' are what a saver left behind.
const fs = require('node:fs'), KEYS = ['before', 'running', 'finished', 'next', 'later'];
const read = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
const line = ({ k, hand, got }) => (KEYS.every((key, i) => got[key] === hand[i]) ? 'ok   ' : 'WRONG') + ' ' + k + '\n        by hand ' + hand.join(' ')
  + '   shown ' + (got.error || KEYS.map(key => [].concat(got[key]).join('|')).join(' ')) + (got.row ? '   Credit row ' + got.row : '');
const [out, only] = process.argv.slice(2);
if (out === '--show') { const all = read(only); all.forEach(one => console.log(line(one))); console.log(all.filter(one => line(one).startsWith('ok')).length + ' of ' + all.length); process.exit(0); }
const h = require('./household.js'), table = require('./table.js')(h);
(async () => {
  await h.driver.ready;
  const done = new Set(read(out).map(one => one.k)), until = Date.now() + (Number(process.env.MS) || 240000); // short runs: one long process grows slow
  for (const { issue, name, rows, hand, options } of table) {
    const k = issue + ' ' + name;
    if (done.has(k) || only && !k.includes(only) || Date.now() > until) continue;
    const got = await h.playLight(rows, options).catch(error => ({ error: String(error.message).slice(0, 160) })), one = { k, hand, got };
    fs.appendFileSync(out, JSON.stringify(one) + '\n'); console.log(line(one));
  }
  h.driver.close(); process.exit(0);
})();
