import { createHash, randomUUID } from "node:crypto";
import { admitPostgresOperation } from "@fiberlatch/postgres-store";

export const issuer = "https://archive-merchant.example.test";
export const audience = "archive-processor.fixture";
export const policy = "admitted-export";
export const fingerprint = (archive) => createHash("sha256").update(archive).digest("hex");
const seconds = () => Math.floor(Date.now() / 1000);

export function archiveMerchant(pool, signer) {
  // Paid entitlement fixtures enter here from a trusted settlement integration.
  async function recordPurchase(purchase, customer, deadline) {
    const { rows: [grant] } = await pool.query(`
      INSERT INTO archive_grants (purchase, customer, deadline)
      VALUES ($1, $2, $3) ON CONFLICT (purchase) DO UPDATE SET purchase = EXCLUDED.purchase
      WHERE archive_grants.customer = EXCLUDED.customer RETURNING purchase, customer, deadline, remaining
    `, [purchase, customer, deadline]);
    if (!grant) throw new Error("purchase_conflict");
    return grant;
  }

  async function admit(customer, purchase, retryKey, archive) {
    if (typeof retryKey !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(retryKey)
      || typeof archive !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(archive)) {
      throw new Error("invalid_export");
    }
    const digest = fingerprint(archive);
    return admitPostgresOperation({
      connect: () => pool.connect(),
      fingerprint: digest,
      async lockGrant(client) {
        const { rows: [grant] } = await client.query(`
          SELECT * FROM archive_grants WHERE purchase = $1 AND customer = $2 FOR UPDATE
        `, [purchase, customer]);
        if (!grant) throw new Error("not_found");
        return grant;
      },
      async findOperation(client) {
        const { rows: [operation] } = await client.query(`
          SELECT id, digest, archive FROM archive_operations WHERE purchase = $1 AND retry_key = $2
        `, [purchase, retryKey]);
        return operation ? { fingerprint: operation.digest, operation } : null;
      },
      async consume(client, grant) {
        if (grant.revoked) throw new Error("revoked");
        const update = await client.query(`
          UPDATE archive_grants SET remaining = remaining - 1 WHERE purchase = $1
            AND remaining > 0 AND deadline > extract(epoch FROM clock_timestamp())
        `, [purchase]);
        if (update.rowCount !== 1) throw new Error("expired_or_exhausted");
      },
      async insertOperation(client) {
        const { rows: [operation] } = await client.query(`
          INSERT INTO archive_operations (id, purchase, retry_key, digest, archive)
          VALUES ($1, $2, $3, $4, $5) RETURNING id, digest, archive
        `, [randomUUID(), purchase, retryKey, digest, archive]);
        return operation;
      },
    });
  }

  // Issue a short-lived assertion for a committed operation owned by this customer.
  async function dispatch(customer, id) {
    const { rows: [operation] } = await pool.query(`
      SELECT o.id, o.archive, o.digest FROM archive_operations o
        JOIN archive_grants g ON g.purchase = o.purchase
      WHERE o.id = $1 AND g.customer = $2
        AND g.deadline + 86400 > extract(epoch FROM clock_timestamp())
    `, [id, customer]);
    if (!operation) throw new Error("not_found");
    const time = seconds();
    const token = await signer({
      iss: issuer, aud: audience, sub: customer, intent_id: id, jti: randomUUID(),
      resource_id: operation.digest, policy_id: policy, payment_ref: null,
      grant_type: "single_redemption", max_redemptions: 1,
      iat: time, nbf: time, exp: time + 120,
    });
    return { id, customer, archive: operation.archive, token };
  }

  return { recordPurchase, admit, dispatch };
}
