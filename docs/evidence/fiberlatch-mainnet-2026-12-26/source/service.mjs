import { createHash, randomUUID } from "node:crypto";
import { buildAccessReceiptClaims, redeemAccessReceipt } from "@fiberlatch/access";
import {
  admitPostgresOperation, createPostgresAccessReceiptStore, PostgresOperationConflictError,
} from "@fiberlatch/postgres-store";

const RESOURCE = "report-generation";
const POLICY = "prepaid-reports";
const RETRIEVAL_SECONDS = 86_400;
const now = () => Math.floor(Date.now() / 1000);

export class RequestError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

async function transaction(pool, run) {
  const client = await pool.connect();
  let reusable = false;
  try {
    await client.query("BEGIN");
    const value = await run(client);
    await client.query("COMMIT");
    reusable = true;
    return value;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
      reusable = error instanceof RequestError;
    } catch {
      // Discard a connection with unknown state.
    }
    throw error;
  } finally {
    client.release(!reusable);
  }
}

export function postgresReceiptStore(client) {
  return createPostgresAccessReceiptStore((sql, params) => client.query(sql, [...params]));
}

export function reportAccess({ pool, mode, scope, readOrder, readSettlement, signer, verifier, prepareReport }) {
  const { merchant, network, issuer, audience } = scope;
  const sdk = mode === "sdk";
  const grantFields = sdk ? `
    g.*, r.redemption_count::integer AS consumed,
    (g.revoked OR r.revoked_at IS NOT NULL) AS is_revoked
  ` : "g.*, g.used AS consumed, g.revoked AS is_revoked";
  const grantJoin = sdk ? "JOIN public.access_receipts r ON r.jti = g.receipt_id" : "";
  const claimsFor = (grant) => buildAccessReceiptClaims({
    iss: issuer,
    aud: audience,
    sub: grant.customer,
    jti: grant.receipt_id,
    intent_id: grant.id,
    resource_id: RESOURCE,
    policy_id: POLICY,
    payment_ref: null,
    grant_type: grant.budget === 1 ? "single_redemption" : "multi_redemption",
    max_redemptions: grant.budget,
    iat: grant.issued_at,
    nbf: grant.issued_at,
    exp: grant.deadline,
  });

  async function findGrant(client, customer, id, lock = false) {
    const { rows: [grant] } = await client.query(`
      SELECT ${grantFields} FROM report_grants g ${grantJoin}
      WHERE g.id = $1 AND g.customer = $2 AND g.mode = $3 AND g.merchant = $4 AND g.network = $5
      ${lock ? "FOR UPDATE OF g" : ""}
    `, [id, customer, mode, merchant, network]);
    if (!grant) throw new RequestError("not_found");
    return grant;
  }

  // The merchant owns both lookups. The notification supplies only an order locator.
  async function acceptPayment(orderId) {
    const order = await readOrder(orderId);
    const payment = order && await readSettlement(order.payment);
    const binding = ["merchant", "network", "provider", "purchase", "payment", "asset", "amount"];
    if (!payment?.settled || order.merchant !== merchant || order.network !== network
      || !binding.every((field) => payment[field] === order[field])) {
      throw new RequestError("unmatched_payment");
    }

    return transaction(pool, async (client) => {
      // Serialize callbacks for an order before creating its optional receipt row.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        JSON.stringify([mode, merchant, network, order.provider, order.purchase, order.lineItem]),
      ]);
      const { rows: [existing] } = await client.query(`
        SELECT id, payment, customer FROM report_grants
        WHERE mode = $1 AND merchant = $2 AND network = $3 AND provider = $4
          AND purchase = $5 AND line_item = $6
      `, [mode, merchant, network, order.provider, order.purchase, order.lineItem]);
      if (existing) {
        if (existing.payment !== order.payment || existing.customer !== order.customer) {
          throw new RequestError("unmatched_payment");
        }
        return existing.id;
      }

      const grant = {
        id: randomUUID(), customer: order.customer, receipt_id: sdk ? randomUUID() : null,
        issued_at: now(), deadline: order.deadline, budget: order.budget,
      };
      if (grant.issued_at >= grant.deadline) throw new RequestError("expired_order");
      if (sdk) {
        const c = claimsFor(grant);
        await client.query(`
          INSERT INTO public.access_receipts
            (jti, iss, sub, aud, intent_id, resource_id, policy_id, grant_type,
             max_redemptions, iat, nbf, exp)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
        `, [c.jti, c.iss, c.sub, c.aud, c.intent_id, c.resource_id, c.policy_id,
          c.grant_type, c.max_redemptions, c.iat, c.nbf, c.exp]);
      }
      const inserted = await client.query(`
        INSERT INTO report_grants
          (id, mode, merchant, network, provider, purchase, line_item, payment,
           customer, issued_at, deadline, budget, receipt_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
        ON CONFLICT (mode, merchant, network, provider, payment) DO NOTHING
      `, [grant.id, mode, merchant, network, order.provider, order.purchase, order.lineItem,
        order.payment, grant.customer, grant.issued_at, grant.deadline, grant.budget, grant.receipt_id]);
      if (inserted.rowCount !== 1) throw new RequestError("unmatched_payment");
      return grant.id;
    });
  }

  async function recoverGrant(customer, id) {
    const grant = await findGrant(pool, customer, id);
    const active = !grant.is_revoked && grant.deadline > now();
    return {
      id,
      budget: grant.budget,
      remaining: grant.budget - grant.consumed,
      deadline: grant.deadline,
      status: !active ? (grant.is_revoked ? "revoked" : "expired")
        : grant.budget === grant.consumed ? "exhausted" : "active",
      receipt: sdk && active ? await signer(claimsFor(grant)) : null,
    };
  }

  async function recoverPurchase(customer, orderId) {
    const order = await readOrder(orderId);
    if (!order || order.customer !== customer || order.merchant !== merchant || order.network !== network) {
      throw new RequestError("not_found");
    }
    const { rows: [grant] } = await pool.query(`
      SELECT id FROM report_grants WHERE customer = $1 AND mode = $2
        AND merchant = $3 AND network = $4 AND provider = $5 AND purchase = $6 AND line_item = $7
    `, [customer, mode, merchant, network, order.provider, order.purchase, order.lineItem]);
    if (!grant) throw new RequestError("not_found");
    return recoverGrant(customer, grant.id);
  }

  async function consume(client, grant, receipt) {
    if (sdk) {
      const store = postgresReceiptStore(client);
      const result = await redeemAccessReceipt({
        token: receipt,
        verifier,
        store: {
          consume: (command) => command.jti === grant.receipt_id
            ? store.consume(command) : { outcome: "authority_mismatch" },
        },
        expected: {
          sub: grant.customer, intent_id: grant.id, resource_id: RESOURCE,
          policy_id: POLICY, max_redemptions: grant.budget,
        },
        current_time: now(),
      });
      if (result.status === "system_failure") throw new Error("Redemption state unavailable");
      if (result.status !== "success") throw new RequestError(result.reason ?? result.status);
      return;
    }
    const update = await client.query(`
      UPDATE report_grants SET used = used + 1 WHERE id = $1 AND used < budget
        AND NOT revoked AND deadline > extract(epoch FROM clock_timestamp())
    `, [grant.id]);
    if (update.rowCount !== 1) throw new RequestError("receipt_exhausted");
  }

  // customer is the trusted authenticated principal supplied by the host.
  async function submitReport(customer, grantId, { retryKey, topic, receipt }) {
    const normalized = typeof topic === "string" ? topic.trim() : "";
    if (typeof retryKey !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(retryKey)
      || !normalized || normalized.length > (prepareReport ? 16_384 : 200) || normalized.includes("\0")) {
      throw new RequestError("invalid_request");
    }
    const prepared = prepareReport?.(normalized);
    const fingerprint = prepareReport ? createHash("sha256").update(normalized).digest("hex") : normalized;
    try {
      const { operation } = await admitPostgresOperation({
        connect: () => pool.connect(),
        fingerprint,
        lockGrant: (client) => findGrant(client, customer, grantId, true),
        async findOperation(client, grant) {
          const { rows: [job] } = await client.query(`
            SELECT id, topic, result FROM report_jobs WHERE grant_id = $1 AND retry_key = $2
          `, [grant.id, retryKey]);
          if (!job) return null;
          if (grant.deadline + RETRIEVAL_SECONDS <= now()) throw new RequestError("not_found");
          return { fingerprint: job.topic, operation: { id: job.id, result: job.result } };
        },
        async consume(client, grant) {
          if (grant.is_revoked) throw new RequestError("receipt_revoked");
          if (grant.deadline <= now()) throw new RequestError("receipt_expired");
          await consume(client, grant, receipt);
        },
        async insertOperation(client, grant) {
          const id = randomUUID();
          await client.query(`
            INSERT INTO report_jobs (id, grant_id, retry_key, topic, result) VALUES ($1,$2,$3,$4,$5)
          `, [id, grant.id, retryKey, fingerprint, prepared ?? null]);
          return { id, result: prepared ?? null };
        },
      });
      return operation;
    } catch (error) {
      if (error instanceof PostgresOperationConflictError) throw new RequestError("retry_conflict");
      throw error;
    }
  }

  async function readReport(customer, grantId, jobId) {
    const grant = await findGrant(pool, customer, grantId);
    if (grant.deadline + RETRIEVAL_SECONDS <= now()) throw new RequestError("not_found");
    const { rows: [job] } = await pool.query(
      "SELECT id, result FROM report_jobs WHERE id = $1 AND grant_id = $2", [jobId, grant.id],
    );
    if (!job) throw new RequestError("not_found");
    return job;
  }

  async function completeReport() {
    // The fixture computes its result inside PostgreSQL. It performs no external work.
    const { rows: [job] } = await pool.query(`
      WITH pending AS (
        SELECT j.id FROM report_jobs j JOIN report_grants g ON g.id = j.grant_id
        WHERE j.result IS NULL AND g.mode = $1 AND g.merchant = $2 AND g.network = $3
        ORDER BY j.id FOR UPDATE OF j SKIP LOCKED LIMIT 1
      )
      UPDATE report_jobs j SET result = 'Report for: ' || j.topic
      FROM pending WHERE j.id = pending.id RETURNING j.id, j.result
    `, [mode, merchant, network]);
    return job ?? null;
  }

  return { acceptPayment, recoverPurchase, recoverGrant, submitReport, readReport, completeReport };
}
