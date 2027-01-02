// Atlas, a small widget for the iPhone home screen. It runs in the free app Scriptable; README.md beside this file says how to set it up.
// It asks Atlas for a few figures with a key of its own, shows them, and a tap opens Atlas. The key is asked for once, when this script is
// run in the app, and is kept in Scriptable's Keychain on this phone. It is never written in here.
const ADDRESS = 'https://atlas-financial-o6w1.onrender.com';
const KEY = 'atlas-widget-key';
const GROUND = new Color('#0c0d10'), TEXT = new Color('#f4f2ec'), MUTED = new Color('#a9a9b0');
const CORAL = new Color('#fb9a86'), GREEN = new Color('#22d45c'), INK = new Color('#0f2417');
const DASH = '\u2014';

// Whole dollars, as the page prints them. What would read $0 and is not keeps its cents, where the page does that.
function money(value, { signed = false, cents = false } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DASH;
  const exact = Math.round(Math.abs(value) * 100) / 100, whole = Math.round(exact);
  const text = '$' + (cents && !whole && exact ? exact.toFixed(2) : String(whole).replace(/\B(?=(\d{3})+$)/g, ','));
  return text === '$0' ? text : (value < 0 ? '\u2212' : signed ? '+' : '') + text;
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function day(iso) {
  const parts = /^\d{4}-(\d{2})-(\d{2})$/.exec(iso || '');
  return parts ? MONTHS[parts[1] - 1] + ' ' + Number(parts[2]) : DASH;
}
// Small, and only when the reading is older than six hours.
function oldReading(at) {
  const made = new Date(at || NaN);
  if (!(Date.now() - made.getTime() > 6 * 3600 * 1000)) return '';
  return 'Read ' + MONTHS[made.getMonth()] + ' ' + made.getDate() + ', ' + (made.getHours() % 12 || 12) + (made.getHours() < 12 ? ' am' : ' pm');
}

async function askForKey() {
  const ask = new Alert();
  ask.title = 'Atlas key';
  ask.message = 'Paste the key for this phone. It stays in the Keychain.';
  ask.addSecureTextField('Key');
  ask.addAction('Save');
  ask.addCancelAction('Cancel');
  if (await ask.presentAlert() !== 0) return;
  const key = ask.textFieldValue(0).trim();
  if (/^[\x21-\x7e]{32,512}$/.test(key)) return Keychain.set(KEY, key);
  const no = new Alert();
  no.title = 'Not saved';
  no.message = 'The key has at least 32 characters and no spaces.';
  no.addAction('OK');
  await no.presentAlert();
}

async function figures() {
  if (!Keychain.contains(KEY)) return { note: 'Open Scriptable, set key' };
  try {
    const request = new Request(ADDRESS + '/widget.json');
    request.headers = { Authorization: 'Bearer ' + Keychain.get(KEY) };
    request.timeoutInterval = 20;
    // Meant to keep the key at this one address; that Scriptable then stops is not proved. Atlas never redirects a request with the right key.
    request.onRedirect = () => null;
    const text = await request.loadString();
    if (request.response.statusCode !== 200) return { note: request.response.statusCode < 500 ? 'Key not accepted' : 'No answer' };
    return JSON.parse(text);
  } catch (_) { return { note: 'No connection' }; }
}

// The Money bot of the page, drawn: a green body with round corners and two eyes.
function bot() {
  const draw = new DrawContext(), body = new Path(), line = [];
  draw.size = new Size(100, 100);
  draw.opaque = false;
  draw.respectScreenScale = true;
  for (const [from, by, to] of [[[50, 25], [67, 46], [79, 73]], [[79, 73], [50, 77], [21, 73]], [[21, 73], [33, 46], [50, 25]]]) {
    for (let t = 0; t < 1; t += 0.04) line.push([0, 1].map(i => (1 - t) ** 2 * from[i] + 2 * t * (1 - t) * by[i] + t * t * to[i]));
  }
  draw.setFillColor(GREEN);
  line.forEach(([x, y], i) => {
    if (i) body.addLine(new Point(x, y)); else body.move(new Point(x, y));
    draw.fillEllipse(new Rect(x - 14, y - 14, 28, 28));
  });
  body.closeSubpath();
  draw.addPath(body);
  draw.fillPath();
  draw.setFillColor(INK);
  for (const x of [39, 61]) draw.fillEllipse(new Rect(x - 4.6, 51.4, 9.2, 17.2));
  return draw.getImage();
}

function build(now) {
  const widget = new ListWidget();
  widget.backgroundColor = GROUND;
  widget.url = ADDRESS;
  widget.setPadding(12, 13, 10, 13);
  widget.refreshAfterDate = new Date(Date.now() + 30 * 60 * 1000);
  const write = (to, text, font, color) => {
    const label = to.addText(text);
    Object.assign(label, { font, textColor: color, lineLimit: 1, minimumScaleFactor: 0.6 });
  };
  const top = widget.addStack();
  top.centerAlignContent();
  write(top, now.start ? day(now.start) + ' \u2013 ' + day(now.end) : 'Atlas', Font.mediumSystemFont(11), MUTED);
  top.addSpacer();
  const picture = top.addImage(bot());
  picture.imageSize = new Size(24, 24);
  write(widget, 'Surplus', Font.systemFont(11), MUTED);
  const surplus = money(now.surplus, { signed: true });
  write(widget, surplus, Font.boldRoundedSystemFont(24), surplus.startsWith('\u2212') ? CORAL : surplus.startsWith('+') ? GREEN : TEXT);
  widget.addSpacer();
  const over = now.budgetLeft < 0;
  for (const [name, value] of [[over ? 'Budget over' : 'Budget left', money(over ? -now.budgetLeft : now.budgetLeft, { cents: true })],
    ['Bills left', money(now.billsLeft, { cents: true })], ['Next payday', day(now.nextPayday)]]) {
    const row = widget.addStack();
    write(row, name, Font.systemFont(11), MUTED);
    row.addSpacer();
    write(row, value, Font.semiboldSystemFont(12), TEXT);
  }
  const note = now.note || oldReading(now.at);
  if (note) write(widget, note, Font.systemFont(9), MUTED);
  return widget;
}

if (config.runsInApp) {
  let change = !Keychain.contains(KEY);
  if (!change) {
    const menu = new Alert();
    menu.title = 'Atlas widget';
    menu.addAction('Show it');
    menu.addAction('Enter a new key');
    change = await menu.presentAlert() === 1;
  }
  if (change) await askForKey();
}
const widget = build(await figures());
if (config.runsInApp) await widget.presentSmall(); else Script.setWidget(widget);
Script.complete();
