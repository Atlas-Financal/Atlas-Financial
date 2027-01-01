'use strict';
// James stands in for Money, on the page: real Chromium at 390 x 844 with touch, on the real server. Money and James are local
// stand-ins. `node test/test-money-chat-stand-in-browser.js` (skips when Playwright is absent).
//
// Failure it detects: the page not saying who has the message, or in other words than the owner's; James's answer without his name; a
// Yes under a line that no longer counts, or one that reaches the wrong assistant; "Not delivered" or a repeat after a restart.
// Release decision: any failure blocks. Invented data only; keys made for the run. The server's clock is moved, not waited for.
let chromium;
try { require.resolve('playwright'); ({ chromium } = require('playwright')); }
catch (_) { console.log('money stand-in browser: skipped (Playwright not installed)'); process.exit(0); }
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const clockNow = Date.now; let ahead = 0; Date.now = () => clockNow() + ahead; // before the server takes its clock
const { createApplication } = require('../server.js');
const fx = require('./fixtures/budget-surface-data');

const key = () => crypto.randomBytes(24).toString('base64url');
const ENV = { SITE_PASSWORD: key(), SESSION_SECRET: key(), MONEY_WEBHOOK_URL: 'https://money.example.test/run', MONEY_WEBHOOK_KEY: key(), MONEY_REPLY_KEY: key(), JAMES_CHAT_KEY: key() };
const LINE = 'Money isn\u2019t answering, James has it. A few minutes.', MIN = 60000;
const say = console.log.bind(console); console.log = () => {};
let passed = 0;
async function check(name, fn) { await fn(); passed += 1; say('  ok ' + name); }
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (test, label, ms = 20000) => { const end = clockNow() + ms; while (!(await test())) { if (clockNow() > end) throw new Error('deadline: ' + label); await wait(50); } };
const real = globalThis.fetch; let inbox = [], accept = 200, base, server;
globalThis.fetch = async (url, options) => { assert.equal(String(url), ENV.MONEY_WEBHOOK_URL); inbox.push(JSON.parse(options.body)); return { status: accept, body: null }; };
const start = port => new Promise(resolve => { server = createApplication({ env: ENV, baseSource: async () => fx.served({ mortgageObligation: true }) }).listen(port, '127.0.0.1', () => { base = 'http://127.0.0.1:' + server.address().port; resolve(); }); });
const stop = () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
const anew = async () => { const { port } = server.address(); await stop(); await start(port); inbox = []; accept = 200; };
const answer = async (path, bearer, id, text, completed=false) => assert.equal((await real(base + path, { method: 'POST', headers: { authorization: 'Bearer ' + bearer, 'content-type': 'application/json' }, body: JSON.stringify({ id, text, ...(completed ? { completed:true } : {}) }) })).status, 200);
const money = (id, text) => answer('/money/answer', ENV.MONEY_REPLY_KEY, id, text), james = (id, text, completed) => answer('/james/answer', ENV.JAMES_CHAT_KEY, id, text, completed);
const claimJames = async id => assert.equal((await real(base+'/james/claim',{method:'POST',headers:{authorization:'Bearer '+ENV.JAMES_CHAT_KEY,'content-type':'application/json'},body:JSON.stringify({id})})).status,200);
const fetched = async () => (await (await real(base + '/james/waiting', { headers: { authorization: 'Bearer ' + ENV.JAMES_CHAT_KEY } })).json()).messages;

(async () => {
  say('=== the chat with Money: James stands in, real Chromium ===');
  await start(0);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'] });
  const open = async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' }), page = await context.newPage(), errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await context.request.post(base + '/login', { form: { password: ENV.SITE_PASSWORD } });
    // A Money decision invokes the real page refresh. This invented baseSource
    // application has no provider; its force endpoint otherwise answers with
    // the old legacy 200 and starts a second reload during our explicit reload.
    // Stand in for the live provider admission just as the other chat suite
    // does, using the authenticated fixture's actual body and status.
    await context.route(u => u.pathname === '/data.json' && u.searchParams.has('refresh'), async route => {
      const force = new URL(route.request().url()).searchParams.get('refresh') === 'force';
      const now = await route.fetch({ url: base + '/data.json' });
      if (now.status() !== 200) return route.fulfill({ response: now });
      return route.fulfill({ response: now, status: force ? 202 : 200,
        headers: { ...now.headers(), ...(force ? { 'x-atlas-refresh-state': 'running' } :
          { 'x-atlas-observation-qualified': 'true', 'x-atlas-refresh-admission': 'eligible-for-display' }) } });
    });

    await page.goto(base + '/'); await page.locator('#money-bot').waitFor(); await page.locator('#money-bot').tap();
    return { context, page, errors, write: async text => { await page.fill('#money-msg', text); await page.press('#money-msg', 'Enter'); },
      heard: text => page.locator('.money-it p', { hasText: text }).waitFor(), line: () => page.locator('.money-wait').allTextContents(), notes: () => page.locator('.money-note').allTextContents(),
      names: () => page.locator('.money-it').evaluateAll(all => all.filter(e => e.querySelector('p')).map(e => e.querySelector('small:not(.money-sr)')?.textContent || '')),
      yes: async () => { await page.locator('.money-yes').waitFor(); await wait(1200); await page.locator('.money-yes').tap(); } };
  };
  try {
    await check('dots while Money has it; after three minutes one line, James\'s name on his answer, and the Yes goes to him alone', async () => {
      const s = await open(), { page } = s; await s.write('The invented bakery was a present'); await until(() => inbox.length === 1, 'sent');
      await page.locator('.money-dots').waitFor(); assert.deepEqual(await s.line(), ['']);
      ahead += 3 * MIN; await until(async () => (await s.line())[0] === LINE, 'the line'); assert.equal(await page.locator('.money-dots').count(), 0); assert.deepEqual(await s.notes(), []);
      const box = await page.locator('#money-comp').boundingBox(), at = await page.locator('.money-wait').boundingBox(); assert.ok(box.height <= 423 && at.x >= 0 && at.x + at.width <= 390, 'it fits');
      if (process.env.ATLAS_SHOT) await page.screenshot({ path: process.env.ATLAS_SHOT + '-waiting.png' });
      const [m] = await fetched(); assert.equal(m.id, inbox[0].id); await james(m.id, 'Move it to Gifts. OK?'); await s.heard('Move it to Gifts.'); assert.deepEqual([await s.names(), await s.line()], [['James'], []]);
      await money(m.id, 'I can move it now. OK?'); await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await s.heard('I can move it now.'); assert.deepEqual(await s.names(), ['James','Money'], 'late answer visible with its own name'); assert.equal(await page.locator('.money-yes').count(), 1, 'a Yes under James\'s question only');
      assert.ok(await page.locator('.money-it:has-text("Move it to Gifts.") + .money-quick').count());
      if (process.env.ATLAS_SHOT) await page.screenshot({ path: process.env.ATLAS_SHOT + '-answers.png' });
      await s.yes(); await until(async () => (await s.line())[0] === LINE, 'James has the Yes'); const got = await fetched(); assert.deepEqual(got.map(x => [x.text, x.question]), [['Yes', 'Move it to Gifts. OK?']]); assert.equal(inbox.length, 1);
      await james(got[0].id, 'Done.'); await s.heard('Done.'); assert.equal(await page.locator('.money-yes').count(), 0);
      const names = await s.names(); await page.reload(); await page.locator('#money-bot').tap(); await s.heard('Done.'); assert.deepEqual(await s.names(), names, 'the same after a reload'); assert.equal(await page.locator('.money-yes').count(), 0);
      assert.deepEqual(s.errors, []); await s.context.close();
    });

    await check('a refused webhook: the line at once; another phone sees it too, and only one Yes of two goes out', async () => {
      await anew(); accept = 404; const a = await open(), b = await open(); await a.write('Move the garage'); await until(async () => (await a.line())[0] === LINE, 'at once', 4000); assert.deepEqual(await a.notes(), []);
      const [m] = await fetched(); await james(m.id, 'To Fuel. OK?'); for (const s of [a, b]) { await s.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await s.heard('To Fuel.'); }
      await a.yes(); await until(async () => (await a.line())[0] === LINE, 'taken'); if (await b.page.locator('.money-yes').count()) { await b.yes(); await until(async () => !(await b.page.locator('.money-yes').count()), 'refused'); }
      assert.equal((await fetched()).length, 1); await a.context.close(); await b.context.close();
    });

    await check('Money takes a Yes and says nothing: James can be asked and told Yes all the same, and the old Yes is not offered again', async () => {
      await anew(); const s = await open(), { page } = s; await s.write('Move it'); await until(() => inbox.length === 1, 'sent'); await money(inbox[0].id, 'Move it to Gifts. OK?'); await s.heard('Move it to Gifts.');
      await s.yes(); await until(() => inbox.length === 2, 'Money has the Yes'); ahead += 3 * MIN; await s.write('Move it, please'); await until(async () => (await s.line())[0] === LINE, 'his'); const [m] = await fetched(); assert.equal(m.text, 'Move it, please');
      await james(m.id, 'It is not in Gifts yet. Move it? OK?'); await s.heard('It is not in Gifts yet.'); await s.yes(); await until(async () => (await fetched()).some(x => x.text === 'Yes'), 'the new Yes'); assert.equal(inbox.length, 2);
      await until(async () => (await s.notes()).includes('This question has changed. Please look again.'), 'the old Yes is over'); assert.equal(await page.locator('.money-late, .money-note button').count(), 0); assert.deepEqual(s.errors, []); await s.context.close();
    });

    await check('a yes to James without an answer: after thirty minutes one plain line and no button; an ordinary message: please ask again', async () => {
      await anew(); accept = 404; const s = await open(), { page } = s; await s.write('Move it'); await until(async () => (await s.line())[0] === LINE, 'his'); const [m] = await fetched(); await james(m.id, 'To Fuel. OK?');
      await s.yes(); await until(async () => (await s.line())[0] === LINE, 'the Yes'); await fetched(); ahead += 30 * MIN;
      await page.locator('.money-late').waitFor(); assert.equal(await page.locator('.money-late').textContent(), 'No answer to your Yes yet.'); assert.deepEqual([await s.line(), await page.locator('.money-late button').count()], [[], 0]);
      await s.write('And this'); await until(async () => (await s.line())[0] === LINE, 'his too'); ahead += 30 * MIN; await until(async () => (await s.notes()).includes('No answer came. Please ask again.'), 'said'); assert.equal(await page.locator('.money-note button').count(), 0);
      await s.context.close();
    });

    await check('a claimed change has an open notice; progress and late definite failure stay visible and clear it', async()=>{
      await anew();accept=404;const s=await open(),{page}=s;await s.write('Invented change');await until(async()=> (await s.line())[0]===LINE,'his');
      const [m]=await fetched();await james(m.id,'Invented change. OK?');await s.heard('Invented change.');await s.yes();
      await until(async()=> (await fetched()).some(x=>x.text==='Yes'),'yes');
      // The first fetch above takes the Yes once. Find its id on the signed-in page's own message list.
      const read=await s.context.request.get(base+'/money/messages',{headers:{'X-Atlas-Money':'same-origin'}});
      const id=(await read.json()).messages.findLast(x=>x.text==='Yes').id;await claimJames(id);
      await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await page.locator('.money-claim-open').waitFor();
      await page.evaluate(()=>{window.claimRefreshClicks=0;document.addEventListener('click',e=>{if(e.target.closest('[data-manual-refresh]'))window.claimRefreshClicks++;},true);});
      await s.write('Ordinary invented question');await until(async()=> (await fetched()).some(x=>x.text==='Ordinary invented question') || inbox.some(x=>x.text==='Ordinary invented question'),'Q/A not blocked');
      await james(id,'Working on it.');await s.heard('Working on it.');await wait(1700);assert.equal(await page.evaluate(()=>window.claimRefreshClicks),0,'progress does not consume the refresh receipt');ahead+=31*MIN;
      await james(id,'It failed, nothing was changed.',true);await s.heard('It failed, nothing was changed.');
      await until(async()=>!(await page.locator('.money-claim-open').count()),'claim cleared');assert.equal(await page.locator('.money-late').count(),0);
      await until(async()=>await page.evaluate(()=>window.claimRefreshClicks)===1,'definite outcome schedules the existing refresh');assert.deepEqual(s.errors,[]);await s.context.close();
    });

    await check('a restart while James has it: "No answer came", never "Not delivered", and no button to repeat it', async () => {
      await anew(); accept = 404; const s = await open(); await s.write('Move it'); await until(async () => (await s.line())[0] === LINE, 'his'); await fetched(); await anew();
      await until(async () => (await s.notes()).length, 'said'); assert.deepEqual(await s.notes(), ['No answer came. Please ask again.']); assert.equal(await s.page.locator('.money-note button').count(), 0); assert.deepEqual(await s.line(), []);
      assert.deepEqual(s.errors, []); await s.context.close();
    });
    say(`ALL MONEY STAND-IN BROWSER CHECKS PASSED (${passed})`);
  } finally { await browser.close(); await stop(); }
})().catch(error => { process.exitCode = 1; console.error(error); });
