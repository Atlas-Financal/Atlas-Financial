'use strict';

const { date, world } = require('./household');

// These events expose transfers. Their complete removal must preserve the
// authored schedule and the published action before the gate clears a finding.
function transferEventsForAdvice({ seed, day, events, view }) {
  if (!view.qualified || view.retained || view.sourceDay !== day || view.actionMode !== 'between-paydays') return [];
  const scheduledDay = date(day);
  const payments = view.moves.filter((move) => move.kind === 'pay');
  if (!payments.length || view.moves.length !== payments.length + 1 ||
    !view.moves.some((move) => move.kind === 'moneyMovementRequired')) return [];

  const { plan } = world(seed, day, events).data;
  const scheduled = plan.bills;
  if (new Set(payments.map((move) => move.id)).size !== payments.length) return [];
  if (!payments.every((move) => typeof move.id === 'string' && move.date === scheduledDay &&
    Number.isSafeInteger(move.cents) && move.cents > 0 &&
    scheduled.some((bill) => bill.id === move.id && bill.day === Number(scheduledDay.slice(-2)) &&
      bill.frequency === 'monthly' && Math.round(bill.amount * 100) === move.cents))) return [];

  const heldIds = new Set([...view.heldRows, ...(view.unassignedCashRows || [])].map((row) => row.id));
  if (!heldIds.size) return [];
  const transfers = events.filter((event) => event.rows.some((row) => heldIds.has(row.id)));
  const selected = transfers.flatMap((event) => event.rows);
  if ([...heldIds].some((id) => !selected.some((row) => row.id === id))) return [];
  if (!selected.every((row) => !row.raw && !row.tags?.length &&
    ['Payment, Transfer', 'Transfer'].includes(row.label) &&
    (!row.notes || row.notes === 'Invented shared cost') &&
    (/^\w+ TFR-(TO|FR) INVENTED$/.test(row.payee) ||
      ['PAYMENT - THANK YOU', 'INTERAC E-TRANSFER SENT'].includes(row.payee)) &&
    !payments.some((move) => Math.abs(row.cents) === move.cents))) return [];
  const without = world(seed, day, events.filter((event) => !transfers.includes(event)));
  if (JSON.stringify(without.data.plan) !== JSON.stringify(plan)) return [];
  return transfers;
}

module.exports = { transferEventsForAdvice };
