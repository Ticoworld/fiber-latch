import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import {
  buildPaymentChallenge, createAccessReceiptSigner, createAccessReceiptVerifier,
  issueAccessReceipt, paymentRequiredResponse,
} from "@fiberlatch/access";
import {
  admitPostgresOperation, claimPostgresOutboxOperation, completePostgresOutboxOperation,
  consumePostgresUsage, retryPostgresOutboxOperation,
} from "@fiberlatch/postgres-store";
import { fiberSettlement } from "./fiber.mjs";

const { FL_TESTNET_PAYER_RPC, FL_TESTNET_MERCHANT_RPC, FL_TESTNET_DATABASE_URL } = process.env;
const genesis = "0x10639e0895502b5688a6be8cf69460d76541bfa4821629d86d62ba0aae3f9606";
const version = "0.10.1";

function loopback(value, protocol) {
  const url = new URL(value);
  assert.equal(url.protocol, protocol);
  assert.equal(url.hostname, "127.0.0.1");
  return url;
}

async function rpc(url, method, args = []) {
  const id = randomUUID();
  const response = await fetch(url, {
    method: "POST", redirect: "error", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params: args }),
    signal: AbortSignal.timeout(10_000),
  });
  assert(response.ok, `Fiber HTTP error for ${method}`);
  const reply = await response.json();
  assert.equal(reply.id, id);
  assert(!reply.error, `${method}: ${reply.error?.message}`);
  return reply.result;
}

const payer = loopback(FL_TESTNET_PAYER_RPC, "http:");
const merchant = loopback(FL_TESTNET_MERCHANT_RPC, "http:");
const identities = await Promise.all([payer, merchant].map(url => rpc(url, "node_info")));
for (const identity of identities) {
  assert.equal(identity.chain_hash, genesis);
  assert.equal(identity.version, version);
}
assert.notEqual(identities[0].pubkey, identities[1].pubkey);
const profile = { network: "testnet", genesis, merchant: identities[1].pubkey, version };
const settlement = fiberSettlement({ ...profile, rpcUrl: merchant.href });
const pool = new pg.Pool({ connectionString: loopback(FL_TESTNET_DATABASE_URL, "postgres:").href });
const query = (sql, parameters) => pool.query(sql, parameters);
const now = () => Math.floor(Date.now() / 1000);

try {
  for (const file of ["002_operation_outbox.sql", "003_usage_grants.sql"]) {
    const url = import.meta.resolve(`@fiberlatch/postgres-store/sql/${file}`);
    await pool.query(await readFile(new URL(url), "utf8"));
  }
  await pool.query("CREATE TABLE entitlements (payment text PRIMARY KEY, claims jsonb NOT NULL)");
  const store = {
    async find(key) {
      return (await pool.query("SELECT claims FROM entitlements WHERE payment = $1", [key])).rows[0]?.claims ?? null;
    },
    async createIfAbsent(key, proposed) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const inserted = await client.query(
          "INSERT INTO entitlements VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING claims", [key, proposed],
        );
        if (inserted.rowCount) {
          await client.query("INSERT INTO usage_grants (grant_id, subject, resource_id, unit, allowance_units, expires_at) VALUES ($1,$2,$3,'report-unit',5,$4)",
            [proposed.jti, proposed.sub, proposed.resource_id, proposed.exp]);
        }
        const claims = inserted.rows[0]?.claims ??
          (await client.query("SELECT claims FROM entitlements WHERE payment = $1", [key])).rows[0].claims;
        await client.query("COMMIT");
        return { created: inserted.rowCount === 1, claims };
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
  };

  const purchase = randomUUID();
  const amount = "100000000";
  const deadline = now() + 900;
  const created = await rpc(merchant, "new_invoice", [{
    amount: `0x${BigInt(amount).toString(16)}`, currency: "Fibt", expiry: "0x384",
    description: "FiberLatch testnet qualification", payment_preimage: `0x${randomBytes(32).toString("hex")}`,
  }]);
  const order = { ...profile, purchase, asset: "CKB", provider: "fiber", amount,
    invoice: created.invoice_address, payment: created.invoice.data.payment_hash };
  const quote = paymentRequiredResponse(buildPaymentChallenge({
    scheme: "fiber", amount, asset: order.asset, network: order.network, recipient: profile.merchant,
    resource: "report", intent_id: purchase, expires_at: deadline, payment_reference: order.invoice,
  }));
  assert.equal(quote.status, 402);
  assert.equal((await settlement.readSettlement(order)).settled, false);

  await rpc(payer, "send_payment", [{ invoice: quote.body.payment_reference, dry_run: true }]);
  await rpc(payer, "send_payment", [{ invoice: quote.body.payment_reference }]);
  console.log(JSON.stringify({ event: "payment_submitted", payment: order.payment }));
  for (let attempt = 0; attempt < 60; attempt++) {
    const { status } = await rpc(payer, "get_payment", [{ payment_hash: order.payment }]);
    assert.notEqual(status, "Failed");
    if (status === "Success" && (await settlement.readSettlement(order)).settled) break;
    assert(attempt < 59, "Payment did not settle in time");
    await delay(1000);
  }
  await assert.rejects(settlement.readSettlement({ ...order, amount: "100000001" }), /differs/);

  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const kid = "testnet-qualification";
  const signer = await createAccessReceiptSigner({ privateKey: { ...privateKey.export({ format: "jwk" }), alg: "EdDSA", kid } });
  const issuer = "https://reports.example.test";
  const audience = "reports-testnet";
  const verifier = await createAccessReceiptVerifier({
    publicKeys: [{ ...publicKey.export({ format: "jwk" }), alg: "EdDSA", kid }], issuer, audience,
  });
  const trustedPayment = await settlement.readSettlement(order);
  assert(trustedPayment.settled);
  const issue = () => issueAccessReceipt({ key: trustedPayment.payment, store, signer, proposed: {
    iss: issuer, aud: audience, sub: "test-buyer", iat: now(), nbf: now(), exp: deadline,
    jti: randomUUID(), intent_id: purchase, resource_id: "report", policy_id: "report-meter",
    payment_ref: trustedPayment.payment, grant_type: "single_redemption", max_redemptions: 1,
  } });
  const issued = await Promise.all([issue(), issue()]);
  assert.deepEqual(issued.map(result => result.status).sort(), ["created", "replayed"]);
  assert.equal(issued[0].claims.jti, issued[1].claims.jti);
  const receipt = await verifier(issued[1].token);
  assert.equal(receipt.intent_id, purchase);
  assert.equal(receipt.sub, "test-buyer");
  assert.equal(receipt.resource_id, "report");

  const admit = (key, units) => admitPostgresOperation({
    connect: () => pool.connect(), fingerprint: String(units),
    async lockGrant(client) {
      const { rows } = await client.query(
        "SELECT grant_id FROM usage_grants WHERE grant_id=$1 AND subject=$2 AND resource_id=$3 FOR UPDATE",
        [receipt.jti, receipt.sub, receipt.resource_id],
      );
      assert.equal(rows[0]?.grant_id, receipt.jti);
      return receipt.jti;
    },
    async findOperation(client) {
      const { rows } = await client.query(
        "SELECT operation_id, payload->>'units' AS fingerprint FROM operation_outbox WHERE operation_key=$1",
        [`${receipt.jti}:${key}`],
      );
      return rows[0] ? { fingerprint: rows[0].fingerprint, operation: rows[0].operation_id } : null;
    },
    async consume(client, grant) {
      const debit = await consumePostgresUsage((sql, values) => client.query(sql, values),
        { grant_id: grant, requested_units: units, current_time: now() });
      if (debit.status === "denied") throw new Error(debit.reason);
    },
    async insertOperation(client, grant) {
      const id = randomUUID();
      await client.query("INSERT INTO operation_outbox (operation_id, operation_key, payload) VALUES ($1,$2,$3)",
        [id, `${grant}:${key}`, { units }]);
      return id;
    },
  });
  const [first, replay] = await Promise.all([admit("first", 3), admit("first", 3)]);
  assert.deepEqual([first.status, replay.status].sort(), ["created", "replayed"]);
  assert.equal(first.operation, replay.operation);
  await assert.rejects(admit("first", 2), /different inputs/);
  await admit("second", 2);
  await assert.rejects(admit("over-budget", 1), /exhausted/);

  const worker_id = "qualification-worker";
  const claim = () => claimPostgresOutboxOperation(query, { worker_id, lease_seconds: 30 });
  const [old, second] = await Promise.all([claim(), claim()]);
  assert.notEqual(old.operation_id, second.operation_id);
  const finish = operation => completePostgresOutboxOperation(query, { ...operation, worker_id });
  await query("UPDATE operation_outbox SET lease_until = clock_timestamp() WHERE operation_id = $1", [old.operation_id]);
  assert.equal(await finish(old), false);
  const recovered = await claim();
  assert.equal(recovered.operation_id, old.operation_id);
  assert.equal(await finish(old), false);
  assert.equal(await retryPostgresOutboxOperation(query, { ...old, worker_id, delay_seconds: 0, error: "stale" }), false);
  assert(await retryPostgresOutboxOperation(query, { ...recovered, worker_id, delay_seconds: 0, error: "test retry" }));
  assert(await finish(await claim()));
  assert(await finish(second));
  assert.equal(await claim(), null);
  assert.equal((await admit("first", 3)).operation, first.operation);
  console.log(JSON.stringify({ event: "qualified", version, genesis, payment: order.payment,
    payer: identities[0].pubkey, merchant: profile.merchant, spentUnits: 5, completedOperations: 2 }));
} finally {
  await pool.end();
}
