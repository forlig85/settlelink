// Invoice identifiers double as the Stellar memo that carries them.
//
// A Stellar transaction memo of type MEMO_TEXT holds at most 28 bytes. The
// invoice id is "SL-" plus 12 characters from an unambiguous 32-symbol
// alphabet (no 0/O/1/I), so the whole memo is 15 bytes: long enough to be
// collision-safe (32^12 = 1.15e18) and short enough to leave room for a
// merchant prefix if one is ever needed.

export const MEMO_PREFIX = 'SL-';
export const MEMO_BODY_LENGTH = 12;
export const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

const ID_PATTERN = /^SL-[2-9A-HJ-NP-Z]{12}$/;
const encoder = new TextEncoder();

/** Generate a new invoice id such as "SL-7QK2M9XTR4BZ". */
export function newInvoiceId(randomBytes = defaultRandomBytes) {
  const bytes = randomBytes(MEMO_BODY_LENGTH);
  let body = '';
  for (let i = 0; i < MEMO_BODY_LENGTH; i += 1) {
    body += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return MEMO_PREFIX + body;
}

/** True when the string can be used as an invoice id / memo. */
export function isValidInvoiceId(value) {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

/** Byte length of the memo this id occupies on chain. */
export function memoByteLength(invoiceId) {
  return encoder.encode(invoiceId).length;
}

/** True when the memo text names an invoice, whether or not it exists here. */
export function looksLikeInvoiceMemo(value) {
  return typeof value === 'string' && value.startsWith(MEMO_PREFIX);
}

function defaultRandomBytes(length) {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}
