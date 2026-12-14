// Scenario suite.
//
// One source of truth for behaviour: the same functions run under `npm test`
// (test/scenarios.test.js) and inside the demo page's "Run checks" panel, so
// what a judge sees in the browser is the code path the tests cover.

import { newInvoiceId, isValidInvoiceId, memoByteLength, ALPHABET } from './memo.js';
import { toStroops, fromStroops } from './stroops.js';
import { STATUS, REVIEW, normalizeAsset } from './reconcile.js';
import { MemoryStore } from './store.js';
import { SettleLink } from './service.js';
import { HorizonClient, HorizonError } from './horizon.js';
import {
  buildSep0007Uri,
  checkWalletNetwork,
  NETWORK_PASSPHRASE,
  parseSep0007Uri,
} from './sep0007.js';

const DESTINATION = `G${'A'.repeat(55)}`;
const MERCHANT = 'Nova Studio';
const USDC_ISSUER_A = `G${'B'.repeat(55)}`;
const USDC_ISSUER_B = `G${'C'.repeat(55)}`;

/** A Horizon payment record shaped like `/accounts/{id}/payments?join=transactions`. */
function payment({
  invoiceId = null,
  amount = '1',
  to = DESTINATION,
  from = `G${'D'.repeat(55)}`,
  asset = { type: 'native' },
  type = 'payment',
  successful = true,
  hash,
  id,
  at = '2026-12-15T00:30:00Z',
  memo,
} = {}) {
  const memoValue = memo === undefined ? invoiceId : memo;
  const record = {
    id: id ?? hash ?? `p${Math.random().toString(36).slice(2, 10)}`,
    paging_token: id ?? hash ?? `t${Math.random().toString(36).slice(2, 10)}`,
    type,
    transaction_successful: successful,
    transaction_hash: hash ?? `h${Math.random().toString(36).slice(2, 12)}`,
    created_at: at,
    from,
    to,
    amount,
    asset_type: asset.type ?? 'native',
    transaction: {
      successful,
      memo_type: memoValue === null ? 'none' : 'text',
      memo: memoValue ?? undefined,
      hash: hash ?? undefined,
    },
  };
  if (asset.type !== 'native') {
    record.asset_code = asset.code;
    record.asset_issuer = asset.issuer;
  }
  return record;
}

/** Horizon double that serves canned pages and counts its calls. */
class StubHorizon {
  constructor(pages = []) {
    this.pages = pages;
    this.calls = 0;
  }

  async collectPayments(account, { cursor = null, onPage } = {}) {
    this.calls += 1;
    let current = cursor;
    const startIndex = cursor ? Number(String(cursor).replace('page-', '')) : 0;
    for (let index = startIndex; index < this.pages.length; index += 1) {
      const records = this.pages[index];
      const lastCursor = `page-${index + 1}`;
      if (records.length > 0 && onPage) await onPage(records, lastCursor);
      current = lastCursor;
    }
    return { cursor: current, pages: this.pages.length, total: this.pages.flat().length };
  }
}

function fakeResponse({ status = 200, body = {}, headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    json: async () => body,
  };
}

async function setup({ pages = [], store = new MemoryStore(), settle = null, network = 'testnet' } = {}) {
  const horizon = settle ?? new StubHorizon(pages);
  const service = new SettleLink({ store, horizon, network, now: () => '2026-12-15T00:45:00Z' });
  return { store, horizon, service };
}

async function invoiceWith(service, { amount = '10', asset = null, merchant = MERCHANT } = {}) {
  return service.createInvoice({ merchant, description: 'December retainer', amount, destination: DESTINATION, asset });
}

const checks = [];
function check(name, run) {
  checks.push({ name, run });
}

// ---------------------------------------------------------------- identifiers
check('Invoice memo id: SL- plus 12 unambiguous characters, 15 bytes', async () => {
  const seen = new Set();
  for (let i = 0; i < 500; i += 1) {
    const id = newInvoiceId();
    if (!isValidInvoiceId(id)) throw new Error(`id did not validate: ${id}`);
    if (memoByteLength(id) !== 15) throw new Error(`memo length ${memoByteLength(id)} not 15 bytes: ${id}`);
    for (const character of id.slice(3)) {
      if (!ALPHABET.includes(character)) throw new Error(`character outside alphabet: ${character}`);
    }
    seen.add(id);
  }
  if (seen.size !== 500) throw new Error('generated duplicate invoice ids');
  return '500 ids, 15 bytes each, no duplicates';
});

check('Amount maths: integer stroops, no floating point drift', async () => {
  const drift = 0.1 + 0.2;
  if (drift === 0.3) throw new Error('expected the classic float drift to exist for the demo');
  const sum = toStroops('0.1') + toStroops('0.2');
  if (sum !== 3000000n) throw new Error(`0.1 + 0.2 in stroops = ${sum}`);
  if (toStroops('12.3456789') !== 123456789n) throw new Error('7-decimal parse failed');
  if (fromStroops(123456789n) !== '12.3456789') throw new Error('7-decimal render failed');
  if (fromStroops(10000000n) !== '1') throw new Error('trailing zeros not trimmed');
  return '0.1 + 0.2 = 0.3 exactly; 7 decimals round-trip';
});

check('Amount validation rejects 8 decimals, negatives and exponents', async () => {
  for (const invalid of ['1.12345678', '-1', '1e5', '', 'abc', '1,000']) {
    let threw = false;
    try {
      toStroops(invalid);
    } catch {
      threw = true;
    }
    if (!threw) throw new Error(`accepted invalid amount ${JSON.stringify(invalid)}`);
  }
  return 'six malformed amounts rejected';
});

// ------------------------------------------------------------- state machine
check('No payments leaves the invoice unpaid with no receipt', async () => {
  const { service } = await setup();
  const invoice = await invoiceWith(service, { amount: '20' });
  await service.syncAll();
  const stored = await service.store.getInvoice(invoice.id);
  if (stored.status !== STATUS.UNPAID) throw new Error(`status ${stored.status}`);
  if (stored.receipt) throw new Error('receipt issued on an unpaid invoice');
  return 'unpaid, receipt null';
});

check('One short payment reads as partial', async () => {
  const { service } = await setup();
  const invoice = await invoiceWith(service, { amount: '20' });
  await service.applyRecords(DESTINATION, [payment({ invoiceId: invoice.id, amount: '8' })]);
  const stored = await service.store.getInvoice(invoice.id);
  if (stored.status !== STATUS.PARTIAL) throw new Error(`status ${stored.status}`);
  if (stored.credited !== '8') throw new Error(`credited ${stored.credited}`);
  if (stored.receipt) throw new Error('receipt issued while partial');
  return 'partial at 8 of 20, no receipt';
});

check('Two partial payments settle the invoice and issue one receipt', async () => {
  const { service } = await setup();
  const invoice = await invoiceWith(service, { amount: '20' });
  await service.applyRecords(DESTINATION, [payment({ invoiceId: invoice.id, amount: '8' })]);
  await service.applyRecords(DESTINATION, [payment({ invoiceId: invoice.id, amount: '12' })]);
  const stored = await service.store.getInvoice(invoice.id);
  if (stored.status !== STATUS.PAID) throw new Error(`status ${stored.status}`);
  if (stored.credited !== '20') throw new Error(`credited ${stored.credited}`);
  if (stored.ledger.length !== 2) throw new Error(`ledger entries ${stored.ledger.length}`);
  if (!stored.receipt) throw new Error('no receipt');
  if (stored.receipt.transactions.length !== 2) throw new Error('receipt should list both transactions');
  if (stored.receipt.amount_credited !== '20') throw new Error('receipt amount wrong');
  return 'paid by 8 + 12, one receipt listing both hashes';
});

check('Exact payment settles and the receipt carries the transaction hash', async () => {
  const { service } = await setup();
  const invoice = await invoiceWith(service, { amount: '12.5' });
  const record = payment({ invoiceId: invoice.id, amount: '12.5000000', hash: 'a'.repeat(64) });
  await service.applyRecords(DESTINATION, [record]);
  const stored = await service.store.getInvoice(invoice.id);
  if (stored.status !== STATUS.PAID) throw new Error(`status ${stored.status}`);
  if (stored.receipt.transactions[0].transaction_hash !== 'a'.repeat(64)) throw new Error('hash missing from receipt');
  if (stored.receipt.amount_expected !== '12.5') throw new Error('expected amount not normalised');
  return 'paid at 12.5, receipt holds the hash';
});

check('Overpayment settles, issues one receipt and flags the excess for review', async () => {
  const { service } = await setup();
  const invoice = await invoiceWith(service, { amount: '5' });
  await service.applyRecords(DESTINATION, [payment({ invoiceId: invoice.id, amount: '6' })]);
  const stored = await service.store.getInvoice(invoice.id);
  if (stored.status !== STATUS.OVERPAID) throw new Error(`status ${stored.status}`);
  if (!stored.receipt) throw new Error('overpayment should still produce a receipt');
  const reasons = stored.review.map((item) => item.reason);
  if (!reasons.includes(REVIEW.OVERPAYMENT)) throw new Error(`review reasons: ${reasons.join(',')}`);
  if (stored.credited !== '6') throw new Error(`credited ${stored.credited}`);
  return 'overpaid 6 for 5, receipt kept, overpayment queued';
});

// ------------------------------------------------------------ review barriers
check('Wrong memo is parked for review, never credited', async () => {
  const { service } = await setup();
  const invoice = await invoiceWith(service, { amount: '7' });
  const otherId = newInvoiceId();
  await service.applyRecords(DESTINATION, [payment({ memo: otherId, amount: '7' })]);
  const stored = await service.store.getInvoice(invoice.id);
  if (stored.status !== STATUS.UNPAID) throw new Error(`status ${stored.status}`);
  if (stored.receipt) throw new Error('receipt issued for a foreign memo');
  const queue = await service.reviewQueue();
  const reasons = queue.map((item) => item.reason);
  if (!reasons.includes(REVIEW.MEMO_MISMATCH)) throw new Error(`review reasons: ${reasons.join(',')}`);
  if (queue[0].memo !== otherId) throw new Error('the foreign memo was not recorded');
  return 'unpaid, memo_mismatch parked with the payment’s own memo';
});

check('Payment with no memo is parked for review, never credited', async () => {
  const { service } = await setup();
  const invoice = await invoiceWith(service, { amount: '7' });
  await service.applyRecords(DESTINATION, [payment({ memo: null, amount: '7' })]);
  const stored = await service.store.getInvoice(invoice.id);
  if (stored.status !== STATUS.UNPAID) throw new Error(`status ${stored.status}`);
  const queue = await service.reviewQueue();
  if (!queue.some((item) => item.reason === REVIEW.MISSING_MEMO)) throw new Error('missing_memo not queued');
  return 'unpaid, missing_memo parked';
});

check('Same asset code from a different issuer is reviewed', async () => {
  const { service } = await setup();
  const invoice = await invoiceWith(service, {
    amount: '25',
    asset: { code: 'USDC', issuer: USDC_ISSUER_A },
  });
  await service.applyRecords(DESTINATION, [
    payment({ invoiceId: invoice.id, amount: '25', asset: { type: 'credit_alphanum4', code: 'USDC', issuer: USDC_ISSUER_B } }),
  ]);
  const stored = await service.store.getInvoice(invoice.id);
  if (stored.status !== STATUS.UNPAID) throw new Error(`status ${stored.status}`);
  if (!stored.review.some((item) => item.reason === REVIEW.ASSET_MISMATCH)) throw new Error('asset mismatch not queued');
  return 'USDC from the wrong issuer stays unpaid';
});

check('Path payment is queued for a human instead of guessing the delivered amount', async () => {
  const { service } = await setup();
  const invoice = await invoiceWith(service, { amount: '10' });
  await service.applyRecords(DESTINATION, [
    payment({ invoiceId: invoice.id, amount: '10', type: 'path_payment_strict_send' }),
  ]);
  const stored = await service.store.getInvoice(invoice.id);
  if (stored.status !== STATUS.UNPAID) throw new Error(`status ${stored.status}`);
  if (!stored.review.some((item) => item.reason === REVIEW.PATH_PAYMENT)) throw new Error('path payment not queued');
  return 'unpaid, path_payment queued';
});

check('A second successful payment on a settled invoice adds no second receipt', async () => {
  const { service } = await setup();
  const invoice = await invoiceWith(service, { amount: '10' });
  await service.applyRecords(DESTINATION, [payment({ invoiceId: invoice.id, amount: '10', hash: 'b'.repeat(64) })]);
  await service.applyRecords(DESTINATION, [payment({ invoiceId: invoice.id, amount: '10', hash: 'c'.repeat(64) })]);
  const stored = await service.store.getInvoice(invoice.id);
  if (stored.ledger.length !== 1) throw new Error(`credited payments: ${stored.ledger.length}`);
  if (stored.credited !== '10') throw new Error(`credited ${stored.credited}`);
  const duplicates = stored.review.filter((item) => item.reason === REVIEW.DUPLICATE_PAYMENT);
  if (duplicates.length !== 1) throw new Error(`duplicate reviews: ${duplicates.length}`);
  if (stored.receipt.transactions.length !== 1) throw new Error('receipt lists the duplicate');
  return 'one receipt, duplicate queued, credited once';
});

check('Memo naming an unknown invoice becomes an orphan review', async () => {
  const { service } = await setup();
  await invoiceWith(service, { amount: '3' });
  const stranger = newInvoiceId();
  await service.applyRecords(DESTINATION, [payment({ memo: stranger, amount: '3' })]);
  const queue = await service.reviewQueue();
  if (queue.length !== 1) throw new Error(`review queue length ${queue.length}`);
  if (queue[0].reason !== REVIEW.MEMO_MISMATCH) throw new Error(`reason ${queue[0].reason}`);
  return 'payment parked on the orphan queue';
});

// --------------------------------------------------------- replay and recovery
check('Replaying the same page changes nothing', async () => {
  const { service } = await setup();
  const invoice = await invoiceWith(service, { amount: '10' });
  const records = [payment({ invoiceId: invoice.id, amount: '10', id: 'p1' })];
  await service.applyRecords(DESTINATION, records);
  const first = await service.store.getInvoice(invoice.id);
  await service.applyRecords(DESTINATION, records);
  const second = await service.store.getInvoice(invoice.id);
  if (first.credited !== second.credited) throw new Error('credited changed on replay');
  if (first.receipt.issued_at !== second.receipt.issued_at) throw new Error('receipt re-issued');
  if (second.review.length !== first.review.length) throw new Error('review queue grew on replay');
  return 'credited and receipt identical after replay';
});

check('Crash after receipt, before cursor: replay issues one receipt and skips no payment', async () => {
  class CrashOnceStore extends MemoryStore {
    constructor() {
      super();
      this.pendingCrash = true;
    }

    async setCursor(account, cursor) {
      if (this.pendingCrash) {
        this.pendingCrash = false;
        throw new Error('simulated kill -9 before the cursor was persisted');
      }
      return super.setCursor(account, cursor);
    }
  }

  const store = new CrashOnceStore();
  const first = await invoiceWith(new SettleLink({ store, horizon: new StubHorizon(), now: () => 'T0' }), { amount: '10' });
  const second = await invoiceWith(new SettleLink({ store, horizon: new StubHorizon(), now: () => 'T0' }), { amount: '4' });
  const third = await invoiceWith(new SettleLink({ store, horizon: new StubHorizon(), now: () => 'T0' }), { amount: '2' });

  const pages = [
    [payment({ invoiceId: first.id, amount: '10', id: 'x1' }), payment({ invoiceId: second.id, amount: '4', id: 'x2' })],
    [payment({ invoiceId: third.id, amount: '2', id: 'x3' })],
  ];
  const crashing = new SettleLink({ store, horizon: new StubHorizon(pages), now: () => 'T1' });
  let crashed = false;
  try {
    await crashing.syncAccount(DESTINATION);
  } catch (error) {
    crashed = /simulated/.test(error.message);
  }
  if (!crashed) throw new Error('the crash was not simulated');

  const afterCrash = await store.listInvoices();
  if (afterCrash.find((invoice) => invoice.id === first.id).status !== STATUS.PAID) throw new Error('first invoice not saved before crash');

  const restarted = new SettleLink({ store, horizon: new StubHorizon(pages), now: () => 'T2' });
  await restarted.syncAccount(DESTINATION);
  const final = await store.listInvoices();
  const receipts = final.filter((invoice) => invoice.receipt).length;
  if (receipts !== 3) throw new Error(`receipts after recovery: ${receipts}`);
  if (final.find((invoice) => invoice.id === first.id).ledger.length !== 1) throw new Error('payment counted twice after replay');
  if (final.find((invoice) => invoice.id === third.id).status !== STATUS.PAID) throw new Error('later payment was skipped');
  return '3 receipts exactly, replay credited nothing twice';
});

// ------------------------------------------------------------------- Horizon
check('429 is retried with backoff and then succeeds', async () => {
  const calls = [];
  const responses = [
    fakeResponse({ status: 429, headers: { 'retry-after': '0' } }),
    fakeResponse({ status: 200, body: { _embedded: { records: [payment({ invoiceId: 'SL-AAAA2222BBBB', amount: '1' })] } } }),
  ];
  const delays = [];
  const client = new HorizonClient({
    fetchImpl: async (url) => {
      calls.push(url);
      return responses.shift() ?? fakeResponse({ status: 200, body: { _embedded: { records: [] } } });
    },
    sleep: async (ms) => delays.push(ms),
  });
  const page = await client.paymentsPage(DESTINATION);
  if (calls.length !== 2) throw new Error(`fetch calls: ${calls.length}`);
  if (page.records.length !== 1) throw new Error('records missing after retry');
  if (!calls[0].includes('join=transactions')) throw new Error('join=transactions missing from the request');
  if (delays.length !== 1) throw new Error(`backoff calls: ${delays.length}`);
  return 'two attempts, memo-carrying request, one backoff';
});

check('Horizon that keeps failing surfaces an error instead of reading as unpaid', async () => {
  const store = new MemoryStore();
  const client = new HorizonClient({
    fetchImpl: async () => fakeResponse({ status: 503 }),
    sleep: async () => {},
    maxAttempts: 3,
  });
  const service = new SettleLink({ store, horizon: client, now: () => 'T' });
  const invoice = await service.createInvoice({
    merchant: MERCHANT,
    description: 'x',
    amount: '10',
    destination: DESTINATION,
  });
  const results = await service.syncAll();
  if (results[0].ok !== false) throw new Error('sync reported success despite a dead Horizon');
  if (!(results[0].error ?? '').includes('503')) throw new Error(`error text: ${results[0].error}`);
  const stored = await store.getInvoice(invoice.id);
  if (stored.status !== STATUS.UNPAID) throw new Error('status changed on a failed query');
  if (results[0].status !== 503) throw new Error('status code not carried through');
  return 'sync failed loudly, invoice untouched';
});

check('Horizon 404 for an unfunded account is empty, not an error', async () => {
  const client = new HorizonClient({ fetchImpl: async () => fakeResponse({ status: 404 }), sleep: async () => {} });
  const page = await client.paymentsPage(DESTINATION);
  if (page.records.length !== 0 || page.unfunded !== true) throw new Error('404 handling wrong');
  return 'empty page flagged unfunded';
});

// -------------------------------------------------------------- payment links
check('SEP-0007 link names the testnet and refuses a mainnet wallet', async () => {
  const { service } = await setup();
  const invoice = await invoiceWith(service, { amount: '12.5' });
  const uri = service.paymentUri(invoice);
  if (!uri.startsWith('web+stellar:pay?')) throw new Error('wrong scheme');
  const parsed = parseSep0007Uri(uri);
  if (parsed.networkPassphrase !== NETWORK_PASSPHRASE.testnet) throw new Error('network_passphrase missing or wrong');
  if (parsed.memo !== invoice.id) throw new Error('memo missing from the link');
  if (parsed.amount !== '12.5') throw new Error('amount missing from the link');
  const same = checkWalletNetwork(uri, 'testnet');
  if (!same.ok) throw new Error('testnet wallet refused a testnet link');
  const mismatched = checkWalletNetwork(uri, 'mainnet');
  if (mismatched.ok) throw new Error('mainnet wallet accepted a testnet link');
  if (mismatched.reason !== 'network_mismatch') throw new Error(`reason ${mismatched.reason}`);

  const mainnetInvoice = { ...invoice, asset: normalizeAsset(null) };
  const mainnetUri = buildSep0007Uri(mainnetInvoice, { network: 'mainnet' });
  if (checkWalletNetwork(mainnetUri, 'testnet').ok) throw new Error('testnet wallet accepted a mainnet link');
  return 'passphrase present, mismatch refused both ways';
});

/** Run every check; returns [{name, passed, detail}] and never throws. */
export async function runScenarios() {
  const results = [];
  for (const { name, run } of checks) {
    const started = Date.now();
    try {
      const detail = await run();
      results.push({ name, passed: true, detail, ms: Date.now() - started });
    } catch (error) {
      results.push({ name, passed: false, detail: error?.message ?? String(error), ms: Date.now() - started });
    }
  }
  return results;
}

export const SCENARIO_COUNT = checks.length;

export { HorizonError };
