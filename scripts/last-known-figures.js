'use strict';
// The last Surplus and Budget spending that Forecast published for a reading this server showed. One question reads them: a purchase
// has disappeared and the held picture has no Surplus of its own (server-observation-memory.js, lostPurchases). They used to be worked
// out for every reading, a whole recommendation on the server's own thread, also when nothing had changed. Now a reading only leaves
// its question here, and the question is worked out when somebody reads the answer: the same question, so the same answer.
const v8 = require('node:v8');
const zlib = require('node:zlib');
const MAX_WAITING = 12; // Questions kept unanswered. One takes about half a megabyte packed.

// workOut(question) gives { surplus, spent }, each a number or null. It never throws.
function create(workOut) {
  let newest = null, noted = new WeakSet();
  const published = node => Number.isFinite(node.figures.surplus) && Number.isFinite(node.figures.spent);
  function answer(node) {
    if (!node.figures) {
      node.figures = workOut(node.question || v8.deserialize(zlib.inflateRawSync(node.packed)));
      node.question = node.packed = null;
    }
    return published(node);
  }
  // The newest reading whose figures were published. An outgoing picture counts only if nothing before it does.
  function find(node) {
    for (; node; node = node.older) {
      if (node.onlyIfNone) {
        const earlier = find(node.older);
        if (earlier) return earlier;
      }
      if (answer(node)) return node;
    }
    return null;
  }
  function settle() {
    newest = find(newest);
    if (newest) newest.older = null;
    return newest;
  }
  return {
    clear() { newest = null; noted = new WeakSet(); },
    // `about` is what the figures belong to (context, household, period, count of purchases). `figures`: known already.
    note(entry, about, question, figures, onlyIfNone = false) {
      if (onlyIfNone && noted.has(entry)) return;
      noted.add(entry);
      const node = { about, question, figures: figures || null, packed: null, onlyIfNone, older: newest };
      if (node.figures) {
        node.question = null;
        if (published(node) && !onlyIfNone) { node.older = null; newest = node; return; }
      }
      // The picture shown until now may go. Its question stays, packed, and not more than a few of them.
      if (newest?.question) {
        newest.packed = zlib.deflateRawSync(v8.serialize(newest.question), { level: 1 });
        newest.question = null;
      }
      let waiting = 0;
      for (let older = newest; older; older = older.older) waiting += older.packed ? 1 : 0;
      if (waiting >= MAX_WAITING) node.older = settle();
      newest = node;
    },
    read() { const node = settle(); return node && { ...node.about, ...node.figures }; },
  };
}
module.exports = { create, MAX_WAITING };
