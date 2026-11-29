'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Rebuild the inert inventory in a caller's temporary runner fixture.
function writeSuiteRegistrations(root, rows) {
  const dir = path.join(root, 'test', 'suites');
  fs.mkdirSync(dir, { recursive: true });
  for (const file of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, file));
  const loader = 'scripts/suite-registrations.js';
  fs.copyFileSync(path.join(__dirname, '../..', loader), path.join(root, loader));
  rows.forEach(([label, file], index) => {
    const name = file.replace(/\.js$/, '.json');
    const contents = JSON.stringify([label, index + 1]) + '\n';
    fs.writeFileSync(path.join(dir, name), contents, { flag: 'wx' });
  });
  return dir;
}

module.exports = { writeSuiteRegistrations };
