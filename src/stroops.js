// Amount arithmetic for Stellar.
//
// Stellar amounts are decimal strings with at most 7 decimal places (1 XLM =
// 10,000,000 stroops). Every comparison in SettleLink happens on integer
// stroops, never on floating point, so 0.1 + 0.2 can never drift away from
// 0.3 the way IEEE-754 doubles do.

const SCALE_FACTOR = 10n ** 7n;
const AMOUNT_PATTERN = /^\d{1,15}(?:\.\d{1,7})?$/;

/** Parse a decimal amount string into integer stroops (BigInt). */
export function toStroops(value) {
  const raw = typeof value === 'string' ? value.trim() : String(value ?? '');
  if (!AMOUNT_PATTERN.test(raw)) {
    throw new RangeError(`invalid amount: ${JSON.stringify(value)} (expected up to 7 decimals)`);
  }
  const [whole, fraction = ''] = raw.split('.');
  const padded = (fraction + '0000000').slice(0, 7);
  return BigInt(whole) * SCALE_FACTOR + BigInt(padded);
}

/** Render integer stroops back into a canonical decimal string. */
export function fromStroops(stroops) {
  const value = BigInt(stroops);
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const whole = absolute / SCALE_FACTOR;
  const fraction = (absolute % SCALE_FACTOR).toString().padStart(7, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

/** Sum any number of decimal amount strings exactly. */
export function sumAmounts(amounts) {
  return fromStroops(amounts.reduce((total, amount) => total + toStroops(amount), 0n));
}

/** Compare two stroop values: -1, 0 or 1. */
export function compareStroops(a, b) {
  const left = BigInt(a);
  const right = BigInt(b);
  return left === right ? 0 : left < right ? -1 : 1;
}
