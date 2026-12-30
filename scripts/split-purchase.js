'use strict';

// #2801. A purchase split in Lunch Money leaves the list and its parts take its place; undoing the split puts it back. Neither is a
// purchase lost. What a reading knows of this is kept beside its picture and never sent to the page:
//   rows     [reference, day, cents, own seal, whole seal] of each listed row. The own seal binds account, day, currency, ledger id and
//            amount. The whole seal, on a part, is the own seal that the split purchase must have had: the id the parts name, their one
//            account, day and currency, and their sum. So two seals are equal only for a split that is proved to the cent.
//   earlier  the same of rows that earlier pictures knew and this reading no longer lists.
const crypto = require('node:crypto');
const DAYS = 62; // the open pay period and the two before it, the oldest one a save still asks for

const cents = amount => {
  const value = Math.round(Number(amount) * 100);
  return amount !== null && amount !== '' && Number.isSafeInteger(value) && Math.abs(Number(amount) * 100 - value) < 1e-6 ? value : null;
};
function dayBefore(day, days) { return new Date(Date.parse(day + 'T00:00:00Z') - days * 86400000).toISOString().slice(0, 10); }
const sealOf = (row, ledgerId, amount) => 'sp-' + crypto.hash('sha256',
  JSON.stringify(['atlas-split-purchase/v1', row.account, row.date, row.currency, String(ledgerId), amount])).slice(0, 24);

function read(payload) {
  const Observer = require('./provider-observe');
  const from = dayBefore(String(payload.fetchedAt).slice(0, 10), DAYS), rows = [], wholes = new Map(), seen = new Set();
  for (const raw of payload.transactions) {
    const accountId = raw.account_id ?? raw.plaid_account_id ?? raw.manual_account_id, amount = cents(raw.amount);
    if (raw.id == null || accountId == null || seen.has(String(raw.id)) || !(raw.date >= from)) continue;
    seen.add(String(raw.id));
    const row = { ref: Observer.cardCoverageReference({ ...raw, providerAccountId: String(accountId), providerTransactionId: String(raw.id) }),
      account: String(accountId), date: raw.date, currency: String(raw.currency).trim().toLowerCase(), amount };
    row.own = amount === null ? null : sealOf(row, raw.id, amount);
    rows.push(row);
    if (raw.split_parent_id != null) wholes.set(String(raw.split_parent_id), [...(wholes.get(String(raw.split_parent_id)) || []), row]);
  }
  for (const [parent, parts] of wholes) {
    const [first] = parts;
    if (parts.length < 2 || !parts.every(part => part.own && ['account', 'date', 'currency'].every(key => part[key] === first[key]))) continue;
    const whole = sealOf(first, parent, parts.reduce((sum, part) => sum + part.amount, 0));
    for (const part of parts) part.whole = whole;
  }
  return { rows: rows.filter(row => row.own).map(row => [row.ref, row.date, row.amount, row.own, ...(row.whole ? [row.whole] : [])]), earlier: [] };
}

const all = seals => (seals ? [...seals.rows, ...(seals.earlier || [])] : []);

// What stands today in the place of each row that earlier readings (`before`) knew and this one (`now`) does not list:
// Map(reference -> the rows in its place). Nothing for a row that is simply gone.
function replaced(now, before) {
  const out = new Map();
  if (!now) return out;
  const listed = new Map(now.rows.map(row => [row[0], row])), own = new Map(), parts = new Map(), originals = new Map();
  for (const row of now.rows) {
    own.set(row[3], [row]);
    if (row[4]) parts.set(row[4], [...(parts.get(row[4]) || []), row]);
  }
  const known = [...before.flatMap(all), ...now.earlier];
  // The split purchase itself back under its bank reference: a hold that was split and then posted whole.
  for (const row of known) if (listed.has(row[0])) originals.set(row[3], [listed.get(row[0])]);
  for (const [ref, , , mine, whole] of known) {
    if (listed.has(ref) || out.has(ref)) continue;
    const place = parts.get(mine) || (whole && (parts.get(whole) || own.get(whole) || originals.get(whole)));
    if (place) out.set(ref, place);
  }
  return out;
}

// `now`, going on with what earlier pictures of the same household knew and it no longer lists.
function follow(now, before) {
  if (!now) return now;
  const listed = new Set(now.rows.map(row => row[0])), last = now.rows.reduce((day, row) => (row[1] > day ? row[1] : day), ''), kept = new Map();
  for (const row of [...now.earlier, ...before.flatMap(all)]) {
    if (!listed.has(row[0]) && last && row[1] >= dayBefore(last, DAYS)) kept.set(row[0] + row[3] + (row[4] || ''), row);
  }
  return { rows: now.rows, earlier: [...kept.values()] };
}

module.exports = { read, replaced, follow };
