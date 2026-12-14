#!/usr/bin/env node
// Reference server: serves the demo page and the same API a merchant
// back office would call. Zero dependencies, Node 20+.
//
//   PORT=8787 node server/index.js

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FileStore } from '../src/store-fs.js';
import { SettleLink } from '../src/service.js';
import { HorizonClient } from '../src/horizon.js';
import { horizonFor } from '../src/sep0007.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const store = new FileStore(process.env.SETTLELINK_STORE ?? join(root, 'data/store.json'));
const settle = new SettleLink({
  store,
  horizon: new HorizonClient({ baseUrl: horizonFor(process.env.NETWORK ?? 'testnet') }),
  network: process.env.NETWORK ?? 'testnet',
});

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function json(response, status, body) {
  const payload = JSON.stringify(body);
  response.writeHead(status, { 'content-type': types['.json'], 'content-length': Buffer.byteLength(payload) });
  response.end(payload);
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function state() {
  const invoices = await settle.listInvoices();
  return {
    network: settle.network,
    summary: await settle.summary(),
    invoices: invoices.map((invoice) => ({ ...invoice, payment_uri: settle.paymentUri(invoice) })),
    reviews: await settle.reviewQueue(),
  };
}

createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  try {
    if (url.pathname === '/api/state' && request.method === 'GET') {
      return json(response, 200, await state());
    }
    if (url.pathname === '/api/invoices' && request.method === 'POST') {
      const body = await readBody(request);
      const invoice = await settle.createInvoice(body);
      return json(response, 201, { invoice, payment_uri: settle.paymentUri(invoice) });
    }
    if (url.pathname === '/api/sync' && request.method === 'POST') {
      const sync = await settle.syncAll();
      return json(response, sync.every((result) => result.ok) ? 200 : 502, { sync, state: await state() });
    }

    const relative = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\//, '');
    const candidate = normalize(join(root, relative));
    if (!candidate.startsWith(root)) return json(response, 403, { error: 'forbidden' });
    const file = await readFile(candidate).catch(() => null);
    if (!file) return json(response, 404, { error: 'not found' });
    response.writeHead(200, { 'content-type': types[extname(candidate)] ?? 'application/octet-stream' });
    response.end(file);
  } catch (error) {
    json(response, 400, { error: error.message });
  }
}).listen(Number(process.env.PORT ?? 8787), () => {
  console.log(`SettleLink on http://localhost:${process.env.PORT ?? 8787} (${settle.network})`);
});
