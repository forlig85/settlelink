// Horizon client.
//
// Two rules shape this file:
//   1. `join=transactions` is mandatory. The payments collection alone does not
//      carry the transaction memo, and the memo is the only thing that says
//      which invoice a payment belongs to.
//   2. A failed query is never an answer. 429s, timeouts and 5xx are retried
//      with backoff; if they keep failing the caller gets an error and the
//      invoice stays as it was instead of silently reading as unpaid.

export class HorizonError extends Error {
  constructor(message, { status = null, retryable = false, cause = null } = {}) {
    super(message);
    this.name = 'HorizonError';
    this.status = status;
    this.retryable = retryable;
    this.cause = cause;
  }
}

const sleepDefault = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class HorizonClient {
  constructor({
    baseUrl = 'https://horizon-testnet.stellar.org',
    fetchImpl = globalThis.fetch?.bind(globalThis),
    sleep = sleepDefault,
    maxAttempts = 4,
    timeoutMs = 10_000,
    pageLimit = 200,
  } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.fetchImpl = fetchImpl;
    this.sleep = sleep;
    this.maxAttempts = maxAttempts;
    this.timeoutMs = timeoutMs;
    this.pageLimit = pageLimit;
  }

  url(account, cursor) {
    const params = new URLSearchParams({
      join: 'transactions',
      order: 'asc',
      limit: String(this.pageLimit),
    });
    if (cursor) params.set('cursor', cursor);
    return `${this.baseUrl}/accounts/${encodeURIComponent(account)}/payments?${params.toString()}`;
  }

  /** One page of payments, with retries. Returns {records, lastCursor}. */
  async paymentsPage(account, { cursor = null } = {}) {
    let attempt = 0;
    let lastError = null;

    while (attempt < this.maxAttempts) {
      attempt += 1;
      try {
        const response = await this.request(this.url(account, cursor));
        if (response.status === 404) {
          // An account that has never been funded cannot have payments. This
          // is a definite answer, not a failed query.
          return { records: [], lastCursor: cursor, unfunded: true };
        }
        const body = await response.json();
        const records = Array.isArray(body?._embedded?.records) ? body._embedded.records : [];
        const lastCursor = records.length > 0
          ? records[records.length - 1].paging_token ?? cursor
          : cursor;
        return { records, lastCursor, unfunded: false };
      } catch (error) {
        lastError = error;
        if (!error.retryable || attempt >= this.maxAttempts) throw error;
        await this.sleep(this.backoff(attempt, error));
      }
    }
    throw lastError ?? new HorizonError('horizon request failed');
  }

  backoff(attempt, error) {
    if (error?.retryAfterMs) return error.retryAfterMs;
    return Math.min(8000, 400 * 2 ** (attempt - 1));
  }

  async request(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response;
    try {
      response = await this.fetchImpl(url, {
        headers: { accept: 'application/json' },
        signal: controller.signal,
      });
    } catch (cause) {
      const aborted = cause?.name === 'AbortError';
      throw new HorizonError(
        aborted ? `horizon timed out after ${this.timeoutMs}ms` : `horizon unreachable: ${cause?.message ?? cause}`,
        { retryable: true, cause },
      );
    } finally {
      clearTimeout(timer);
    }

    if (response.status === 429 || response.status >= 500) {
      const retryAfter = Number(response.headers?.get?.('retry-after'));
      throw new HorizonError(`horizon responded ${response.status}`, {
        status: response.status,
        retryable: true,
        retryAfterMs: Number.isFinite(retryAfter) ? retryAfter * 1000 : null,
      });
    }
    if (response.status === 404) {
      // Handled by the caller: an unfunded account has no payments.
      return response;
    }
    if (!response.ok) {
      throw new HorizonError(`horizon responded ${response.status}`, { status: response.status, retryable: false });
    }
    return response;
  }

  /**
   * Walk pages from `cursor` to the head, handing each page to `onPage` before
   * moving the cursor. If `onPage` throws, the walk stops and the error
   * propagates: the caller decides whether the cursor may advance.
   */
  async collectPayments(account, { cursor = null, onPage, maxPages = 100 } = {}) {
    let current = cursor;
    let pages = 0;
    let total = 0;
    for (;;) {
      const page = await this.paymentsPage(account, { cursor: current });
      pages += 1;
      total += page.records.length;
      if (page.records.length > 0 && typeof onPage === 'function') {
        await onPage(page.records, page.lastCursor);
      }
      current = page.lastCursor ?? current;
      if (page.unfunded || page.records.length < this.pageLimit || pages >= maxPages) break;
    }
    return { cursor: current, pages, total };
  }
}
