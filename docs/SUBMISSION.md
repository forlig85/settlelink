# DoraHacks submission — Stellar Hacks: Full Orbit

Everything below can be pasted into the BUIDL submission form. Deadline:
**2026-12-29 20:00 UTC** (2026-12-30 05:00 KST). Submission needs a DoraHacks
sign-in; the form fields are project name, logo, short/long description, links
and optional video.

## Fields

- **Project name:** SettleLink
- **Tagline:** Invoices that reconcile themselves on Stellar.
- **Repository (required):** https://github.com/forlig85/settlelink
- **Live demo:** https://forlig85.github.io/settlelink/
- **Primary track:** Payments / developer tooling
- **Network:** Stellar Testnet
- **Video:** optional, not recorded

## Short description (about 200 characters)

SettleLink turns an invoice into a Stellar memo, watches the receiving account
and matches payments back to the invoice by memo, asset and exact amount. One
receipt per invoice, and a visible review queue for anything that does not match.

## Long description

A freelancer or a small DAO invoices in XLM or USDC, and then has to answer three
questions by hand: did the money arrive, which invoice does it belong to, and can
I prove it? SettleLink answers them from the chain.

Create an invoice and SettleLink writes the invoice id into a 15-byte Stellar
memo (`SL-` plus 12 characters from a 32-symbol alphabet). It then reads
`/accounts/{id}/payments?join=transactions` from Horizon — the transaction join is
required, because the payments collection alone does not carry the memo — and
matches each payment on destination, success, exact memo, asset code **and
issuer**, and amount in integer stroops.

Invoices move through four states (unpaid, partial, paid, overpaid) and exactly
one receipt is issued per invoice, holding every transaction that paid it.
Everything that does not match exactly is parked with its evidence instead of
being guessed: missing memo, foreign memo, wrong issuer, path payment,
overpayment, duplicate payment on a settled invoice. A failed Horizon query is
retried with backoff and then surfaced as an error — it never reads as "unpaid".

The sync loop persists reconciled invoices before advancing the page cursor, so a
crash replays one page; replay is idempotent because each applied payment is
recorded by its own payment id, so nothing is credited twice, no second receipt
appears, and later payments in the same flood are still applied. SEP-0007
payment links carry `network_passphrase`, and a wallet on another network is
expected to refuse the request rather than open a mainnet payment screen.

## Evidence judges can check

Eight real testnet payments against one receiving account
(`GBR3EWLO2T2SFNX43Q7WYCKOD4BWMC7FDGYSASQWZANXQCP74PEKWVSI`), reconciled by the
shipped code. Full machine-readable run: `docs/evidence/testnet-run.json`.

| Case | Invoice | Amount | Result | Transaction |
| --- | --- | --- | --- | --- |
| exact | `SL-A6MK5R22LZYL` | 12.5 | paid, receipt | `8e229b7e7db7e0e3b24abce2861b88a8aac6528b5d1a66fc360b3326bd7aefa4` |
| split 8 + 12 | `SL-B9UAPFW2YW7J` | 20 | paid, one receipt with both hashes | `9d07b8d0df5c62a209b41b4f018677a288eced0e3cbe1ba002b9b023099e73b2`, `edb65b89aef43cde7919798b293293f1d487d515de9605f4c136b01601fd7fde` |
| overpaid 6 for 5 | `SL-K47X8RP66AET` | 5 | overpaid, receipt + review | `5bf6c9de7345dbfdedfc22a3e3c572c6981f2c2b3f122fe99dadffe2fa33524e` |
| paid twice | `SL-LUTHTTAV6T7V` | 3 | paid, one receipt, duplicate queued | `48a2fdd9e68a4499d04ea9249e6d798f045424cf679439d9a28ca4175cd2a49b`, `e8bf7ab8b81d91be4efb633369904f552b6e7eab2ae9963fe51234a23a38b8da` |
| wrong memo | `SL-KKBFF35BVG8B` | 7 | unpaid, memo_mismatch | `901a6348a8d67b9a3e36d7376d5768abad94d66a1e2dcb43d54494ebdc904b4d` |
| no memo | `SL-V82YGK7FZY25` | 4 | unpaid, missing_memo | `6331cd1f1f16594c5aa5c5da090ae4c1ae92401805528b3ea8d02d4c9112658c` |

Explorer form: `https://stellar.expert/explorer/testnet/tx/<hash>`.

Tests: `npm test` → 21/21 (20 scenario checks + a coverage assertion). The demo
page's **Run checks** button runs the same 20 checks in the browser.

## Honest status

Finished: invoice creation, memo and SEP-0007 links, Horizon sync with cursors
and retries, matching rules, four states, receipt issuance, review queue, CLI,
zero-dependency Node server, static browser demo on GitHub Pages.

Not built (stated in the README's Limitations as well): mainnet configuration,
merchant accounts and authentication, email/webhook delivery, an operator UI for
approving review items, and XLM-only invoice form in the UI (the engine already
handles issued assets and checks the issuer).

## Submitted

Submitted to DoraHacks on 2026-12-15 12:26 UTC (21:26 KST) as build `54649`:
**https://dorahacks.io/build/54649** — status "under review", track `Default Track`,
editable until the deadline (2026-12-30 05:00 KST).

Fields actually used: project name, the short description above, tag `Crypto / Web3`,
this repository, the demo URL, the long description above, and a logo
(`docs/screenshots/logo-1024.png`, the mark from the demo page). Contact details
and the organizer questions were entered in the form and are visible only to the
organizers.
