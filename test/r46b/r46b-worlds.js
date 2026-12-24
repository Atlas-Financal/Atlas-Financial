'use strict';
// CORE1-r4 R46b: the worlds of VERC-D34-DS (DeepSeek, HIGH-only) on WIP-46, COPIED line for line from its probes
// (VERC-D34-DS/work/test/r46/verc-probe.js, verc-probe2.js, verc-probe3.js; only Y renamed Y2/Y3 and probe 3's billOf firstDue argument
// inlined), plus CORE1's provisional-note card-payment world (R44/R45 "(by amount)" note). Invented data only.
const ownerConfirmation = require('../r46/owner-confirmed-fixture');

module.exports = ({ ruleOf, billOf, DEBIT, LABEL }) => {
const worlds = [];
const W = (name, rows, opts) => worlds.push({ name, rows, opts });
// base
W('base_youtube_17.23_due19_debit19', [DEBIT()], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });

// equal-amount other bill same day, no rule at all
W('equal_other_bill_no_rule', [DEBIT()], { bills: [billOf('youtube-premium'), billOf('other-bill', 17.23, 19, 'Invented other')],
  rules: [ruleOf('youtube-premium')] });

// equal-amount other bill same day with a payee rule naming the debit's payee ('Invented merchant')
const ruleOtherPayee = { eventId: 'other-bill', payeePattern: 'Invented merchant', payeePatterns: ['Invented merchant'],
  atlasAccountId: 'chequing-a', direction: 'debit', note: 'invented payee rule' };
W('equal_other_bill_payee_rule_named', [DEBIT()], { bills: [billOf('youtube-premium'), billOf('other-bill', 17.23, 19, 'Invented other')],
  rules: [ruleOf('youtube-premium'), ruleOtherPayee] });

// equal-amount other bill same day with a rule on a DIFFERENT payee (rule does not match debit)
const ruleOtherPayeeB = { ...ruleOtherPayee, payeePattern: 'ZZZ OTHER', payeePatterns: ['ZZZ OTHER'] };
W('equal_other_bill_payee_rule_unrelated', [DEBIT()], { bills: [billOf('youtube-premium'), billOf('other-bill', 17.23, 19, 'Invented other')],
  rules: [ruleOf('youtube-premium'), ruleOtherPayeeB] });

// equal-amount second schedule-trust bill (control, same as C5)
W('equal_two_schedule_trust', [DEBIT()], { bills: [billOf('youtube-premium'), billOf('icloud-storage')],
  rules: [ruleOf('youtube-premium'), ruleOf('icloud-storage')] });

// windows: -2, -3, +2, +3
W('early_minus2_debit_17', [DEBIT(17.23, '2026-09-17')], { windowStart: '2026-09-15', bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });
W('early_minus3_debit_16', [DEBIT(17.23, '2026-09-16')], { windowStart: '2026-09-15', bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });
W('late_plus2_debit_21_asOf24', [DEBIT(17.23, '2026-09-21')], { asOf: '2026-09-24', bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });
W('late_plus3_debit_22_asOf24', [DEBIT(17.23, '2026-09-22')], { asOf: '2026-09-24', bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });

// transfer / card-payment variants
W('transfer_kind_transfer', [DEBIT(17.23, '2026-09-19', 'Invented merchant', { kind: 'transfer' })], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });
W('transfer_kind_internal', [DEBIT(17.23, '2026-09-19', 'Invented merchant', { kind: 'internal-transfer' })], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });
W('transfer_category_Transfer', [['bills', 17.23, '2026-09-19', 'purchase', { payee: 'Invented merchant', category_name: 'Transfer' }]], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });
W('transfer_exclude_totals', [DEBIT(17.23, '2026-09-19', 'Invented merchant', { excludeFromTotals: true })], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });
W('card_payment_kind_cash_TFR_TO_CC', [['bills', 17.23, '2026-09-19', 'cash', {}]], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });
W('card_payment_kind_credit_PAYMENT_THANK_YOU', [['bills', 17.23, '2026-09-19', 'credit', {}]], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });
W('card_payment_extra_kind_card_payment', [DEBIT(17.23, '2026-09-19', 'Invented merchant', { kind: 'card-payment' })], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });
W('card_payment_extra_kind_payment', [DEBIT(17.23, '2026-09-19', 'Invented merchant', { kind: 'payment' })], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });
W('transfer_payee_TFR_TO_SAVINGS_purchase', [DEBIT(17.23, '2026-09-19', 'TFR-TO SAVINGS')], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });

// refund / credit
W('refund_negative_amount', [DEBIT(-17.23, '2026-09-19', 'Invented merchant')], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });
W('refund_kind_refund_positive', [DEBIT(17.23, '2026-09-19', 'Invented merchant', { kind: 'refund' })], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });

// pending
W('pending_debit', [DEBIT(17.23, '2026-09-19', 'Invented merchant', { is_pending: true })], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });

// wrong account
W('wrong_account_weekly', [['weekly', 17.23, '2026-09-19', 'purchase', { payee: 'Invented merchant', category_name: 'Subscriptions' }]], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });
W('wrong_account_savings', [['savings', 17.23, '2026-09-19', 'purchase', { payee: 'Invented merchant', category_name: 'Subscriptions' }]], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });
W('wrong_account_card', [['card', 17.23, '2026-09-19', 'purchase', { payee: 'Invented merchant', category_name: 'Subscriptions' }]], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });

// already linked elsewhere (provider recurring id)
W('recurring_link_spotify_item', [DEBIT(17.23, '2026-09-19', 'Invented merchant', { recurring_id: 3709355 })], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });
W('recurring_link_unknown_item', [DEBIT(17.23, '2026-09-19', 'Invented merchant', { recurring_id: 4000001 })], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });
W('recurring_link_own_youtube_item', [DEBIT(17.23, '2026-09-19', 'Invented merchant', { recurring_id: 3709406 })], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });

// debit claimed by spotify owner-confirmed special case, youtube equal amount/due
W('spotify_special_claims_debit_youtube_equal', [DEBIT(ownerConfirmation.amount, '2026-09-22', ownerConfirmation.payee)], { asOf: '2026-09-24',
  bills: [billOf('spotify', ownerConfirmation.amount, 23), billOf('youtube-premium', ownerConfirmation.amount, 23)], rules: [ruleOf('spotify'), ruleOf('youtube-premium')] });

// cents
W('amount_17.24', [DEBIT(17.24)], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });
W('amount_17.22', [DEBIT(17.22)], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });
W('amount_17.225_halfcent', [DEBIT(17.225)], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });
W('amount_string_17.23', [['bills', '17.23', '2026-09-19', 'purchase', { payee: 'Invented merchant', category_name: 'Subscriptions' }]], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });

// tolerance opt-in must not widen (rule 17.50 vs bill 17.23 with tolerance 1.00)
const ruleTol = { ...ruleOf('youtube-premium'), amountToleranceDollars: 1.0 };
W('tolerance_rule_debit_17.50', [DEBIT(17.50)], { bills: [billOf('youtube-premium')], rules: [ruleTol] });

// two debits: first only vs two (asOf 20 vs 21)
W('two_debits_same_window', [DEBIT(17.23, '2026-09-19'), DEBIT(17.23, '2026-09-20')], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });
W('second_debit_arrives_asOf21', [DEBIT(17.23, '2026-09-19'), DEBIT(17.23, '2026-09-21')], { asOf: '2026-09-21', bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });
W('one_debit_asOf21', [DEBIT(17.23, '2026-09-19')], { asOf: '2026-09-21', bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });

// currency
W('currency_usd', [DEBIT(17.23, '2026-09-19', 'Invented merchant', { currency: 'usd' })], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });
W('currency_CAD_upper', [DEBIT(17.23, '2026-09-19', 'Invented merchant', { currency: 'CAD' })], { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });

// invented-chat-n1 vs owner name N2 identical amounts (28.00)
W('chatgpt_both_28_one_debit', [DEBIT(28.00)], { bills: [billOf('invented-chat-n1', 28.00), billOf('invented-chat-n2', 28.00)], rules: [ruleOf('invented-chat-n1'), ruleOf('invented-chat-n2')] });
W('chatgpt_both_28_two_debits_sameday', [DEBIT(28.00), DEBIT(28.00, '2026-09-19', 'Invented merchant two')], { bills: [billOf('invented-chat-n1', 28.00), billOf('invented-chat-n2', 28.00)], rules: [ruleOf('invented-chat-n1'), ruleOf('invented-chat-n2')] });
W('chatgpt_both_28_two_debits_diffday', [DEBIT(28.00, '2026-09-18'), DEBIT(28.00, '2026-09-19', 'Invented merchant two')], { bills: [billOf('invented-chat-n1', 28.00), billOf('invented-chat-n2', 28.00)], rules: [ruleOf('invented-chat-n1'), ruleOf('invented-chat-n2')] });
W('chat_n1_28_n2_24.99_debit28', [DEBIT(28.00)], { bills: [billOf('invented-chat-n1', 28.00), billOf('invented-chat-n2', 24.99)], rules: [ruleOf('invented-chat-n1'), ruleOf('invented-chat-n2')] });
W('chat_n1_28_n2_24.99_debit24.99', [DEBIT(24.99)], { bills: [billOf('invented-chat-n1', 28.00), billOf('invented-chat-n2', 24.99)], rules: [ruleOf('invented-chat-n1'), ruleOf('invented-chat-n2')] });

// already recurring-linked control (spotify C6/C8 forms)
W('already_recurring_linked_spotify', [DEBIT(17.23, '2026-09-19', 'Invented merchant', { recurring_id: 3709355 })], { bills: [billOf('spotify')], rules: [ruleOf('spotify')] });
W('spotify_owner_confirmed_invented', [DEBIT(ownerConfirmation.amount, '2026-09-22', ownerConfirmation.payee)], { asOf: '2026-09-24', bills: [billOf('spotify', ownerConfirmation.amount, 23)], rules: [ruleOf('spotify')] });

// name-only debit for an ordinary bill AND schedule-trust bill equal amount: debit's note names other bill
W('name_only_other_bill_note', [DEBIT(17.23, '2026-09-19', 'Invented merchant', { notes: 'bill paid: Invented other' })],
  { bills: [billOf('youtube-premium'), billOf('other-bill', 17.23, 19, 'Invented other')], rules: [ruleOf('youtube-premium'), ruleOtherPayeeB] });

// two-cycle biweekly bill, opening earlier, one debit
W('biweekly_two_cycles_one_debit', [DEBIT(17.23, '2026-09-19')],
  { bills: [{ id: 'youtube-premium', label: 'Invented video', amount: 17.23, frequency: 'biweekly', firstDue: '2026-09-05',
    confidence: 'confirmed', payingAccount: 'chequing-a', householdObligation: true }], rules: [ruleOf('youtube-premium')],
    edit2(w) { w.data.plan.opening.asOf = '2026-08-21'; } });

const Y2 = { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] };
W('exclude_from_totals_raw', [DEBIT(17.23, '2026-09-19', 'Invented merchant', { exclude_from_totals: true })], Y2);
W('is_pending_missing', [DEBIT(17.23, '2026-09-19', 'Invented merchant', { is_pending: undefined })], Y2);
W('is_pending_true', [DEBIT(17.23, '2026-09-19', 'Invented merchant', { is_pending: true })], Y2);
W('contradictory_evidence', [DEBIT(17.23, '2026-09-19', 'Invented merchant', { contradictoryEvidence: true })], Y2);
W('duplicate_provider_id', [DEBIT()], { ...Y2, edit2(w) { w.payload.transactions.push({ ...w.payload.transactions[0], amount: 5, payee: 'Other', category_name: 'Groceries' }); } });
W('card_payment_note_names_card', [DEBIT(17.23, '2026-09-19', 'TFR-TO C/C', { category_name: 'Credit Card Payment', notes: 'travelvisa card payment' })], Y2);
W('card_payment_can_tire_mc', [DEBIT(17.23, '2026-09-19', 'CAN TIRE MC', { category_name: 'Credit Card Payment' })], Y2);
W('transfer_payee_with_category_transfer_lower', [DEBIT(17.23, '2026-09-19', 'Online banking', { category_name: 'Internal transfer' })], Y2);
W('own_account_transfer_payee_only', [DEBIT(17.23, '2026-09-19', 'Online Transfer to savings')], Y2);
W('negative_zero_amount', [DEBIT(0, '2026-09-19', 'Invented merchant')], Y2);
W('amount_nan_string', [['bills', 'abc', '2026-09-19', 'purchase', { payee: 'Invented merchant', category_name: 'Subscriptions' }]], Y2);
W('debit_on_paying_account_chequing_b_bill_pays_b', [['weekly', 17.23, '2026-09-19', 'purchase', { payee: 'Invented merchant', category_name: 'Subscriptions' }]],
  { bills: [{ ...billOf('youtube-premium'), payingAccount: 'chequing-b' }], rules: [ruleOf('youtube-premium')] });
W('bill_paying_account_b_debit_on_a', [DEBIT()], { bills: [{ ...billOf('youtube-premium'), payingAccount: 'chequing-b' }], rules: [ruleOf('youtube-premium')] });
W('equal_other_bill_ordinary_with_rule_that_matches_payee_and_same_day', [DEBIT()],
  { bills: [billOf('youtube-premium'), billOf('other-bill', 17.23, 19, 'Invented other')],
    rules: [ruleOf('youtube-premium'), { eventId: 'other-bill', lunchMoneyRecurringIds: ['9999999'], linkedFrom: '2026-01-01', settlesWhen: 'exact-scheduled-amount', payeePattern: 'Invented merchant', payeePatterns: ['Invented merchant'], atlasAccountId: 'chequing-a', direction: 'debit', note: 'invented rule with link and exact amount' }] });
W('note_names_other_bill_payee_youtube', [DEBIT(17.23, '2026-09-19', 'Invented merchant', { notes: 'bill paid: Invented music' })], Y2);

const Y3 = [ruleOf('youtube-premium')];
// two monthly cycles in the schedule-trust discovery range (opening 2026-08-18..asOf 2026-09-20); one debit on Sep 19
W('twocycles_monthly_opening_aug18_debit_sep19', [DEBIT()], { bills: [{ ...billOf('youtube-premium'), firstDue: '2026-08-19' }], rules: Y3,
  edit2(w) { w.data.plan.opening.asOf = '2026-08-18'; w.data.meta.asOf = '2026-08-18'; } });
W('twocycles_monthly_opening_aug18_no_debit', [], { bills: [{ ...billOf('youtube-premium'), firstDue: '2026-08-19' }], rules: Y3,
  edit2(w) { w.data.plan.opening.asOf = '2026-08-18'; w.data.meta.asOf = '2026-08-18'; } });
// CORE1 R46b: a card payment noted for a card by amount (R44's provisional note), from Bills, of the bill's amount on its due day.
W('card_payment_provisional_note', [DEBIT(17.23, '2026-09-19', 'TFR-TO C/C', { category_name: 'Credit Card Payment', notes: 'card payment: Travel Visa (by amount); seen 2026-09-19 09:14' })],
  { bills: [billOf('youtube-premium')], rules: [ruleOf('youtube-premium')] });
return worlds;
};
