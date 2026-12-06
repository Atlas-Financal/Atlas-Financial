'use strict';
/* Static assets are revalidated, everything private stays no-store (#2221, fix 1).
 *
 * server.js used to serve every file under public/ with `Cache-Control: no-store` and no
 * validators, so each open re-downloaded the whole page's code. Page code, styles, fonts and
 * images now carry `private, no-cache` plus an ETag, so a repeat open sends If-None-Match and
 * gets a 304. Proved here against a real server.js started with synthetic secrets:
 *   (a) /data.json, /balance-history.json, /periods.json, /, /index.html, the manifest,
 *       /assistant/* and /login keep no-store (the static private files also carry no validator);
 *   (b) a listed asset answers 200 with ETag, then 304 with an empty body on If-None-Match
 *       (also when the first response was compressed), and 200 again on a different tag;
 *   (c) nothing is served without the session that is needed today (assets redirect to /login,
 *       data answers 401); /styles.css stays the one pre-login asset and stays no-store;
 *   (d) the login path and the security headers (CSP, nosniff, frame, referrer) are unchanged.
 * Every file under public/ is swept with HEAD, so no household byte is read: the expected
 * policy is derived here from the file's extension, independently of server.js.
 */
const fs = require('fs');
const http = require('http');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PASS = 'synthetic-site-password';
const SECRET = 'synthetic-session-secret';

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`);
};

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

// The policy, stated independently of server.js: these types carry no household data.
const REVALIDATED = new Set(['.js', '.css', '.woff2', '.avif', '.jpg', '.png', '.svg']);
const PRE_LOGIN = new Set(['/styles.css']);
const expectRevalidated = urlPath => REVALIDATED.has(path.extname(urlPath).toLowerCase()) && !PRE_LOGIN.has(urlPath);

function walk(dir, base = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
    ? walk(path.join(dir, entry.name), base + '/' + entry.name)
    : [base + '/' + entry.name]);
}
const header = (res, name) => res.headers.get(name) || '';
const noStore = res => /(^|,\s*)no-store/.test(header(res, 'cache-control'));
const noValidators = res => !res.headers.has('etag') && !res.headers.has('last-modified');
// Raw HTTP for conditional requests: fetch() adds its own Cache-Control to a request that carries a
// validator, which makes the server skip the 304, and a browser's revalidation does not send it.
function rawGet(port, urlPath, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}
const cancel = async res => { try { await res.body?.cancel(); } catch (e) { /* nothing to cancel */ } };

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
    console.log('\n=== (c)(d) before login: the gate and the login path are unchanged ===');
    for (const asset of ['/app.js', '/forecast.js', '/fonts/Geist.woff2', '/boot-campfire.avif', '/stack.css', '/periods.json']) {
      const res = await fetch(base + asset, { redirect: 'manual' });
      ok(res.status === 302 && header(res, 'location') === '/login' && !res.headers.has('etag'),
        `${asset} without a session redirects to /login and carries no validator`, `status ${res.status}`);
      await cancel(res);
    }
    for (const data of ['/data.json', '/balance-history.json']) {
      const res = await fetch(base + data, { redirect: 'manual' });
      ok(res.status === 401 && noStore(res), `${data} without a session is 401 and no-store`);
      await cancel(res);
    }
    {
      const res = await fetch(base + '/styles.css', { redirect: 'manual' });
      ok(res.status === 200 && noStore(res) && noValidators(res),
        '/styles.css (the one pre-login asset) is served, no-store, no validator, as before');
      await cancel(res);
    }
    {
      const res = await fetch(base + '/login', { redirect: 'manual' });
      ok(res.status === 200 && noStore(res), 'GET /login is 200 and no-store');
      await cancel(res);
    }

    const login = await fetch(`${base}/login`, {
      method: 'POST', redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `password=${encodeURIComponent(PASS)}`,
    });
    const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    ok(login.status === 302 && /^hfd_session=/.test(cookie), 'synthetic login still issues a session');
    const get = (p, headers = {}, init = {}) => fetch(base + p, { redirect: 'manual', ...init, headers: { cookie, ...headers } });

    console.log('\n=== (a)(b) every file under public/ gets the policy its type calls for (HEAD, no body read) ===');
    const files = walk(path.join(ROOT, 'public')).sort();
    let revalidated = 0, private_ = 0, wrong = [];
    for (const file of files) {
      const res = await get(file, {}, { method: 'HEAD' });
      if (res.status !== 200) continue; // a switched-off legacy path redirects; headers are not the question
      if (expectRevalidated(file)) {
        revalidated++;
        const cc = header(res, 'cache-control');
        if (!(/private/.test(cc) && /no-cache/.test(cc) && !/no-store/.test(cc) && res.headers.has('etag'))) wrong.push(file + ' ' + cc);
      } else {
        private_++;
        if (!(noStore(res) && noValidators(res))) wrong.push(file + ' ' + header(res, 'cache-control'));
      }
    }
    ok(wrong.length === 0, `all ${revalidated} listed assets revalidate and all ${private_} other files stay no-store with no validator`, wrong.join('; '));
    ok(revalidated >= 25 && private_ >= 3, 'the sweep covered the page scripts, styles, fonts and the private files', `${revalidated} / ${private_}`);
    for (const name of ['/periods.json', '/manifest.webmanifest', '/styles.css']) {
      const res = await get(name, {}, { method: 'HEAD' });
      ok(res.status === 200 && noStore(res) && noValidators(res), `${name} (a session) stays no-store with no validator`);
    }

    console.log('\n=== (a) the data and page routes keep no-store ===');
    for (const route of ['/data.json', '/balance-history.json', '/', '/index.html', '/assistant/current']) {
      const res = await get(route, {}, { method: 'HEAD' });
      ok(noStore(res), `${route} keeps no-store`, `status ${res.status} ${header(res, 'cache-control')}`);
      await cancel(res);
    }

    console.log('\n=== (b) a listed asset: ETag, then 304 ===');
    const cookieHeader = { cookie };
    {
      const first = await rawGet(port, '/app.js', cookieHeader);
      const tag = first.headers.etag;
      const cc = first.headers['cache-control'] || '';
      ok(first.status === 200 && tag && /private/.test(cc) && /no-cache/.test(cc) && !/no-store/.test(cc),
        '/app.js is 200 with an ETag and private, no-cache', tag);
      ok(first.body.equals(fs.readFileSync(path.join(ROOT, 'public/app.js'))), 'the body is the file, byte for byte');
      const second = await rawGet(port, '/app.js', { ...cookieHeader, 'if-none-match': tag || 'missing' });
      ok(second.status === 304 && second.body.length === 0, 'the same tag answers 304 with an empty body', `status ${second.status}`);
      ok(/private/.test(second.headers['cache-control'] || '') && /no-cache/.test(second.headers['cache-control'] || ''),
        'the 304 keeps private, no-cache');
      const other = await rawGet(port, '/app.js', { ...cookieHeader, 'if-none-match': 'W/"not-the-current-tag"' });
      ok(other.status === 200 && other.body.equals(first.body), 'a different tag gets the full 200 again');
      const modified = await rawGet(port, '/app.js', { ...cookieHeader, 'if-modified-since': first.headers['last-modified'] });
      ok(modified.status === 304, 'If-Modified-Since with the file\'s own date answers 304', `status ${modified.status}`);
      const noSession = await rawGet(port, '/app.js', { 'if-none-match': tag || 'missing' });
      ok(noSession.status === 302 && noSession.headers.location === '/login' && !noSession.headers.etag,
        'the right tag without a session still redirects to /login: the gate runs before the file', `status ${noSession.status}`);
    }
    {
      const first = await rawGet(port, '/forecast.js', { ...cookieHeader, 'accept-encoding': 'br' });
      const tag = first.headers.etag;
      ok(first.status === 200 && first.headers['content-encoding'] === 'br' && tag && /accept-encoding/i.test(first.headers.vary || ''),
        '/forecast.js compressed (br) still carries an ETag and Vary: Accept-Encoding', tag);
      const again = await rawGet(port, '/forecast.js', { ...cookieHeader, 'accept-encoding': 'br', 'if-none-match': tag || 'missing' });
      ok(again.status === 304 && again.body.length === 0, 'the compressed response\'s tag revalidates to 304', `status ${again.status}`);
      const plain = await rawGet(port, '/forecast.js', { ...cookieHeader, 'if-none-match': tag || 'missing' });
      ok(plain.status === 304, 'the same tag also revalidates an identity request (weak tag, one per file)', `status ${plain.status}`);
    }
    {
      const res = await get('/fonts/Geist.woff2', {}, { method: 'HEAD' });
      ok(res.status === 200 && res.headers.has('etag') && /no-cache/.test(header(res, 'cache-control')), 'a font revalidates');
      const img = await get('/boot-campfire.avif', {}, { method: 'HEAD' });
      ok(img.status === 200 && img.headers.has('etag') && /no-cache/.test(header(img, 'cache-control')), 'the boot image revalidates');
    }
    {
      // A private file never answers 304, whatever validator a client sends.
      const periods = await rawGet(port, '/periods.json', { ...cookieHeader, 'if-none-match': 'W/"anything"', 'if-modified-since': new Date(Date.now() + 86400000).toUTCString() });
      ok(periods.status === 200 && !periods.headers.etag && /no-store/.test(periods.headers['cache-control'] || ''),
        '/periods.json answers 200, no-store and no validator even to a conditional request', `status ${periods.status}`);
      for (const tricky of ['/%61pp.js', '/fonts/../app.js', '/app.js%00.json', '/STYLES.css', '/styles.css/', '//app.js']) {
        const res = await rawGet(port, tricky, cookieHeader);
        const cc = res.headers['cache-control'] || '';
        ok(!/no-cache/.test(cc) || tricky === '/%61pp.js', `${tricky} cannot reach the relaxed policy by path tricks`, `status ${res.status} ${cc}`);
      }
    }

    console.log('\n=== (d) security headers on a static asset are unchanged ===');
    {
      const res = await get('/app.js', {}, { method: 'HEAD' });
      ok(/script-src 'self'/.test(header(res, 'content-security-policy'))
          && /default-src 'none'/.test(header(res, 'content-security-policy'))
          && header(res, 'x-content-type-options') === 'nosniff'
          && header(res, 'x-frame-options') === 'DENY'
          && header(res, 'referrer-policy') === 'no-referrer'
          && /noindex/.test(header(res, 'x-robots-tag'))
          && /max-age=31536000/.test(header(res, 'strict-transport-security')),
        'CSP, nosniff, frame, referrer, robots and HSTS headers are present on a revalidated asset');
      ok(!res.headers.has('set-cookie'), 'a static asset sets no cookie');
    }
  } finally {
    await atlas.stop();
  }
  if (failures) {
    console.log(`\nFAILED ${failures}`);
    process.exit(1);
  }
  console.log('\nOK');
})().catch(error => {
  console.error(error);
  process.exit(1);
});
