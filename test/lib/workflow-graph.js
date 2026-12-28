'use strict';
/* Reads the shipped GitHub workflow files and answers, for one invented event,
 * which jobs GitHub would start, and what a job's own shell then exits with.
 * No YAML library is available; the reader accepts only the shapes these files
 * use and throws on anything else, so an unread condition never looks green.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const DIR = path.join(__dirname, '..', '..', '.github', 'workflows');
// The one condition a long job may carry: every event except a draft pull
// request, and a draft too once it has the label `full-tests`.
const NOT_DRAFT = "!github.event.pull_request.draft || contains(github.event.pull_request.labels.*.name, 'full-tests')";
const IF_NOT_DRAFT = '    if: ${{ ' + NOT_DRAFT + ' }}';
const PR_TYPES = ['opened', 'synchronize', 'reopened', 'ready_for_review', 'labeled'];
const DEFAULT_PR_TYPES = ['opened', 'synchronize', 'reopened'];

const files = () => fs.readdirSync(DIR).filter(name => name.endsWith('.yml')).sort();
const readWorkflow = file => fs.readFileSync(path.join(DIR, file), 'utf8').replace(/\r\n/g, '\n');
const strings = list => list.split(',').map(value => value.trim()).filter(Boolean);
const body = value => {
  const match = /^\$\{\{ (.*) \}\}$/.exec(value);
  return match ? match[1] : value;
};

function parse(source) {
  const text = source.split('\n').filter(line => !/^\s*#/.test(line)).join('\n');
  const block = key => (new RegExp('^' + key + ':\\n((?:(?: .*)?\\n)*)', 'm').exec(text) || [])[1];
  const on = {};
  for (const part of (block('on') || '').split(/^(?=  [a-z_]+:)/m).filter(value => value.trim())) {
    const event = /^  ([a-z_]+):/.exec(part)[1];
    const types = /^    types: \[(.*)\]$/m.exec(part);
    on[event] = types ? strings(types[1]) : /^pull_request(_target)?$/.test(event) ? DEFAULT_PR_TYPES : null;
  }
  const concurrencyBlock = block('concurrency');
  const concurrency = concurrencyBlock && {
    group: /^  group: (.+)$/m.exec(concurrencyBlock)[1],
    cancel: /^  cancel-in-progress: (.+)$/m.exec(concurrencyBlock)[1],
  };
  const jobs = {};
  for (const part of block('jobs').split(/^(?=  [A-Za-z0-9_-]+:\n)/m).filter(value => value.trim())) {
    const id = /^  ([A-Za-z0-9_-]+):\n/.exec(part)[1];
    const conditions = part.match(/^    if:.*$/gm) || [];
    if (conditions.length > 1) throw new Error('two conditions on job ' + id);
    let condition = conditions.length ? conditions[0].slice('    if: '.length) : null;
    if (condition === '>-') condition = /^    if: >-\n((?:      .*\n)+)/m.exec(part)[1].split('\n').map(line => line.trim()).join(' ').trim();
    const needs = /^    needs: (.+)$/m.exec(part);
    const shard = /^        (?:shard|part): \[(.+)\]$/m.exec(part);
    jobs[id] = {
      id, source: part, if: condition === null ? null : body(condition),
      name: (/^    name: (.+)$/m.exec(part) || [, id])[1],
      needs: needs ? strings(needs[1].replace(/^\[|\]$/g, '')) : [],
      machines: shard ? strings(shard[1]).length : 1,
    };
  }
  return { on, concurrency, jobs };
}

// GitHub expressions, for the operators these files use. A path that is absent
// reads as null, and `a.*.b` collects b from every element, as GitHub does.
function evaluate(expression, context) {
  const get = dotted => dotted.split('.').reduce((value, key, i, keys) => {
    if (i > 0 && keys[i - 1] === '*') return value.map(row => (row || {})[key]);
    if (key === '*') return Array.isArray(value) ? value : [];
    return value === null || value === undefined ? null : value[key] === undefined ? null : value[key];
  }, context);
  const js = expression.replace(/'[^']*'|[A-Za-z_][\w-]*(?:\.[\w*-]+)+/g,
    token => token[0] === "'" ? token : 'get(' + JSON.stringify(token) + ')');
  return Function('get', 'contains', 'always', 'cancelled', 'success', 'endsWith', 'toJSON', 'needs', 'return (' + js + ');')(
    get, (list, value) => (list || []).includes(value), () => true, () => false,
    () => Object.values(context.needs || {}).every(need => need.result === 'success'),
    (value, end) => String(value === null ? '' : value).endsWith(end), JSON.stringify,
    context.needs);
}
const fill = (text, context) => text.replace(/\$\{\{ (.*?) \}\}/g, (_, expression) => {
  const value = evaluate(expression, context);
  return value === null ? '' : String(value);
});

// Would GitHub start this workflow for the event?
function triggers(workflow, github) {
  const types = workflow.on[github.event_name];
  return types !== undefined && (types === null || types.includes(github.event.action));
}

// Every job's result when each started job succeeds, except those in `forced`.
function run(workflow, github, forced = {}) {
  const results = {};
  const visit = id => {
    if (results[id]) return results[id];
    const job = workflow.jobs[id];
    const needs = Object.fromEntries(job.needs.map(need => [need, visit(need)]));
    const context = { github, needs };
    const status = job.if !== null && /\b(?:always|cancelled|success|failure)\(\)/.test(job.if);
    const starts = (status || evaluate('success()', context)) && (job.if === null || Boolean(evaluate(job.if, context)));
    results[id] = forced[id] || (starts
      ? { result: 'success', outputs: { completed: id, validated: 'true' } } : { result: 'skipped', outputs: {} });
    return results[id];
  };
  Object.keys(workflow.jobs).forEach(visit);
  return results;
}

// Execute the job's one shell step with the results it would read.
function shellExit(workflow, id, github, results) {
  const job = workflow.jobs[id];
  const step = /^      - (?:name: .*\n        )?env:\n((?:          .*\n)+)        run: \|\n((?:          .*\n?)+)/m.exec(job.source);
  if (!step) throw new Error('job ' + id + ' has no readable shell step');
  const context = { github, needs: Object.fromEntries(job.needs.map(need => [need, results[need]])) };
  const env = Object.fromEntries(step[1].trimEnd().split('\n').map(line => {
    const [, key, value] = /^          ([A-Z_]+): (.+)$/.exec(line);
    return [key, fill(value, context)];
  }));
  return spawnSync('bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', step[2].replace(/^ {10}/gm, '')],
    { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 20000 }).status;
}

module.exports = { NOT_DRAFT, IF_NOT_DRAFT, PR_TYPES, files, readWorkflow, parse, evaluate, fill, triggers, run, shellExit };
