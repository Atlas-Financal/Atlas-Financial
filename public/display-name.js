'use strict';
/* The one place that decides what name a purchase is shown under.
 *
 * Display only. A transaction whose sanitized row carries `displayedNote`
 * (the bounded text of a Lunch Money note line that starts "item:" or "PayPal:",
 * built by displayedItemNote in scripts/provider-observe.js) is shown by that item
 * text instead of the bank payee. Every other row is shown exactly as before.
 *
 * Never an input to matching. Bill and subscription matching, classifiers and
 * Forecast keep reading `displayedPayee` / `originalMerchant`; this function
 * returns a string for rendering and writes nothing back to the row. Callers
 * must still escape the result. Pure: no DOM, no clock, no provider call. */
(function init(root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DisplayName = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function buildApi() {
  // Same bound as the observer's DISPLAYED_NOTE_MAX_CHARS: a name has to fit
  // one line of the Spent list on a phone. Applied again here so a packet from
  // any source can never print an unbounded name.
  const MAX_CHARS = 60;
  const clean = value => typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() : '';
  function cap(text) {
    const chars = Array.from(text);
    return chars.length <= MAX_CHARS ? text : chars.slice(0, MAX_CHARS - 1).join('').trimEnd() + '…';
  }
  // An opening bracket that never closes, and everything after it, is left out.
  function closed(text) {
    const open = [];
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '(') open.push(i);
      else if (text[i] === ')') open.pop();
    }
    return open.length ? text.slice(0, open[0]).trim() : text;
  }
  // The item of a note line, without the working remarks behind it: it ends at " (owner decision", at ";", at " - " and at a
  // bracket that never closes, and a last bracket about a receipt, an order or a bank descriptor is left out.
  function itemText(line) {
    return closed(clean(line).split(/ \((?=\s*owner[\s-]+decision\b)|;| [-\u2013\u2014] /i, 1)[0])
      .replace(/(?:\s*\([^()]*\b(?:receipt|order|descriptor)\b[^()]*\))+\s*$/i, '').trim();
  }
  // The item text alone, or '' when the row has none. displayedItemNote (scripts/provider-observe.js) cuts the same.
  function itemName(tx) {
    return tx && typeof tx === 'object' ? closed(cap(itemText(tx.displayedNote))) : '';
  }
  // Item text, else the payee as the surface showed it before (displayed, then
  // original), else `fallback`.
  function displayName(tx, fallback) {
    const item = itemName(tx);
    if (item) return item;
    if (tx && typeof tx === 'object') {
      const displayed = clean(tx.displayedPayee);
      if (displayed) return displayed;
      const original = clean(tx.originalMerchant);
      if (original) return original;
    }
    return fallback == null ? '' : String(fallback);
  }
  // Amazon and PayPal only pass a purchase on: their name does not say what was bought (owner, Dale, on #2739: an
  // asterisk beside it, no explainer). Whole name only, in the bank's spellings too: 'AMZN Mktp CA*2K4RT', 'PAYPAL MSP'. A name that says more ('Amazon Prime', 'PAYPAL *CORNER BOOKS') is a shop like any other.
  const MIDDLEMEN = [['Amazon', /^(?:amazon|amzn)(?:\.(?:ca|com))?(?: (?:mktp|marketplace|apps|ca|us|canada))*(?: ?\* ?(?=[a-z]*\d)[a-z0-9]+(?: [a-z][a-z .'-]* [a-z]{2})?)?(?: ?_[a-z])?$/i],
    ['PayPal', /^paypal(?: ?\*? ?msp)?(?: ?\*? ?\d+)?$/i]];
  const middleman = name => (MIDDLEMEN.find(([, spelling]) => spelling.test(name)) || [null])[0];
  // The asterisk is decoration; its meaning is only in the hidden name for a screen reader.
  const starred = (word, meaning) => '<span role="img" aria-label="' + word + ', ' + meaning + '">' + word + '<span aria-hidden="true">\u00a0*</span></span>';
  // The plain words for a line that Forecast could only give a label (#2806 line 12; owner: an asterisk for the unknown, no explainer).
  // Forecast's labels stay as they are, so a period saved with one reads the same as today's. `paidTo`: the card, where the ledger says it.
  // Only for a label that Forecast marks as its own (`unnamed`, `reclassifiedCashDebit`): a payee that is spelled the same is a name.
  // Null for any other text.
  function wordsHtml(label, escape, { incoming = false, paidTo = '' } = {}) {
    if (label === 'Card payment') return paidTo ? escape('Payment to ' + paidTo) : starred(label, 'card not known');
    if (label === 'Transfer') return starred(label, 'account not known');
    if (label === 'Transaction') return incoming ? 'Unknown deposit' : 'Unknown payment';
    if (label === 'Unassigned cash debit') return 'Unknown payment';
    if (label === 'Card transaction') return incoming ? 'Unknown credit' : 'Unknown purchase';
    return null;
  }
  // Who pays a bill, in the words of the page: 'Bills account', and through whom where the merchant is paid by another account.
  function payerWords(label) {
    const m = /^BILLS ACCOUNT \(Chequing A\)(?: funding; merchant payment via (.+))?$/.exec(label || '');
    return m ? 'Bills account' + (m[1] ? ', through ' + m[1] : '') : label || '';
  }
  // The name of a purchase line, as markup (`escape` is the caller's): displayName, and an asterisk behind a middleman without an item.
  // An unassigned debit reads the bank's own text where the row has it.
  function purchaseHtml(tx, fallback, escape) {
    if (itemName(tx)) return escape(displayName(tx, fallback));
    const own = tx?.unnamed === true || tx?.reclassifiedCashDebit === true && tx.displayedPayee === 'Unassigned cash debit';
    const name = own && clean(tx.originalMerchant) || displayName(tx, fallback);
    const shop = Number(tx?.amount) > 0 ? middleman(name) : null;
    if (shop) return starred(shop, 'item not known');
    return own ? wordsHtml(name, escape, { incoming: Number(tx.amount) < 0 }) ?? escape(name) : escape(name);
  }
  // The one title for a card-side payment credit (money paid onto a card) wherever a
  // card's rows are listed (owner decision, Dale, 2026-11-29: every card, every
  // place). Renderers apply it only to a row Forecast already published as a
  // payment on a card; it never decides which rows are payments.
  const CARD_PAYMENT_TITLE = 'Payment - thank you';
  return { displayName, itemName, purchaseHtml, wordsHtml, payerWords, MAX_CHARS, CARD_PAYMENT_TITLE };
});
