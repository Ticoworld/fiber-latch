import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import pg from "pg";

const database = new URL(process.env.FL_PILOT_FIXTURE_DB);
assert.equal(database.hostname, "127.0.0.1");
assert.match(database.pathname, /^\/fiberlatch_fixture_/);
const profile = {
  network: "mainnet", genesis: "0x92b197aa1fba0f63633922c61c92375c9c074a93e85963554f5499fe1450d0e5",
  merchant: "02" + "ab".repeat(32), version: "0.10.1",
};
const now = Math.floor(Date.now() / 1000);
const order = {
  ...profile, purchase: randomUUID(), lineItem: "json-inspection", customer: randomUUID(),
  provider: "fiber", asset: "CKB", amount: "100000000", invoice: "fibb1local_fixture",
  payment: "0x" + "55".repeat(32), invoice_expires_at: now + 600, deadline: now + 1200, budget: 3,
};
const { privateKey } = generateKeyPairSync("ed25519");
const paths = await mkdtemp(join(tmpdir(), "fiberlatch-fixture-"));
const invite = `Bearer ${randomUUID()}`;
const env = {
  ...process.env, PORT: "18481", FL_PILOT_ENABLED: "1", FL05_DATABASE_URL: database.href,
  FL05_PROFILE: join(paths, "profile.json"), FL05_ORDER: join(paths, "order.json"),
  FL05_KEY: join(paths, "key.json"), FL_PILOT_SALES_FILE: join(paths, "sales-enabled"),
  FL_PILOT_INVITE_SHA256: createHash("sha256").update(invite).digest("hex"),
};
await Promise.all([
  writeFile(env.FL05_PROFILE, JSON.stringify(profile)),
  writeFile(env.FL05_ORDER, JSON.stringify(order)),
  writeFile(env.FL05_KEY, JSON.stringify({ ...privateKey.export({ format: "jwk" }), alg: "EdDSA", kid: "fixture" })),
]);
let status = "Open";
const node = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const { id, method } = JSON.parse(body);
  response.end(JSON.stringify({ jsonrpc: "2.0", id, result: method === "node_info"
    ? { chain_hash: profile.genesis, pubkey: profile.merchant, version: profile.version }
    : { status, invoice_address: order.invoice, invoice: {
      currency: "Fibb", amount: "0x5f5e100",
      data: { payment_hash: order.payment, attrs: [{ payee_public_key: profile.merchant }] },
    } } }));
});
node.listen(0, "127.0.0.1");
await once(node, "listening");
env.FIBER_RPC_URL = `http://127.0.0.1:${node.address().port}`;
const cli = spawn(process.execPath, [fileURLToPath(new URL("./fiber-cli.mjs", import.meta.url)), "install"],
  { env, stdio: "inherit" });
assert.equal((await once(cli, "exit"))[0], 0);
const server = spawn(process.execPath, [fileURLToPath(new URL("./pilot-server.mjs", import.meta.url))], { env, stdio: "inherit" });
const pool = new pg.Pool({ connectionString: database.href });
try {
  const base = `http://127.0.0.1:${env.PORT}`;
  for (let i = 0; ; i++) {
    if (await fetch(base + "/health").then(response => response.ok, () => false)) break;
    assert(i < 30, "Pilot server failed to start");
    await delay(100);
  }
  const post = (route, data = {}, authorization = invite) => fetch(base + route, {
    method: "POST", headers: { authorization, "content-type": "application/json" }, body: JSON.stringify(data),
  });
  assert.equal((await post("/api/checkout", {}, "invalid")).status, 401);
  assert.equal((await post("/api/checkout")).status, 503);
  await writeFile(env.FL_PILOT_SALES_FILE, "");
  const quote = await post("/api/checkout");
  assert.equal(quote.status, 402);
  assert.equal((await quote.json()).payment_reference, order.invoice);
  assert.equal((await post("/api/inspect", { key: "before", text: "{}" })).status, 409);
  status = "Paid";
  const checkout = await Promise.all([post("/api/checkout"), post("/api/checkout")]);
  for (const result of checkout) assert.deepEqual(await result.json(), { state: "active", remaining: 3 });
  assert.equal((await post("/api/inspect", { key: "bad", text: "invalid" })).status, 409);
  const first = { key: "first", text: '{"example":[1,2]}' };
  // Commit the first operation and deliberately discard its response body.
  const discarded = await post("/api/inspect", first);
  assert.equal(discarded.status, 200);
  await discarded.body.cancel();
  const replay = await (await post("/api/inspect", first)).json();
  assert.equal(replay.remaining, 2);
  assert(replay.report.fields.some(field => field.path === "/example/1" && field.type === "number"));
  assert.equal((await post("/api/inspect", { ...first, text: "[]" })).status, 409);
  const remainingRequests = await Promise.all(["second", "third", "excess"].map(key => post("/api/inspect", { key, text: "{}" })));
  assert.deepEqual(remainingRequests.map(value => value.status).sort(), [200, 200, 409]);
  const exhaustedReplay = await (await post("/api/inspect", first)).json();
  assert.equal(exhaustedReplay.id, replay.id);
  assert.equal(exhaustedReplay.remaining, 0);
  const { rows } = await pool.query("SELECT (SELECT count(*) FROM report_grants) AS grants, (SELECT count(*) FROM report_jobs) AS jobs");
  assert.deepEqual(rows[0], { grants: "1", jobs: "3" });
  console.log("Pilot HTTP acceptance passed (mock settlement, one grant, three uses, recovered result).");
} finally {
  server.kill();
  node.close();
  await pool.end();
}
