'use strict';
const assert = require('node:assert/strict');
// Plays every household of one list, then names each that differs from its figures by hand.
module.exports = async (list, part = 0, of = 1) => {
  const { play, driver } = require('./household'), wrong = [];
  await driver.ready;
  const mine = list.filter((_, i) => i % of === part);
  for (const [name, rows, hand, options] of mine) {
    const got = await play(rows, options).then(({ arrived, ...g }) => [g.ending, g.ended, g.running, g.finished, g.after], error => String(error.stack).slice(0, 300));
    const same = want => Array.isArray(got) && want.every((figure, i) => figure === null || JSON.stringify(got[i]) === JSON.stringify(figure));
    if (!same(hand) && !(options?.waits && same(options.waits))) wrong.push(`${name}: by hand ${JSON.stringify(hand)}, shown ${JSON.stringify(got)}`);
  }
  driver.close();
  assert.deepEqual(wrong, []);
  console.log(`PASS ${mine.length} households, each as worked out by hand`);
};
