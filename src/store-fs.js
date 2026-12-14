// Node-only storage: a single JSON file, written atomically.
// Used by the reference server and the command line tools.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { MemoryStore } from './store.js';

export class FileStore extends MemoryStore {
  constructor(path = 'data/local-store.json') {
    super();
    this.path = path;
    this.ready = this.load();
  }

  async load() {
    try {
      const raw = await readFile(this.path, 'utf8');
      const parsed = JSON.parse(raw);
      this.invoices = new Map((parsed.invoices ?? []).map((invoice) => [invoice.id, invoice]));
      this.cursors = new Map(Object.entries(parsed.cursors ?? {}));
      this.orphans = parsed.orphans ?? [];
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  async persist() {
    const payload = JSON.stringify({
      invoices: [...this.invoices.values()],
      cursors: Object.fromEntries(this.cursors),
      orphans: this.orphans,
    }, null, 2);
    await mkdir(dirname(this.path), { recursive: true });
    const temporary = `${this.path}.tmp`;
    await writeFile(temporary, payload, 'utf8');
    // Rename is atomic on POSIX: a crash leaves either the old file or the new
    // one, never a half-written ledger.
    await rename(temporary, this.path);
  }

  async saveInvoice(invoice) {
    await this.ready;
    await super.saveInvoice(invoice);
    await this.persist();
  }

  async setCursor(account, cursor) {
    await this.ready;
    await super.setCursor(account, cursor);
    await this.persist();
  }

  async addOrphanReview(item) {
    await this.ready;
    await super.addOrphanReview(item);
    await this.persist();
  }

  async listInvoices() {
    await this.ready;
    return super.listInvoices();
  }

  async listOrphanReviews() {
    await this.ready;
    return super.listOrphanReviews();
  }

  async getInvoice(id) {
    await this.ready;
    return super.getInvoice(id);
  }
}
