// SEP-0007 payment links.
//
// https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0007.md
//
// The link always names its ledger explicitly through network_passphrase. A
// wallet configured for another network must refuse the request instead of
// silently opening a mainnet payment screen for a testnet invoice.

export const NETWORK_PASSPHRASE = Object.freeze({
  testnet: 'Test SDF Network ; September 2015',
  mainnet: 'Public Global Stellar Network ; September 2015',
});

const TESTNET_HORIZON = 'https://horizon-testnet.stellar.org';
const MAINNET_HORIZON = 'https://horizon.stellar.org';

/** Build a web+stellar:pay URI for one invoice. */
export function buildSep0007Uri(invoice, { network = 'testnet' } = {}) {
  const passphrase = NETWORK_PASSPHRASE[network];
  if (!passphrase) throw new RangeError(`unknown network: ${network}`);

  const params = new URLSearchParams();
  params.set('destination', invoice.destination);
  params.set('amount', invoice.amount);
  if (invoice.asset && invoice.asset.type !== 'native') {
    params.set('asset_code', invoice.asset.code);
    params.set('asset_issuer', invoice.asset.issuer);
  }
  params.set('memo', invoice.id);
  params.set('memo_type', 'MEMO_TEXT');
  params.set('msg', `Invoice ${invoice.id}`);
  // A wallet that does not understand this parameter must abort rather than
  // fall back to its own default network.
  params.set('network_passphrase', passphrase);
  return `web+stellar:pay?${params.toString()}`;
}

/** Parse a web+stellar:pay URI into its parameters. */
export function parseSep0007Uri(uri) {
  if (typeof uri !== 'string' || !uri.startsWith('web+stellar:pay?')) {
    throw new TypeError('not a web+stellar:pay URI');
  }
  const params = new URLSearchParams(uri.slice('web+stellar:pay?'.length));
  const destination = params.get('destination') ?? '';
  const amount = params.get('amount') ?? '';
  const passphrase = params.get('network_passphrase') ?? '';
  const memo = params.get('memo');
  const memoType = params.get('memo_type');
  return {
    destination,
    amount,
    assetCode: params.get('asset_code') ?? 'XLM',
    assetIssuer: params.get('asset_issuer') ?? null,
    memo: memoType === 'MEMO_TEXT' ? memo : null,
    memoType,
    networkPassphrase: passphrase,
    message: params.get('msg') ?? '',
  };
}

/** Resolve a network name from a passphrase, or null when unrecognised. */
export function networkOf(passphrase) {
  for (const [name, value] of Object.entries(NETWORK_PASSPHRASE)) {
    if (value === passphrase) return name;
  }
  return null;
}

/**
 * Decide what a wallet should do when the user opens a link while the wallet
 * itself is configured for `walletNetwork`.
 *
 * Returns { ok: true } only when both sides name the same network. A link with
 * no network_passphrase is refused as well: an unlabelled invoice could pull a
 * real payment out of an unsuspecting payer.
 */
export function checkWalletNetwork(uri, walletNetwork) {
  const parsed = parseSep0007Uri(uri);
  const linkNetwork = networkOf(parsed.networkPassphrase);
  if (!linkNetwork) {
    return { ok: false, reason: 'unknown_network_passphrase', linkNetwork: null, walletNetwork };
  }
  if (linkNetwork !== walletNetwork) {
    return { ok: false, reason: 'network_mismatch', linkNetwork, walletNetwork };
  }
  return { ok: true, linkNetwork, walletNetwork };
}

/** Horizon endpoint matching a network name. */
export function horizonFor(network = 'testnet') {
  return network === 'mainnet' ? MAINNET_HORIZON : TESTNET_HORIZON;
}
