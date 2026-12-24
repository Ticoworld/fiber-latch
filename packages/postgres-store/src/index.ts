import type {
  AccessReceiptConsumeCommand,
  AccessReceiptConsumeResult,
  AccessReceiptStore,
} from "@fiberlatch/access";

/** One parameterized statement on a host-owned pool or transaction client. */
export type PostgresQueryExecutor = (
  sql: string,
  parameters: readonly (string | number | null)[],
) => Promise<{ readonly rows: readonly unknown[] }>;

export interface PostgresOutboxOperation {
  readonly operation_id: string;
  readonly operation_key: string;
  readonly payload: unknown;
  readonly attempts: number;
}

export type PostgresUsageDebitResult =
  | { readonly status: "accepted"; readonly consumed: number; readonly remaining: number }
  | { readonly status: "denied"; readonly reason: "missing" | "expired" | "exhausted" | "invalid" };

/** Atomically debit variable units from a durable usage grant. */
export async function consumePostgresUsage(
  query: PostgresQueryExecutor,
  input: { readonly grant_id: string; readonly requested_units: number; readonly current_time: number },
): Promise<PostgresUsageDebitResult> {
  if (!input.grant_id || !Number.isSafeInteger(input.requested_units) || input.requested_units <= 0
    || !Number.isSafeInteger(input.current_time) || input.current_time < 0) return { status: "denied", reason: "invalid" };
  const result = await query(`
WITH locked AS MATERIALIZED (
  SELECT * FROM public.usage_grants WHERE grant_id = $1::text FOR UPDATE
), decision AS MATERIALIZED (
  SELECT grant_id, CASE
    WHEN expires_at <= $3::bigint OR expires_at <= floor(extract(epoch FROM clock_timestamp())) THEN 'expired'
    WHEN consumed_units + $2::bigint > allowance_units THEN 'exhausted'
    ELSE 'admit' END AS outcome
  FROM locked
), updated AS (
  UPDATE public.usage_grants AS g SET consumed_units = g.consumed_units + $2::bigint
  FROM decision WHERE g.grant_id = decision.grant_id AND decision.outcome = 'admit'
  RETURNING g.grant_id, g.consumed_units, g.allowance_units
)
SELECT CASE WHEN updated.grant_id IS NOT NULL THEN 'accepted' ELSE coalesce(decision.outcome, 'missing') END AS status,
  updated.consumed_units::text AS consumed, (updated.allowance_units - updated.consumed_units)::text AS remaining
FROM (SELECT 1) AS singleton LEFT JOIN decision ON true LEFT JOIN updated ON true`,
    [input.grant_id, input.requested_units, input.current_time]);
  const row = result.rows[0] as Record<string, unknown> | undefined;
  if (row?.status === "accepted" && typeof row.consumed === "string" && typeof row.remaining === "string") {
    const consumed = Number(row.consumed);
    const remaining = Number(row.remaining);
    if (Number.isSafeInteger(consumed) && Number.isSafeInteger(remaining)) return { status: "accepted", consumed, remaining };
  }
  if (row?.status === "expired" || row?.status === "exhausted" || row?.status === "missing") return { status: "denied", reason: row.status };
  throw new Error("Invalid usage debit result.");
}

function outboxRow(row: unknown): PostgresOutboxOperation | null {
  if (typeof row !== "object" || row === null) return null;
  const value = row as Record<string, unknown>;
  if (typeof value.operation_id !== "string" || typeof value.operation_key !== "string"
    || typeof value.attempts !== "number" || !Number.isSafeInteger(value.attempts)) return null;
  return { operation_id: value.operation_id, operation_key: value.operation_key,
    payload: value.payload, attempts: value.attempts };
}

/** Claim one pending or expired leased operation. The statement is atomic and uses SKIP LOCKED. */
export async function claimPostgresOutboxOperation(
  query: PostgresQueryExecutor,
  input: { readonly worker_id: string; readonly lease_seconds: number },
): Promise<PostgresOutboxOperation | null> {
  if (!input.worker_id || !Number.isSafeInteger(input.lease_seconds)
    || input.lease_seconds <= 0 || input.lease_seconds > 2147483647) {
    throw new TypeError("Invalid outbox claim configuration.");
  }
  const result = await query(`
WITH candidate AS (
  SELECT operation_id FROM public.operation_outbox
  WHERE (status = 'pending' AND available_at <= clock_timestamp())
     OR (status = 'processing' AND lease_until <= clock_timestamp())
  ORDER BY available_at, operation_id
  FOR UPDATE SKIP LOCKED LIMIT 1
)
UPDATE public.operation_outbox AS operation
SET status = 'processing', worker_id = $1::text,
    attempts = operation.attempts + 1,
    lease_until = clock_timestamp() + make_interval(secs => $2::integer)
FROM candidate WHERE operation.operation_id = candidate.operation_id
RETURNING operation.operation_id, operation.operation_key, operation.payload, operation.attempts`,
    [input.worker_id, input.lease_seconds]);
  if (result.rows.length === 0) return null;
  const operation = outboxRow(result.rows[0]);
  if (!operation) throw new Error("Invalid outbox claim result.");
  return operation;
}

/** Mark a claimed operation complete. A stale worker cannot complete a reclaimed lease. */
export async function completePostgresOutboxOperation(
  query: PostgresQueryExecutor,
  input: { readonly operation_id: string; readonly worker_id: string; readonly attempts: number },
): Promise<boolean> {
  const result = await query(`UPDATE public.operation_outbox SET status = 'completed',
    completed_at = clock_timestamp(), lease_until = NULL
    WHERE operation_id = $1::text AND status = 'processing' AND worker_id = $2::text
      AND attempts = $3::integer AND lease_until > clock_timestamp()
    RETURNING operation_id`,
    [input.operation_id, input.worker_id, input.attempts]);
  return result.rows.length === 1;
}

/** Return a failed operation to the queue with bounded caller-selected backoff. */
export async function retryPostgresOutboxOperation(
  query: PostgresQueryExecutor,
  input: { readonly operation_id: string; readonly worker_id: string; readonly attempts: number; readonly delay_seconds: number; readonly error: string },
): Promise<boolean> {
  if (!Number.isSafeInteger(input.delay_seconds) || input.delay_seconds < 0 || input.delay_seconds > 2147483647) {
    throw new TypeError("Invalid outbox retry delay.");
  }
  const result = await query(`UPDATE public.operation_outbox SET status = 'pending',
    available_at = clock_timestamp() + make_interval(secs => $3::integer),
    lease_until = NULL, last_error = $4::text
    WHERE operation_id = $1::text AND status = 'processing' AND worker_id = $2::text
      AND attempts = $5::integer AND lease_until > clock_timestamp()
    RETURNING operation_id`,
    [input.operation_id, input.worker_id, input.delay_seconds, input.error, input.attempts]);
  return result.rows.length === 1;
}

export interface PostgresOperationClient {
  query(sql: string): Promise<{ readonly command: string }>;
  release(destroy?: boolean): void;
}

export interface PostgresOperationAdmission<Client extends PostgresOperationClient, Grant, Operation> {
  readonly connect: () => Promise<Client>;
  readonly fingerprint: string;
  /** Authorize the principal and acquire a stable lock for this grant and all competing uses. */
  readonly lockGrant: (client: NoInfer<Client>) => Promise<Grant>;
  /** Read the scoped retry key and enforce the host's replay policy after acquiring the lock. */
  readonly findOperation: (
    client: NoInfer<Client>, grant: NoInfer<Grant>,
  ) => Promise<{ readonly fingerprint: string; readonly operation: Operation } | null>;
  /** Enforce new-work policy and debit, or throw. */
  readonly consume: (client: NoInfer<Client>, grant: NoInfer<Grant>) => Promise<void>;
  /** Insert the durable operation with its scoped retry key and fingerprint, or throw. */
  readonly insertOperation: (client: NoInfer<Client>, grant: NoInfer<Grant>) => Promise<Operation>;
}

export class PostgresOperationConflictError extends Error {
  constructor() {
    super("The retry key was already used with different inputs.");
    this.name = "PostgresOperationConflictError";
  }
}

export class PostgresOperationCommitUnknownError extends Error {
  constructor(cause: unknown) {
    super("Operation commit outcome is unknown. Recover using the original retry key.", { cause });
    this.name = "PostgresOperationCommitUnknownError";
  }
}

/** Atomically debit and persist a new operation, or recover an authorized matching retry. */
export async function admitPostgresOperation<Client extends PostgresOperationClient, Grant, Operation>(
  input: PostgresOperationAdmission<Client, Grant, Operation>,
): Promise<{ readonly status: "created" | "replayed"; readonly operation: Operation }> {
  const client = await input.connect();
  let reusable = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    let result: { status: "created" | "replayed"; operation: Operation };
    try {
      const grant = await input.lockGrant(client);
      const existing = await input.findOperation(client, grant);
      if (existing) {
        if (existing.fingerprint !== input.fingerprint) throw new PostgresOperationConflictError();
        result = { status: "replayed", operation: existing.operation };
      } else {
        await input.consume(client, grant);
        result = { status: "created", operation: await input.insertOperation(client, grant) };
      }
    } catch (error) {
      try {
        reusable = (await client.query("ROLLBACK")).command === "ROLLBACK";
      } catch {
        // Discard the connection while preserving the original error.
      }
      throw error;
    }

    let command: string;
    try {
      ({ command } = await client.query("COMMIT"));
    } catch (cause) {
      throw new PostgresOperationCommitUnknownError(cause);
    }
    if (command !== "COMMIT") throw new Error("PostgreSQL did not commit the operation.");
    reusable = true;
    return result;
  } finally {
    client.release(!reusable);
  }
}

// MATERIALIZED forces the row lock before the decision's wall-clock checks.
// The lock and guarded update belong to ONE statement/host transaction.
const consumeSql = `
WITH locked AS MATERIALIZED (
  SELECT * FROM public.access_receipts WHERE jti = $1::text FOR UPDATE
), decision AS MATERIALIZED (
  SELECT jti, CASE
    WHEN iss <> $2::text OR sub <> $3::text OR aud <> $4::text
      OR intent_id <> $5::text OR resource_id <> $6::text OR policy_id <> $7::text
      OR grant_type <> $8::text OR max_redemptions <> $9::bigint OR exp <> $10::bigint
      OR ($12::bigint IS NOT NULL AND max_redemptions <> $12::bigint)
      THEN 'authority_mismatch'
    WHEN revoked_at IS NOT NULL THEN 'receipt_revoked'
    WHEN exp <= $11::bigint OR exp <= floor(extract(epoch FROM clock_timestamp()))
      THEN 'receipt_expired'
    WHEN nbf > $11::bigint OR nbf > floor(extract(epoch FROM clock_timestamp()))
      THEN 'authority_mismatch'
    WHEN redemption_count >= max_redemptions THEN 'receipt_exhausted'
    ELSE 'admit'
  END AS outcome FROM locked
), consumed AS (
  UPDATE public.access_receipts AS receipt
  SET redemption_count = receipt.redemption_count + 1
  FROM decision
  WHERE receipt.jti = decision.jti AND decision.outcome = 'admit'
    AND receipt.redemption_count < receipt.max_redemptions
  RETURNING receipt.redemption_count = receipt.max_redemptions AS exhausted
)
SELECT CASE
  WHEN consumed.exhausted IS NOT NULL THEN 'consumed'
  WHEN decision.outcome = 'admit' THEN 'concurrency_conflict'
  ELSE coalesce(decision.outcome, 'receipt_missing')
END AS outcome, consumed.exhausted
FROM (SELECT 1) AS singleton
LEFT JOIN decision ON true
LEFT JOIN consumed ON true
`;

function validCommand(command: AccessReceiptConsumeCommand): boolean {
  const strings = [command.jti, command.iss, command.sub, command.aud,
    command.intent_id, command.resource_id, command.policy_id];
  return strings.every((value) => typeof value === "string" && value.length > 0)
    && Number.isSafeInteger(command.max_redemptions) && command.max_redemptions > 0
    && Number.isSafeInteger(command.exp)
    && Number.isSafeInteger(command.current_time) && command.current_time >= 0
    && (command.expected_max_redemptions === undefined
      || (Number.isSafeInteger(command.expected_max_redemptions) && command.expected_max_redemptions > 0))
    && ((command.grant_type === "single_redemption" && command.max_redemptions === 1)
      || (command.grant_type === "multi_redemption" && command.max_redemptions > 1));
}

/** No connections, migrations, transaction control, lifecycle operations or retries. */
export function createPostgresAccessReceiptStore(query: PostgresQueryExecutor): AccessReceiptStore {
  return {
    async consume(command): Promise<AccessReceiptConsumeResult> {
      try {
        if (!validCommand(command)) return { outcome: "system_failure" };
        const { rows } = await query(consumeSql, [
          command.jti, command.iss, command.sub, command.aud,
          command.intent_id, command.resource_id, command.policy_id, command.grant_type,
          command.max_redemptions, command.exp, command.current_time,
          command.expected_max_redemptions ?? null,
        ]);
        if (rows.length !== 1) return { outcome: "system_failure" };
        const row = rows[0];
        if (typeof row !== "object" || row === null) return { outcome: "system_failure" };
        const result = row as Record<string, unknown>;
        if (result.outcome === "consumed" && typeof result.exhausted === "boolean") {
          return { outcome: "consumed", exhausted: result.exhausted };
        }
        if (result.exhausted !== null) return { outcome: "system_failure" };
        switch (result.outcome) {
          case "receipt_missing":
          case "authority_mismatch":
          case "receipt_revoked":
          case "receipt_expired":
          case "receipt_exhausted":
          case "concurrency_conflict":
            return { outcome: result.outcome };
          default:
            return { outcome: "system_failure" };
        }
      } catch {
        // An error may follow an already-committed transition: never retry.
        return { outcome: "system_failure" };
      }
    },
  };
}
