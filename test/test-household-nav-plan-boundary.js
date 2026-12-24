'use strict';
/* Household information architecture: Budget (/) is the only household page and has no page nav,
 * and a pay-period waterfall that ends at Balance After Deductions. (Talk was removed: #821
 * comment 6786692208; the legacy Bills / Subscriptions / Credit / Forecast / Modellers /
 * Plan spend pages were deleted and their URLs redirect to /.)
 *
 * Presentation only. Forecast still computes the extra-debt / big-purchase
 * chain and the projected ending; this suite proves those fields survive and
 * still reconcile by independent arithmetic, while the pay-period waterfall
 * drawing (public/stack-saved-close.js, the drawing the Stack page keeps) prints
 * nothing past Q07 and no page script prints the removed rows.
 *
 * The last section starts server.js with synthetic secrets so Budget is proved
 * served behind the session gate and a deleted legacy URL redirects to /.
 */
// The "never" assertions read every page script the Stack page loads (test/lib/page-scripts.js).
const { neverRaw } = require('./lib/page-scripts');
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const F = require('../public/forecast.js');
const data = require('../data.json');
const periods = require('../public/periods.json');
const { sourceText } = require('./test-source-text');

const ROOT = path.join(__dirname, '..');
const PASS = 'synthetic-site-password';
const SECRET = 'synthetic-session-secret';

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`);
};
const near = (a, b, eps = 0.005) => Math.abs(Number(a) - Number(b)) <= eps;
const read = file => sourceText(fs.readFileSync(path.join(ROOT, file), 'utf8'));
const exists = file => fs.existsSync(path.join(ROOT, file));

const REMOVED_ROWS = [
  'Extra credit-card repayment',
  'Balance after debt repayment',
  'Big-purchase savings',
  'Projected ending balance',
];
const KEPT_ROWS = [
  'Income',
  'Bills',
  'Balance after bills',
  'Household budget',
  'Balance After Deductions',

];

function siteNav(html) {
  const match = /<nav class="sitenav(?: [^"]*)?" aria-label="Pages">([\s\S]*?)<\/nav>/.exec(html);
  if (!match) return null;
  return [...match[1].matchAll(/<a href="([^"]+)"([^>]*)>([\s\S]*?)<\/a>/g)].map(m => {
    const labelled = /class="sitenav-label"[^>]*>([^<]+)</.exec(m[3]);
    return {
      href: m[1],
      current: /aria-current="page"/.test(m[2]),
      label: (labelled ? labelled[1] : m[3]).replace(/<[^>]+>/g, '').trim(),
    };
  });
}

function currentAdvice() {
  const plan = data.plan;
  const asOf = data.meta.asOf;
  return F.recommend(plan, asOf, {
    scenario: 'expected',
    targetBuffer: plan.defaults.targetBuffer,
    extraDebtMonthly: 0,
    disabled: [],
    fundingSources: plan.funding && plan.funding.options,
    debts: data.debts,
    extraFacilities: data.revolvingExtra,
    extraDebtTarget: plan.nextDollar && plan.nextDollar.target,
    periods,
    paypalPerMonth: data.paypal && data.paypal.perMonth,
  });
}

console.log('=== 1. Budget has no page nav ===');
{
  const page = read('public/index.html');
  ok(siteNav(page) === null, 'the Budget page has no page nav');
  ok(!/class="sitenav sitenav-household"/.test(page),
    'the Budget page does not reserve a household dock');
  ok(/class="blend-brand"/.test(page) && /data-blend-theme/.test(page),
    'the Budget header is the logo and the theme control');
  ok(!/data-nav="budget"/.test(page) && !/data-nav="forecast"/.test(page),
    'Budget does not print the household destination links');
}

console.log('\n=== 3. Deep Dive and Records are removed; Budget has no page nav ===');
{
  ok(siteNav(read('public/index.html')) === null, 'index.html has no page nav');
  for (const file of ['deepdive.html', 'deepdive.js', 'records.html', 'records.js']) {
    ok(!exists('public/' + file), `${file} is removed (#822); its path still redirects to /`);
  }
}

console.log('=== 4 + 5. Stack leaves the retired advisory blocks off Budget ===');
{
  for (const prompt of REMOVED_ROWS) {
    ok(!neverRaw(new RegExp(prompt)).length, 'no page script carries the retired prompt');
  }
  ok(!neverRaw(/data-payday-first-card|data-payday-big-purchases|Other credit cards/).length,
    'the retired card and big-purchase rows stay absent');
  ok(!neverRaw(/data-operating-warnings|operating-limit warn|There is no feasible weekly cap/).length,
    'the retired advisory stays absent');
  const saved = read('public/stack-waterfall.js').split('function savedCloseHtml')[1];
  ok(saved && /Balance After Deductions/.test(saved) && !/projectedEnding|afterDebtRepayment/.test(saved),
    'the held close prints Balance After Deductions without walking further');
}

console.log('\n=== 6. Forecast still computes the chain past the household-budget boundary ===');
{
  const advice = currentAdvice();
  const alloc = advice.paydayAllocation;
  const periodsOut = advice.defaultView.calendarPeriods || [];
  const active = periodsOut.find(p => p.role === 'active');
  const next = periodsOut.find(p => p.role === 'future');
  ok(active && active.extraDebt && typeof active.extraDebt.allocated === 'number'
      && Array.isArray(active.bigPurchases) && active.firstCard,
    'the active period still carries extraDebt, firstCard, and bigPurchases');
  if (active.afterHouseholdBudget != null) {
    const purchasesTaken = (active.bigPurchases || [])
      .reduce((s, r) => s + (Number(r.allocation) || 0), 0);
    const independentAfterDebt = Math.round((active.afterHouseholdBudget - active.extraDebt.allocated) * 100) / 100;
    const independentEnding = Math.round((independentAfterDebt - purchasesTaken) * 100) / 100;
    ok(typeof active.afterDebtRepayment === 'number'
        && typeof active.projectedEnding === 'number',
      'Balance After Deductions still publishes afterDebtRepayment and projectedEnding');
    ok(near(active.afterDebtRepayment, independentAfterDebt),
      'afterDebtRepayment = afterHouseholdBudget − extraDebt.allocated (independent arithmetic)');
    ok(near(active.projectedEnding, independentEnding),
      'projectedEnding = afterDebtRepayment − Σ big-purchase allocation (independent arithmetic)');
    const cashLeftover = active.paydayBoundaryOpening === true
      && active.opening != null && active.incomeAdded != null
      && active.periodBillLoad != null && active.budgetHold != null
      ? Math.round((Number(active.opening) + Number(active.incomeAdded)
        - Number(active.periodBillLoad) - Number(active.budgetHold)) * 100) / 100
      : null;
    if (cashLeftover != null) {
      ok(next && next.openingKnown && near(next.opening, cashLeftover),
        'the next pay period opens from cash leftover, not from Balance After Deductions');
    } else {
      ok(!next || next.opening == null || next.openingSource !== 'carry-forward'
          || !near(next.opening, active.projectedEnding),
        'next period does not inherit Balance After Deductions as its opening');
    }
  } else {
    ok(false, 'Balance After Deductions publishes without a payday-boundary opening');
  }
  // Amendment 3.3, decision 4: unidentified evidence gives no spending permission, transfer or sweep amount. The
  // committed plan has essential targets that were never set and no current reading, so the allocation proposes no extra-debt
  // amount and prints no running leftover (never a $0).
  ok(alloc && alloc.extraDebt && alloc.extraDebt.allocated === null && alloc.available === null
      && !alloc.runningLeftover,
    'paydayAllocation withholds extraDebt and the running leftover while an essential target is unknown');
  const { readForecastEngineSource } = require('./lib/engine-source');
  const forecastSrc = sourceText(readForecastEngineSource());
  ok(/projectedEnding:\s*afterBigPurchases/.test(forecastSrc)
      && /afterDebtRepayment,/.test(forecastSrc)
      && /bigPurchases:\s*purchases\.items/.test(forecastSrc),
    'forecast.js still publishes projectedEnding, afterDebtRepayment and bigPurchases on each period');
}

console.log('\n=== 7. Budget is served behind the incumbent session gate; legacy URLs redirect ===');
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(err => err ? reject(err) : resolve(port));
    });
    server.on('error', reject);
  });
}
function startAtlas(env) {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
      cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGTERM');
      reject(new Error('server start timeout\n' + stderr));
    }, 8000);
    child.stdout.on('data', chunk => {
      stdout += chunk;
      if (!settled && /listening/.test(stdout)) {
        settled = true;
        clearTimeout(timer);
        resolve({
          stop: () => new Promise(done => {
            child.once('exit', () => done());
            child.kill('SIGTERM');
            setTimeout(() => { try { child.kill('SIGKILL'); } catch (e) { /* already gone */ } }, 2000);
          }),
        });
      }
    });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('exit', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`server exited ${code}\n${stderr}`));
    });
  });
}
(async () => {
  const port = await freePort();
  const env = Object.assign({}, process.env);
  for (const key of Object.keys(env)) {
    if (/^(ATLAS_|LUNCHMONEY_)/.test(key)) delete env[key];
  }
  Object.assign(env, { SITE_PASSWORD: PASS, SESSION_SECRET: SECRET, PORT: String(port) });
  const atlas = await startAtlas(env);
  const base = `http://127.0.0.1:${port}`;
  try {
    const login = await fetch(`${base}/login`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `password=${encodeURIComponent(PASS)}`,
    });
    const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    ok(login.status === 302 && /^hfd_session=/.test(cookie), 'synthetic login issues a session');
    // Every legacy page and its script is switched off (one list in server.js;
    // full alias proof in test-legacy-pages-switched-off.js). Their nav markup
    // facts stay pinned against the files themselves in the sections above.
    {
      const res = await fetch(base + '/', { headers: { cookie } });
      const body = await res.text();
      ok(res.status === 200 && siteNav(body) === null && /<script src="\/stack-shell\.js">/.test(body)
          && !/id="operating-surface"/.test(body),
        '/ serves 200 with the Stack page shell and no page nav');
      ok(/no-store/.test(res.headers.get('cache-control') || '')
          && /script-src 'self'/.test(res.headers.get('content-security-policy') || ''),
        '/ carries the incumbent no-store and CSP headers');
    }
    // Smoke only: test-legacy-pages-switched-off.js owns the full redirect contract.
    {
      const res = await fetch(base + '/bills.html', { headers: { cookie }, redirect: 'manual' });
      ok(res.status === 302 && (res.headers.get('location') || '') === '/',
        '/bills.html answers 302 to / for a session (switched off)');
    }
    for (const removed of ['/talk.html', '/talk.js']) {
      const res = await fetch(base + removed, { headers: { cookie }, redirect: 'manual' });
      ok(res.status === 404, `${removed} is not served to a session (Talk removed)`);
    }
  } finally {
    await atlas.stop();
  }
  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' CHECK(S) FAILED'}`);
  process.exit(failures === 0 ? 0 : 1);
})().catch(err => {
  console.error(err);
  process.exit(1);
});
