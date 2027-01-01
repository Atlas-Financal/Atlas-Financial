'use strict';
/* A draft runs only the quick checks; a ready pull request and the merge queue
 * run everything. `node test/test-draft-quick-checks.js`
 *
 * On 2026-12-27 about 40 drafts each started the full suite on every push, and
 * finished changes waited hours for a machine. The long jobs now skip drafts.
 * GitHub counts a SKIPPED required check as passed, so this suite reads the
 * shipped workflow files, works out which jobs start for each event, and runs
 * the required checks' own shells on the outcome. It fails when
 *   - a required check could be green, or skipped, on any pull request or merge
 *     group without every one of its parts having run and succeeded;
 *   - a part does not start on a ready pull request or in the merge queue;
 *   - a draft starts a long job without the label `full-tests`;
 *   - a run of the merge queue could be cancelled or replaced.
 * Release decision: any failure blocks.
 */
const assert = require('node:assert/strict');
const G = require('./lib/workflow-graph');

let checks = 0, failures = 0;
function check(label, fn) {
  checks++;
  try { fn(); console.log(`  PASS  ${label}`); }
  catch (error) { failures++; console.error(`  FAIL  ${label}: ${error.message}`); }
}

const shipped = Object.fromEntries(G.files().map(file => [file, G.readWorkflow(file)]));
// The six contexts of main's ruleset (docs/RISK_LABELS.md, "Merge queue"), and
// for the three that only add up other jobs, the parts they stand for.
const REQUIRED = {
  'standard': ['test.yml', 'standard', ['savings-consumer-guard', 'standard-shard']],
  'refresh-isolation': ['test.yml', 'refresh-isolation', ['refresh-isolation-part']],
  'Ledger simulator gate': ['ledger-simulator.yml', 'sample',
    ['early1', 'early2', 'early3', 'early4', 'early5', 'replay', 'late1', 'late2']],
  'Merge card mechanical fields': ['merge-card-check.yml', 'check', []],
  'Exactly one primary risk label': ['risk-label-gate.yml', 'primary-risk-label', []],
  'Incumbent privacy guard': ['privacy-guard.yml', 'privacy-guard', []],
};

const pr = (action, { draft = false, labels = [], event = 'pull_request', number = 42 } = {}) => ({
  event_name: event, run_id: 9001, repository: 'synthetic/fixture', actor: 'builder', ref: 'refs/pull/42/merge',
  event: { action, pull_request: { number, draft, labels: labels.map(name => ({ name })),
    user: { type: 'User' }, head: { repo: { full_name: 'synthetic/fixture' } } } },
});
const queue = (run = 9002) => ({ event_name: 'merge_group', run_id: run, repository: 'synthetic/fixture', actor: 'queue',
  event: { action: 'checks_requested', merge_group: { head_ref: 'refs/heads/gh-readonly-queue/main/pr-42-' + run } } });
const either = github => github.event_name === 'pull_request'
  ? [github, { ...github, event_name: 'pull_request_target' }] : [github];

// Names of the jobs that take a machine for an event, across every workflow.
function started(sources, github) {
  const names = [];
  for (const source of Object.values(sources)) {
    const workflow = G.parse(source);
    for (const event of either(github)) {
      if (!G.triggers(workflow, event)) continue;
      const results = G.run(workflow, event);
      for (const job of Object.values(workflow.jobs))
        if (results[job.id].result !== 'skipped') for (let i = 0; i < job.machines; i++) names.push(job.id);
    }
  }
  return names.sort();
}

// The heart of the suite. Throws when a required check could pass, or be
// skipped, without its parts; or when a part would not start.
function requiredChecksAreHonest(sources) {
  const FULL = [...G.PR_TYPES.map(action => ['ready pull request, ' + action, pr(action)]),
    ['draft with full-tests, labeled', pr('labeled', { draft: true, labels: ['engine', 'full-tests'] })],
    ['draft with full-tests, synchronize', pr('synchronize', { draft: true, labels: ['full-tests'] })],
    ['merge queue', queue()]];
  const DRAFT = ['opened', 'synchronize', 'reopened', 'labeled'].map(action =>
    ['draft, ' + action, pr(action, { draft: true, labels: ['engine', 'tests'] })]);
  for (const [context, [file, id, parts]] of Object.entries(REQUIRED)) {
    const workflow = G.parse(sources[file]);
    const job = workflow.jobs[id];
    assert(job && job.name === context, `${file} reports "${context}"`);
    assert.deepEqual([...job.needs].sort(), [...parts].sort(), `"${context}" stands for exactly its parts`);
    if (!parts.length) {
      assert.equal(job.if, null, `"${context}" has no condition that could skip it`);
      for (const type of ['opened', 'synchronize', 'reopened'])
        assert(either(pr(type, { draft: true })).some(event => G.triggers(workflow, event)), `"${context}" runs on a draft, ${type}`);
      assert(G.triggers(workflow, queue()), `"${context}" runs in the merge queue`);
      continue;
    }
    // Never skipped: a skipped required check counts as passed on GitHub.
    assert.equal(job.if, 'always()', `"${context}" always runs`);
    for (const [label, github] of FULL) {
      assert(G.triggers(workflow, github), `${label}: ${file} starts`);
      const results = G.run(workflow, github);
      for (const part of parts) assert.equal(results[part].result, 'success', `${label}: ${part} starts`);
      assert.equal(G.shellExit(workflow, id, github, results), 0, `${label}: "${context}" is green when every part succeeded`);
    }
    for (const part of parts) for (const result of ['skipped', 'cancelled', 'failure']) {
      const github = pr('synchronize');
      const results = G.run(workflow, github, { [part]: { result, outputs: {} } });
      assert.notEqual(results[id].result, 'skipped', `${part} ${result}: "${context}" still reports`);
      assert.notEqual(G.shellExit(workflow, id, github, results), 0, `${part} ${result}: "${context}" is red on a ready pull request`);
    }
    for (const [label, github] of DRAFT) {
      assert(G.triggers(workflow, github), `${label}: ${file} reports`);
      const results = G.run(workflow, github);
      assert.notEqual(results[id].result, 'skipped', `${label}: "${context}" reports, it is not skipped`);
      assert.notEqual(G.shellExit(workflow, id, github, results), 0, `${label}: "${context}" is red, the parts have not run`);
    }
  }
}

check('no required check can pass, or be skipped, without its parts; every part starts when ready and in the queue', () => {
  requiredChecksAreHonest(shipped);
});

check('that check fails on every way the wiring could turn false green', () => {
  const swap = (file, from, to) => {
    assert(shipped[file].includes(from), `anchor in ${file}: ${from}`);
    return { ...shipped, [file]: shipped[file].replace(from, to) };
  };
  const types = '[' + G.PR_TYPES.join(', ') + ']';
  const shard = "    name: standard shard ${{ matrix.shard }}/22\n" + G.IF_NOT_DRAFT;
  const cases = {
    'the summary job skips drafts itself': swap('test.yml',
      '    needs: [standard-shard, savings-consumer-guard]\n    if: ${{ always() }}',
      '    needs: [standard-shard, savings-consumer-guard]\n' + G.IF_NOT_DRAFT),
    'the simulator gate skips drafts itself': swap('ledger-simulator.yml', '    if: ${{ always() }}', G.IF_NOT_DRAFT),
    'the summary accepts a skipped shard': swap('test.yml', '[ "$SHARDS_RESULT" != success ]', '[ "$SHARDS_RESULT" = failure ]'),
    'the summary accepts a skipped part': swap('test.yml', '[ "$PARTS_RESULT" != success ]', '[ "$PARTS_RESULT" = failure ]'),
    'the summary no longer waits for the shards': swap('test.yml', 'needs: [standard-shard, savings-consumer-guard]', 'needs: [savings-consumer-guard]'),
    'the shards never run': swap('test.yml', shard, shard.replace(G.NOT_DRAFT, 'false')),
    'the condition is the wrong way round': swap('test.yml', shard, shard.replace(G.NOT_DRAFT, 'github.event.pull_request.draft')),
    'the shards run on pull requests only, not in the queue': swap('test.yml', shard,
      shard.replace(G.NOT_DRAFT, "github.event_name == 'pull_request' && !github.event.pull_request.draft")),
    'the label does nothing': swap('test.yml', shard, shard.replace(G.NOT_DRAFT, '!github.event.pull_request.draft')),
    'one simulator part never runs': swap('ledger-simulator.yml', '  early3:\n' + G.IF_NOT_DRAFT, '  early3:\n    if: ${{ false }}'),
    'marking ready does not start the suite': swap('test.yml', types, types.replace(', ready_for_review', '')),
    'the label does not start the simulator': swap('ledger-simulator.yml', types, types.replace(', labeled', '')),
    'a push does not start the simulator': swap('ledger-simulator.yml', types, types.replace(', synchronize', '')),
    'the suite leaves the merge queue': swap('test.yml', '  merge_group:\n    types: [checks_requested]\n', ''),
    'the privacy guard skips drafts': swap('privacy-guard.yml', '    name: Incumbent privacy guard\n    runs-on',
      '    name: Incumbent privacy guard\n' + G.IF_NOT_DRAFT + '\n    runs-on'),
    'the merge card skips drafts': swap('merge-card-check.yml', '    name: Merge card mechanical fields\n',
      '    name: Merge card mechanical fields\n' + G.IF_NOT_DRAFT + '\n'),
  };
  for (const [label, sources] of Object.entries(cases))
    assert.throws(() => requiredChecksAreHonest(sources), assert.AssertionError, label);
});

// The quick checks, the category labels, and the red markers of the skipped suites.
const DRAFT_JOBS = ['check', 'label', 'preflight', 'primary-risk-label', 'privacy-guard', 'savings-consumer-guard',
  'refresh-isolation', 'sample', 'standard', 'test'];
check('a push to a draft starts the quick checks and four short red markers, nothing else', () => {
  assert.deepEqual(started(shipped, pr('synchronize', { draft: true })), [...DRAFT_JOBS].sort());
});

check('a ready pull request, and a draft with full-tests, start every long job; the old-page boards start by hand only', () => {
  const ready = started(shipped, pr('synchronize'));
  for (const id of ['standard-shard', 'refresh-isolation-part', 'early1', 'late2', 'phone-layout', 'diff', 'postgres-proofs', 'escaping'])
    assert(ready.includes(id), id);
  assert.equal(ready.filter(id => id === 'standard-shard').length, 22);
  const labelled = started(shipped, pr('synchronize', { draft: true, labels: ['full-tests'] }));
  // The automated pre-review is a review, not a test, and stays off drafts.
  assert.deepEqual(labelled, ready.filter(id => !['review', 'post'].includes(id)));
  const board = G.parse(shipped['acceptance-scoreboard.yml']);
  const boards = ['board1', 'board2', 'board3', 'board4', 'acceptance-scoreboard'];
  for (const github of [pr('synchronize'), pr('labeled', { draft: true, labels: ['full-tests'] }), queue(),
    { event_name: 'push', run_id: 1, event: {} }])
    for (const id of boards) assert.equal(G.run(board, github)[id].result, 'skipped', id);
  const manual = { event_name: 'workflow_dispatch', run_id: 1, event: {} };
  assert(G.triggers(board, manual));
  for (const id of [...boards, 'escaping']) assert.equal(G.run(board, manual)[id].result, 'success', id);
});

check('after the private strict-PR cutover, no figure/browser/privacy test is repeated on main', () => {
  const push = { event_name: 'push', run_id: 1, event: {} };
  for (const file of ['test.yml', 'postgres-proofs.yml', 'ledger-simulator.yml']) {
    const workflow = G.parse(shipped[file]);
    assert(G.triggers(workflow, queue()) && !G.triggers(workflow, push), file);
    assert(Object.values(G.run(workflow, queue())).every(job => job.result === 'success'), file + ' runs every job in the queue');
  }
  for (const [file, id] of [['phone-layout.yml', 'phone-layout'], ['acceptance-scoreboard.yml', 'escaping']]) {
    const workflow = G.parse(shipped[file]);
    assert(!G.triggers(workflow, queue()) && !G.triggers(workflow, push), file);
    for (const github of G.PR_TYPES.map(action => pr(action))) {
      assert(G.triggers(workflow, github), `${file}: ${github.event.action} starts`);
      assert.equal(G.run(workflow, github)[id].result, 'success', id);
    }
  }
});

check('a new push cancels the older runs of its own pull request only, and never a merge-queue run', () => {
  // These two write a status on the exact head in an always() step, so they
  // replace a waiting run but never stop a started one (see their headers).
  const NEVER_STOPPED = ['risk-label-gate.yml', 'privacy-guard.yml'];
  for (const [file, source] of Object.entries(shipped)) {
    const workflow = G.parse(source);
    for (const event of either(pr('synchronize'))) {
      if (!G.triggers(workflow, event)) continue;
      assert(workflow.concurrency, file + ' has a concurrency group');
      const group = github => G.fill(workflow.concurrency.group, { github });
      const other = pr('synchronize', { event: event.event_name, number: 43 });
      assert.equal(group(event), group({ ...event, run_id: 9009 }), file + ': same pull request, same group');
      assert.notEqual(group(event), group(other), file + ': another pull request is not touched');
      assert.equal(G.fill(workflow.concurrency.cancel, { github: event }), String(!NEVER_STOPPED.includes(file)), file);
    }
    if (workflow.on.merge_group === undefined) continue;
    const group = github => G.fill(workflow.concurrency.group, { github });
    assert.equal(G.fill(workflow.concurrency.cancel, { github: queue() }), 'false', file + ': queue runs are never cancelled');
    assert.notEqual(group(queue(1)), group(queue(2)), file + ': each queue run has its own group');
  }
});

console.log(`\n${checks - failures} of ${checks} passed`);
process.exitCode = failures ? 1 : 0;
