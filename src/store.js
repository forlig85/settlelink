// Storage adapters. The engine only needs this small interface, so the same
// code runs in a browser tab (localStorage), in tests (memory) and on a server
// (JSON file, see store-fs.js).

export class MemoryStore {
  constructor(seed = {}) {
    this.invoices = new Map((seed.invoices ?? []).map((invoice) => [invoice.id, structuredClone(invoice)]));
    this.cursors = new Map(Object.entries(seed.cursors ?? {}));
    this.orphans = [...(seed.orphans ?? [])];
  }

  async listInvoices() {
    return [...this.invoices.values()].map((invoice) => structuredClone(invoice));
  }

  async getInvoice(id) {
    const invoice = this.invoices.get(id);
    return invoice ? structuredClone(invoice) : null;
  }

  async saveInvoice(invoice) {
    this.invoices.set(invoice.id, structuredClone(invoice));
  }

  async getCursor(account) {
    return this.cursors.get(account) ?? null;
  }

  async setCursor(account, cursor) {
    if (cursor) this.cursors.set(account, cursor);
  }

  async addOrphanReview(item) {
    if (this.orphans.some((entry) => entry.payment_id === item.payment_id)) return;
    this.orphans.push(structuredClone(item));
  }

  async listOrphanReviews() {
    return this.orphans.map((entry) => structuredClone(entry));
  }

  async reset() {
    this.invoices.clear();
    this.cursors.clear();
    this.orphans = [];
  }
}

export class LocalStorageStore extends MemoryStore {
  constructor(key = 'settlelink.v1', storage = globalThis.localStorage) {
    super();
    this.key = key;
    this.storage = storage;
    this.loaded = false;
    this.ready = this.load();
  }

  async load() {
    const raw = this.storage?.getItem(this.key);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      this.invoices = new Map((parsed.invoices ?? []).map((invoice) => [invoice.id, invoice]));
      this.cursors = new Map(Object.entries(parsed.cursors ?? {}));
      this.orphans = parsed.orphans ?? [];
    } catch {
      // A corrupted cache must not block the app; start clean.
      this.invoices = new Map();
      this.cursors = new Map();
      this.orphans = [];
    }
  }

  persist() {
    this.storage?.setItem(this.key, JSON.stringify({
      invoices: [...this.invoices.values()],
      cursors: Object.fromEntries(this.cursors),
      orphans: this.orphans,
    }));
  }

  async saveInvoice(invoice) {
    await this.ready;
    await super.saveInvoice(invoice);
    this.persist();
  }

  async setCursor(account, cursor) {
    await this.ready;
    await super.setCursor(account, cursor);
    this.persist();
  }

  async addOrphanReview(item) {
    await this.ready;
    await super.addOrphanReview(item);
    this.persist();
  }

  async listInvoices() {
    await this.ready;
    return super.listInvoices();
  }

  async listOrphanReviews() {
    await this.ready;
    return super.listOrphanReviews();
  }

  async reset() {
    await super.reset();
    this.persist();
  }
}
