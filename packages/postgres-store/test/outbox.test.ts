import { describe, expect, it } from "vitest";
import {
  claimPostgresOutboxOperation,
  completePostgresOutboxOperation,
  retryPostgresOutboxOperation,
} from "../src/index.js";

describe("PostgreSQL outbox lifecycle", () => {
  it("claims, retries, and completes through guarded statements", async () => {
    const calls: { sql: string; parameters: readonly (string | number | null)[] }[] = [];
    const query = async (sql: string, parameters: readonly (string | number | null)[]) => {
      calls.push({ sql, parameters });
      if (sql.includes("RETURNING operation.operation_id")) {
        return { rows: [{ operation_id: "op-1", operation_key: "purchase-1", payload: { job: 1 }, attempts: 1 }] };
      }
      return { rows: [{ operation_id: "op-1" }] };
    };

    const claimed = await claimPostgresOutboxOperation(query, { worker_id: "worker-a", lease_seconds: 30 });
    expect(claimed).toEqual({ operation_id: "op-1", operation_key: "purchase-1", payload: { job: 1 }, attempts: 1 });
    expect(await retryPostgresOutboxOperation(query, {
      operation_id: "op-1", worker_id: "worker-a", attempts: 1, delay_seconds: 5, error: "temporary",
    })).toBe(true);
    expect(await completePostgresOutboxOperation(query, { operation_id: "op-1", worker_id: "worker-a", attempts: 1 })).toBe(true);
    expect(calls).toHaveLength(3);
    expect(calls[1]?.parameters).toEqual(["op-1", "worker-a", 5, "temporary", 1]);
  });

  it("returns no claim when PostgreSQL found no available row", async () => {
    const query = async () => ({ rows: [] });
    await expect(claimPostgresOutboxOperation(query, { worker_id: "worker-a", lease_seconds: 30 })).resolves.toBeNull();
  });

  it("rejects invalid lease and retry configuration", async () => {
    const query = async () => ({ rows: [] });
    await expect(claimPostgresOutboxOperation(query, { worker_id: "", lease_seconds: 1 })).rejects.toThrow();
    await expect(retryPostgresOutboxOperation(query, {
      operation_id: "op", worker_id: "worker", attempts: 1, delay_seconds: -1, error: "x",
    })).rejects.toThrow();
  });
});
