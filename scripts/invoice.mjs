#!/usr/bin/env node
// Create an invoice from the command line.
//
//   node scripts/invoice.mjs --amount 12.5 --destination G... \
//     --merchant "Nova Studio" --description "December retainer"

import { parseArgs } from 'node:util';
import { FileStore } from '../src/store-fs.js';
import { SettleLink } from '../src/service.js';
import { HorizonClient } from '../src/horizon.js';
import { horizonFor } from '../src/sep0007.js';

const { values } = parseArgs({
  options: {
    merchant: { type: 'string', default: 'Nova Studio' },
    description: { type: 'string', default: '' },
    amount: { type: 'string' },
    destination: { type: 'string' },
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

const invoice = await settle.createInvoice({
  merchant: values.merchant,
  description: values.description,
  amount: values.amount,
  destination: values.destination,
});

console.log(JSON.stringify({ invoice, payment_uri: settle.paymentUri(invoice) }, null, 2));
