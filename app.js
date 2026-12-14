// SettleLink demo (browser).
//
// The page talks to Horizon directly: Stellar's Horizon API sends permissive
// CORS headers, so a static demo can read a testnet account without any proxy.
// The cursor and the ledger of receipts live in localStorage, which plays the
// role the database would play behind a merchant's back office.

import { SettleLink } from './src/service.js';
import { HorizonClient } from './src/horizon.js';
import { LocalStorageStore } from './src/store.js';
import { REVIEW_LABEL, STATUS } from './src/reconcile.js';
import { toStroops, fromStroops } from './src/stroops.js';
import { horizonFor } from './src/sep0007.js';
import { runScenarios } from './src/scenarios.js';

const NETWORK = 'testnet';
const EXPLORER = 'https://stellar.expert/explorer/testnet';
const STORAGE_KEY = 'settlelink.v1';

const store = new LocalStorageStore(STORAGE_KEY);
const settle = new SettleLink({
  store,
  horizon: new HorizonClient({ baseUrl: horizonFor(NETWORK) }),
  network: NETWORK,
});

const el = (id) => document.getElementById(id);
const address = (value) => `${value.slice(0, 6)}…${value.slice(-4)}`;

// Horizon reports amounts with all seven decimals ("7.0000000"); show them the
// way the invoice does.
function formatAmount(value) {
  try {
    return fromStroops(toStroops(value));
  } catch {
    return value;
  }
}

function timeLabel(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
}

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function copy(text, noteTarget) {
  const done = () => {
    if (!noteTarget) return;
    const previous = noteTarget.textContent;
    noteTarget.textContent = 'Copied to clipboard.';
    setTimeout(() => { noteTarget.textContent = previous; }, 1600);
  };
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
  } else {
    fallbackCopy(text, done);
  }
}

function fallbackCopy(text, done) {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.append(area);
  area.select();
  try {
    document.execCommand('copy');
    done();
  } catch {
    /* selection failures are not worth interrupting the user over */
  }
  area.remove();
}

// ----------------------------------------------------------------- rendering
async function render() {
  const invoices = (await settle.listInvoices())
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const summary = await settle.summary();
  const reviews = await settle.reviewQueue();

  el('stat-invoices').textContent = String(summary.invoices);
  el('stat-expected').textContent = `${summary.expected} XLM`;
  el('stat-credited').textContent = `${summary.credited} XLM`;
  el('stat-outstanding').textContent = `${summary.outstanding} XLM`;
  el('invoice-count').textContent = invoices.length ? `${invoices.length} open and settled` : '';
  el('receipt-count').textContent = summary.receipts ? `${summary.receipts} issued` : '';
  el('review-count').textContent = reviews.length ? `${reviews.length} waiting` : '';

  renderInvoices(invoices, reviews);
  renderReceipts(invoices.filter((invoice) => invoice.receipt).map((invoice) => invoice.receipt));
  renderReviews(reviews);
}

function renderInvoices(invoices, reviews) {
  const container = el('invoices');
  container.replaceChildren();

  for (const invoice of invoices) {
    const item = node('article', 'invoice');
    const head = node('div', 'invoice-head');
    const titles = node('div');
    titles.append(
      node('div', 'merchant', invoice.merchant),
      node('div', 'desc', invoice.description || 'No description'),
    );
    head.append(titles, node('span', `pill pill-${invoice.status}`, invoice.status));
    item.append(head);

    const meta = node('div', 'invoice-meta');
    const left = node('div');
    left.append(node('span', 'mono', invoice.id));
    const amounts = node('div');
    amounts.append(
      node('span', 'amount', `${invoice.credited} / `),
      node('span', 'muted', `${invoice.amount} XLM`),
    );
    meta.append(left, amounts);
    item.append(meta);

    const credited = Number(invoice.credited_stroops);
    const due = Number(invoice.amount_stroops) || 1;
    const ratio = Math.max(0, Math.min(1, credited / due));
    const progress = node('div', `progress${invoice.status === STATUS.OVERPAID ? ' over' : ''}`);
    const fill = node('span');
    fill.style.width = `${Math.round(ratio * 100)}%`;
    progress.append(fill);
    item.append(progress);

    const actions = node('div', 'invoice-actions');
    const uri = settle.paymentUri(invoice);
    const copyLink = node('button', '', 'Copy payment link');
    copyLink.type = 'button';
    copyLink.addEventListener('click', () => copy(uri, el('sync-status')));
    const copyMemo = node('button', '', 'Copy memo');
    copyMemo.type = 'button';
    copyMemo.addEventListener('click', () => copy(invoice.id, el('sync-status')));
    const explorer = node('a', '', 'Account');
    explorer.href = `${EXPLORER}/account/${invoice.destination}`;
    explorer.target = '_blank';
    explorer.rel = 'noopener';
    actions.append(copyLink, copyMemo, explorer);

    const ownReviews = reviews.filter((review) => review.invoice_id === invoice.id);
    if (ownReviews.length > 0) actions.append(node('span', 'muted', `${ownReviews.length} in review`));
    item.append(actions);

    container.append(item);
  }
}

function renderReceipts(receipts) {
  const container = el('receipts');
  container.replaceChildren();
  for (const receipt of receipts.sort((a, b) => String(b.issued_at).localeCompare(String(a.issued_at)))) {
    const card = node('div', 'receipt');
    const top = node('div', 'receipt-top');
    top.append(node('span', 'mono', receipt.invoice_id), node('span', 'muted', timeLabel(receipt.issued_at)));
    card.append(top);

    const line = node('div', 'receipt-line');
    line.append(
      node('span', '', `${receipt.amount_credited} XLM`),
      node('span', 'muted', receipt.merchant),
    );
    card.append(line);

    for (const transaction of receipt.transactions) {
      const link = node('a', 'hash', `tx ${transaction.transaction_hash?.slice(0, 12)}…${transaction.transaction_hash?.slice(-6)}`);
      link.href = `${EXPLORER}/tx/${transaction.transaction_hash}`;
      link.target = '_blank';
      link.rel = 'noopener';
      card.append(link);
    }
    container.append(card);
  }
}

function renderReviews(reviews) {
  const container = el('reviews');
  container.replaceChildren();
  for (const review of reviews) {
    const item = node('div', 'review');
    item.append(node('strong', '', REVIEW_LABEL[review.reason] ?? review.reason));
    const facts = [];
    if (review.amount) facts.push(`${formatAmount(review.amount)} XLM`);
    if (review.memo) facts.push(`memo ${review.memo}`);
    if (review.from) facts.push(`from ${address(review.from)}`);
    item.append(node('div', 'muted', facts.join(' · ') || 'no payment details'));
    if (review.transaction_hash) {
      const link = node('a', 'hash', 'view transaction');
      link.href = `${EXPLORER}/tx/${review.transaction_hash}`;
      link.target = '_blank';
      link.rel = 'noopener';
      item.append(link);
    }
    container.append(item);
  }
}

// -------------------------------------------------------------------- actions
async function sync() {
  const button = el('sync');
  const status = el('sync-status');
  button.disabled = true;
  status.classList.remove('error');
  status.textContent = 'Reading payments from Horizon…';
  try {
    const results = await settle.syncAll();
    const failed = results.filter((result) => !result.ok);
    if (failed.length > 0) {
      status.classList.add('error');
      status.textContent = `Horizon could not be read: ${failed[0].error}. Invoices were left as they were.`;
    } else {
      const seen = results.reduce((total, result) => total + result.paymentsSeen, 0);
      status.textContent = seen === 0
        ? 'Up to date — no new payments on chain.'
        : `Checked ${seen} payment${seen === 1 ? '' : 's'}; ledger is up to date.`;
    }
    await render();
  } catch (error) {
    status.classList.add('error');
    status.textContent = `Sync failed: ${error.message}`;
  } finally {
    button.disabled = false;
  }
}

async function createInvoice(event) {
  event.preventDefault();
  const note = el('form-note');
  note.textContent = '';
  const form = {
    merchant: el('merchant').value,
    description: el('description').value,
    amount: el('amount').value,
    destination: el('destination').value.trim(),
  };
  try {
    const invoice = await settle.createInvoice(form);
    note.textContent = `Invoice ${invoice.id} created. Memo and payment link are in the list.`;
    await render();
  } catch (error) {
    note.textContent = error.message;
  }
}

async function runChecks() {
  const button = el('run-checks');
  button.disabled = true;
  const summary = el('check-summary');
  const list = el('checks');
  summary.textContent = 'Running…';
  list.replaceChildren();
  const started = performance.now();
  const results = await runScenarios();
  const passed = results.filter((result) => result.passed).length;
  const elapsed = Math.round(performance.now() - started);
  summary.classList.toggle('failed', passed !== results.length);
  summary.replaceChildren(
    node('strong', '', `${passed} / ${results.length} passed`),
    document.createTextNode(` in ${elapsed} ms — the same suite npm test runs.`),
  );
  for (const result of results) {
    const item = node('li', result.passed ? '' : 'failed');
    item.append(node('span', 'tick', result.passed ? '✓' : '✗'));
    const body = node('div');
    body.append(node('div', '', result.name), node('div', 'detail', result.detail));
    item.append(body);
    list.append(item);
  }
  button.disabled = false;
}

// ---------------------------------------------------------------- bootstrap
async function bootstrap() {
  await store.ready;
  if (!localStorage.getItem(`${STORAGE_KEY}.seeded`)) {
    try {
      const response = await fetch('./seed.json', { cache: 'no-store' });
      const seed = response.ok ? await response.json() : null;
      if (seed) {
        for (const invoice of seed.invoices ?? []) await store.saveInvoice(invoice);
        for (const orphan of seed.orphans ?? []) await store.addOrphanReview(orphan);
        if (seed.account) el('destination').value = seed.account;
        localStorage.setItem(`${STORAGE_KEY}.seeded`, '1');
      }
    } catch {
      // A missing seed only means the demo starts empty.
    }
  }
  if (!el('destination').value) {
    el('destination').placeholder = 'G… (56 characters)';
  }
  await render();
}

el('sync').addEventListener('click', sync);
el('invoice-form').addEventListener('submit', createInvoice);
el('run-checks').addEventListener('click', runChecks);
el('reset').addEventListener('click', async () => {
  localStorage.removeItem(`${STORAGE_KEY}.seeded`);
  await store.reset();
  location.reload();
});

bootstrap();
