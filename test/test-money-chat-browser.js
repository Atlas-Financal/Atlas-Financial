'use strict';
// The chat with Money in real Chromium, on the real server, at 390 px with touch and on a desktop. Money is a local stand-in
// that accepts, waits and posts its answer. `node test/test-money-chat-browser.js` (skips when Playwright is absent).
//
// Failure it detects: the figure or its bar covering more than half of the screen; a quick question leaving the browser; more
// than the shown fields going out; an answer drawn as markup or with a link; a question the page asks too often, or while
// hidden; a page that says something wrong after a failure or a restart; a figure of the page changed by any of it; the page
// not working when this script is missing or throws; anything of it on a page whose server is not set up for it.
// Release decision: any failure blocks. Invented data only (test/fixtures/budget-surface-data.js); keys made for the run.
let chromium;
try { require.resolve('playwright'); ({ chromium } = require('playwright')); }
catch (_) { console.log('money chat browser: skipped (Playwright not installed)'); process.exit(0); }
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const { createApplication } = require('../server.js');
const fx = require('./fixtures/budget-surface-data');

const key = () => crypto.randomBytes(24).toString('base64url');
const PASS = key(), URL_OUT = 'https://money.example.test/run';
const ENV = { SITE_PASSWORD: PASS, SESSION_SECRET: key(), MONEY_WEBHOOK_URL: URL_OUT, MONEY_WEBHOOK_KEY: key(), MONEY_REPLY_KEY: key() };
const PLAIN = { SITE_PASSWORD: PASS, SESSION_SECRET: key() };
const say = console.log.bind(console);
console.log = () => {}; // the server's own timing lines
let passed = 0;
async function check(name, fn) { await fn(); passed += 1; say('  ok ' + name); }
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (test, label, ms = 15000) => { const end = Date.now() + ms; while (!(await test())) { if (Date.now() > end) throw new Error('deadline: ' + label); await wait(50); } };

const real = globalThis.fetch, inbox = [];
let base, standBase, reply = () => null, accept = 200, slow = null;
globalThis.fetch = (url, options) => { assert.equal(String(url), URL_OUT); return real(standBase, options); };
const stand = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; }).on('end', async () => {
    const m = JSON.parse(body); inbox.push(m);
    if (accept === 'broken') return req.socket.destroy();
    if (slow) await slow;
    res.writeHead(accept); res.end();
    const text = accept === 200 && reply(m);
    if (text) setTimeout(() => real(base + '/money/answer', { method: 'POST', headers: { authorization: 'Bearer ' + ENV.MONEY_REPLY_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ id: m.id, text }) }), 1200);
  });
});
const listen = (server, port = 0) => new Promise(resolve => { const s = server.listen(port, '127.0.0.1', () => resolve(s)); });
const addressOf = s => 'http://127.0.0.1:' + s.address().port;
const app = env => createApplication({ env, baseSource: async () => fx.served({ mortgageObligation: true }) });
const stop = s => new Promise(resolve => { s.close(resolve); s.closeAllConnections(); });

(async () => {
  say('=== the chat with Money: real Chromium ===');
  await listen(stand); standBase = addressOf(stand);
  let server = await listen(app(ENV)); base = addressOf(server);
  const bare = await listen(app(PLAIN));
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'] });
  async function open(options, at = base, before = async () => {}) {
    const context = await browser.newContext(options), page = await context.newPage();
    const errors = [], asks = [], external = [], files = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('dialog', d => { errors.push('dialog'); d.dismiss(); });
    context.on('request', r => { const u = new URL(r.url()); if (u.origin !== at) external.push(u.href); if (u.pathname === '/money/messages' && r.method() === 'GET') asks.push(Date.now()); if (u.pathname.startsWith('/money-bot')) files.push(u.pathname); });
    await context.request.post(at + '/login', { form: { password: PASS } });
    // A refresh as the live server answers it: accepted, and running in the background (this test's server has no provider behind it).
    const presses = []; let refreshSettled = false;
    await context.route(u => u.pathname === '/data.json' && u.searchParams.has('refresh'), async route => {
      const force = route.request().url().endsWith('force'); if (force) presses.push(Date.now());
      const now = await route.fetch({ url: at + '/data.json' }); if (now.status() !== 200) return route.fulfill({ response: now });
      if (!force && refreshSettled) return route.fulfill({ response: now, status: 200,
        headers: { ...now.headers(), 'x-atlas-observation-qualified': 'true', 'x-atlas-refresh-admission': 'eligible-for-display' } });
      await route.fulfill({ response: now, status: force ? 202 : 200, headers: { ...now.headers(), 'x-atlas-refresh-state': 'running' } });
    });
    await before(context, page);
    await page.goto(at + '/');
    await page.locator('#stack-root [data-stack-card="budget"]').waitFor();
    const press = locator => (options.hasTouch ? locator.tap() : locator.click());
    const lines = who => page.locator(who === 'me' ? '.money-me p' : '.money-it p').allTextContents();
    const figures = () => page.$$eval('#stack-root [data-stack-pile]', els => els.map(e => e.textContent).join('\n'));
    const write = async text => { await page.fill('#money-msg', text); await page.press('#money-msg', 'Enter'); };
    const half = async () => { const box = await page.locator('#money-comp').boundingBox(); assert.ok(box.height <= options.viewport.height / 2 + 1, 'at most half of the height: ' + box.height); assert.ok(box.x >= 0 && box.x + box.width <= options.viewport.width); };
    return { context, page, errors, asks, external, files, press, presses, lines, figures, write, half, settleRefresh: () => { refreshSettled = true; } };
  }
  const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' }, desk = { viewport: { width: 1280, height: 860 }, reducedMotion: 'reduce' };
  try {
    for (const [name, options] of [['390 px, touch', phone], ['a desktop', desk]]) {
      inbox.length = 0; accept = 200;
      const port = server.address().port; await stop(server); server = await listen(app(ENV), port); // each begins with no conversation
      const s = await open(options), { page, press } = s, bot = page.locator('#money-bot');
      await bot.waitFor();
      const before = await s.figures();

      await check(name + ': the figure stands bottom right, a tap opens the bar, and a second tap closes it', async () => {
        const at = await bot.boundingBox();
        assert.ok(at.width === 60 && at.x + at.width >= options.viewport.width - 13 && at.y + at.height >= options.viewport.height - 13, JSON.stringify(at));
        assert.ok(!(await page.locator('#money-comp').isVisible()));
        await press(bot); await page.locator('#money-comp').waitFor(); await s.half();
        assert.ok(!(await page.locator('#money-log').isVisible()), 'no box before the first message');
        await press(bot); await page.locator('#money-comp').waitFor({ state: 'hidden' });
        await press(bot);
      });

      await check(name + ': a question about a figure is answered at once and stays in the browser', async () => {
        await s.write('How much is left for fuel?');
        await until(async () => (await s.lines('it')).length === 1, 'quick answer', 2000);
        assert.deepEqual([await s.lines('me'), await s.lines('it')], [['How much is left for fuel?'], ['Fuel has $85.80 left of $160.']]);
        assert.equal(inbox.length, 0);
        await s.half();
      });

      await check(name + ': a tap picks a row, a second one opens it, a purchase is picked in its sheet, and only what it shows goes to Money', async () => {
        reply = m => (m.text === 'Yes' ? 'Done. It is in Eating out now.' : 'I can move <b>Synthetic market</b>, $96.15, to Eating out.\n<img src=x onerror="document.title=1"> https://example.test/\nOK?');
        await press(page.locator('[data-stack-card="budget"] .sc-go'));
        const row = page.locator('[data-stack-sheet="budget:groceries"]');
        await press(row); assert.ok(await row.evaluate(e => e.classList.contains('money-picked')));
        assert.equal(await page.locator('.stack-sheet').count(), 0, 'the first tap does not open');
        await press(row); await page.locator('.stack-sheet').waitFor();
        await press(page.locator('.stack-sheet-tx > li', { hasText: 'Synthetic market' }));
        assert.deepEqual(await page.locator('.money-pk > span').allTextContents(), ['Synthetic market']);
        await s.write('That was eating out');
        await page.locator('.money-dots').waitFor();
        await until(() => inbox.length === 1, 'the stand-in has it');
        assert.deepEqual(inbox[0], { id: inbox[0].id, from: 'Dale', text: 'That was eating out', answering: null, question: null,
          selected: [{ kind: 'purchase', name: 'Synthetic market', date: 'Aug 19', amount: '$96.15', row: 'Groceries' }] });
        await until(async () => (await s.lines('it')).length === 2, 'the answer');
        assert.equal((await s.lines('it'))[1], reply({}), 'every character of it, as text');
        assert.equal(await page.locator('#money-stage img, #money-stage a, #money-stage b').count(), 0);
        await s.half();
      });

      await check(name + ': a yes is the next message, from whoever writes', async () => {
        await press(page.locator('#money-who'));
        await wait(1000); await press(page.locator('.money-yes'));
        await until(async () => (await s.lines('it')).length === 3, 'the second answer');
        assert.deepEqual(inbox.slice(1).map(({ from, text, answering, question, selected }) => [from, text, answering, question, selected]), [['Amanda', 'Yes', inbox[0].id, reply({}), []]], 'and it names its question');
        assert.equal(await page.locator('.money-yes').count(), 0, 'answered: no second yes to tap');
        assert.equal(await page.locator('.money-dots').count(), 0);
      });

      await check(name + ': a card and a line of the summary go by name alone, never with a balance', async () => {
        await page.keyboard.press('Escape');
        assert.ok(!(await page.locator('#money-comp').isVisible()) && await page.locator('.stack-sheet').isVisible(), 'Escape closes the bar first');
        await page.keyboard.press('Escape'); assert.equal(await page.locator('.stack-sheet').count(), 0);
        await press(bot);
        for (const sel of ['[data-stack-card="billsacct"] .sc-t', '#stack-root .wf-slab .sl']) {
          await page.locator(sel).evaluate(e => e.scrollIntoView({ block: 'start' }));
          await press(page.locator(sel));
          await s.write('Look at this ' + sel.length);
          await until(() => inbox.at(-1)?.text === 'Look at this ' + sel.length, 'sent');
          assert.equal(inbox.at(-1).selected.length, 1); assert.deepEqual(Object.keys(inbox.at(-1).selected[0]), ['kind', 'name']);
          assert.ok(!/\d/.test(JSON.stringify(inbox.at(-1).selected)), JSON.stringify(inbox.at(-1).selected));
        }
        await until(async () => !(await page.locator('.money-dots').count()), 'answers');
      });

      await check(name + ': not delivered is said, and sent again on a tap; after a restart one plain line, and the page goes on', async () => {
        accept = 404; reply = () => 'Here I am.';
        await s.write('Anyone there?');
        await page.locator('.money-note', { hasText: 'Not delivered.' }).waitFor();
        accept = 200; const sent = inbox.length, answers = (await s.lines('it')).length;
        await wait(1000); await press(page.locator('.money-note button'));
        await until(async () => (await s.lines('it')).length === answers + 1, 'the answer to the second try');
        assert.equal(inbox.length, sent + 1); assert.equal(inbox.at(-1).id, inbox.at(-2).id, 'the same message');
        assert.equal(await page.locator('.money-note').count(), 0);
        reply = () => null;
        await s.write('This one stays open');
        await until(() => inbox.at(-1)?.text === 'This one stays open', 'sent'); await page.locator('.money-dots').waitFor();
        const shown = (await s.lines('me')).length, port = server.address().port;
        await stop(server); server = await listen(app(ENV), port);
        await until(async () => !(await page.locator('.money-dots').count()), 'it stops waiting');
        assert.deepEqual(await page.locator('.money-note').allTextContents(), ['No answer came. Please ask again.']);
        assert.equal((await s.lines('me')).length, shown, 'what was said is still there');
        reply = () => 'Back again.';
        await s.write('Hello again');
        await until(async () => (await s.lines('it')).at(-1) === 'Back again.', 'it goes on');
      });

      await check(name + ': the page asks every few seconds only while an answer is awaited, and not at all while hidden', async () => {
        reply = () => null; await wait(300);
        let from = s.asks.length; await wait(4000);
        assert.ok(s.asks.length - from <= 1, 'nothing awaited: ' + (s.asks.length - from));
        await s.write('A slow one'); from = s.asks.length; await wait(7000);
        assert.ok(s.asks.length - from >= 1 && s.asks.length - from <= 3, 'awaited: ' + (s.asks.length - from));
        const hide = on => page.evaluate(v => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => v }); document.dispatchEvent(new Event('visibilitychange')); }, on);
        await hide(true); await wait(200); from = s.asks.length; await wait(7000);
        assert.equal(s.asks.length, from, 'hidden');
        await hide(false); await until(() => s.asks.length > from, 'and again when it is shown', 3000);
        await real(base + '/money/answer', { method: 'POST', headers: { authorization: 'Bearer ' + ENV.MONEY_REPLY_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ id: inbox.at(-1).id, text: 'At last.' }) });
        await until(async () => (await s.lines('it')).at(-1) === 'At last.', 'the late answer');
      });

      await check(name + ': settings and a reload: name, corner and writer stay on the device, the conversation comes from the server', async () => {
        await press(page.locator('#money-gear')); await page.locator('#money-set').waitFor();
        await page.fill('.money-opt input', 'Penny'); await press(page.locator('[data-side="left"]')); await press(page.locator('.money-x'));
        assert.ok((await bot.boundingBox()).x < 20);
        const kept = await page.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([k]) => k.includes('money'))));
        assert.deepEqual(Object.keys(kept), ['atlas.money.v1']);
        const { seen, ...rest } = JSON.parse(kept['atlas.money.v1']);
        assert.deepEqual(rest, { name: 'Penny', side: 'left', anim: null, who: 'amanda' }); assert.match(seen, /^msg-[0-9a-f]{32}$/);
        await page.reload(); await bot.waitFor();
        assert.ok((await bot.boundingBox()).x < 20);
        await press(bot);
        await until(async () => (await s.lines('it')).at(-1) === 'At last.', 'the conversation');
        assert.equal(await page.locator('#money-msg').getAttribute('aria-label'), 'Message to Penny');
      });

      await check(name + ': no figure of the page moved, no error, nothing asked of another address', async () => {
        await page.keyboard.press('Escape');
        assert.equal(await s.figures(), before);
        assert.deepEqual(s.errors, []); assert.deepEqual(s.external, []);
        await s.context.close();
      });
    }

    const post = (id, text) => real(base + '/money/answer', { method: 'POST', headers: { authorization: 'Bearer ' + ENV.MONEY_REPLY_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ id, text }) });
    const middle = async locator => { const b = await locator.boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
    const anew = async () => { const at = server.address().port; await stop(server); server = await listen(app(ENV), at); inbox.length = 0; accept = 200; reply = () => null; };
    const sentAfter = async (count, label) => { await until(() => inbox.length === count, label); return inbox.at(-1); };

    // "Too early" has to stay too early on a busy machine as well: the page's own clock runs ten times slower until it is let go.
    const slowClock = page => page.evaluate(() => { const now = performance.now.bind(performance), t = now(); performance.now = () => t + (now() - t) / 10; });
    const letGo = page => page.evaluate(() => { delete performance.now; });
    await check('Yes and No stand only under Money\'s fixed question', async () => {
      await anew(); const s = await open(phone), { page } = s; await page.locator('#money-bot').tap();
      for (const [n, text, chips] of [[1, 'Nothing was changed. What would you like me to do?', 0], [2, 'Shall I go ahead, yes or no?', 0], [3, 'It is OK. Anything else?', 0], [4, 'It looks okay?', 0], [5, 'Move it to Gifts. OK?', 1]]) {
        await s.write('Message ' + n); await until(() => inbox.length === n, 'sent'); await post(inbox.at(-1).id, text);
        await page.locator('.money-it p', { hasText: text }).waitFor(); assert.equal(await page.locator('.money-yes').count(), chips, text);
      }
      await s.context.close();
    });

    await check('two open questions: each keeps its own Yes and No; a typed yes answers neither by itself', async () => {
      await anew(); reply = m => (/^Move/.test(m.text) ? m.text + '. OK?' : null);
      const s = await open(phone), { page } = s; await page.locator('#money-bot').tap();
      const asked = async text => { await s.write(text); await page.locator('.money-it p', { hasText: text + '. OK?' }).waitFor(); return inbox.findLast(m => m.text === text).id; };
      const one = await asked('Move the first'), two = await asked('Move the second');
      const under = text => page.locator('.money-it:has-text("' + text + '. OK?") + .money-quick');
      assert.deepEqual([await under('Move the first').count(), await under('Move the second').count()], [1, 1]);
      await s.write('yes'); await until(() => inbox.at(-1)?.text === 'yes', 'typed'); assert.equal(inbox.at(-1).answering, null);
      await post(inbox.at(-1).id, 'Which one do you mean?'); await page.locator('.money-it p', { hasText: 'Which one' }).waitFor();
      assert.equal(await page.locator('.money-yes').count(), 2, 'both are still open');
      await wait(1000); await under('Move the first').locator('.money-yes').tap(); await until(() => inbox.at(-1)?.text === 'Yes', 'tapped');
      assert.equal(inbox.at(-1).answering, one); assert.equal(await under('Move the first').count(), 0);
      await post(inbox.at(-1).id, 'Done.'); await page.locator('.money-it p', { hasText: 'Done.' }).waitFor();
      await wait(1000); await under('Move the second').locator('button', { hasText: 'No' }).tap(); await until(() => inbox.at(-1)?.text === 'No', 'tapped');
      assert.equal(inbox.at(-1).answering, two); assert.equal(await page.locator('.money-yes').count(), 0);
      await page.reload(); await page.locator('#money-bot').tap(); await page.locator('.money-it p').first().waitFor();
      assert.equal(await page.locator('.money-yes').count(), 0, 'after a reload too');
      await s.context.close();
    });

    await check('a question that slips under the finger is not answered: a Yes counts only after it has stood still', async () => {
      await anew(); const s = await open(phone), { page } = s; await page.locator('#money-bot').tap();
      for (const text of ['The first', 'The second', 'The third']) await s.write(text);
      await until(() => inbox.length === 3, 'three messages, one after the other');
      const [one, two] = inbox.map(m => m.id), yes = text => page.locator('.money-it:has-text("' + text + '") + .money-quick .money-yes');
      await post(one, 'Move the bakery to Eating out. OK?'); await yes('Move the bakery').waitFor(); await wait(1200);
      const at = await middle(yes('Move the bakery'));
      await slowClock(page); await post(two, 'Move the garage to Fuel. OK?'); await yes('Move the garage').waitFor();
      const now = await middle(yes('Move the garage'));
      await page.touchscreen.tap(at.x, at.y); // the finger lands where the first Yes was
      assert.ok(Math.abs(now.x - at.x) < 4 && Math.abs(now.y - at.y) < 4, 'positive control: the second Yes stands in the place of the first');
      await wait(400); assert.equal(inbox.length, 3, 'nothing was sent');
      assert.equal(await page.locator('.money-note').count(), 0, 'and nothing is said about it');
      await letGo(page); await wait(1800); await page.touchscreen.tap(at.x, at.y);
      const sent = await sentAfter(4, 'once it has stood there it counts'); assert.deepEqual([sent.text, sent.answering], ['Yes', two]);
      await post(sent.id, 'The garage is moved.'); await page.locator('.money-it p', { hasText: 'is moved' }).waitFor();
      await slowClock(page); await yes('Move the bakery').evaluate(e => e.scrollIntoView({ block: 'center' })); await yes('Move the bakery').tap(); await wait(300);
      assert.equal(inbox.length, 4, 'just scrolled there: not yet');
      await yes('Move the bakery').focus(); await page.keyboard.press('Enter'); await wait(200); assert.equal(inbox.length, 4, 'Enter waits the same time');
      await letGo(page); await wait(1800); await page.keyboard.press('Enter');
      const typed = await sentAfter(5, 'then Enter counts'); assert.deepEqual([typed.text, typed.answering], ['Yes', one]);
      await s.context.close();
    });

    await check('a held-up page neither restarts the waiting nor lets it run unseen, and a tap that is too early says so and is not sent later', async () => {
      await anew(); const s = await open(phone), { page } = s; await page.locator('#money-bot').tap(); await s.write('The first'); await s.write('The second'); await until(() => inbox.length === 2, 'sent');
      const [one, two] = inbox.map(m => m.id), yes = text => page.locator('.money-it:has-text("' + text + '") + .money-quick .money-yes'), early = page.locator('.money-early');
      await post(one, 'Move the bakery. OK?'); await yes('Move the bakery').waitFor(); await wait(1500);
      // The page puts the second question in and is held up before anybody can see it.
      await page.evaluate(() => new MutationObserver((_, o) => { if (!document.getElementById('money-log').textContent.includes('Move the garage')) return; o.disconnect(); for (const end = Date.now() + 1500; Date.now() < end;); }).observe(document.getElementById('money-log'), { childList: true, subtree: true }));
      await post(two, 'Move the garage. OK?'); await yes('Move the garage').waitFor(); const at = await middle(yes('Move the garage')); await page.touchscreen.tap(at.x, at.y); const box = await yes('Move the garage').boundingBox();
      assert.equal(inbox.length, 2, 'not seen for long enough'); assert.equal(await early.count(), 1, 'the button shows it'); assert.equal(await page.locator('#money-live').textContent().then(async t => t || (await wait(80), page.locator('#money-live').textContent())), 'Just moved. Tap again.');
      await early.waitFor({ state: 'detached' }); await wait(900); assert.equal(inbox.length, 2, 'and it is not sent by itself'); assert.deepEqual(await yes('Move the garage').boundingBox(), box, 'nothing moved for it');
      await page.evaluate(() => { for (const end = Date.now() + 1500; Date.now() < end;); }); await page.touchscreen.tap(at.x, at.y);
      const sent = await sentAfter(3, 'the page was held up, the button stood still: it counts at once'); assert.deepEqual([sent.text, sent.answering], ['Yes', two]); await s.context.close();
    });

    await check('a press that begins too early, or on a button that moves before it ends, does not count', async () => {
      await anew(); const s = await open(desk), { page } = s; await page.locator('#money-bot').click();
      await s.write('The first'); await s.write('The second'); await until(() => inbox.length === 2, 'sent');
      const no = page.locator('.money-it:has-text("Move the bakery") + .money-quick button', { hasText: 'No' });
      await slowClock(page); await post(inbox[0].id, 'Move the bakery to Eating out. OK?'); await no.waitFor();
      let at = await middle(no); await page.mouse.move(at.x, at.y); await page.mouse.down(); await letGo(page); await wait(1800); await page.mouse.up(); await wait(300);
      assert.equal(inbox.length, 2, 'it began before its time');
      at = await middle(no); await page.mouse.move(at.x, at.y); await page.mouse.down(); await wait(100);
      await no.evaluate(e => { e.style.transform = 'translateY(-6px)'; }); await wait(200); await page.mouse.up(); await wait(300);
      assert.equal(inbox.length, 2, 'it moved under the press');
      await wait(1000); await no.click(); assert.equal((await sentAfter(3, 'an ordinary click')).text, 'No');
      await s.context.close();
    });

    await check('an undelivered Yes cannot follow a No to the same question', async () => {
      await anew(); const s = await open(phone), { page } = s, again = page.locator('.money-note button'); await page.locator('#money-bot').tap();
      const ask = async text => { if (inbox.length && /^(?:yes|no)$/i.test(inbox.at(-1).text)) await post(inbox.at(-1).id, 'Done ' + inbox.length); await s.write(text); await until(() => inbox.at(-1)?.text === text, 'sent'); const { id } = inbox.at(-1); await post(id, text + '? OK?'); await page.locator('.money-it p', { hasText: text + '? OK?' }).waitFor(); await wait(1200); return id; };
      const chip = word => page.locator('.money-quick button', { hasText: word }).last();
      const one = await ask('Move it'); accept = 404;
      await chip('Yes').tap(); await again.waitFor(); await wait(1200);
      await chip('No').tap(); await until(async () => (await page.locator('.money-note').count()) === 2, 'the No is not delivered either');
      assert.equal(await again.count(), 1, 'only the last word can still go out');
      accept = 200; const count = inbox.length; await wait(1200); await again.tap();
      const sent = await sentAfter(count + 1, 'the No'); assert.deepEqual([sent.text, sent.answering], ['No', one]);
      await wait(300); assert.equal(await again.count(), 0); assert.equal(await page.locator('.money-yes').count(), 0);
      await ask('Move that'); accept = 404; await chip('Yes').tap(); await again.waitFor();
      accept = 200; await s.write('no'); await until(() => inbox.at(-1)?.text === 'no', 'typed'); await until(async () => !(await again.count()), 'a typed no closes it too');
      await page.reload(); await page.locator('#money-bot').tap(); await page.locator('.money-note').first().waitFor(); assert.equal(await again.count(), 0, 'after a reload too');
      await ask('Move those'); accept = 404; await chip('Yes').tap(); await until(async () => (await again.count()) === 1, 'the Yes can be sent again');
      await s.write('no'); await until(() => inbox.at(-1)?.text === 'no', 'a typed No that fails too'); await until(async () => (await page.locator('.money-me').last().locator('.money-note button').count()) === 1, 'it can be sent again');
      assert.equal(await again.count(), 1, 'and only it, not the older Yes'); accept = 200; await wait(1200); await again.tap(); await until(() => inbox.at(-1)?.text === 'no', 'sent'); await until(async () => !(await again.count()), 'delivered');
      await ask('Move this'); accept = 404; await s.write('yes'); await again.waitFor(); accept = 200;
      await post(inbox.findLast(m => m.text === 'Move this').id, 'Move something else? OK?'); await page.locator('.money-it p', { hasText: 'something else' }).waitFor({ timeout: 25000 });
      assert.equal(await again.count(), 0, 'a typed yes does not reach a question that came after it');
      await s.context.close();
    });

    await check('Money asks twice about one message: the phone that shows only the first sentence cannot say yes to the other one', async () => {
      await anew(); const s = await open(phone), { page } = s; await page.locator('#money-bot').tap();
      await s.write('The bakery was a present'); await until(() => inbox.length === 1, 'sent');
      const { id } = inbox[0], chips = text => page.locator('.money-it:has-text("' + text + '") + .money-quick');
      await post(id, 'Move the bakery to Gifts. OK?'); await chips('Move the bakery').waitFor(); await wait(1000);
      await post(id, 'I meant the whole 480 to Gifts. OK?'); // the page has not looked since
      assert.equal(await page.locator('.money-it p', { hasText: '480' }).count(), 0, 'positive control: it still shows the first only');
      await chips('Move the bakery').locator('.money-yes').tap();
      await page.locator('.money-note', { hasText: 'This question has changed. Please look again.' }).waitFor();
      await chips('480').waitFor({ timeout: 3000 }); assert.equal(await chips('Move the bakery').count(), 0);
      assert.equal(inbox.length, 1, 'no yes has gone out'); assert.equal(await page.locator('.money-note button').count(), 0, 'and it cannot be sent again');
      await wait(1000); await chips('480').locator('.money-yes').tap();
      const sent = await sentAfter(2, 'the yes to what was read'); assert.deepEqual([sent.answering, sent.question], [id, 'I meant the whole 480 to Gifts. OK?']);
      await s.context.close();
    });

    await check('two phones answer the same question: one answer goes out, and the other phone is shown it', async () => {
      await anew(); const a = await open(phone); await a.page.locator('#money-bot').tap();
      await a.write('The garage'); await until(() => inbox.length === 1, 'sent'); await post(inbox[0].id, 'Move the garage to Fuel. OK?');
      const b = await open(desk), chip = (s, word) => s.page.locator('.money-it:has-text("Move the garage") + .money-quick button', { hasText: word });
      await b.page.locator('#money-bot').click(); await chip(a, 'No').waitFor(); await chip(b, 'Yes').waitFor(); await wait(1000);
      await chip(a, 'No').tap(); await sentAfter(2, 'the No');
      await chip(b, 'Yes').click(); await b.page.locator('.money-note', { hasText: 'This question has changed.' }).waitFor();
      await b.page.locator('.money-me p', { hasText: 'No' }).waitFor({ timeout: 3000 }); assert.equal(await b.page.locator('.money-yes').count(), 0);
      assert.deepEqual(inbox.slice(1).map(m => m.text), ['No']);
      await a.context.close(); await b.context.close();
    });

    await check('an answer that may have arrived closes its question: no No beside it, only the same Yes again', async () => {
      await anew(); const s = await open(phone), { page } = s; await page.locator('#money-bot').tap();
      await s.write('The bakery'); await until(() => inbox.length === 1, 'sent'); await post(inbox[0].id, 'Move the bakery to Gifts. OK?');
      await page.locator('.money-yes').waitFor(); await wait(1000); accept = 'broken'; await page.locator('.money-yes').tap();
      await page.locator('.money-note', { hasText: 'Maybe not delivered.' }).waitFor(); assert.equal(await page.locator('.money-yes').count(), 0);
      await page.reload(); await page.locator('#money-bot').tap(); await page.locator('.money-note', { hasText: 'Maybe not delivered.' }).waitFor(); assert.equal(await page.locator('.money-yes').count(), 0, 'after a reload too');
      accept = 200; await wait(1200); await page.locator('.money-note button').tap(); await sentAfter(3, 'the same Yes');
      assert.deepEqual([inbox[2].text, inbox[2].id], ['Yes', inbox[1].id]); await until(async () => !(await page.locator('.money-note').count()), 'delivered');
      await post(inbox[1].id, 'Done.'); await s.write('The garage'); await until(() => inbox.at(-1)?.text === 'The garage', 'sent'); await post(inbox.at(-1).id, 'Move the garage to Fuel. OK?'); await page.locator('.money-yes').waitFor(); await wait(1000);
      accept = 'broken'; await page.locator('.money-yes').tap(); await page.locator('.money-note button').waitFor(); accept = 200;
      await s.write('no'); await until(() => inbox.at(-1)?.text === 'no', 'typed'); await until(async () => !(await page.locator('.money-note button').count()), 'a typed no overtakes it');
      await s.context.close();
    });

    await check('a tap picks exactly what is under the finger: a heading or a sum line goes by its own name, never by one of its cards', async () => {
      await anew(); const s = await open(phone), { page } = s, names = () => page.locator('.money-pk > span').allTextContents();
      for (const row of ['credit', 'other']) await page.locator('.wf-line[data-row="' + row + '"] > .wf-toggle').tap();
      const card = (await page.locator('.wf-line[data-row="credit"] .wf-card .wf-name b').first().textContent()).trim(); assert.ok(card && card !== 'Credit', 'positive control: the line is open and lists a card');
      await page.locator('#money-bot').tap();
      const tapOn = async (at, spot) => { await at.evaluate(e => { e.scrollIntoView({ block: 'start' }); window.scrollBy(0, -80); }); await wait(60); await at.tap(spot); return names(); };
      for (const [row, name] of Object.entries({ dale: 'Dale’s income', amanda: 'Amanda’s income', other: 'Other income', total: 'Total income', bills: 'Bills', budget: 'Budget', mortgage: 'Mortgage', credit: 'Credit' })) {
        assert.deepEqual(await tapOn(page.locator('.wf-line[data-row="' + row + '"] .lab').first()), [name], row);
      }
      assert.deepEqual(await tapOn(page.locator('.wf-line[data-row="credit"] .wf-card').first()), [card], 'and the card by its own');
      const surplus = (await page.locator('.wf-slab .sl').first().textContent()).replace('=', '').trim(); assert.deepEqual(await tapOn(page.locator('.wf-slab .sl').first()), [surplus]);
      for (const head of await page.locator('#stack-root [data-stack-card] > summary .sc-t, #stack-root [data-stack-credit-toggle]').all()) {
        // Credit's title lies under the button that opens the card, which has no text; the tap is on the title's place.
        const name = (await head.textContent()).trim() || 'Credit', spot = { position: { x: 10, y: 14 } }; assert.deepEqual(await tapOn(head, spot), [name]);
        await tapOn(head, spot); assert.deepEqual(await names(), [name], 'open, it has the same name'); // the second tap opened it
        await page.locator('.money-pk button').tap(); assert.deepEqual(await tapOn(head, spot), [name]);
      }
      await s.context.close();
    });

    await check('a Yes without an answer: the next message waits, and after a minute and a half one line at the bottom offers to ask again', async () => {
      const clock = Date.now; let ahead = 0; Date.now = () => clock() + ahead; // the server reads the clock it is started with
      await anew(); const s = await open(phone), { page } = s; await page.locator('#money-bot').tap();
      await s.write('The bakery'); await until(() => inbox.length === 1, 'sent'); await post(inbox[0].id, 'Move the bakery to Gifts. OK?'); await page.locator('.money-yes').waitFor(); await wait(1200);
      await page.locator('.money-yes').tap(); await sentAfter(2, 'the Yes'); await s.write('And the garage?');
      await page.locator('.money-note', { hasText: 'Sent after the answer.' }).waitFor(); assert.equal(inbox.length, 2, 'it waits'); assert.equal(await page.locator('.money-late').count(), 0);
      const later = ms => page.evaluate(ms => { const now = Date.now; Date.now = () => now() + ms; }, ms);
      await later(91000); await page.locator('.money-late', { hasText: 'No answer to your Yes yet. Money may be waiting for an OK in Grok Bot.' }).waitFor();
      const last = await page.locator('#money-log > li').last().evaluate(e => e.className); assert.ok(last.includes('money-late'), 'at the bottom: ' + last);
      const box = await page.locator('.money-late').boundingBox(), field = await page.locator('#money-bar').boundingBox(); assert.ok(box.y + box.height <= field.y + 1, 'and in sight');
      // The server allows the same Yes after a minute of its own clock.
      ahead = 61000; await wait(1200); await page.locator('.money-late button').tap(); await sentAfter(3, 'the same Yes');
      assert.deepEqual(inbox[2], inbox[1], 'word for word, under the same number'); await page.locator('.money-late').waitFor({ state: 'detached' });
      await post(inbox[1].id, 'Done.'); await sentAfter(4, 'what waited'); assert.equal(inbox[3].text, 'And the garage?');
      await until(async () => !(await page.locator('.money-note').count()), 'nothing is said any more');
      Date.now = clock; await anew(); await s.context.close();
    });

    await check('after the answer to a Yes the page refreshes once by its own button and lets go of what was picked; nothing else refreshes it', async () => {
      await anew(); const s = await open(phone), { page } = s; await page.locator('#money-bot').tap();
      const pressed = async () => s.presses.length, told = async (text, answer) => { await until(() => inbox.at(-1)?.text === text, text); await post(inbox.at(-1).id, answer); await page.locator('.money-it p', { hasText: answer }).last().waitFor(); };
      const ask = async (n, word) => { await s.write('Change ' + n); await told('Change ' + n, 'Move number ' + n + '. OK?'); await wait(1200); await page.locator('.money-quick button', { hasText: word }).last().tap(); await until(() => inbox.at(-1)?.text === word, word); };
      await page.locator('[data-stack-card="budget"] .sc-go').tap(); await page.locator('[data-stack-sheet="budget:fuel"]').tap();
      await s.write('Just a question'); await told('Just a question', 'Just an answer.'); await ask(1, 'No'); await told('No', 'Nothing was changed.'); await wait(2500);
      assert.equal(await pressed(), 0, 'an answer and a No change nothing');
      await page.locator('[data-stack-sheet="budget:fuel"]').tap(); await ask(2, 'Yes'); await told('Yes', 'Done, moved.'); await until(async () => (await pressed()) === 1, 'refreshed', 5000);
      assert.deepEqual([await page.locator('.money-picked').count(), await page.locator('.money-pk').count()], [0, 0]); assert.ok(await page.locator('#money-comp').isVisible(), 'the chat stays open');
      await ask(3, 'Yes'); await told('Yes', 'Done as well.'); await wait(2500); assert.equal(await pressed(), 1, 'not twice within two minutes');
      await page.evaluate(() => { const now = Date.now; Date.now = () => now() + 121000; }); await ask(4, 'Yes'); await told('Yes', 'Done again.'); await wait(2500);
      assert.equal(await pressed(), 1, 'even after two minutes, the earlier refresh still owns the follower');
      s.settleRefresh();
      await until(async () => (await pressed()) === 2, 'and again after the earlier follower completes', 20000);
      await s.context.close();
    });

    await check('a late answer says what it is about and leaves the newer question alone: Yes to A, request B, late answer to A, question to B, Yes to B', async () => {
      await anew(); const s = await open(phone), { page } = s; await page.locator('#money-bot').tap();
      const note = text => page.locator('.money-it', { hasText: text }).locator('small:not(.money-sr)'), chips = text => page.locator('.money-it:has-text("' + text + '") + .money-quick'), heard = text => page.locator('.money-it p', { hasText: text }).waitFor();
      await s.write('The bakery was a present'); await until(() => inbox.length === 1, 'A'); await post(inbox[0].id, 'Move the bakery on Main Street to Gifts now. OK?'); await heard('Move the bakery'); await wait(1200);
      await chips('Move the bakery').locator('.money-yes').tap(); const yesA = (await sentAfter(2, 'Yes to A')).id;
      await s.write('Wait, first the garage'); const b = (await sentAfter(3, 'request B')).id;
      await post(yesA, 'The bakery is moved.'); await heard('is moved'); assert.deepEqual(await note('The bakery is moved.').allTextContents(), ['Yes to \u201cMove the bakery on Main Street to Gifts\u2026\u201d']);
      await post(b, 'Move the garage to Fuel. OK?'); await heard('Move the garage'); assert.deepEqual(await note('Move the garage to Fuel').allTextContents(), ['About \u201cWait, first the garage\u201d'], 'the late one stands between'); assert.equal(await chips('Move the garage').count(), 1);
      await post(yesA, 'I also noted it.'); await heard('also noted'); assert.equal(await note('I also noted it.').count(), 1); assert.equal(await chips('Move the garage').count(), 1, 'still open'); await wait(1200);
      await chips('Move the garage').locator('.money-yes').tap(); const sent = await sentAfter(4, 'Yes to B'); assert.deepEqual([sent.answering, sent.question], [b, 'Move the garage to Fuel. OK?']);
      await s.write('One more'); await post(sent.id, 'The garage is moved.'); await sentAfter(5, 'after it'); await page.reload(); await page.locator('#money-bot').tap(); await heard('also noted');
      assert.equal(await note('I also noted it.').count(), 1, 'after a reload too');
      await s.context.close();
    });

    await check('the writing field grows to four lines, then scrolls; a message that is too long says so and is not cut', async () => {
      await anew(); const s = await open(phone), { page } = s, field = page.locator('#money-msg'), high = async () => (await field.boundingBox()).height; await page.locator('#money-bot').tap();
      const one = await high(); await field.pressSequentially('A line that is longer than thirty characters'); const more = await high(); assert.ok(more > one + 15, one + ' ' + more);
      assert.equal(await field.evaluate(e => e.scrollHeight <= e.clientHeight + 1), true, 'all of it is in sight'); await s.half();
      await page.fill('#money-msg', 'word '.repeat(60)); const full = await high(); assert.ok(full > more && full <= 107, String(full)); assert.ok(await field.evaluate(e => e.scrollHeight > e.clientHeight), 'then it scrolls'); await s.half();
      await page.fill('#money-msg', 'x'.repeat(512)); assert.equal(await page.locator('#money-long').textContent(), '12 characters too long. Please shorten it.'); assert.equal((await field.inputValue()).length, 512, 'nothing is cut away');
      const submits = await page.evaluateHandle(() => { const seen = []; document.addEventListener('submit', () => seen.push(1), true); return seen; });
      await page.press('#money-msg', 'Enter'); await page.locator('#money-send').tap({ force: true }); await wait(300); assert.equal(inbox.length, 0); assert.equal((await submits.jsonValue()).length, 0, 'no submit, so no one forgets the text'); assert.equal((await field.inputValue()).length, 512, 'and nothing is lost');
      await page.fill('#money-msg', 'x'.repeat(500)); assert.ok(!(await page.locator('#money-long').isVisible()));
      await page.fill('#money-msg', 'First line'); await page.press('#money-msg', 'Shift+Enter'); await field.pressSequentially('second line'); assert.equal(inbox.length, 0); await page.press('#money-msg', 'Enter');
      await until(() => inbox.length === 1, 'sent'); assert.equal(inbox[0].text, 'First line\nsecond line'); assert.equal((await submits.jsonValue()).length, 1, 'through the form, for whoever listens to it');
      assert.equal(await field.inputValue(), ''); assert.ok(Math.abs(await high() - one) < 2, 'one line again');
      await s.context.close();
    });

    await check('the conversation stays where somebody reads; what is written here brings it to the end', async () => {
      await anew(); reply = m => 'Answer to ' + m.text + '. '.repeat(1) + 'More words to fill a line or two of the conversation.'; const s = await open(phone), { page } = s, log = page.locator('#money-log'); await page.locator('#money-bot').tap();
      for (const n of [1, 2, 3, 4]) { await s.write('Message ' + n); await until(async () => (await s.lines('it')).length === n, 'answer ' + n); }
      reply = () => null; await s.write('A slow one'); await until(() => inbox.length === 5, 'sent'); const gap = () => log.evaluate(e => e.scrollHeight - e.scrollTop - e.clientHeight);
      assert.ok(await gap() <= 40, 'at the end after writing'); await log.evaluate(e => { e.scrollTop = 0; }); await wait(200);
      await post(inbox[4].id, 'Here it is.'); await until(async () => (await s.lines('it')).length === 5, 'the answer'); await wait(500); assert.equal(await log.evaluate(e => e.scrollTop), 0, 'the answer does not take the place away');
      await page.evaluate(() => { visualViewport.dispatchEvent(new Event('resize')); dispatchEvent(new Event('resize')); }); await wait(200); assert.equal(await log.evaluate(e => e.scrollTop), 0, 'nor does the keyboard');
      await s.write('Now me'); await until(async () => await gap() <= 40, 'to the end'); await s.context.close();
    });

    await check('only a person leaves the end of the conversation: opening the chat again and a growing field do not', async () => {
      await anew(); const s = await open({ ...phone, reducedMotion: 'no-preference' }), { page } = s, log = page.locator('#money-log'), bot = page.locator('#money-bot'); await bot.tap();
      for (const n of [1, 2, 3, 4, 5, 6]) { await s.write('Question ' + n); await until(() => inbox.length === n, 'sent ' + n); } // one stays open to the end, so the page keeps asking
      const id = n => inbox.find(m => m.text === 'Question ' + n).id, long = n => 'Line ' + n + ' of a long talk, with enough words in it to fill two or three lines on a phone.';
      for (const n of [1, 2, 3]) { await post(id(n), long(n)); await until(async () => (await s.lines('it')).length === n, 'line ' + n); }
      const inView = async text => { await page.locator('.money-it p', { hasText: text }).waitFor(); await wait(700); assert.deepEqual(await log.evaluate(e => { const l = e.getBoundingClientRect(), p = [...e.querySelectorAll('.money-it p')].at(-1).getBoundingClientRect(); return [p.bottom <= l.bottom + 1, e.scrollHeight - e.scrollTop - e.clientHeight <= 40, e.scrollHeight > e.clientHeight + 100]; }), [true, true, true], text); };
      await page.reload(); await bot.waitFor(); await wait(1500); await bot.tap(); await wait(900); // opened for the first time, with all of it there
      await post(id(4), 'After opening.'); await inView('After opening.');
      await bot.tap(); await page.locator('#money-comp').waitFor({ state: 'hidden' }); await wait(200); await bot.tap(); await wait(900); await post(id(4), 'After opening again.'); await inView('After opening again.');
      await page.locator('#money-msg').pressSequentially('These are quite a few more words than a single line can hold, so the field grows to four lines while they are typed.'); assert.ok((await page.locator('#money-msg').boundingBox()).height > 80, 'four lines');
      await post(id(5), 'After typing four lines.'); await inView('After typing four lines.');
      await page.locator('#money-msg').press('x'); await wait(200); await post(id(5), 'After one more letter.'); await inView('After one more letter.');
      await page.fill('#money-msg', ''); await wait(300); await log.evaluate(e => { e.scrollTop = 20; }); await wait(200); await page.fill('#money-msg', 'word '.repeat(24)); await wait(300);
      await post(id(1), 'Unseen for now.'); await page.locator('.money-it p', { hasText: 'Unseen for now.' }).waitFor({ state: 'attached' }); await wait(700); assert.equal(await log.evaluate(e => e.scrollTop), 20, 'who reads stays where they are');
      await s.context.close();
    });

    await check('a lost reply is no lost message: the server\'s list decides, and a second try that got nowhere takes nothing back', async () => {
      await anew(); const s = await open(phone), { page } = s; await page.locator('#money-bot').tap(); let trouble = null;
      await s.context.route(u => u.pathname === '/money/messages', async route => { const sending = route.request().method() === 'POST';
        if (trouble === 'offline' || sending && trouble === 'never sent') return route.abort('internetdisconnected');
        if (sending && trouble === 'reply lost') { await route.fetch(); return route.abort('connectionreset'); }
        return route.continue(); });
      const chips = page.locator('.money-yes'), note = page.locator('.money-note'), saw = () => page.evaluate(() => { window.notes = new Set(); new MutationObserver(() => document.querySelectorAll('.money-note span').forEach(e => notes.add(e.textContent))).observe(document.getElementById('money-log'), { childList: true, subtree: true }); });
      const ask = async (n, text) => { await s.write(text); await until(() => inbox.length === n, text); await post(inbox.at(-1).id, 'Move ' + text + '. OK?'); await page.locator('.money-it p', { hasText: 'Move ' + text }).waitFor(); await wait(1200); await saw(); };
      await ask(1, 'one'); trouble = 'reply lost'; await chips.tap(); await sentAfter(2, 'Money has the Yes'); trouble = null; await wait(1500);
      assert.deepEqual([await note.count(), await chips.count(), inbox.length], [0, 0, 2]); assert.ok(!(await page.evaluate(() => [...notes])).includes('Not delivered.'), 'it never said so');
      await post(inbox[1].id, 'Done.'); await page.locator('.money-it p', { hasText: 'Done.' }).waitFor();
      await ask(3, 'two'); trouble = 'never sent'; await chips.tap(); await note.locator('span', { hasText: /^Maybe not delivered\.$/ }).waitFor(); assert.deepEqual([await chips.count(), inbox.length], [0, 3], 'the server has not heard of it yet; its fate is unknown');
      await note.locator('button', { hasText: 'Send again' }).waitFor();
      trouble = null; accept = 500; await wait(1200); await note.locator('button').tap(); await note.locator('span', { hasText: 'Maybe not delivered.' }).waitFor(); await sentAfter(4, 'Money can have it'); assert.equal(await chips.count(), 0); await wait(3500); await saw();
      trouble = 'offline'; await note.locator('button').tap(); await wait(1000); const maybe = async () => assert.deepEqual([await note.locator('span').allTextContents(), await chips.count(), inbox.length], [['Maybe not delivered.'], 0, 4]);
      await maybe(); trouble = null; await wait(4000); await maybe(); assert.ok(!(await page.evaluate(() => [...notes])).includes('Not delivered.'));
      accept = 200; await s.context.close();
    });

    await check('a typed yes or no answers the question in sight, once for both phones, and never one that has not been seen', async () => {
      await anew(); const a = await open(phone), b = await open(phone); for (const s of [a, b]) await s.page.locator('#money-bot').tap();
      const chips = s => s.page.locator('.money-yes'), changed = s => s.page.locator('.money-note', { hasText: 'This question has changed.' }), wake = s => s.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      const heard = (s, text) => s.page.locator('.money-it p', { hasText: text }).waitFor(), sent = async (n, text) => { await until(() => inbox.length === n, text); return inbox.at(-1); };
      await a.write('The bakery'); const one = (await sent(1, 'asked')).id; await post(one, 'Move the bakery. OK?'); await heard(a, 'Move the bakery'); await wait(2100); await wake(b); await heard(b, 'Move the bakery'); await wait(1200);
      await a.write('yes'); const yes = await sent(2, 'typed'); assert.deepEqual([yes.text, yes.answering, yes.question], ['yes', one, 'Move the bakery. OK?']); assert.equal(await chips(a).count(), 0);
      await chips(b).tap(); await changed(b).waitFor(); assert.equal(await chips(b).count(), 0); assert.equal(inbox.length, 2, 'the tap on the other phone comes second');
      await post(yes.id, 'The bakery is moved.'); await heard(a, 'is moved');
      // Money asks again. The first phone shows it, the second has not looked since.
      await a.write('The garage'); const two = (await sent(3, 'asked')).id; await heard(b, 'is moved'); await wait(2100); await wake(b); await b.page.locator('.money-me p', { hasText: 'The garage' }).waitFor(); await b.page.evaluate(() => { const real = window.fetch; window.fetch = (u, o) => (window.blind && (!o || o.method !== 'POST') && String(u).startsWith('/money') ? Promise.resolve(new Response(null, { status: 204 })) : real(u, o)); window.blind = true; });
      await post(two, 'Move the garage. OK?'); await heard(a, 'Move the garage'); await b.page.fill('#money-msg', 'ok'); await b.page.evaluate(() => { window.blind = false; }); await b.page.press('#money-msg', 'Enter');
      await changed(b).nth(1).waitFor(); await heard(b, 'Move the garage'); assert.equal(inbox.length, 3, 'an ok to something else confirms nothing'); assert.equal(await chips(b).count(), 1, 'now it is in sight'); await wait(1200);
      await b.write('no'); const no = await sent(4, 'typed no'); assert.deepEqual([no.text, no.answering], ['no', two]); await a.context.close(); await b.context.close();
    });

    await check('an ok to something the page answered itself is no Yes to an older question, not when sent again and not beside a second phone', async () => {
      await anew(); const a = await open(phone), { page } = a, heard = (s, text) => s.page.locator('.money-it p', { hasText: text }).waitFor(); await page.locator('#money-bot').tap();
      const ask = async text => { const n = inbox.length; await a.write(text); const { id } = await sentAfter(n + 1, text); await post(id, 'Move ' + text + '. OK?'); await heard(a, 'Move ' + text); await wait(1000); return id; };
      const local = async () => { const n = inbox.length, k = (await a.lines('it')).length; await a.write('What is the surplus?'); await until(async () => (await a.lines('it')).length === k + 1, 'answered here'); assert.equal(inbox.length, n, 'and Money hears nothing of it'); };
      const names = m => [m.text, m.answering, m.question], done = async () => { await post(inbox.at(-1).id, 'Fine ' + inbox.length + '.'); await heard(a, 'Fine ' + inbox.length + '.'); };
      await ask('one'); await local(); const b = await open(phone); await b.page.locator('#money-bot').tap(); await heard(b, 'Move one'); await wait(1000);
      await a.write('ok'); assert.deepEqual(names(await sentAfter(2, 'ok')), ['ok', null, null]);
      await b.page.locator('.money-yes').tap(); await b.page.locator('.money-note', { hasText: 'This question has changed.' }).waitFor(); assert.equal(inbox.length, 2, 'the second phone comes second'); await done();
      const two = await ask('two'); await a.write('ok'); assert.deepEqual(names(await sentAfter(4, 'ok')), ['ok', two, 'Move two. OK?'], 'right after the question it is its answer'); await done();
      await ask('three'); await local(); accept = 404; await a.write('ok'); const again = page.locator('.money-note button', { hasText: 'Send again' }); await again.waitFor(); accept = 200; const n = inbox.length; await wait(1200); await again.tap();
      assert.deepEqual(names(await sentAfter(n + 1, 'sent again')), ['ok', null, null]); await done();
      await a.write('four'); await until(() => inbox.at(-1)?.text === 'four', 'four'); await page.fill('#money-msg', 'ok'); // the question comes in while the ok is already written
      await page.evaluate(() => new MutationObserver((_, o) => { if (!document.getElementById('money-log').textContent.includes('Move four')) return; o.disconnect(); document.getElementById('money-bar').requestSubmit(); }).observe(document.getElementById('money-log'), { childList: true, subtree: true }));
      await post(inbox.at(-1).id, 'Move four. OK?'); await until(() => inbox.at(-1)?.text === 'ok', 'at once'); assert.deepEqual(names(inbox.at(-1)), ['ok', null, null], 'nobody has read it that fast');
      await a.context.close(); await b.context.close();
    });

    // Until 2026-12-29 the figure stayed aside wherever an amount or an arrow stood in its place, and the cards have an arrow there nearly
    // everywhere. Dale: "I like how the bot scoots to the side when scrolling but most times it doesn't come back and stays out of frame."
    await check('the figure steps aside while the page moves and always comes back whole; in a drawer it never rests on an amount', async () => {
      const small = { width: 375, height: 667 }, moves = { ...phone, reducedMotion: 'no-preference' };
      for (const [side, options, updating] of [['right', phone, false], ['right', { ...moves, viewport: small }, true], ['left', { ...phone, viewport: small }, false], ['left', moves, true]]) {
        const s = await open(options), { page } = s, { viewport } = options, bot = page.locator('#money-bot'), where = side + ' ' + viewport.width + (updating ? ', a refresh running' : ''); await bot.waitFor();
        await page.evaluate(v => localStorage.setItem('atlas.money.v1', JSON.stringify({ side: v })), side); await page.reload(); await bot.waitFor(); await wait(900);
        await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; });
        const inside = async () => { const b = await bot.boundingBox(); return b.x >= 0 && b.x + b.width <= viewport.width && b.y >= 0 && b.y + b.height <= viewport.height; };
        const low = async () => { const b = await bot.boundingBox(); return viewport.height - b.y - b.height; };
        await page.locator('[data-stack-card="budget"] .sc-go').evaluate(e => e.click()); await wait(700);
        if (updating) { await page.locator('[data-stack-refresh]').tap(); await until(() => page.evaluate(() => document.documentElement.dataset.refreshSays === 'updating'), 'a refresh is running'); }
        const end = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight), rests = [];
        for (let stop = 0; stop <= 11; stop++) {
          await page.evaluate(y => scrollTo(0, y), Math.round(end * stop / 11)); await wait(900);
          assert.ok(await inside(), where + ', stop ' + stop + ': the whole figure is on the screen ' + JSON.stringify(await bot.boundingBox())); rests.push(Math.round(await low()));
        }
        assert.ok(rests.every(up => up >= 11 && up <= 43), where + ': in its corner, at most half its height higher: ' + rests.join());
        // While the page moves it is aside.
        const aside = await page.evaluate(async () => { let out = false; const b = document.getElementById('money-bot'); for (let i = 0; i < 30; i++) { scrollBy(0, i % 2 ? 6 : -6); await new Promise(r => setTimeout(r, 30)); const r = b.getBoundingClientRect(); out ||= r.left < 0 || r.right > innerWidth; } return out; });
        assert.ok(aside, where + ': aside while the page moves'); await wait(900); assert.ok(await inside(), where + ': and back');
        await page.locator('[data-stack-sheet="budget:groceries"]').evaluate(e => e.click()); await page.locator('.stack-sheet-txa').first().waitFor(); await wait(900);
        const onAmount = await page.evaluate(() => { const b = document.getElementById('money-bot').getBoundingClientRect(); return [...document.querySelectorAll('.stack-sheet-txa')].filter(e => { const r = e.getBoundingClientRect(); return r.left < b.right - 4 && r.right > b.left + 4 && r.top < b.bottom - 3 && r.bottom > b.top + 3; }).map(e => e.textContent); });
        assert.deepEqual(onAmount, [], where + ' in a drawer');
        const inDrawer = await bot.boundingBox(), free = await page.evaluate(b => ![...document.querySelectorAll('.stack-sheet .stack-sheet-txa')].some(e => e.getBoundingClientRect().bottom > b), inDrawer.y - 34);
        if (free) assert.ok(await inside(), 'amounts behind the drawer do not push it aside');
        await page.locator('.stack-sheet-close').evaluate(e => e.click()); await wait(900); assert.ok(await inside(), where + ': the drawer closed, it is back');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the page is no wider for it');
        await bot.tap(); await page.locator('#money-comp').waitFor();
        await s.context.close();
      }
    });

    // A newer Atlas waits (app.js loadNewerAtlas): the arrow loads it, and with it goes what only this page has. Not faked: the real chat, the
    // real server and its list. Only "a newer one waits" is set here; how the page finds that out is in browser-refresh-no-page-jump.js.
    const newer = async () => {
      await anew(); const s = await open(phone), { page } = s, asked = []; let yes = false; page.removeAllListeners('dialog'); page.on('dialog', d => { asked.push(d.message()); return yes ? d.accept() : d.dismiss(); });
      await page.locator('#money-bot').tap();
      const tap = async accept => { yes = accept === true; await page.evaluate(() => { window.stayed = true; newerWaits = true; refreshTold(); }); await page.locator('[data-stack-refresh]').tap(); await wait(900);
        await page.locator('#money-msg').waitFor({ state: 'attached' }); return page.evaluate(() => window.stayed === true); };
      const note = text => page.locator('.money-note', { hasText: text }).first().waitFor();
      const ask = async (n, text) => { await s.write(text); await until(() => inbox.length === n, text); await post(inbox.at(-1).id, 'Move ' + text + '. OK?'); await page.locator('.money-it p', { hasText: 'Move ' + text }).waitFor(); await wait(1200); };
      return { ...s, asked, tap, note, ask, field: () => page.inputValue('#money-msg') };
    };
    const OPEN = /^Money has not answered every message yet/;
    await check('a newer Atlas asks first while a message is not delivered, and keeps only what stands in the field', async () => {
      const s = await newer(); accept = 404; await s.write('Anyone there?'); await s.note('Not delivered.');
      assert.equal(await s.tap(), true, 'No: the page stays'); assert.equal(s.asked.length, 1); assert.match(s.asked[0], OPEN); assert.deepEqual(await s.lines('me'), ['Anyone there?']);
      await s.page.fill('#money-msg', 'half a mess'); assert.equal(await s.tap(), true); assert.match(s.asked[1], OPEN); assert.match(s.asked[1], /What you are writing to Money stays/);
      assert.equal(await s.tap(true), false, 'Yes: it is loaded'); await until(async () => await s.field() === 'half a mess', 'the typed text is back, and nothing else'); assert.equal(inbox.length, 1); await s.context.close();
    });
    await check('a tapped Yes that may have arrived never comes back as text that could confirm another question', async () => {
      const s = await newer(), to = u => u.pathname === '/money/messages'; await s.ask(1, 'one'); await s.context.route(to, r => r.abort('internetdisconnected')); // the line breaks: this page cannot know
      await s.page.locator('.money-yes').tap(); await s.note('Maybe not delivered.'); assert.equal(await s.tap(), true); await s.context.unroute(to); assert.equal(await s.tap(true), false);
      await post(inbox[0].id, 'Move something else. OK?'); await s.page.locator('#money-bot').tap(); await s.page.locator('.money-it p', { hasText: 'Move something else' }).waitFor(); await wait(1200);
      assert.equal(await s.field(), '', 'the field is empty'); await s.page.press('#money-msg', 'Enter'); await wait(600); assert.equal(inbox.length, 1, 'and nothing can be sent from it'); assert.equal(s.asked.length, 2); for (const words of s.asked) assert.match(words, OPEN); await s.context.close();
    });
    await check('a newer Atlas asks first while a message is sent, waits behind a Yes, or is gone after a restart', async () => {
      const s = await newer(); await s.ask(1, 'one'); await s.page.locator('.money-yes').tap(); await sentAfter(2, 'Yes'); await wait(600); assert.equal(await s.tap(), true, 'sent'); assert.match(s.asked[0], OPEN);
      await s.write('And the garage'); await wait(900); assert.equal(inbox.length, 2, 'it waits behind the Yes'); assert.equal(await s.tap(), true, 'held'); assert.equal(s.asked.length, 2);
      const at = server.address().port; await stop(server); server = await listen(app(ENV), at); await s.note('No answer came.'); assert.equal(await s.tap(), true, 'gone'); assert.equal(s.asked.length, 3); await s.context.close();
    });
    await check('a newer Atlas asks nothing when everything is answered', async () => {
      const s = await newer(); reply = () => 'Noted.'; await s.write('The bakery was a gift'); await s.page.locator('.money-it p', { hasText: 'Noted.' }).waitFor(); await wait(500);
      assert.equal(await s.tap(), false, 'one tap loads it'); assert.deepEqual(s.asked, []); assert.equal(await s.field(), ''); await s.context.close();
    });

    await check('the horizontal period strip can centre without moving the idle figure out of reach', async () => {
      await anew(); const s = await open(phone), { page } = s, bot = page.locator('#money-bot'), row = page.locator('[data-stack-chips]');
      await page.waitForFunction(() => document.getElementById('money-bot').getBoundingClientRect().right <= innerWidth);
      const before = await bot.boundingBox();
      // The strip scrolls as the selected period is centred, independently of the page. Keep moving it while a finger lands.
      await row.evaluate(e => {
        window.chipSamples = []; window.chipY = scrollY;
        e.addEventListener('scroll', () => { const b = document.getElementById('money-bot').getBoundingClientRect(); chipSamples.push([b.x, b.y, b.right, scrollY]); });
        window.chipSlide = setInterval(() => { e.scrollLeft = e.scrollLeft > 10 ? 0 : 100; }, 50);
      });
      try {
        await page.waitForFunction(() => chipSamples.length >= 4);
        const samples = await page.evaluate(() => ({ boxes: chipSamples, y: chipY }));
        assert.ok(samples.boxes.every(([x, y, right, pageY]) => x === before.x && y === before.y && right <= 390 && pageY === samples.y), JSON.stringify(samples));
        await page.touchscreen.tap(before.x + before.width / 2, before.y + before.height / 2);
        await page.locator('#money-comp').waitFor();
      } finally { await page.evaluate(() => clearInterval(chipSlide)); }
      // The ordinary sign-in path remains reachable after that one tap.
      await s.context.clearCookies(); await s.write('Hello');
      await page.locator('.money-note', { hasText: 'You are signed out.' }).waitFor();
      await page.locator('.money-note button', { hasText: 'Sign in' }).tap(); await page.waitForURL('**/login');
      await s.context.close();
    });

    await check('signed out: the chat offers the way to the sign-in, not a button an app has not got', async () => {
      await anew(); const s = await open(phone), { page } = s; await page.locator('#money-bot').tap(); await s.context.clearCookies(); await s.write('Hello');
      await page.locator('.money-note', { hasText: 'You are signed out.' }).waitFor(); await page.locator('.money-note button', { hasText: 'Sign in' }).tap(); await page.waitForURL('**/login'); await s.context.close();
    });

    await check('an answer names its message as soon as anything stands between them, a line of Money\'s too', async () => {
      await anew(); const s = await open(phone), { page } = s; await page.locator('#money-bot').tap(); const heard = text => page.locator('.money-it p', { hasText: text }).waitFor();
      const quotes = () => page.locator('.money-it').evaluateAll(all => all.filter(e => e.querySelector('p')).map(e => e.querySelector('small:not(.money-sr)')?.textContent || ''));
      await s.write('The bakery'); await s.write('The garage'); await until(() => inbox.length === 2, 'both'); const [a, b] = ['The bakery', 'The garage'].map(t => inbox.find(m => m.text === t).id);
      await post(a, 'Move the bakery. OK?'); await heard('Move the bakery'); await wait(1200); await page.locator('.money-yes').tap(); const yes = (await sentAfter(3, 'Yes')).id;
      await post(b, 'Move the garage. OK?'); await heard('Move the garage'); await post(yes, 'Done.'); await heard('Done.'); await post(yes, 'Noted too.'); await heard('Noted too.');
      const expected = ['About \u201cThe bakery\u201d', 'About \u201cThe garage\u201d', 'Yes to \u201cMove the bakery. OK?\u201d', '']; assert.deepEqual(await quotes(), expected);
      await page.reload(); await page.locator('#money-bot').tap(); await heard('Noted too.'); assert.deepEqual(await quotes(), expected, 'the same after a reload'); await s.context.close();
    });

    await check('an answering module is asked once, before Money, with what the page shows; silence, nonsense or an error goes to Money, a tapped Yes past it', async () => {
      await anew(); const s = await open(phone), { page } = s; await page.locator('#money-bot').tap();
      await page.evaluate(() => { window.offered = []; window.AtlasMoneyAnswers = { answer(given) { offered.push({ keys: Object.keys(given).sort(), text: given.text, who: given.who, picks: given.picks.length, stale: given.stale, savedClose: given.savedClose, period: typeof given.ctx.selectedPeriodKey });
        if (/one/.test(given.text)) return '<b>From</b> the module.'; if (/two/.test(given.text)) return null; if (/three/.test(given.text)) return Promise.resolve('late'); if (/four/.test(given.text)) throw new Error('broken'); return ' '; } }; });
      await s.write('Question one'); await until(async () => (await s.lines('it')).length === 1, 'the module'); assert.deepEqual([await s.lines('it'), inbox.length], [['<b>From</b> the module.'], 0], 'as text, and Money hears nothing');
      for (const [n, word] of [[1, 'two'], [2, 'three'], [3, 'four'], [4, 'surplus']]) { await s.write('Question ' + word); await until(() => inbox.length === n, word); assert.equal(inbox.at(-1).text, 'Question ' + word); }
      const offered = await page.evaluate(() => window.offered); assert.equal(offered.length, 5, 'once each');
      assert.deepEqual(offered[0], { keys: ['billName', 'ctx', 'money', 'picks', 'savedClose', 'stale', 'text', 'when', 'who'], text: 'Question one', who: 'dale', picks: 0, stale: false, savedClose: false, period: offered[0].period });
      await post(inbox.at(-1).id, 'Move it. OK?'); await page.locator('.money-yes').waitFor(); await wait(1200); await page.locator('.money-yes').tap(); await sentAfter(5, 'the Yes'); assert.equal(await page.evaluate(() => window.offered.length), 5);
      assert.deepEqual(s.errors, []); await s.context.close();
    });

    await check('another device sees a message on its way fail; and after five minutes without an answer there is one plain line', async () => {
      const at = server.address().port; await stop(server); server = await listen(app(ENV), at);
      let release; const held = new Promise(resolve => { release = resolve; }); slow = held; reply = () => null;
      const a = await open(phone); await a.page.locator('#money-bot').tap(); await a.write('On its way');
      await until(() => inbox.at(-1)?.text === 'On its way', 'on its way'); const b = await open(desk);
      await b.page.locator('#money-bot').click(); await b.page.locator('.money-me p', { hasText: 'On its way' }).waitFor(); await b.page.locator('.money-dots').waitFor();
      accept = 404; release(); slow = null;
      await b.page.locator('.money-note', { hasText: 'Not delivered.' }).waitFor(); assert.equal(await b.page.locator('.money-dots').count(), 0);
      accept = 200; await b.write('A long wait'); await b.page.locator('.money-dots').waitFor(); await until(() => inbox.at(-1)?.text === 'A long wait', 'sent'); await wait(300);
      await b.page.evaluate(() => { const now = Date.now; Date.now = () => now() + 5 * 60000 + 1000; });
      await b.page.locator('.money-note', { hasText: 'No answer came. Please ask again.' }).waitFor(); assert.equal(await b.page.locator('.money-dots').count(), 0);
      await real(base + '/money/answer', { method: 'POST', headers: { authorization: 'Bearer ' + ENV.MONEY_REPLY_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ id: inbox.at(-1).id, text: 'Late, but here.' }) });
      await b.page.reload(); await b.page.locator('#money-bot').click(); await b.page.locator('.money-it p', { hasText: 'Late, but here.' }).waitFor();
      assert.equal(await b.page.locator('.money-note', { hasText: 'No answer' }).count(), 0);
      await a.context.close(); await b.context.close();
    });

    await check('while the bar is open a long press picks and does not lift a card; closed, it lifts one as before', async () => {
      const s = await open(phone), { page } = s, cdp = await s.context.newCDPSession(page);
      const hold = async sel => {
        await page.locator(sel).evaluate(e => e.scrollIntoView({ block: 'start' })); await wait(100);
        const b = await page.locator(sel).boundingBox(), at = [{ x: b.x + 60, y: b.y + 20 }];
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at }); await wait(650);
        const lifted = await page.locator('.stack-slot.is-lifted').count();
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await wait(150);
        return lifted;
      };
      await page.locator('#money-bot').waitFor();
      assert.equal(await hold('[data-stack-card="bills"] > summary'), 1);
      await page.locator('#money-bot').tap();
      assert.equal(await hold('[data-stack-card="bills"] > summary'), 0);
      assert.deepEqual(await page.locator('.money-pk > span').allTextContents(), ['Bills']);
      await s.context.close();
    });

    await check('the page works as before when the script is missing, throws, or loses its stylesheet', async () => {
      const plain = await open(phone, addressOf(bare)), usual = await plain.figures();
      for (const [name, file, answer] of [['missing', '**/money-bot.js', { status: 404, body: '' }], ['throwing', '**/money-bot.js', { contentType: 'text/javascript', body: 'throw new Error("broken on purpose")' }], ['no stylesheet', '**/money-bot.css', { status: 404, body: '' }]]) {
        const s = await open(phone, base, context => context.route(file, route => route.fulfill(answer)));
        assert.equal(await s.figures(), usual, name);
        assert.equal(await s.page.locator('#money-stage').count(), 0, name);
        await s.page.locator('[data-stack-card="budget"] .sc-go').tap(); await s.page.locator('[data-stack-sheet="budget:groceries"]').tap();
        await s.page.locator('.stack-sheet').waitFor();
        await s.context.close();
      }
      await plain.context.close();
    });

    await check('a server without the settings: no figure in the corner, no file of it asked for, no address', async () => {
      const s = await open(desk, addressOf(bare)); await wait(600);
      assert.equal(await s.page.locator('[id^="money"]').count(), 0);
      assert.deepEqual([s.files, s.asks, s.errors], [[], [], []]);
      await s.context.close();
    });
    say(`ALL MONEY CHAT BROWSER CHECKS PASSED (${passed})`);
  } finally {
    await browser.close(); await Promise.all([server, bare, stand].map(stop));
  }
// The public log of the browser job keeps every word of a suite to itself; its exit code may say how many checks had passed (10 and that number).
})().then(() => process.exit(0), error => { console.error(error); process.exit(10 + passed); });
