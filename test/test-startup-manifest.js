'use strict';
// Phone startup entry contract: the web app manifest, the brand icon
// files, and the public/index.html head metadata that pin a home-screen
// launch to "/" (the new Budget interface). Before this change the tree
// shipped no manifest, no start_url and no icon files at all, so a phone
// launch landed on whatever URL the shortcut or Safari restore held —
// including the legacy multi-page interface. This suite reads the
// shipped files directly and reconciles the standalone icon against the
// Money bot of public/money-bot.js; it does not execute the page.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
let failures = 0;
function ok(cond, msg, detail) {
  console.log(`${cond ? '  PASS' : '  FAIL'}  ${msg}${!cond && detail ? `  — ${detail}` : ''}`);
  if (!cond) failures++;
}

function readPublic(rel) {
  const p = path.join(PUBLIC, rel);
  return fs.existsSync(p) ? fs.readFileSync(p) : null;
}
function attrs(tag) {
  const out = {};
  for (const m of tag.matchAll(/([\w-]+)="([^"]*)"/g)) out[m[1]] = m[2];
  return out;
}
function pngSize(buf) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!buf || buf.length < 24 || !sig.every((b, i) => buf[i] === b)) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

// --- The manifest exists, parses, and pins the entry to "/" -----------
const manifestBuf = readPublic('manifest.webmanifest');
ok(manifestBuf !== null, 'public/manifest.webmanifest exists');
let manifest = null;
try { manifest = manifestBuf && JSON.parse(manifestBuf.toString('utf8')); } catch { /* stays null */ }
ok(manifest !== null && typeof manifest === 'object', 'manifest parses as JSON');
if (manifest) {
  ok(manifest.start_url === '/', 'manifest start_url is "/"', `got ${JSON.stringify(manifest.start_url)}`);
  ok(manifest.scope === '/', 'manifest scope is "/"', `got ${JSON.stringify(manifest.scope)}`);
  ok(manifest.display === 'standalone', 'manifest display is "standalone"', `got ${JSON.stringify(manifest.display)}`);
  ok(typeof manifest.name === 'string' && manifest.name.trim() !== '', 'manifest name is a non-empty string');
  ok(typeof manifest.short_name === 'string' && manifest.short_name.trim() !== '', 'manifest short_name is a non-empty string');
  ok(/^#[0-9a-fA-F]{6}$/.test(manifest.theme_color || ''), 'manifest theme_color is a hex colour', `got ${JSON.stringify(manifest.theme_color)}`);
  ok(/^#[0-9a-fA-F]{6}$/.test(manifest.background_color || ''), 'manifest background_color is a hex colour', `got ${JSON.stringify(manifest.background_color)}`);

  // --- Every named icon exists with the declared dimensions -----------
  ok(Array.isArray(manifest.icons) && manifest.icons.length > 0, 'manifest declares at least one icon');
  for (const icon of manifest.icons || []) {
    const label = `icon ${icon.src}`;
    ok(typeof icon.src === 'string' && icon.src.startsWith('/'), `${label}: src is a root-relative path`);
    if (typeof icon.src !== 'string') continue;
    const buf = readPublic(icon.src.replace(/^\//, ''));
    ok(buf !== null, `${label}: file exists under public/`);
    if (!buf) continue;
    if (icon.type === 'image/png') {
      const size = pngSize(buf);
      ok(size !== null, `${label}: file is a PNG with a readable IHDR`);
      if (size) {
        ok(icon.sizes === `${size.width}x${size.height}`,
          `${label}: declared sizes match the PNG's real dimensions`,
          `declared ${JSON.stringify(icon.sizes)}, actual ${size.width}x${size.height}`);
      }
    } else if (icon.type === 'image/svg+xml') {
      const text = buf.toString('utf8');
      ok(/<svg\b[^>]*viewBox="0 0 100 100"/.test(text), `${label}: SVG carries the Money bot viewBox`);
      ok(icon.sizes === 'any', `${label}: SVG icon declares sizes "any"`, `got ${JSON.stringify(icon.sizes)}`);
    } else {
      ok(false, `${label}: icon type is image/png or image/svg+xml`, `got ${JSON.stringify(icon.type)}`);
    }
  }
}

// --- The standalone icon is the Money bot, as the page draws it --------
// Owner 2027-01-01: the home screen icon is the page's own Money bot, glancing up to the right. Body, colours and
// eyes come from public/money-bot.js; the background fills the square, so the phone rounds it and no edge shows.
const indexHtml = readPublic('index.html').toString('utf8');
const bot = readPublic('money-bot.js').toString('utf8');
const iconSvgBuf = readPublic('icon.svg');
ok(iconSvgBuf !== null, 'public/icon.svg exists');
if (iconSvgBuf) {
  const icon = iconSvgBuf.toString('utf8');
  const [, ink, green] = bot.match(/INK = '(#[0-9a-f]{6})', GREEN = '(#[0-9a-f]{6})'/) || [];
  const body = (bot.match(/d: '([^']+)', fill: GREEN, stroke: GREEN, 'stroke-width': '28'/) || [])[1];
  const botEyes = [...bot.matchAll(/s\('ellipse', \{ cx: '(\d+)', cy: '(\d+)', rx: '([\d.]+)', ry: '([\d.]+)' \}\)/g)].map(m => m.slice(1).map(Number));
  const eyes = (icon.match(/<ellipse\b[^>]*>/g) || []).map(attrs);
  ok(!!body && icon.includes(`<path d="${body}" fill="${green}" stroke="${green}" stroke-width="28" stroke-linejoin="round"/>`),
    'icon.svg carries the Money bot body of money-bot.js, in its green', body);
  ok(botEyes.length === 2 && eyes.length === 2 && eyes.every((e, i) => e.fill === ink && Number(e.rx) === botEyes[i][2] && Number(e.ry) === botEyes[i][3])
    && eyes[1].cx - eyes[0].cx === botEyes[1][0] - botEyes[0][0] && eyes[0].cy === eyes[1].cy,
    'icon.svg carries the same two eyes, equally far apart', JSON.stringify(eyes));
  ok(eyes.length === 2 && eyes[0].cx > botEyes[0][0] && eyes[0].cy < botEyes[0][1], 'the eyes glance up to the right', JSON.stringify(eyes));
  ok(/<rect width="100" height="100" fill="#[0-9a-f]{6}"\/>/.test(icon), 'the background fills the whole square, without corners of its own');
}
for (const name of ['apple-touch-icon.png', 'icon-192.png', 'icon-512.png']) {
  const buf = readPublic(name);
  ok(buf !== null && buf[25] === 2, `${name} has no transparency (PNG colour type 2)`, buf && `colour type ${buf[25]}`);
}

// --- index.html head wiring --------------------------------------------
const head = indexHtml.slice(0, indexHtml.indexOf('</head>'));
const manifestLink = head.match(/<link rel="manifest"[^>]*>/);
ok(manifestLink !== null && attrs(manifestLink[0]).href === '/manifest.webmanifest',
  'index.html head links the manifest');
// Regression (PR #628 Systems Review finding on e867a75b): the app is
// auth-gated, so the manifest must be fetched WITH credentials. Without
// crossorigin="use-credentials" the browser requests the manifest
// without the session cookie, the gate redirects it to /login, and the
// manifest never loads — home-screen pinning silently fails even though
// the manifest file itself is present and correct.
ok(manifestLink !== null && attrs(manifestLink[0]).crossorigin === 'use-credentials',
  'manifest link carries crossorigin="use-credentials" so its fetch survives the auth gate');
const touch = head.match(/<link rel="apple-touch-icon" href="([^"]+)">/);
ok(touch !== null, 'index.html head links an apple-touch-icon');
if (touch) {
  const size = pngSize(readPublic(touch[1].replace(/^\//, '')));
  ok(size !== null && size.width === 180 && size.height === 180,
    'apple-touch-icon target exists and is a 180x180 PNG',
    size ? `actual ${size.width}x${size.height}` : 'missing or not a PNG');
}
ok(/<meta name="apple-mobile-web-app-capable" content="yes">/.test(head),
  'index.html head declares apple-mobile-web-app-capable');
ok(/<meta name="apple-mobile-web-app-title" content="[^"]+">/.test(head),
  'index.html head declares apple-mobile-web-app-title');
ok(/<meta name="theme-color"[^>]*content="#[0-9a-fA-F]{6}"/.test(head),
  'index.html head declares a theme-color');

console.log(failures ? `\n${failures} startup-manifest check(s) FAILED` : '\nAll startup-manifest checks passed');
process.exit(failures ? 1 : 0);
