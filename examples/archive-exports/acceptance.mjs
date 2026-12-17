import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { createAccessReceiptSigner } from "@fiberlatch/access";
import { PostgresOperationCommitUnknownError, PostgresOperationConflictError } from "@fiberlatch/postgres-store";
import { archiveMerchant, audience, issuer } from "./merchant.mjs";

const adminUrl = process.env.FL04_DATABASE_URL;
assert(adminUrl, "Set FL04_DATABASE_URL to an empty disposable PostgreSQL database");
const admin = new pg.Pool({ connectionString: adminUrl, connectionTimeoutMillis: 3000 });
const owner = "archive-owner";
const deadline = Math.floor(Date.now() / 1000) + 300;
const role = "archive_" + randomBytes(8).toString("hex");
const password = randomBytes(24).toString("hex");
const restrictedUrl = new URL(adminUrl);
restrictedUrl.username = role;
restrictedUrl.password = password;
const lostReply = new Error("Provider stopped after saving the result");
const processors = [];

function keys(kid) {
  const pair = generateKeyPairSync("ed25519");
  return {
    publicKey: { ...pair.publicKey.export({ format: "jwk" }), alg: "EdDSA", kid },
    privateKey: { ...pair.privateKey.export({ format: "jwk" }), alg: "EdDSA", kid },
  };
}

async function processor(publicKeys, expectedIssuer = issuer) {
  // Pass only the provider credential and verification configuration to the worker.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(PATH|SYSTEMROOT|WINDIR|TEMP|TMP)$/i.test(name)));
  const child = fork(new URL("./processor.mjs", import.meta.url), { env, execArgv: [] });
  const exit = once(child, "exit");
  processors.push(async () => {
    if (child.connected) child.disconnect();
    await exit;
  });
  const message = once(child, "message");
  child.send({ databaseUrl: restrictedUrl.href, publicKeys, issuer: expectedIssuer, audience });
  const [started] = await Promise.race([message, exit]);
  assert.deepEqual(started, { ready: true });
  return async (method, request, dropReply = false) => {
    const id = randomUUID();
    const reply = once(child, "message");
    child.send({ id, method, request, dropReply });
    const raced = await Promise.race([reply, exit]);
    if (raced[0] === 75 && dropReply) throw lostReply;
    assert.equal(raced[0]?.id, id);
    return raced[0].result;
  };
}

function interruptedCommit(committed) {
  return {
    async connect() {
      const client = await admin.connect();
      return {
        async query(sql, params) {
          if (sql !== "COMMIT") return client.query(sql, params);
          if (committed) await client.query(sql);
          throw new Error("Simulated connection failure at COMMIT");
        },
        release(destroy) { client.release(destroy); },
      };
    },
  };
}

let roleCreated = false;
try {
  await admin.query(await readFile(new URL("./schema.sql", import.meta.url), "utf8"));
  await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
  roleCreated = true;
  await admin.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
  await admin.query(`GRANT SELECT, INSERT ON archive_results TO ${role}`);
  const wrongPassword = new URL(restrictedUrl);
  wrongPassword.password = "invalid-fixture-password";
  const deniedClient = new pg.Client({ connectionString: wrongPassword.href, connectionTimeoutMillis: 3000 });
  try {
    await assert.rejects(deniedClient.connect(), { code: "28P01" });
  } finally {
    await deniedClient.end();
  }

  const old = keys("original");
  const next = keys("replacement");
  const signer = await createAccessReceiptSigner({ privateKey: old.privateKey });
  const merchant = archiveMerchant(admin, signer);
  assert.deepEqual(await merchant.recordPurchase("paid", owner, deadline), {
    purchase: "paid", customer: owner, deadline: String(deadline), remaining: 1,
  });
  assert.equal((await merchant.recordPurchase("paid", owner, deadline + 60)).deadline, String(deadline));
  await assert.rejects(merchant.recordPurchase("paid", "other", deadline), /purchase_conflict/);

  const attempts = await Promise.allSettled([
    merchant.admit(owner, "paid", "first", "archive-a"),
    merchant.admit(owner, "paid", "second", "archive-b"),
  ]);
  assert.equal(attempts.filter((item) => item.status === "fulfilled").length, 1);
  assert.match(attempts.find((item) => item.status === "rejected").reason.message, /expired_or_exhausted/);
  const winning = attempts.findIndex((item) => item.status === "fulfilled");
  const { operation } = attempts[winning].value;
  const key = ["first", "second"][winning];
  assert.deepEqual(await merchant.admit(owner, "paid", key, operation.archive), { status: "replayed", operation });
  await assert.rejects(merchant.admit(owner, "paid", key, "changed"), PostgresOperationConflictError);
  await assert.rejects(merchant.admit("other", "paid", key, operation.archive), /not_found/);
  await assert.rejects(merchant.dispatch("other", operation.id), /not_found/);

  await merchant.recordPurchase("duplicate", owner, deadline);
  const duplicates = await Promise.all([
    merchant.admit(owner, "duplicate", "key", "archive-c"),
    merchant.admit(owner, "duplicate", "key", "archive-c"),
  ]);
  assert.deepEqual(duplicates.map((attempt) => attempt.status).sort(), ["created", "replayed"]);
  assert.deepEqual(duplicates[0].operation, duplicates[1].operation);

  for (const committed of [false, true]) {
    const purchase = `interrupted-${committed}`;
    await merchant.recordPurchase(purchase, owner, deadline);
    const interrupted = archiveMerchant(interruptedCommit(committed), signer);
    await assert.rejects(interrupted.admit(owner, purchase, "key", "archive-c"), PostgresOperationCommitUnknownError);
    const recovered = await merchant.admit(owner, purchase, "key", "archive-c");
    assert.equal(recovered.status, committed ? "replayed" : "created");
    const { rows: [count] } = await admin.query(`
      SELECT g.remaining, (SELECT count(*)::int FROM archive_operations WHERE purchase = g.purchase) AS operations
      FROM archive_grants g WHERE g.purchase = $1
    `, [purchase]);
    assert.deepEqual(count, { remaining: 0, operations: 1 });
  }

  await merchant.recordPurchase("revoked", owner, deadline);
  await admin.query("UPDATE archive_grants SET revoked = true WHERE purchase IN ('revoked', 'paid')");
  await assert.rejects(merchant.admit(owner, "revoked", "key", "archive-d"), /revoked/);
  const request = await merchant.dispatch(owner, operation.id);
  const worker = await processor([old.publicKey]);
  assert.deepEqual(await worker("privileges"), {
    role, reads_grants: false, changes_grants: false, reads_operations: false,
  });
  assert.deepEqual(await worker("sql-control", request), { denied: "42501" });
  assert.deepEqual(await worker("reset-control", { purchase: "paid" }), { denied: "42501" });
  assert.equal((await merchant.recordPurchase("paid", owner, deadline)).remaining, 0);
  assert.deepEqual(await worker("export", { ...request, archive: "changed" }), { denied: "binding" });
  assert.deepEqual(await worker("export", { ...request, id: randomUUID() }), { denied: "binding" });
  assert.deepEqual(await worker("export", { ...request, customer: "other" }), { denied: "binding" });
  await assert.rejects(worker("export", request, true), (error) => error === lostReply);
  const overlap = await processor([old.publicKey, next.publicKey]);
  const expected = { result: { archive: operation.archive } };
  assert.deepEqual(await overlap("export", request), expected);
  const rotated = archiveMerchant(admin, await createAccessReceiptSigner({ privateKey: next.privateKey }));
  const rotatedRequest = await rotated.dispatch(owner, operation.id);
  assert.deepEqual(await overlap("export", rotatedRequest), expected);
  const retired = await processor([next.publicKey]);
  assert.deepEqual(await retired("export", request), { denied: "verification_denied" });
  assert.deepEqual(await retired("export", rotatedRequest), expected);
  const foreign = await processor([next.publicKey], "https://archive-merchant.example.test/other");
  assert.deepEqual(await foreign("export", rotatedRequest), { denied: "verification_denied" });
  const { rows: [provider] } = await admin.query("SELECT count(*)::int AS results FROM archive_results");
  assert.equal(provider.results, 1);
  console.log("Archive recovery passed: one result after provider restart, zero merchant lookups during signed verification, SQL lookup denied (42501).");
} finally {
  try {
    await Promise.all(processors.map((close) => close()));
    if (roleCreated) {
      await admin.query(`REVOKE SELECT, INSERT ON archive_results FROM ${role}`);
      await admin.query(`REVOKE USAGE ON SCHEMA public FROM ${role}`);
      await admin.query(`DROP ROLE ${role}`);
    }
  } finally {
    await admin.end();
  }
}
