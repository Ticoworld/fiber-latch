import { createHash, generateKeyPairSync } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { createAccessReceiptSigner, createAccessReceiptVerifier } from "@fiberlatch/access";
import { fiberSettlement } from "./fiber.mjs";
import { reportAccess } from "./service.mjs";

const [command, arg1, arg2] = process.argv.slice(2);
if (command === "key") {
  const { privateKey } = generateKeyPairSync("ed25519");
  console.log(JSON.stringify({ ...privateKey.export({ format: "jwk" }), alg: "EdDSA", kid: arg1 }));
} else {
  const { FL05_PROFILE, FL05_ORDER, FL05_DATABASE_URL, FIBER_RPC_URL, FL05_KEY } = process.env;
  if (![FL05_PROFILE, FL05_ORDER, FL05_DATABASE_URL, FIBER_RPC_URL, FL05_KEY].every(Boolean)) {
    throw new Error("Set FL05_PROFILE, FL05_ORDER, FL05_DATABASE_URL, FIBER_RPC_URL and FL05_KEY");
  }
  const readJson = async (path) => JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));
  const profile = await readJson(FL05_PROFILE);
  const order = await readJson(FL05_ORDER);
  const privateKey = await readJson(FL05_KEY);
  const { kty, crv, x, alg, kid } = privateKey;
  const publicKey = { kty, crv, x, alg, kid };
  const rpc = fiberSettlement({ ...profile, rpcUrl: FIBER_RPC_URL });
  const issuer = `https://fiber-reports.example/${profile.network}/${profile.merchant}`;
  const audience = `fiber-reports:${profile.network}`;
  const signer = await createAccessReceiptSigner({ privateKey });
  const verifier = await createAccessReceiptVerifier({ publicKeys: [publicKey], issuer, audience });
  const deployment = createHash("sha256").update(JSON.stringify([
    profile.network, profile.genesis, profile.merchant, x,
  ])).digest("hex");
  const pool = new pg.Pool({ connectionString: FL05_DATABASE_URL, connectionTimeoutMillis: 5000 });

  try {
    if (command === "install") {
      await rpc.assertNode();
      const receipts = await readFile(new URL(import.meta.resolve("@fiberlatch/postgres-store/sql/001_access_receipts.sql")), "utf8");
      const reports = await readFile(new URL("./schema.sql", import.meta.url), "utf8");
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(receipts);
        await client.query(reports);
        await client.query("ALTER TABLE report_grants ADD FOREIGN KEY (receipt_id) REFERENCES public.access_receipts (jti)");
        await client.query("CREATE TABLE fiber_deployment (identity text PRIMARY KEY)");
        await client.query("INSERT INTO fiber_deployment VALUES ($1)", [deployment]);
        await client.query("COMMIT");
      } finally {
        client.release(true);
      }
      console.log("Fiber report schema installed");
    } else {
      const { rows } = await pool.query("SELECT identity FROM fiber_deployment");
      if (rows.length !== 1 || rows[0].identity !== deployment) throw new Error("Wrong deployment database or key");
      let settlement;
      const service = reportAccess({
        pool, mode: "sdk", scope: { ...profile, issuer, audience }, signer, verifier,
        readOrder: (purchase) => purchase === order.purchase ? order : null,
        readSettlement: (payment) => payment === order.payment ? settlement : null,
      });
      if (command === "reconcile") {
        settlement = await rpc.readSettlement(order);
        if (!settlement.settled) {
          console.log(JSON.stringify({ status: "awaiting_paid_invoice" }));
        } else {
          console.log(JSON.stringify({ grant: await service.acceptPayment(order.purchase) }));
        }
      } else if (command === "work") {
        console.log(JSON.stringify(await service.completeReport()));
      } else {
        const { receipt, ...grant } = await service.recoverPurchase(order.customer, order.purchase);
        if (command === "status") console.log(JSON.stringify(grant));
        else if (command === "submit") {
          console.log(JSON.stringify(await service.submitReport(order.customer, grant.id, {
            retryKey: arg1, topic: arg2, receipt,
          })));
        } else if (command === "read") {
          console.log(JSON.stringify(await service.readReport(order.customer, grant.id, arg1)));
        } else throw new Error("Commands: key, install, reconcile, status, submit, work, read");
      }
    }
  } finally {
    await pool.end();
  }
}
