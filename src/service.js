// SettleLink service: invoice creation, payment sync, receipt access.
//
// The sync loop is the part that has to survive the real world:
//   payments page -> apply to invoices -> persist -> advance cursor.
// Persisting before advancing means a crash replays one page. Replay is safe
// because every applied payment is recorded by its own payment id, so the
// second pass credits nothing twice and issues no second receipt, and the next
// payment in the same page is still applied rather than skipped.

import { newInvoiceId } from './memo.js';
import { toStroops, fromStroops } from './stroops.js';
import {
  STATUS,
  REVIEW,
  normalizeAsset,
  applyPayments,
  transactionMemo,
} from './reconcile.js';
import { buildSep0007Uri, horizonFor } from './sep0007.js';

const DESTINATION_PATTERN = /^G[A-Z2-7]{55}$/;

export class SettleLink {
  constructor({
    store,
    horizon,
    now = () => new Date().toISOString(),
    network = 'testnet',
  } = {}) {
    if (!store) throw new TypeError('store is required');
    if (!horizon) throw new TypeError('horizon client is required');
    this.store = store;
    this.horizon = horizon;
    this.now = now;
    this.network = network;
  }

  /** Validate and persist a new invoice. */
  async createInvoice(input) {
    const merchant = String(input.merchant ?? '').trim();
    if (!merchant) throw new TypeError('merchant is required');
    if (merchant.length > 64) throw new TypeError('merchant must be 64 characters or fewer');
    const description = String(input.description ?? '').trim().slice(0, 160);
    const destination = String(input.destination ?? '').trim().toUpperCase();
    if (!DESTINATION_PATTERN.test(destination)) {
      throw new TypeError('destination must be a Stellar account id (G…, 56 characters)');
    }
    const amountStroops = toStroops(input.amount);
    if (amountStroops <= 0n) throw new RangeError('amount must be greater than zero');
    const asset = normalizeAsset(input.asset);
    if (asset.type !== 'native' && this.network === 'testnet' && !asset.issuer) {
      throw new TypeError('credit asset needs an issuer');
    }

    const id = input.id && /^SL-[2-9A-HJ-NP-Z]{12}$/.test(input.id) ? input.id : newInvoiceId();
    const existing = await this.store.getInvoice(id);
    if (existing) return existing;

    const timestamp = this.now();
    const invoice = {
      id,
      merchant,
      description,
      destination,
      asset,
      amount: fromStroops(amountStroops),
      amount_stroops: amountStroops.toString(),
      credited: '0',
      credited_stroops: '0',
      status: STATUS.UNPAID,
      created_at: timestamp,
      updated_at: timestamp,
      ledger: [],
      review: [],
      receipt: null,
    };
    await this.store.saveInvoice(invoice);
    return invoice;
  }

  /** SEP-0007 link a payer's wallet can open. */
  paymentUri(invoice) {
    return buildSep0007Uri(invoice, { network: this.network });
  }

  /** Every account that has an invoice here. */
  async accounts() {
    const invoices = await this.store.listInvoices();
    return [...new Set(invoices.map((invoice) => invoice.destination))];
  }

  /** Sync every account that holds an invoice. Errors are reported, not hidden. */
  async syncAll() {
    const results = [];
    for (const account of await this.accounts()) {
      try {
        results.push({ ok: true, ...(await this.syncAccount(account)) });
      } catch (error) {
        results.push({ ok: false, account, error: error.message, status: error.status ?? null });
      }
    }
    return results;
  }

  /** Sync one account from its saved cursor to the head of the chain. */
  async syncAccount(account) {
    const startedAt = this.now();
    const fromCursor = await this.store.getCursor(account);
    let applied = 0;
    let seen = 0;

    const walk = await this.horizon.collectPayments(account, {
      cursor: fromCursor,
      onPage: async (records, lastCursor) => {
        seen += records.length;
        applied += await this.applyRecords(account, records);
        if (lastCursor) await this.store.setCursor(account, lastCursor);
      },
    });

    return {
      account,
      fromCursor,
      toCursor: walk.cursor,
      pages: walk.pages,
      paymentsSeen: seen,
      invoicesUpdated: applied,
      startedAt,
      finishedAt: this.now(),
      horizon: horizonFor(this.network),
    };
  }

  /** Apply one page of payments. Returns how many invoices changed. */
  async applyRecords(account, records) {
    const invoices = new Map(
      (await this.store.listInvoices())
        .filter((invoice) => invoice.destination === account)
        .map((invoice) => [invoice.id, invoice]),
    );
    let changed = 0;

    for (const payment of records) {
      const memo = transactionMemo(payment);
      const invoice = memo?.type === 'text' ? invoices.get(memo.value) : null;

      if (!invoice) {
        if (payment.type === 'payment' && payment.to === account) {
          await this.store.addOrphanReview({
            reason: memo ? REVIEW.MEMO_MISMATCH : REVIEW.MISSING_MEMO,
            payment_id: payment.id ?? payment.paging_token ?? null,
            transaction_hash: payment.transaction_hash ?? null,
            from: payment.from ?? null,
            amount: payment.amount ?? null,
            memo: memo?.value ?? null,
            at: payment.created_at ?? null,
            note: 'no invoice with this memo on this account',
          });
        }
        continue;
      }

      const updated = applyPayments(invoice, [payment], { now: this.now });
      if (JSON.stringify(updated) === JSON.stringify(invoice)) continue;
      invoices.set(updated.id, updated);
      await this.store.saveInvoice(updated);
      changed += 1;
    }
    return changed;
  }

  async listInvoices() {
    return this.store.listInvoices();
  }

  async receipts() {
    const invoices = await this.store.listInvoices();
    return invoices.filter((invoice) => invoice.receipt).map((invoice) => invoice.receipt);
  }

  async reviewQueue() {
    const invoices = await this.store.listInvoices();
    const fromInvoices = invoices.flatMap((invoice) =>
      invoice.review.map((item) => ({ ...item, invoice_id: invoice.id, merchant: invoice.merchant })),
    );
    const orphans = await this.store.listOrphanReviews();
    return [...fromInvoices, ...orphans].sort((a, b) => String(b.at).localeCompare(String(a.at)));
  }

  /** Totals for a dashboard: how much is expected, credited, waiting. */
  async summary() {
    const invoices = await this.store.listInvoices();
    const totals = invoices.reduce((acc, invoice) => {
      acc.expected += BigInt(invoice.amount_stroops);
      acc.credited += BigInt(invoice.credited_stroops);
      acc.byStatus[invoice.status] = (acc.byStatus[invoice.status] ?? 0) + 1;
      return acc;
    }, { expected: 0n, credited: 0n, byStatus: {} });
    return {
      invoices: invoices.length,
      expected: fromStroops(totals.expected),
      credited: fromStroops(totals.credited),
      outstanding: fromStroops(totals.expected > totals.credited ? totals.expected - totals.credited : 0n),
      byStatus: totals.byStatus,
      receipts: invoices.filter((invoice) => invoice.receipt).length,
    };
  }
}
