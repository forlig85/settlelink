#!/usr/bin/env node
// Reconcile every invoice account against Horizon.
//
//   node scripts/sync.mjs --store data/demo-store.json [--network testnet]

import { parseArgs } from 'node:util';
import { FileStore } from '../src/store-fs.js';
import { SettleLink } from '../src/service.js';
import { HorizonClient } from '../src/horizon.js';
import { horizonFor } from '../src/sep0007.js';

const { values } = parseArgs({
  options: {
    store: { type: 'string', default: process.env.SETTLELINK_STORE ?? 'data/demo-store.json' },
    network: { type: 'string', default: 'testnet' },
  },
});

const store = new FileStore(values.store);
const settle = new SettleLink({
  store,
  horizon: new HorizonClient({ baseUrl: horizonFor(values.network) }),
  network: values.network,
});

const sync = await settle.syncAll();
const invoices = await store.listInvoices();
const report = {
  sync,
  summary: await settle.summary(),
  invoices: invoices.map((invoice) => ({
    id: invoice.id,
    merchant: invoice.merchant,
    amount: invoice.amount,
    credited: invoice.credited,
    status: invoice.status,
    receipt: invoice.receipt ? invoice.receipt.issued_at : null,
    transactions: invoice.ledger.map((entry) => entry.transaction_hash),
    review: invoice.review.map((item) => item.reason),
  })),
  review_queue: await settle.reviewQueue(),
};
console.log(JSON.stringify(report, null, 2));
if (sync.some((result) => !result.ok)) process.exitCode = 1;
