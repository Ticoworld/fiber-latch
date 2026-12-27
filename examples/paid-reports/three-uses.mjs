import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import {
  buildAccessReceiptClaims, createAccessReceiptSigner, createAccessReceiptVerifier,
  issueAccessReceipt, redeemAccessReceipt,
} from "@fiberlatch/access";
import { createPostgresAccessReceiptStore } from "@fiberlatch/postgres-store";

if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL to an empty local PostgreSQL database");
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  // This demo rolls back both the migration and all writes. Migrate separately in a real app.
  await client.query("BEGIN");
  const schema = import.meta.resolve("@fiberlatch/postgres-store/sql/001_access_receipts.sql");
  await client.query(await readFile(new URL(schema), "utf8"));

  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const keyInfo = { kid: "demo", alg: "EdDSA" };
  const issuer = "urn:demo:billing";
  const audience = "urn:demo:reports";
  const signer = await createAccessReceiptSigner({ privateKey: { ...privateKey.export({ format: "jwk" }), ...keyInfo } });
  const verifier = await createAccessReceiptVerifier({
    issuer, audience, publicKeys: [{ ...publicKey.export({ format: "jwk" }), ...keyInfo }],
  });

  // Replace this fixture with a lookup of a verified, uniquely assigned payment in your app.
  // This app has one grant per order, so the stable order ID is also its receipt ID.
  const order = { id: randomUUID(), buyer: "customer-42", payment: "demo:verified-payment" };
  const expected = { sub: order.buyer, intent_id: order.id, resource_id: "reports",
    policy_id: "prepaid-three", max_redemptions: 3 };
  const issuedAt = Math.floor(Date.now() / 1000);
  const proposed = buildAccessReceiptClaims({
    ...expected, iss: issuer, aud: audience, jti: order.id, grant_type: "multi_redemption",
    iat: issuedAt, nbf: issuedAt, exp: issuedAt + 3600, payment_ref: order.payment,
  });

  const columns = ["jti", "iss", "sub", "aud", "intent_id", "resource_id", "policy_id",
    "grant_type", "max_redemptions", "iat", "nbf", "exp", "payment_ref"];
  async function find(key) {
    const { rows: [row] } = await client.query(
      `SELECT ${columns.join(", ")} FROM public.access_receipts WHERE jti = $1`, [key],
    );
    if (!row) return null;
    // pg returns bigint columns as strings by default.
    for (const field of ["max_redemptions", "iat", "nbf", "exp"]) row[field] = Number(row[field]);
    for (const field of ["sub", "intent_id", "resource_id", "policy_id", "payment_ref"]) {
      assert.equal(row[field], proposed[field], "Stored grant does not match the verified order");
    }
    return row;
  }

  const issuance = {
    find,
    async createIfAbsent(key, claims) {
      const { rowCount } = await client.query(
        `INSERT INTO public.access_receipts (${columns.join(", ")})
         VALUES (${columns.map((_, i) => "$" + (i + 1)).join(", ")})
         ON CONFLICT (jti) DO NOTHING`,
        columns.map(column => claims[column]),
      );
      return { created: rowCount === 1, claims: await find(key) };
    },
  };
  const issue = () => issueAccessReceipt({ key: order.id, proposed, signer, store: issuance });
  const first = await issue();
  const duplicate = await issue();
  assert.equal(first.status, "created");
  assert.equal(duplicate.status, "replayed");
  assert.equal(first.claims.jti, duplicate.claims.jti);

  const store = createPostgresAccessReceiptStore((sql, params) => client.query(sql, [...params]));
  const redeem = (token, subject = order.buyer) => redeemAccessReceipt({
    token, verifier, store, expected: { ...expected, sub: subject },
    current_time: Math.floor(Date.now() / 1000),
  });
  assert.notEqual((await redeem(first.token, "another-customer")).status, "success");
  for (const token of [first.token, duplicate.token, first.token]) {
    assert.equal((await redeem(token)).status, "success");
  }
  assert.equal((await redeem(duplicate.token)).reason, "receipt_exhausted");
  console.log("One grant, duplicate issuance reused it, wrong buyer denied, three uses allowed, fourth denied.");
} finally {
  try { await client.query("ROLLBACK"); } finally { await client.end(); }
}
