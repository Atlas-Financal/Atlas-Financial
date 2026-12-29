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
  // The item text alone, or '' when the row has none.
  // CORE1-r4 R11 (N1): the item label only, cut at the first " (" that begins an owner-decision note ("(owner decision ...").
  // #2739: a "(receipt ...)" or "(PayPal receipt ...)" that ends it is left out too. displayedItemNote cuts the same two.
  const label = text => {
    const decision = text.search(/ \((?=\s*owner[\s-]+decision\b)/i);
    return (decision >= 0 ? text.slice(0, decision) : text)
      .replace(/(?:\s*\(\s*(?:paypal\s+)?receipt\b[^()]*\)?)+\s*$/i, '').trim();
  };
  function itemName(tx) {
    return tx && typeof tx === 'object' ? cap(label(clean(tx.displayedNote))) : '';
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
  const MIDDLEMEN = [['Amazon', /^(?:amazon|amzn)(?:\.(?:ca|com))?(?: (?:mktp|marketplace|ca|us|canada))*(?: ?\* ?(?=[a-z]*\d)[a-z0-9]+)?$/i],
    ['PayPal', /^paypal(?: ?\*? ?msp)?(?: ?\*? ?\d+)?$/i]];
  const middleman = name => (MIDDLEMEN.find(([, spelling]) => spelling.test(name)) || [null])[0];
  // The name of a purchase line, as markup (`escape` is the caller's): displayName, and an asterisk behind a middleman without an item.
  // The asterisk is decoration; its meaning is only in the hidden name for a screen reader.
  function purchaseHtml(tx, fallback, escape) {
    const name = displayName(tx, fallback), shop = !itemName(tx) && Number(tx?.amount) > 0 ? middleman(name) : null;
    return shop ? '<span role="img" aria-label="' + shop + ', item not known">' + shop + '<span aria-hidden="true">\u00a0*</span></span>' : escape(name);
  }
  // The one title for a card-side payment credit (money paid onto a card) wherever a
  // card's rows are listed (owner decision, Dale, 2026-11-29: every card, every
  // place). Renderers apply it only to a row Forecast already published as a
  // payment on a card; it never decides which rows are payments.
  const CARD_PAYMENT_TITLE = 'Payment - thank you';
  return { displayName, itemName, purchaseHtml, MAX_CHARS, CARD_PAYMENT_TITLE };
});
