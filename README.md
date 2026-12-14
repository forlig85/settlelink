# SettleLink

Invoices that reconcile themselves on Stellar.

SettleLink turns an invoice into a Stellar payment request, then matches what
actually arrives on chain back to that invoice — by memo, by asset and issuer,
and by exact amount — and issues exactly one receipt per invoice. A payment that
does not match exactly is parked for a human with the evidence attached; it is
never silently credited and never silently written off.

Live demo (Stellar Testnet, static, no sign-up): **https://forlig85.github.io/settlelink/**

![SettleLink demo: six invoices on testnet, four receipts and the review queue](docs/screenshots/overview.png)

Built for **Stellar Hacks: Full Orbit** (DoraHacks), December 2026.

---

## Who it is for

Freelancers, small studios and small DAOs that invoice in crypto and reconcile by
hand: the people who currently match a wallet's incoming payments against a
spreadsheet at the end of the month, and who have to prove to a client or an
accountant that a specific invoice was paid.

## The problem

A freelancer or a small DAO sends an invoice, the client pays in XLM or USDC,
and then somebody has to sit down and answer three questions by hand: did the
money arrive, which invoice does it belong to, and can I prove it to my
accountant? Once there are ten invoices and a few partial and mistaken payments
in one wallet, answering those questions from a block explorer becomes a
half-day job, and the mistakes go unnoticed until month end.

SettleLink answers them from the chain itself:

```
invoice id  ──►  memo on the payment  ──►  matched payment  ──►  receipt
SL-7QK2M9XTR4BZ                             12.5000000 XLM       tx hash
```

## The 10-second tour

1. Open the demo. Six invoices from a real testnet run are already there.
2. You see four states — `paid`, `overpaid`, `unpaid` — and a **Needs review**
   column holding a payment without a memo, a payment whose memo names an
   invoice that does not exist, and a second payment on an invoice that was
   already settled.
3. Press **Sync payments**. The page reads the receiving account from Horizon
   and reconciles it. Every receipt links to the transaction that paid it on
   stellar.expert.
4. Press **Run checks** to run the engine's 20 scenario checks in the tab.

## How a payment is matched

A payment counts towards an invoice only when **all** of these hold:

| Rule | What is checked |
| --- | --- |
| Destination | `to` is the invoice's receiving account |
| Success | the transaction succeeded (`transaction_successful`) |
| Memo | the transaction's text memo equals the invoice id exactly |
| Asset | asset type, code **and issuer** match the invoice |
| Amount | counted in integer stroops, summed across payments |

Anything else becomes a review item, with these reasons:

| Reason | Meaning |
| --- | --- |
| `missing_memo` | payment to the account with no memo at all |
| `memo_mismatch` | memo does not match any invoice here |
| `asset_issuer_mismatch` | same asset code, different issuer |
| `path_payment` | path payment — the delivered amount needs a human |
| `duplicate_payment` | second successful payment on a settled invoice |
| `overpayment` | the invoice was overpaid; the receipt stands, the excess is flagged |
| `unreadable_memo` | memo text Horizon cannot return as text |

Invoice states:

| State | Condition | Receipt |
| --- | --- | --- |
| `unpaid` | credited = 0 | no |
| `partial` | 0 < credited < amount | no |
| `paid` | credited = amount | one |
| `overpaid` | credited > amount | one, excess queued for review |

## Design notes that came out of building it

- **The memo is the join key, and `join=transactions` is not optional.**
  `/accounts/{id}/payments` on its own does not carry the transaction memo.
  Without `?join=transactions` there is no way to tell which invoice a payment
  belongs to without a second request per payment.
- **15-byte invoice ids.** `SL-` plus 12 characters from a 32-symbol alphabet
  without `0/O/1/I`. A Stellar text memo holds 28 bytes, so the id fits with
  room to spare, and 32¹² ≈ 1.15 × 10¹⁸ keeps collisions out of reach.
- **Integer stroops only.** Amounts are parsed to `BigInt` stroops before any
  addition, because `0.1 + 0.2` in floating point is not `0.3` and an invoice
  engine that is off by one stroop cannot tell a paid invoice from a partial
  one.
- **Persist, then advance the cursor.** The sync loop saves the reconciled
  invoices first and only then stores the page cursor. A crash in between means
  the page is replayed — and replaying is safe because every applied payment is
  recorded by its own payment id, so nothing is credited twice, no second
  receipt appears, and the payments that came after the crash are still applied.
- **A failed query is not a zero.** Horizon 429s and 5xx responses are retried
  with backoff; when they keep failing the sync reports an error and the invoice
  keeps its previous state instead of reading as unpaid.
- **SEP-0007 links name their network.** The payment link carries
  `network_passphrase`, and a wallet configured for another network is expected
  to refuse it rather than open a mainnet payment screen for a testnet invoice.

## Architecture

```
browser (demo)                     node (server / CLI)
┌──────────────────────┐          ┌──────────────────────┐
│ index.html + app.js  │          │ server/index.js      │
│  localStorage store  │          │  JSON file store     │
└──────────┬───────────┘          └──────────┬───────────┘
           └──────────────┬──────────────────┘
                          ▼
              ┌───────────────────────┐
              │ src/service.js        │  invoice creation, sync loop, review queue
              ├───────────────────────┤
              │ src/reconcile.js      │  matching rules, 4 states, receipts
              │ src/stroops.js        │  BigInt amount arithmetic
              │ src/memo.js           │  invoice ids and memo rules
              │ src/sep0007.js        │  payment links and network guard
              │ src/horizon.js        │  paged read, retries, cursors
              └───────────┬───────────┘
                          ▼
             Horizon  /accounts/{id}/payments?join=transactions
```

The same `src/` modules run in the browser demo, in the zero-dependency Node
server, in the CLI, and in the test suite. There is no second implementation of
the matching rules anywhere.

## How to run

```bash
npm test          # 20 scenarios + a coverage check, no dependencies
npm start         # http://localhost:8787 — same page, JSON file store
```

Recreate the testnet evidence from scratch (needs Python and `stellar-sdk`; both
keypairs are throwaway testnet keys written to `.secrets/`, git-ignored):

```bash
python3 scripts/e2e_testnet.py
node scripts/sync.mjs --store data/demo-store.json
```

## Verified on Stellar Testnet

Six invoices, eight payments, one receiving account. Full machine-readable run:
[`docs/evidence/testnet-run.json`](docs/evidence/testnet-run.json).

| Invoice | Amount | What happened | Result |
| --- | --- | --- | --- |
| `SL-A6MK5R22LZYL` | 12.5 | paid exactly | `paid`, receipt, [tx](https://stellar.expert/explorer/testnet/tx/8e229b7e7db7e0e3b24abce2861b88a8aac6528b5d1a66fc360b3326bd7aefa4) |
| `SL-B9UAPFW2YW7J` | 20 | 8 then 12 | `paid`, one receipt listing both transactions |
| `SL-K47X8RP66AET` | 5 | paid 6 | `overpaid`, receipt + review |
| `SL-LUTHTTAV6T7V` | 3 | paid twice | `paid`, one receipt, second payment queued as duplicate |
| `SL-KKBFF35BVG8B` | 7 | memo names another id | `unpaid`, `memo_mismatch` |
| `SL-V82YGK7FZY25` | 4 | paid with no memo | `unpaid`, `missing_memo` |

Sync result: 1 page, 9 payment records read, 6 invoices updated, 41.5 XLM
credited against 51.5 XLM invoiced, 4 receipts, 4 review items.

## Tests

`npm test` runs 21 tests through `node:test` — the 20 scenario checks below plus
a coverage assertion that fails if fewer than 12 exist. The demo page runs the
same 20 checks in the browser so a reviewer can see them pass without installing
anything. Coverage: memo id format and byte length, stroop arithmetic and
amount validation, the four invoice states, every review reason, a second
successful payment on a settled invoice, page replay, a simulated crash between
receipt and cursor, Horizon 429 retry, Horizon 5xx surfaced as an error, Horizon
404 for an unfunded account, and the SEP-0007 network guard.

## Where this sits next to other tools

Other Stellar tooling does parts of this — Stellance describes automatic
matching and exception views, Quay documents memo matching and restart recovery.
SettleLink's focus is narrower: an invoice is settled only on an exact match,
and everything else is a visible exception rather than an inferred success. The
demo cases are exactly those exceptions: overpayment, duplicate, foreign memo,
missing memo.

## Limitations

- **Testnet only.** The demo reads `horizon-testnet.stellar.org`; the network is
  a parameter in the code, but nothing here should be pointed at mainnet before
  the production list below is done.
- **The browser demo stores state in `localStorage`.** That is the merchant's
  database slot in this build. Reset it from the page footer.
- **No authentication or merchant accounts.** One merchant implied per store.
- **XLM only in the UI.** The engine handles any issued asset and checks the
  issuer; the demo form creates XLM invoices.
- **No webhook or email delivery yet.** The receipt exists in the ledger of the
  store and on the page.
- **Production next steps:** a server-side store with the same interface
  (`src/store-fs.js` shows the shape), signature-verified Horizon webhooks
  instead of polling, per-merchant accounts, an operator UI for the review
  queue with approve/reject, and reconciliation exports for accounting.

## Reuse and disclosure

Work done before the hackathon window (from 2026-12-15 01:00 KST) was a written
design only — no code, no repository, no commit. Every line of code in this
repository was written inside the submission window, in a new repository,
after the window opened. The merchants in the demo (`Nova Studio`, `Harbor DAO`)
are fictional, and the only on-chain accounts involved are throwaway testnet
keys generated by `scripts/e2e_testnet.py`.

MIT licensed. Author: `remtion`.
