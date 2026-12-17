import pg from "pg";
import { createAccessReceiptVerifier, evaluateAccessReceiptBindings } from "@fiberlatch/access";
import { fingerprint } from "./merchant.mjs";

const denied = (error) => ({ denied: error.code ?? error.name });

process.once("message", async ({ databaseUrl, publicKeys, issuer, audience }) => {
  const verify = await createAccessReceiptVerifier({ publicKeys, issuer, audience });
  const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 3000 });
  process.on("disconnect", () => pool.end());
  process.on("message", async ({ id, method, request, dropReply }) => {
    try {
      let result;
      if (method === "privileges") {
        const { rows: [row] } = await pool.query(`
          SELECT current_user AS role,
            has_table_privilege('archive_grants', 'SELECT') AS reads_grants,
            has_table_privilege('archive_grants', 'UPDATE') AS changes_grants,
            has_table_privilege('archive_operations', 'SELECT') AS reads_operations
        `);
        result = row;
      } else if (method === "sql-control") {
        await pool.query("SELECT id FROM archive_operations WHERE id = $1", [request.id]);
        throw new Error("Unexpected access to merchant operation records");
      } else if (method === "reset-control") {
        await pool.query("UPDATE archive_grants SET remaining = 1 WHERE purchase = $1", [request.purchase]);
        throw new Error("Unexpected write access to merchant grants");
      } else if (method === "export") {
        const claims = await verify(request.token);
        const digest = fingerprint(request.archive);
        const binding = evaluateAccessReceiptBindings(claims, {
          sub: request.customer, intent_id: request.id, resource_id: digest,
          policy_id: "admitted-export", max_redemptions: 1,
        });
        if (binding.status !== "matched") {
          process.send({ id, result: { denied: "binding" } });
          return;
        }
        // The provider owns a durable idempotency ledger and its immutable output.
        const params = [request.id, request.customer, digest, JSON.stringify({ archive: request.archive })];
        await pool.query(`
          INSERT INTO archive_results (id, customer, digest, result) VALUES ($1, $2, $3, $4)
          ON CONFLICT (id) DO NOTHING
        `, params);
        const { rows: [record] } = await pool.query(
          "SELECT result FROM archive_results WHERE id = $1 AND customer = $2 AND digest = $3",
          params.slice(0, 3),
        );
        result = record ?? { denied: "operation_conflict" };
        if (dropReply) process.exit(75);
      } else {
        throw new Error("Unknown method");
      }
      process.send({ id, result });
    } catch (error) {
      process.send({ id, result: denied(error) });
    }
  });
  process.send({ ready: true });
});
