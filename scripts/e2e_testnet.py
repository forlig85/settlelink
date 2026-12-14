#!/usr/bin/env python3
"""End-to-end proof on Stellar Testnet.

Creates two throwaway testnet keypairs (merchant receiving account, payer),
funds them from friendbot, creates invoices through the Node core, sends real
testnet payments with the invoice memo, then reconciles against Horizon with the
Node core and writes the result to docs/evidence/.

Keys live in .secrets/ (git-ignored). They are testnet-only and hold no value.

  python3 scripts/e2e_testnet.py
"""

from __future__ import annotations

import json
import os
import random
import string
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

from stellar_sdk import Asset, Keypair, Network, Server, TransactionBuilder

ROOT = Path(__file__).resolve().parent.parent
SECRETS = ROOT / ".secrets" / "testnet-accounts.json"
STORE = ROOT / "data" / "demo-store.json"
EVIDENCE = ROOT / "docs" / "evidence"
NODE = os.environ.get("NODE_BIN", "node")
HORIZON = "https://horizon-testnet.stellar.org"
FRIENDBOT = "https://friendbot.stellar.org"

ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"


def log(message: str) -> None:
    print(message, file=sys.stderr, flush=True)


def bogus_memo() -> str:
    body = "".join(random.choice(ALPHABET) for _ in range(12))
    return f"SL-{body}"


def friendbot(address: str) -> None:
    request = urllib.request.Request(
        f"{FRIENDBOT}?addr={address}",
        headers={"User-Agent": "settlelink-e2e/1.0"},
    )
    try:
        with urllib.request.urlopen(request, timeout=40) as response:
            response.read()
        log(f"friendbot funded {address}")
    except urllib.error.HTTPError as error:
        body = error.read().decode()
        if "createAccountAlreadyExist" in body or "already" in body.lower():
            log(f"friendbot: {address} already funded")
            return
        raise


def load_accounts() -> tuple[Keypair, Keypair]:
    SECRETS.parent.mkdir(parents=True, exist_ok=True)
    if SECRETS.exists():
        data = json.loads(SECRETS.read_text())
        return Keypair.from_secret(data["merchant_secret"]), Keypair.from_secret(data["payer_secret"])

    merchant = Keypair.random()
    payer = Keypair.random()
    SECRETS.write_text(json.dumps({
        "merchant_public": merchant.public_key,
        "merchant_secret": merchant.secret,
        "payer_public": payer.public_key,
        "payer_secret": payer.secret,
    }, indent=2))
    os.chmod(SECRETS, 0o600)
    return merchant, payer


def node_json(args: list[str]) -> dict:
    result = subprocess.run([NODE, *args], cwd=ROOT, capture_output=True, text=True, check=False)
    if result.returncode != 0:
        raise RuntimeError(f"{' '.join(args)} failed:\n{result.stdout}\n{result.stderr}")
    return json.loads(result.stdout)


def create_invoice(merchant: str, description: str, amount: str, destination: str) -> dict:
    payload = node_json([
        "scripts/invoice.mjs",
        "--merchant", merchant,
        "--description", description,
        "--amount", amount,
        "--destination", destination,
        "--store", str(STORE),
    ])
    invoice = payload["invoice"]
    log(f"invoice {invoice['id']} · {amount} XLM · {description}")
    return invoice


def pay(payer: Keypair, destination: str, amount: str, memo: str | None) -> dict:
    server = Server(HORIZON)
    source = server.load_account(payer.public_key)
    builder = (
        TransactionBuilder(
            source_account=source,
            network_passphrase=Network.TESTNET_NETWORK_PASSPHRASE,
            base_fee=200,
        )
        .append_payment_op(destination=destination, amount=amount, asset=Asset.native())
        .set_timeout(60)
    )
    if memo is not None:
        builder = builder.add_text_memo(memo)
    transaction = builder.build()
    transaction.sign(payer)
    response = server.submit_transaction(transaction)
    hash_ = response["hash"]
    log(f"paid {amount} XLM memo={memo or '(none)'} tx={hash_[:16]}…")
    return {"hash": hash_, "ledger": response.get("ledger"), "amount": amount, "memo": memo}


def wait_for_payments(destination: str, expected: int, timeout: float = 90) -> None:
    server = Server(HORIZON)
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            payments = server.payments().for_account(destination).limit(200).order(desc=False).call()
            records = [record for record in payments["_embedded"]["records"] if record["type"] == "payment"]
            if len(records) >= expected:
                return
        except Exception:  # horizon hiccups while a ledger closes
            pass
        time.sleep(3)
    raise TimeoutError(f"expected {expected} payments on {destination}")


def main() -> int:
    merchant, payer = load_accounts()
    log(f"merchant {merchant.public_key}")
    log(f"payer    {payer.public_key}")
    friendbot(merchant.public_key)
    friendbot(payer.public_key)

    if STORE.exists():
        STORE.unlink()

    invoices = {
        "exact": create_invoice("Nova Studio", "Brand identity — December", "12.5", merchant.public_key),
        "partial": create_invoice("Harbor DAO", "Contributor payroll, sprint 14", "20", merchant.public_key),
        "overpaid": create_invoice("Nova Studio", "Rush delivery fee", "5", merchant.public_key),
        "wrong_memo": create_invoice("Harbor DAO", "Archive migration", "7", merchant.public_key),
        "duplicate": create_invoice("Nova Studio", "Certificate renewal", "3", merchant.public_key),
        "no_memo": create_invoice("Nova Studio", "Courier shipping", "4", merchant.public_key),
    }

    payments = []
    payments.append(pay(payer, merchant.public_key, "12.5", invoices["exact"]["id"]))
    payments.append(pay(payer, merchant.public_key, "8", invoices["partial"]["id"]))
    payments.append(pay(payer, merchant.public_key, "12", invoices["partial"]["id"]))
    payments.append(pay(payer, merchant.public_key, "6", invoices["overpaid"]["id"]))
    payments.append(pay(payer, merchant.public_key, "7", bogus_memo()))
    payments.append(pay(payer, merchant.public_key, "3", invoices["duplicate"]["id"]))
    payments.append(pay(payer, merchant.public_key, "3", invoices["duplicate"]["id"]))
    payments.append(pay(payer, merchant.public_key, "4", None))

    log("waiting for the ledger to include every payment…")
    wait_for_payments(merchant.public_key, len(payments))

    log("reconciling with the Node core…")
    report = node_json(["scripts/sync.mjs", "--store", str(STORE)])

    EVIDENCE.mkdir(parents=True, exist_ok=True)
    evidence = {
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "network": "testnet",
        "horizon": HORIZON,
        "merchant": merchant.public_key,
        "payer": payer.public_key,
        "invoices": {
            key: {
                "id": invoice["id"],
                "amount": invoice["amount"],
                "description": invoice["description"],
                "merchant": invoice["merchant"],
            }
            for key, invoice in invoices.items()
        },
        "payments": payments,
        "sync": report["sync"],
        "summary": report["summary"],
        "reconciliation": report["invoices"],
        "review_queue": report["review_queue"],
    }
    (EVIDENCE / "testnet-run.json").write_text(json.dumps(evidence, indent=2) + "\n")
    log(json.dumps({"summary": report["summary"], "review": len(report["review_queue"])}, indent=2))

    store = json.loads(STORE.read_text())
    seed = {"account": merchant.public_key, "invoices": store["invoices"], "orphans": store.get("orphans", [])}
    (ROOT / "seed.json").write_text(json.dumps(seed, indent=2) + "\n")
    log("seed.json refreshed for the demo page")
    return 0


if __name__ == "__main__":
    sys.exit(main())
