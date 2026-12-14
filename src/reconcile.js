// The reconciliation engine.
//
// One question decides everything here: given an invoice and a page of
// on-chain payments, what may be counted towards that invoice, and what must a
// human look at? Guessing is the failure mode this module exists to prevent,
// so anything that does not match exactly lands in the review queue instead of
// being quietly accepted or quietly dropped.

import { toStroops, fromStroops } from './stroops.js';

export const STATUS = Object.freeze({
  UNPAID: 'unpaid',
  PARTIAL: 'partial',
  PAID: 'paid',
  OVERPAID: 'overpaid',
});

export const REVIEW = Object.freeze({
  MISSING_MEMO: 'missing_memo',
  MEMO_MISMATCH: 'memo_mismatch',
  ASSET_MISMATCH: 'asset_issuer_mismatch',
  PATH_PAYMENT: 'path_payment',
  DUPLICATE_PAYMENT: 'duplicate_payment',
  OVERPAYMENT: 'overpayment',
  UNKNOWN_INVOICE: 'unknown_invoice',
  UNREADABLE_MEMO: 'unreadable_memo',
});

export const REVIEW_LABEL = Object.freeze({
  missing_memo: 'Payment arrived without a memo',
  memo_mismatch: 'Memo does not match any invoice',
  asset_issuer_mismatch: 'Asset or issuer does not match the invoice',
  path_payment: 'Path payment needs a human to read the delivered amount',
  duplicate_payment: 'Second successful payment on an already settled invoice',
  overpayment: 'Paid more than the invoice amount',
  unknown_invoice: 'Memo names an invoice that does not exist here',
  unreadable_memo: 'Memo text is not readable as text',
});

const PATH_PAYMENT_TYPES = new Set(['path_payment_strict_send', 'path_payment_strict_receive']);

/** Normalise an invoice asset into {type:'native'} or {type, code, issuer}. */
export function normalizeAsset(asset) {
  if (!asset) return { type: 'native' };
  const type = asset.type ?? asset.asset_type;
  if (!type || type === 'native') return { type: 'native' };
  const code = asset.code ?? asset.asset_code;
  const issuer = asset.issuer ?? asset.asset_issuer;
  if (!code || !issuer) throw new TypeError('credit asset needs both code and issuer');
  return { type: code.length <= 4 ? 'credit_alphanum4' : 'credit_alphanum12', code, issuer };
}

export function assetLabel(asset) {
  const normalised = normalizeAsset(asset);
  return normalised.type === 'native' ? 'XLM' : `${normalised.code} (${normalised.issuer})`;
}

/** The asset actually delivered by a Horizon payment record. */
export function paymentAsset(payment) {
  if (payment.asset_type === 'native' || payment.asset_type === undefined) return { type: 'native' };
  return { type: payment.asset_type, code: payment.asset_code, issuer: payment.asset_issuer };
}

/** Compare assets by network, code and issuer (not by type label). */
export function sameAsset(left, right) {
  const a = normalizeAsset(left);
  const b = normalizeAsset(right);
  if (a.type === 'native' || b.type === 'native') return a.type === b.type;
  return a.code === b.code && a.issuer === b.issuer;
}

/**
 * Read the memo a payment's transaction carried.
 * Horizon only includes this when the payments request used `join=transactions`.
 */
export function transactionMemo(payment) {
  const tx = payment.transaction ?? {};
  const type = tx.memo_type ?? null;
  if (!type || type === 'none') return null;
  if (type === 'text') {
    if (typeof tx.memo === 'string' && tx.memo.length > 0) return { type, value: tx.memo };
    // Horizon falls back to base64 for memo text that is not valid UTF-8, which
    // no invoice id can be.
    if (typeof tx.memo_bytes === 'string') return { type, value: '', unreadable: true };
    return { type, value: '' };
  }
  return { type, value: typeof tx.memo === 'string' ? tx.memo : '' };
}

/** Strict payment id used for idempotency. */
export function paymentId(payment) {
  return payment.id ?? payment.paging_token ?? payment.transaction_hash ?? null;
}

/**
 * What should happen to this payment for this invoice?
 *
 * Returns one of:
 *   { action: 'ignore', reason }            - not our money, or not a payment
 *   { action: 'review', reason, detail }    - a human decides
 *   { action: 'credit', amount: BigInt }    - counted towards the invoice
 */
export function classifyPayment(invoice, payment) {
  const destination = invoice.destination;
  if (payment.to !== undefined && payment.to !== destination) {
    return { action: 'ignore', reason: 'other_destination' };
  }
  if (payment.transaction_successful === false || payment.transaction?.successful === false) {
    return { action: 'ignore', reason: 'failed_transaction' };
  }
  if (PATH_PAYMENT_TYPES.has(payment.type)) {
    return { action: 'review', reason: REVIEW.PATH_PAYMENT };
  }
  if (payment.type !== 'payment') {
    return { action: 'ignore', reason: 'not_a_payment' };
  }

  const memo = transactionMemo(payment);
  if (!memo) return { action: 'review', reason: REVIEW.MISSING_MEMO };
  if (memo.unreadable) return { action: 'review', reason: REVIEW.UNREADABLE_MEMO };
  if (memo.type !== 'text' || memo.value !== invoice.id) {
    return { action: 'review', reason: REVIEW.MEMO_MISMATCH, detail: `memo ${describeMemo(memo)}` };
  }
  if (!sameAsset(invoice.asset, paymentAsset(payment))) {
    return { action: 'review', reason: REVIEW.ASSET_MISMATCH };
  }

  const amount = toStroops(payment.amount ?? '0');
  if (amount <= 0n) return { action: 'ignore', reason: 'zero_amount' };

  const settled = invoice.status === STATUS.PAID || invoice.status === STATUS.OVERPAID || Boolean(invoice.receipt);
  if (settled) {
    return { action: 'review', reason: REVIEW.DUPLICATE_PAYMENT, amount };
  }
  return { action: 'credit', amount };
}

function describeMemo(memo) {
  const value = memo.value ?? '';
  const shown = value.length > 34 ? `${value.slice(0, 34)}…` : value;
  return `${memo.type}:${JSON.stringify(shown)}`;
}

/** unpaid / partial / paid / overpaid from stroop totals. */
export function deriveStatus(creditedStroops, dueStroops) {
  const credited = BigInt(creditedStroops);
  const due = BigInt(dueStroops);
  if (credited <= 0n) return STATUS.UNPAID;
  if (credited < due) return STATUS.PARTIAL;
  if (credited === due) return STATUS.PAID;
  return STATUS.OVERPAID;
}

/**
 * Apply payments to one invoice, returning a new invoice object.
 * Safe to call twice with the same payments: anything already recorded by
 * payment id is skipped, so a replayed page never double-counts or re-issues.
 */
export function applyPayments(invoice, payments = [], { now = () => new Date().toISOString() } = {}) {
  const next = {
    ...invoice,
    asset: normalizeAsset(invoice.asset),
    ledger: [...(invoice.ledger ?? [])],
    review: [...(invoice.review ?? [])],
    receipt: invoice.receipt ?? null,
  };
  const seen = new Set(next.ledger.map((entry) => entry.payment_id));
  const reviewed = new Set(next.review.map((entry) => entry.payment_id));

  for (const payment of payments) {
    const id = paymentId(payment);
    if (!id || seen.has(id) || reviewed.has(id)) continue;

    const decision = classifyPayment(next, payment);
    if (decision.action === 'ignore') continue;

    const base = {
      payment_id: id,
      transaction_hash: payment.transaction_hash ?? null,
      from: payment.from ?? null,
      amount: payment.amount ?? null,
      memo: transactionMemo(payment)?.value ?? null,
      at: payment.created_at ?? null,
    };

    if (decision.action === 'review') {
      next.review.push({ ...base, reason: decision.reason, detail: decision.detail ?? null });
      reviewed.add(id);
      continue;
    }

    const credited = BigInt(next.credited_stroops ?? '0') + decision.amount;
    next.credited_stroops = credited.toString();
    next.credited = fromStroops(credited);
    next.ledger.push({ ...base, stroops: decision.amount.toString() });
    seen.add(id);
    next.status = deriveStatus(credited, BigInt(next.amount_stroops));

    if (next.status === STATUS.OVERPAID) {
      next.review.push({
        ...base,
        reason: REVIEW.OVERPAYMENT,
        detail: `received ${next.credited} ${assetLabel(next.asset)} for a ${invoice.amount} invoice`,
      });
      reviewed.add(id);
    }

    if (!next.receipt && (next.status === STATUS.PAID || next.status === STATUS.OVERPAID)) {
      next.receipt = issueReceipt(next, { now });
    }
  }

  next.updated_at = now();
  return next;
}

/** Issue the single receipt an invoice may ever have. */
export function issueReceipt(invoice, { now = () => new Date().toISOString() } = {}) {
  const settledAt = invoice.ledger.reduce((latest, entry) => {
    const at = entry.at ?? '';
    return at > latest ? at : latest;
  }, '');
  return {
    invoice_id: invoice.id,
    merchant: invoice.merchant,
    description: invoice.description,
    asset: invoice.asset,
    amount_expected: invoice.amount,
    amount_credited: invoice.credited,
    status: invoice.status,
    memo: invoice.id,
    issued_at: now(),
    settled_at: settledAt || null,
    transactions: invoice.ledger.map((entry) => ({
      transaction_hash: entry.transaction_hash,
      amount: entry.amount,
      from: entry.from,
      at: entry.at,
    })),
  };
}

/** Build a fresh invoice record. */
export function createInvoiceRecord(input, { now = () => new Date().toISOString() } = {}) {
  const amountStroops = toStroops(input.amount);
  if (amountStroops <= 0n) throw new RangeError('amount must be greater than zero');
  const asset = normalizeAsset(input.asset);
  return {
    id: input.id,
    merchant: input.merchant,
    description: input.description ?? '',
    destination: input.destination,
    asset,
    amount: fromStroops(amountStroops),
    amount_stroops: amountStroops.toString(),
    credited: '0',
    credited_stroops: '0',
    status: STATUS.UNPAID,
    created_at: now(),
    updated_at: now(),
    ledger: [],
    review: [],
    receipt: null,
  };
}
