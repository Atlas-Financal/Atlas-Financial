'use strict';
/* The automated pre-review workflow keeps its safety shape.
 * `node test/test-claude-pre-review-workflow.js`
 *
 * .github/workflows/claude-pre-review.yml runs a model with Dale's API key on
 * a public repository. This suite parses the workflow text (no YAML library is
 * installed) and fails if:
 *   - it triggers on pull_request_target, or not on pull_request;
 *   - the same-repository (fork) guard is missing from the job holding the key;
 *   - any permission exceeds contents: read + pull-requests: write, or the
 *     model's job can write at all;
 *   - claude-code-action is used again, the review script is not invoked, the
 *     excluded data pathspecs are missing from it, or the key reaches the
 *     script by any route other than env;
 *   - the missing-secret skip is absent, so CI would go red before the key
 *     is added, or the model / post steps would run without it.
 * Each predicate is also run against a mutated copy and must fail there.
 * It then runs the shipped post script against a stub GitHub client to prove
 * the posted record has the CLAUDE.md factual findings form, takes the head
 * from the event (not the model), and withholds PASS / APPROVE vocabulary and
 * dollar amounts, and posts at most one record per head. Synthetic inputs only;
 * no network.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const FILE = path.join(__dirname, '..', '.github/workflows/claude-pre-review.yml');
const SOURCE = fs.readFileSync(FILE, 'utf8');
let failures = 0, checks = 0;
async function check(label, fn) {
  checks++;
  try { await fn(); console.log(`  PASS  ${label}`); }
  catch (error) { failures++; console.error(`  FAIL  ${label}: ${error.message}`); }
}

// Workflow text without full-line comments; `#` inside values is kept.
const code = source => source.split('\n').filter(line => !/^\s*#/.test(line));
const indent = line => line.match(/^ */)[0].length;

// Lines of the block opened by `key:` at the given indentation.
function block(lines, key, at) {
  const start = lines.findIndex(line => indent(line) === at && line.trim().startsWith(key + ':'));
  if (start < 0) return null;
  const out = [lines[start]];
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].trim() && indent(lines[i]) <= at) break;
    out.push(lines[i]);
  }
  return out;
}
function jobs(source) {
  const body = block(code(source), 'jobs', 0);
  assert(body, 'jobs block present');
  const map = {};
  let name = null;
  for (const line of body.slice(1)) {
    if (indent(line) === 2 && /^\s*[\w-]+:\s*$/.test(line)) { name = line.trim().slice(0, -1); map[name] = []; }
    else if (name) map[name].push(line);
  }
  return map;
}
// The `if:` expression of a job, including a folded multi-line one.
function jobIf(lines) {
  const at = lines.findIndex(line => indent(line) === 4 && line.trim().startsWith('if:'));
  if (at < 0) return '';
  const parts = [lines[at].trim().slice(3)];
  for (let i = at + 1; i < lines.length && indent(lines[i]) > 4; i++) parts.push(lines[i].trim());
  return parts.join(' ');
}

const ALLOWED = { contents: ['read'], 'pull-requests': ['read', 'write'] };

const predicates = {
  'never pull_request_target, and triggered by pull_request': source => {
    const text = code(source).join('\n');
    assert(!/pull_request_target/.test(text), 'pull_request_target appears');
    const on = block(code(source), 'on', 0);
    assert(on && on.some(line => /^\s{2}pull_request:/.test(line)), 'on.pull_request missing');
  },
  'every job that receives ANTHROPIC_API_KEY carries the same-repository fork guard': source => {
    const all = jobs(source);
    const keyed = Object.entries(all).filter(([, lines]) => lines.join('\n').includes('secrets.ANTHROPIC_API_KEY'));
    assert(keyed.length >= 1, 'no job uses the key');
    for (const [name, lines] of keyed) {
      assert(/github\.event\.pull_request\.head\.repo\.full_name\s*==\s*github\.repository/.test(jobIf(lines)),
        `job ${name} lacks the head.repo.full_name == github.repository guard`);
    }
  },
  'permissions never exceed contents: read + pull-requests: write, and the model job cannot write': source => {
    const lines = code(source);
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^(\s*)permissions:\s*(\S.*)?$/);
      if (!m) continue;
      assert(!m[2], `inline permissions value "${m[2]}" is not allowed`);
      const at = m[1].length;
      for (let j = i + 1; j < lines.length && (!lines[j].trim() || indent(lines[j]) > at); j++) {
        if (!lines[j].trim()) continue;
        const [scope, level] = lines[j].trim().split(/:\s*/);
        assert(ALLOWED[scope] && ALLOWED[scope].includes(level), `permission ${scope}: ${level} exceeds the ceiling`);
      }
    }
    const all = jobs(source);
    for (const [name, body] of Object.entries(all)) {
      const perms = block(body, 'permissions', 4);
      assert(perms, `job ${name} declares its own permissions`);
      if (body.join('\n').includes('scripts/pre-review-api.js')) {
        assert(!perms.some(line => /:\s*write\b/.test(line)), `model job ${name} holds a write permission`);
      }
    }
  },
  'the review job calls the Messages API script, not claude-code-action, and the key is only an env value': source => {
    const text = code(source).join('\n');
    assert(!/claude-code-action/.test(text), 'claude-code-action is used');
    assert(/run:\s*node scripts\/pre-review-api\.js\s*$/m.test(text), 'script not invoked');
    for (const [name, lines] of Object.entries(jobs(source))) {
      const body = lines.join('\n');
      if (!body.includes('scripts/pre-review-api.js')) continue;
      const step = body.split('- name:').find(t => t.includes('scripts/pre-review-api.js'));
      assert(/env:[\s\S]*ANTHROPIC_API_KEY: \$\{\{ secrets\.ANTHROPIC_API_KEY \}\}[\s\S]*run:/.test(step), `key not passed via step env in ${name}`);
      assert(!/run:[^\n]*(ANTHROPIC_API_KEY|secrets\.)/.test(body), 'key interpolated into a command line');
      assert(!/with:[\s\S]*secrets\.ANTHROPIC_API_KEY/.test(step), 'key passed as an input');
    }
    const script = fs.readFileSync(path.join(__dirname, '..', 'scripts/pre-review-api.js'), 'utf8');
    for (const spec of ['data.json', 'snapshots/**', 'raw/**', 'derived/**', '.env'])
      assert(script.includes(`':(exclude)${spec}'`), `script lacks exclusion of ${spec}`);
  },
  'a missing ANTHROPIC_API_KEY skips cleanly with a notice, and gates the model and the post': source => {
    const text = code(source).join('\n');
    assert(/secrets\.ANTHROPIC_API_KEY\s*!=\s*''/.test(text), 'no presence test of the secret');
    assert(/::notice[^\n]*ANTHROPIC_API_KEY is not set/.test(text), 'no skip notice');
    assert(/echo "present=false" >> "\$GITHUB_OUTPUT"/.test(text), 'no present=false output');
    const all = jobs(source);
    const review = Object.values(all).find(lines => lines.join('\n').includes('scripts/pre-review-api.js'));
    const step = review.join('\n').split('- name:').find(s => s.includes('scripts/pre-review-api.js'));
    assert(/if:\s*steps\.key\.outputs\.present == 'true'/.test(step), 'model step is not gated on the key');
    const poster = Object.entries(all).find(([, lines]) => lines.join('\n').includes('createComment'));
    assert(poster, 'post job present');
    assert(/needs\.review\.outputs\.ran == 'true'/.test(jobIf(poster[1])), 'post job is not gated on the key');
  },
};

const MUTATIONS = {
  'never pull_request_target, and triggered by pull_request':
    s => s.replace('  pull_request:\n', '  pull_request_target:\n'),
  'every job that receives ANTHROPIC_API_KEY carries the same-repository fork guard':
    s => s.replace('github.event.pull_request.head.repo.full_name == github.repository &&', ''),
  'permissions never exceed contents: read + pull-requests: write, and the model job cannot write':
    s => s.replace('      contents: read\n      pull-requests: read\n', '      contents: write\n      pull-requests: read\n'),
  'the review job calls the Messages API script, not claude-code-action, and the key is only an env value':
    s => s.replace('run: node scripts/pre-review-api.js', 'uses: anthropics/claude-code-action@v1'),
  'a missing ANTHROPIC_API_KEY skips cleanly with a notice, and gates the model and the post':
    s => s.replace(/echo "::notice[^\n]*\n/, ''),
};
// Extra mutations for the second half of two-part predicates.
const EXTRA = [
  ['permissions never exceed contents: read + pull-requests: write, and the model job cannot write',
    s => s.replace('      contents: read\n      pull-requests: read\n', '      contents: read\n      pull-requests: write\n')],
  ['permissions never exceed contents: read + pull-requests: write, and the model job cannot write',
    s => s.replace('permissions:\n  contents: read\n  pull-requests: write\n', 'permissions: write-all\n')],
  ['the review job calls the Messages API script, not claude-code-action, and the key is only an env value',
    s => s.replace('run: node scripts/pre-review-api.js', 'run: node scripts/pre-review-api.js ${{ secrets.ANTHROPIC_API_KEY }}')],
  ['the review job calls the Messages API script, not claude-code-action, and the key is only an env value',
    s => s.replace('        run: node scripts/pre-review-api.js', '        run: node scripts/pre-review-api.js\n        # uses: anthropics/claude-code-action@v1\n      - uses: anthropics/claude-code-action@v1')],
  ['never pull_request_target, and triggered by pull_request',
    s => s.replace('  pull_request:\n    types: [opened, synchronize, ready_for_review]\n',
      '  pull_request:\n    types: [opened]\n  pull_request_target:\n')],
  ['a missing ANTHROPIC_API_KEY skips cleanly with a notice, and gates the model and the post',
    s => s.replace("        if: steps.key.outputs.present == 'true'\n        continue-on-error: true",
      '        continue-on-error: true')],
  ['a missing ANTHROPIC_API_KEY skips cleanly with a notice, and gates the model and the post',
    s => s.replace(" && needs.review.outputs.ran == 'true'", '')],
];

// The shipped post script, run against a stub client.
function postScript(source = SOURCE) {
  const text = source.split('- name: Post one factual findings record for the exact head')[1];
  assert(text, 'post step present');
  return text.split('          script: |\n')[1].split('\n')
    .map(line => line.replace(/^ {12}/, '')).join('\n');
}
const HEAD = 'a'.repeat(40);
async function post(structured, { conclusion = 'success', result = 'success', prior = [], expect = 1, source = SOURCE } = {}) {
  const bodies = [];
  const listComments = async () => {};
  const github = { rest: { issues: { listComments, createComment: async args => { bodies.push(args); } } },
    paginate: async (fn, args) => { assert.equal(fn, listComments); assert.equal(args.issue_number, 7); return prior; } };
  const core = { notice: () => {} };
  const context = { repo: { owner: 'o', repo: 'r' }, payload: { pull_request: { number: 7 } } };
  const saved = { ...process.env };
  Object.assign(process.env, { STRUCTURED: structured == null ? '' : JSON.stringify(structured),
    CONCLUSION: conclusion, REVIEW_RESULT: result, HEAD_SHA: HEAD });
  try {
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
    await new AsyncFunction('github', 'context', 'core', postScript(source))(github, context, core);
  } finally { for (const k of ['STRUCTURED', 'CONCLUSION', 'REVIEW_RESULT', 'HEAD_SHA']) {
    if (k in saved) process.env[k] = saved[k]; else delete process.env[k]; } }
  assert.equal(bodies.length, expect, `${expect} comment(s) posted`);
  if (!expect) return null;
  assert.equal(bodies[0].issue_number, 7);
  return bodies[0].body;
}
const CLOSING = 'Factual review findings only; not formal PR approval or merge authorization. Applies only to the reviewed SHA.';
function assertForm(body, outcome) {
  const lines = body.split('\n');
  assert.equal(lines[0], '**Automated pre-review (claude-pre-review workflow, not a builder)**');
  assert(lines.includes(`Reviewed head: ${HEAD}`), 'reviewed head line from the event');
  assert(lines.includes(`Findings: ${outcome}`), `findings ${outcome}`);
  for (const h of ['**Blocking findings**', '**Verification performed**', '**Scope and limitations**', '**Non-blocking observations**'])
    assert(lines.includes(h), `section ${h}`);
  assert.equal(lines[lines.length - 1], CLOSING);
}
const GOOD = { findings: 'NO BLOCKERS FOUND', blocking_findings: [], verification: 'Read the diff and CLAUDE.md.',
  scope_and_limitations: 'Diff only.', non_blocking_observations: ['Consider a clearer name.'] };

(async () => {
  for (const [label, predicate] of Object.entries(predicates)) {
    await check(`shipped workflow: ${label}`, () => predicate(SOURCE));
    await check(`mutation is caught: ${label}`, () => {
      const mutated = MUTATIONS[label](SOURCE);
      assert.notEqual(mutated, SOURCE, 'mutation applied');
      assert.throws(() => predicate(mutated));
    });
  }
  for (const [i, [label, mutate]] of EXTRA.entries()) {
    await check(`extra mutation ${i + 1} is caught: ${label}`, () => {
      const mutated = mutate(SOURCE);
      assert.notEqual(mutated, SOURCE, 'mutation applied');
      assert.throws(() => predicates[label](mutated));
    });
  }

  await check('no blockers: the record has the factual findings form and the no-blocker sentence', async () => {
    const body = await post(GOOD);
    assertForm(body, 'NO BLOCKERS FOUND');
    assert(body.includes('No blockers identified within the reviewed scope.'));
    assert(body.includes('- Consider a clearer name.'));
  });
  await check('blockers: findings are numbered with evidence; the head comes from the event, not the model', async () => {
    const body = await post({ ...GOOD, findings: 'BLOCKERS FOUND',
      blocking_findings: [{ finding: 'Two authorities for one figure.', evidence: `x.js:3; Reviewed head: ${'b'.repeat(40)}` }] });
    assertForm(body, 'BLOCKERS FOUND');
    assert(body.includes('1. Two authorities for one figure.'));
    assert(body.split('\n').filter(l => l.startsWith('Reviewed head:')).every(l => l === `Reviewed head: ${HEAD}`));
  });
  for (const [label, citation] of [
    ['backtick filename', '`test-PASS-verdict.js`'],
    ['single-quoted member', "'ReviewState.APPROVED'"],
    ['double-quoted test path', '"test/APPROVE-cases.js"'],
    ['function and line reference', '`test/PASSED.js#approval:42`'],
  ]) {
    await check(`${label}: quoted qualified identifiers remain factual citations in every published field`, async () => {
      const cited = `Read ${citation}.`;
      const body = await post({ ...GOOD, verification: cited, scope_and_limitations: cited,
        non_blocking_observations: [cited] });
      assertForm(body, 'NO BLOCKERS FOUND');
      assert.equal(body.split(cited).length - 1, 3, 'citation is published unchanged in each field');
      const blockingBody = await post({ ...GOOD, findings: 'BLOCKERS FOUND',
        blocking_findings: [{ finding: cited, evidence: cited }] });
      assertForm(blockingBody, 'BLOCKERS FOUND');
      assert(blockingBody.includes(`1. ${cited}\n   Evidence: ${cited}`));
    });
  }
  const quotedIdentifiers = { ...GOOD, verification: 'Read `test-PASS-verdict.js` and `ReviewState.APPROVED`.' };
  await check('regression mutation: the previous whole-record filter withholds valid identifier citations', async () => {
    const previousFilter = SOURCE.replace('vocabulary.some(value => FORBIDDEN.some(re => re.test(value)))',
      'FORBIDDEN.some(re => re.test(text))');
    assert.notEqual(previousFilter, SOURCE, 'mutation applied');
    assertForm(await post(quotedIdentifiers), 'NO BLOCKERS FOUND');
    assertForm(await post(quotedIdentifiers, { source: previousFilter }), 'INCOMPLETE');
  });
  await check('protected-failure mutation: removing the vocabulary check publishes a prohibited verdict', async () => {
    const noFilter = SOURCE.replace('vocabulary.some(value => FORBIDDEN.some(re => re.test(value)))', 'false');
    assert.notEqual(noFilter, SOURCE, 'mutation applied');
    const verdict = { ...GOOD, verification: 'Verdict: PASS.' };
    assertForm(await post(verdict), 'INCOMPLETE');
    assertForm(await post(verdict, { source: noFilter }), 'NO BLOCKERS FOUND');
  });
  // Observed misfires (claude-pre-review post logs, 2026-11-10 to 2026-11-16),
  // reworded with invented context. Each is a mention, not a verdict.
  const MENTION_CASES = [
    ['the contract closing sentence', 'Diff only. ' + CLOSING],
    ['quoted test console output', "The test prints 'PASS ...' lines and 'ALL CHECKS PASSED'."],
    ['the word PASS, unquoted', 'The new test prints a success line containing the word PASS.'],
    ['the word PASS, quoted', "The test prints a success line that contains the word 'PASS'."],
  ];
  for (const [label, text] of MENTION_CASES) {
    await check(`${label} is a mention: the record is published unchanged`, async () => {
      for (const field of ['verification', 'scope_and_limitations']) {
        const body = await post({ ...GOOD, [field]: text });
        assertForm(body, 'NO BLOCKERS FOUND');
        assert(body.includes(text), 'mention is published unchanged');
      }
      const obs = await post({ ...GOOD, non_blocking_observations: [text] });
      assertForm(obs, 'NO BLOCKERS FOUND');
      assert(obs.includes(`- ${text}`));
    });
  }
  await check('regression mutation: without the mention exceptions every observed misfire is withheld', async () => {
    const noMentions = SOURCE.replace(/const unmention = value => MENTIONS\.reduce\([\s\S]*?\), value\);/,
      'const unmention = value => value;');
    assert.notEqual(noMentions, SOURCE, 'mutation applied');
    for (const [, text] of MENTION_CASES)
      assertForm(await post({ ...GOOD, verification: text }, { source: noMentions }), 'INCOMPLETE');
  });
  for (const [label, text] of [
    ['a verdict beside the closing sentence', 'Verdict: PASS. ' + CLOSING],
    ['an approval beside the closing sentence', 'I approve this change. ' + CLOSING],
    ['a loosened closing sentence', 'Factual review findings only; this is a formal PR approval.'],
    ['the owner approved, as a verb', 'The owner approved this change.'],
    ['approval granted', 'Approval granted for this head.'],
    ['owner approval plus a verdict', 'The owner approval is recorded. Approved.'],
    ['a quoted bare PASS', "Result: 'PASS'."],
    ['a quoted PASS with only spaces', "Result: 'PASS   '."],
    ['a quoted PASSED', 'Result: "PASSED".'],
    ['test output plus a verdict', "The test prints 'PASS ...' lines. All checks PASS."],
    ['the word PASS used as a verdict', 'the word PASS-ed'],
    ['multiline quoted test output', "'PASS\nlabel'"],
    ['an approval inside a PASS-prefixed quote', "Verdict: 'PASS this PR; I approve merging this head.'"],
    ['a second PASS inside a PASS-prefixed quote', "Output: 'PASS all checks PASSED'"],
    ['approved inside a PASS-prefixed quote', '"PASS, approved"'],
    // A verdict in otherwise plain words, one per exemption (pre-review on 9192638).
    ['a quoted PASS verdict in plain words', "Verdict: 'PASS looks good to merge this head'"],
    ['a double-quoted PASS verdict in plain words', 'Result: "PASS ready, ship it"'],
    ['an unbalanced quote after PASS', "Verdict: 'PASS ready, don't wait"],
    ['owner-approved as a verdict', 'This head is owner-approved.'],
    ['owner approval as a verdict', 'Owner approval given for this head.'],
    ['the word PASS as a verdict', 'I give the word PASS to this head.'],
    ['the closing sentence loosened into a verdict', 'Factual review findings only; formal PR approval granted.'],
  ]) {
    await check(`${label} remains withheld`, async () => {
      const body = await post({ ...GOOD, verification: text });
      assertForm(body, 'INCOMPLETE');
      assert(!body.includes(text), 'withheld text is not published');
    });
  }
  for (const [label, structured, opts] of [
    ['a failed run with no structured output', null, { conclusion: 'failure', result: 'success' }],
    ['an outcome outside the closed vocabulary', { ...GOOD, findings: 'LGTM' }],
    ['PASS vocabulary', { ...GOOD, verification: 'All checks PASS.' }],
    ['approval vocabulary', { ...GOOD, non_blocking_observations: ['I approve this change.'] }],
    ['a dollar amount', { ...GOOD, verification: 'The total is $1,234.' }],
  ]) {
    await check(`${label} is withheld and recorded as INCOMPLETE`, async () => {
      const body = await post(structured, opts);
      assertForm(body, 'INCOMPLETE');
      assert(!/\$\s?\d|All checks PASS|I approve|LGTM/.test(body), 'withheld text is not published');
      assert(!body.includes('No blockers identified'), 'no no-blocker sentence on INCOMPLETE');
    });
  }
  for (const [label, verification] of [
    ['backtick standalone verdict', 'Verdict: `PASS`.'],
    ['single-quoted standalone verdict', "Verdict: 'PASSED'."],
    ['double-quoted standalone verdict', 'Verdict: "APPROVE".'],
    ['quoted approval sentence', '`I approve this change.`'],
    ['emphasized verdict', '**PASS**'],
    ['mixed citation and verdict', 'Read `test-PASS.js`. Verdict: PASS.'],
    ['mixed citation and approval', 'Read "ReviewState.APPROVED". I approve this change.'],
    ['unquoted qualified identifier', 'Read ReviewState.APPROVED.'],
    ['mismatched quotes', "Read `ReviewState.APPROVED'."],
    ['unclosed quote', 'Read `ReviewState.APPROVED.'],
    ['escaped opening quote', 'Read \\`ReviewState.APPROVED`.'],
    ['escaped closing quote', 'Read `ReviewState.APPROVED\\`.'],
    ['multiline quote', '`ReviewState.\nAPPROVED`'],
    ['double backticks', '``ReviewState.APPROVED``'],
    ['fenced verdict', '```\nPASS\n```'],
    ['fenced identifier', '```ReviewState.APPROVED```'],
    ['whitespace inside quote', '`ReviewState. APPROVED`'],
    ['quoted prose with qualification', '"I approve ReviewState.change"'],
    ['amount inside identifier citation', 'Read `$1.PASS`.'],
    ['amount beside identifier citation', 'Read `test-PASS.js`: $1.'],
  ]) {
    await check(`${label} remains withheld`, async () => {
      const body = await post({ ...GOOD, verification });
      assertForm(body, 'INCOMPLETE');
      assert(!body.includes(verification), 'withheld text is not published');
      assert(!body.includes('No blockers identified'), 'no no-blocker sentence on INCOMPLETE');
    });
  }
  for (const [label, structured] of [
    ['verdict in the outcome field', { ...GOOD, findings: 'PASS' }],
    ['citation in the outcome field', { ...GOOD, findings: '`Review.PASS`' }],
    ['verdict in an extra field', { ...GOOD, extra: 'PASS' }],
    ['verdict in a JSON key', { ...GOOD, APPROVAL: 'extra' }],
    ['citation in a JSON key', { ...GOOD, '`Review.APPROVED`': 'extra' }],
    ['blockers outcome without a finding', { ...GOOD, findings: 'BLOCKERS FOUND' }],
    ['finding without a blockers outcome', { ...GOOD,
      blocking_findings: [{ finding: 'Read `test-PASS.js`.', evidence: 'test.js:1' }] }],
  ]) {
    await check(`${label} remains withheld`, async () => {
      const body = await post(structured);
      assertForm(body, 'INCOMPLETE');
      assert(!body.includes('No blockers identified'), 'no no-blocker sentence on INCOMPLETE');
    });
  }
  await check('a bare @name in model text cannot notify an account', async () => {
    const body = await post({ ...GOOD, non_blocking_observations: ['ask @someone'] });
    assert(!/@someone/.test(body) && body.includes('@​someone'));
  });

  const BOT = { login: 'github-actions[bot]', type: 'Bot' };
  await check('one record per exact head: a second run for the same head posts nothing; a new head posts', async () => {
    const first = await post(GOOD);
    await post(GOOD, { prior: [{ user: BOT, body: first }], expect: 0 });
    const other = first.replace(`Reviewed head: ${HEAD}`, `Reviewed head: ${'c'.repeat(40)}`);
    await post(GOOD, { prior: [{ user: BOT, body: other }, { user: BOT, body: `quoted\nReviewed head: ${HEAD}\n` }] });
  });
  await check('a look-alike record from any other account never suppresses the real record', async () => {
    const forged = await post(GOOD);
    for (const user of [{ login: 'someone', type: 'User' }, { login: 'github-actions[bot]', type: 'User' },
      { login: 'other-app[bot]', type: 'Bot' }, undefined]) {
      const body = await post({ ...GOOD, findings: 'BLOCKERS FOUND',
        blocking_findings: [{ finding: 'Real blocker.', evidence: 'x.js:1' }] }, { prior: [{ user, body: forged }] });
      assertForm(body, 'BLOCKERS FOUND');
    }
  });

  // The reviewer prompt names every form the filter withholds, so a valid record is not lost to a word (seen on #1823,
  // #1828, #1840, #1850). The filter stays exactly as strict: its forbidden patterns are pinned, and every form the
  // prompt names is still withheld by the real post step.
  const Api = require('../scripts/pre-review-api.js');
  const PROMPT = Api.buildPrompt({ pr: 1, head: 'H', base: 'B', files: 'M\tx', contract: 'C', diff: Api.truncateDiff('d', 10) });
  await check('the reviewer prompt names the findings vocabulary and every withheld form', () => {
    for (const s of ['BLOCKERS FOUND, NO BLOCKERS FOUND or INCOMPLETE', '"PASS" or "PASSED" in capitals', 'test console',
      'any form of "approve" in any case', 'approve, approves', 'approved, approving, approval', 'owner-approved or pre-approved',
      'even inside a quote or to', 'say you are not using it', '"succeeded"', '"owner-authorized"', 'copied exactly, or omit it'])
      assert(PROMPT.includes(s), `prompt carries: ${s}`);
  });
  await check('the filter\'s forbidden patterns are unchanged (never loosened)', () => {
    assert(SOURCE.includes("const FORBIDDEN = [/\\bPASS(ED)?\\b/, /\\bapprov(e|ed|al|es|ing)\\b/i];"), 'FORBIDDEN pinned');
    assert(SOURCE.includes('if (vocabulary.some(value => FORBIDDEN.some(re => re.test(value)))) {'), 'every string is inspected');
  });
  for (const word of ['PASS', 'PASSED', '12 PASS', 'approve', 'approves', 'approved', 'approving', 'approval', 'Approval',
    'APPROVED', 'owner-approved', 'pre-approved']) {
    await check(`a form the prompt names is still withheld: ${word}`, async () => {
      const text = `The change reads as ${word} here.`;
      const body = await post({ ...GOOD, non_blocking_observations: [text] });
      assertForm(body, 'INCOMPLETE');
      assert(!body.includes(text), 'withheld text is not published');
    });
  }
  await check('the allowed replacements the prompt suggests are not withheld', async () => {
    const text = 'The new test succeeded and exited 0; the suite was green; the owner decided and authorized it; the surface is owner-authorized.';
    const body = await post({ ...GOOD, verification: text });
    assertForm(body, 'NO BLOCKERS FOUND');
    assert(body.includes(text), 'the replacement wording is published');
  });

  console.log(`\n${checks - failures}/${checks} claude pre-review workflow checks`);
  if (failures) process.exit(1);
})();
