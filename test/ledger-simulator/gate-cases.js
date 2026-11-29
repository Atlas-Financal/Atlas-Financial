'use strict';

const fs = require('node:fs');
const path = require('node:path');

function discoverGateCases() {
  const dir = path.join(__dirname, 'gate-cases');
  const registrations = fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort();
  if (!registrations.length) throw new Error('No simulator case registrations found');

  const phases = { 'before-sample': [], 'after-report-validation': [] };
  for (const filename of registrations) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*\.json$/.test(filename)) {
      throw new Error(`Invalid simulator case registration filename: ${filename}`);
    }
    const registration = JSON.parse(fs.readFileSync(path.join(dir, filename), 'utf8'));
    const { phase, export: exportName } = registration ?? {};
    if (
      typeof phase !== 'string' ||
      !Object.hasOwn(phases, phase) ||
      typeof exportName !== 'string' ||
      !exportName.trim()
    ) {
      throw new Error(`Invalid simulator case registration: ${filename}`);
    }
    const name = path.basename(filename, '.json');
    phases[phase].push({ name, exportName });
  }
  return phases;
}

async function runGateCases(cases) {
  for (const { name, exportName } of cases) {
    const file = path.join(__dirname, name + '.js');
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`Missing registered simulator case module: ${name}.js`);
    }
    const caseModule = require(file);
    if (typeof caseModule?.[exportName] !== 'function' || !Object.hasOwn(caseModule, exportName)) {
      throw new Error(`Simulator case ${name} must export ${exportName} as a function`);
    }
    await caseModule[exportName]();
  }
}

module.exports = { discoverGateCases, runGateCases };
