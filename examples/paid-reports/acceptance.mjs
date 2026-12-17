import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";
import { redeemAccessReceipt } from "@fiberlatch/access";
import { fixtureKeys, fixturePool, openFixture } from "./fixture.mjs";
import { postgresReceiptStore, reportAccess } from "./service.mjs";

const noReply = new Error("Reply lost after commit");
const keys = fixtureKeys();
const db = fixturePool();
const scope = {
  merchant: "demo-merchant", network: "fixture",
  issuer: "https://reports.example.test/fixture", audience: "report-worker-fixture",
};
const customer = "demo-customer";
const otherCustomer = "different-customer";
const deadline = Math.floor(Date.now() / 1000) + 1800;
const order = (purchase) => ({
  ...scope, customer, purchase, lineItem: "report-bundle", payment: `payment-${purchase}`,
  provider: "fiber-fixture", asset: "CKB", amount: "300000000", budget: 3, deadline,
});
const elapsed = (start) => Math.round(performance.now() - start);

async function migrate() {
  const [receipts, reports] = await Promise.all([
    readFile(new URL(import.meta.resolve("@fiberlatch/postgres-store/sql/001_access_receipts.sql")), "utf8"),
    readFile(new URL("./schema.sql", import.meta.url), "utf8"),
  ]);
  // The two CREATE scripts deliberately fail on an already initialized database.
  await db.query(`
    BEGIN;
    ${receipts}
    ${reports}
    ALTER TABLE report_grants ADD FOREIGN KEY (receipt_id) REFERENCES public.access_receipts (jti);
    ALTER TABLE report_jobs ADD CHECK (topic <> 'force-insert-failure');
    COMMIT;
  `);
}

async function startProcess(role, options) {
  const start = performance.now();
  const child = fork(new URL("./process-fixture.mjs", import.meta.url), { execArgv: [] });
  const exited = once(child, "exit");
  let sequence = 0;
  const pending = new Map();
  child.on("message", ({ id, result, code }) => {
    const call = pending.get(id);
    if (!call) return;
    pending.delete(id);
    if (code) call.reject(Object.assign(new Error(code), { code }));
    else call.resolve(result);
  });
  child.on("exit", (code) => {
    for (const call of pending.values()) {
      call.reject(code === 75 && call.dropReply ? noReply : new Error(`Child exited (${code})`));
    }
    pending.clear();
  });
  const ready = once(child, "message");
  await promisify(child.send.bind(child))({ role, options });
  await Promise.race([ready, exited.then(([code]) => { throw new Error(`Startup failed (${code})`); })]);
  return {
    startMs: elapsed(start),
    call(method, args, dropReply = false) {
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        pending.set(id, { resolve, reject, dropReply });
        child.send({ id, method, args, dropReply }, (error) => {
          if (error) {
            pending.delete(id);
            reject(error);
          }
        });
      });
    },
    async close() {
      if (child.connected) child.disconnect();
      await exited;
    },
  };
}

async function startSingle(options) {
  const start = performance.now();
  const { access, pool } = await openFixture(options);
  let closing;
  return {
    startMs: elapsed(start),
    async call(method, args, dropReply = false) {
      const result = await access[method](...args);
      if (dropReply) throw noReply;
      return result;
    },
    close: () => closing ??= pool.end(),
  };
}

async function reproduceBaseline() {
  const purchase = order("baseline");
  const fixture = await openFixture({
    mode: "sdk", scope, order: purchase, payment: { ...purchase, settled: true }, ...keys,
  });
  try {
    const { access, pool, verifier } = fixture;
    const id = await access.acceptPayment(purchase.purchase);
    const { receipt } = await access.recoverGrant(customer, id);
    const redeem = () => redeemAccessReceipt({
      token: receipt, verifier, store: postgresReceiptStore(pool),
      expected: { sub: customer, intent_id: id, resource_id: "report-generation", policy_id: "prepaid-reports" },
      current_time: Math.floor(Date.now() / 1000),
    });
    assert.equal((await redeem()).status, "success");
    assert.equal((await redeem()).status, "success");
    async function loseThirdReply() {
      assert.deepEqual(await redeem(), { status: "success", exhausted: true });
      throw noReply;
    }
    await assert.rejects(loseThirdReply, (error) => error === noReply);
    assert.equal((await redeem()).reason, "receipt_exhausted");
    assert.equal((await access.recoverGrant(customer, id)).remaining, 0);
    const { rows: [row] } = await db.query("SELECT count(*)::int AS jobs FROM report_jobs WHERE grant_id = $1", [id]);
    assert.equal(row.jobs, 0);
    console.log("Baseline reproduced: third debit committed, retry exhausted, no retrievable job");
  } finally {
    await fixture.pool.end();
  }
}

async function exercise(mode, split) {
  const purchase = order(`${mode}-${split ? "split" : "single"}`);
  const payment = { ...purchase, settled: true };
  const sdkKeys = mode === "sdk" ? keys : {};
  const checkoutConfig = { mode, scope, order: purchase, payment, privateKey: sdkKeys.privateKey };
  const workerConfig = { mode, scope, publicKey: sdkKeys.publicKey };
  const singleConfig = { ...checkoutConfig, ...workerConfig };
  const processes = [];
  const start = performance.now();
  async function open(role) {
    const endpoint = split
      ? await startProcess(role, role === "checkout" ? checkoutConfig : workerConfig)
      : await startSingle(singleConfig);
    processes.push(endpoint);
    return endpoint;
  }

  try {
    let checkout = await open("checkout");
    let worker = split ? await open("worker") : checkout;
    const setupMs = elapsed(start);
    const badPayment = reportAccess({
      pool: db, mode, scope, readOrder: () => purchase,
      readSettlement: () => ({ ...payment, amount: "1" }),
    });
    await assert.rejects(badPayment.acceptPayment(purchase.purchase), { code: "unmatched_payment" });
    const reassigned = reportAccess({
      pool: db, mode, scope,
      readOrder: () => ({ ...purchase, purchase: "another-order" }),
      readSettlement: () => ({ ...payment, purchase: "another-order" }),
    });
    await assert.rejects(checkout.call("recoverPurchase", [customer, purchase.purchase]), { code: "not_found" });
    const recoveredGrantStart = performance.now();
    await assert.rejects(checkout.call("acceptPayment", [purchase.purchase], true), (error) => error === noReply);
    await checkout.close();
    checkout = await open("checkout");
    if (!split) worker = checkout;
    const grant = await checkout.call("recoverPurchase", [customer, purchase.purchase]);
    const grantRecoveryMs = elapsed(recoveredGrantStart);
    assert.deepEqual([grant.budget, grant.remaining, grant.deadline], [3, 3, deadline]);
    await assert.rejects(checkout.call("recoverPurchase", [otherCustomer, purchase.purchase]), { code: "not_found" });
    await assert.rejects(reassigned.acceptPayment("another-order"), { code: "unmatched_payment" });
    const callbacks = await Promise.all(Array.from({ length: 4 }, () =>
      checkout.call("acceptPayment", [purchase.purchase])));
    assert.deepEqual(callbacks, Array(4).fill(grant.id));

    const request = (retryKey, topic = retryKey) => [customer, grant.id, { retryKey, topic, receipt: grant.receipt }];
    if (mode === "sdk") {
      const wrongAudience = await openFixture({
        ...singleConfig, scope: { ...scope, audience: "wrong-worker" },
      });
      try {
        await assert.rejects(wrongAudience.access.submitReport(...request("wrong-audience")), {
          code: "verification_denied",
        });
      } finally {
        await wrongAudience.pool.end();
      }
    }
    await assert.rejects(worker.call("submitReport", request("fails", "force-insert-failure")));
    assert.equal((await checkout.call("recoverPurchase", [customer, purchase.purchase])).remaining, 3);
    const first = await worker.call("submitReport", request("first"));
    assert.deepEqual(await worker.call("submitReport", request("first", " first ")), first);
    assert.deepEqual(await worker.call("completeReport", []), { id: first.id, result: "Report for: first" });
    const second = await worker.call("submitReport", request("second"));
    assert.equal((await worker.call("completeReport", [])).id, second.id);
    const competitor = await open("worker");

    const recoveredJobStart = performance.now();
    const contenders = ["third-a", "third-b"];
    const attempts = await Promise.allSettled([
      worker.call("submitReport", request(contenders[0]), true),
      competitor.call("submitReport", request(contenders[1]), true),
    ]);
    const errors = attempts.map((attempt) => attempt.reason);
    assert.equal(errors.filter((error) => error === noReply).length, 1);
    assert.equal(errors.filter((error) => error?.code === "receipt_exhausted").length, 1);
    const winningKey = contenders[errors.indexOf(noReply)];
    const crashed = errors[0] === noReply ? worker : competitor;
    await crashed.close();
    const restarted = await open("worker");
    const third = await restarted.call("submitReport", request(winningKey));
    const jobRecoveryMs = elapsed(recoveredJobStart);
    assert.equal(third.result, null);
    assert.deepEqual(await restarted.call("completeReport", []), { id: third.id, result: `Report for: ${winningKey}` });
    assert.equal(await restarted.call("completeReport", []), null);
    const readArgs = [customer, grant.id, third.id];
    const result = await restarted.call("readReport", readArgs);
    assert.deepEqual(await restarted.call("submitReport", request(winningKey)), result);
    await assert.rejects(restarted.call("submitReport", request(winningKey, "changed")), { code: "retry_conflict" });
    await assert.rejects(restarted.call("submitReport", request("fourth")), { code: "receipt_exhausted" });
    await assert.rejects(restarted.call("readReport", [otherCustomer, grant.id, third.id]), { code: "not_found" });
    const foreignScope = reportAccess({ pool: db, mode, scope: { ...scope, network: "foreign" } });
    await assert.rejects(foreignScope.readReport(...readArgs), { code: "not_found" });
    const checkoutAfterRace = crashed === checkout ? await open("checkout") : checkout;
    const final = await checkoutAfterRace.call("recoverPurchase", [customer, purchase.purchase]);
    assert.deepEqual([final.remaining, final.deadline, final.status], [0, deadline, "exhausted"]);
    await db.query("UPDATE report_grants SET revoked = true WHERE id = $1", [grant.id]);
    await assert.rejects(restarted.call("submitReport", request("revoked")), { code: "receipt_revoked" });
    assert.deepEqual(await restarted.call("readReport", readArgs), result);
    const { rows: [row] } = await db.query("SELECT count(*)::int AS jobs FROM report_jobs WHERE grant_id = $1", [grant.id]);
    assert.equal(row.jobs, 3);
    console.log(JSON.stringify({
      mode, topology: split ? "split" : "single", setupMs, grantRecoveryMs, jobRecoveryMs,
      jobs: row.jobs, used: final.budget - final.remaining,
    }));
  } finally {
    await Promise.all(processes.map((endpoint) => endpoint.close()));
  }
}

try {
  const setupStart = performance.now();
  await migrate();
  const postgres = await db.query("SHOW server_version");
  console.log(JSON.stringify({ postgres: postgres.rows[0].server_version, node: process.version, migrationMs: elapsed(setupStart) }));
  await reproduceBaseline();
  for (const split of [false, true]) {
    for (const mode of ["sql", "sdk"]) await exercise(mode, split);
  }
} finally {
  await db.end();
}
