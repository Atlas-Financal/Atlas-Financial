'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { AssertionError } = require('node:assert');
const { createHash } = require('node:crypto');
const { inspect } = require('node:util');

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

// A value as known-case-failures.json records it: one line of text, a long one as its hash.
function recorded(value) {
  const line = inspect(value, { depth: null, maxArrayLength: null, maxStringLength: null, breakLength: Infinity, compact: true, sorted: true });
  return line.length <= 160 ? line : 'sha256:' + createHash('sha256').update(line).digest('hex');
}

// The red line as file:line, read from the stack below the message. When it lies in a helper, the case's own line follows.
function redLine(error, name) {
  const start = error.stack.indexOf(error.message);
  if (start < 0) return '';
  const lines = [];
  for (const row of error.stack.slice(start + error.message.length).split('\n')) {
    const [, file, line] = /^ +at (?:async )?(?:.* \()?([^()]+):(\d+):\d+\)?$/.exec(row) ?? [];
    if (file && !file.startsWith('node:')) lines.push(path.relative(__dirname, file).replaceAll('\\', '/') + ':' + line);
  }
  const own = lines.find((line) => line.startsWith(name + '.js:'));
  return [...new Set([lines[0], own])].filter(Boolean).join(' < ');
}

// A listed case must go red exactly as recorded. A crash, another line, another value or a green case stops the gate.
async function runSetAside(entry, prove) {
  try {
    await prove();
  } catch (error) {
    if (!(error instanceof AssertionError) || !error.operator || error.operator === 'fail') throw error;
    const seen = { at: redLine(error, entry.case), shown: recorded(error.actual), wanted: recorded(error.expected) };
    const moved = Object.keys(seen).filter((key) => seen[key] !== entry[key]);
    if (moved.length)
      throw new Error(`MOVED ${entry.case}: ` + moved.map((key) => `${key} is ${seen[key]}, recorded ${entry[key]}`).join('; '));
    console.log(`SET ASIDE ${entry.case}: ${entry.reason} ${entry.approval.reason}`);
    return;
  }
  throw new Error(`STALE ${entry.case} is green. Remove its entry from known-case-failures.json in the same pull request`);
}

async function runGateCases(cases, setAside = []) {
  for (const { name, exportName } of cases) {
    const file = path.join(__dirname, name + '.js');
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`Missing registered simulator case module: ${name}.js`);
    }
    const caseModule = require(file);
    if (typeof caseModule?.[exportName] !== 'function' || !Object.hasOwn(caseModule, exportName)) {
      throw new Error(`Simulator case ${name} must export ${exportName} as a function`);
    }
    const entry = setAside.find((listed) => listed.case === name);
    if (entry) await runSetAside(entry, () => caseModule[exportName]());
    else await caseModule[exportName]();
  }
}

module.exports = { discoverGateCases, runGateCases };
