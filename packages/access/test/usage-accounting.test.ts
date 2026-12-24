import { describe, expect, it } from "vitest";
import { evaluateUsageDebit, type UsageGrant } from "../src/index.js";
const grant: UsageGrant = { grant_id: "g", subject: "s", resource_id: "r", unit: "tokens", allowance: 100, consumed: 40, expires_at: 1000 };
describe("variable usage accounting", () => {
  it("accepts a unit debit and reports the new balance", () => {
    expect(evaluateUsageDebit(grant, 25, 500)).toEqual({ status: "accepted", consumed: 65, remaining: 35 });
  });
  it("denies overage and expiry without changing state", () => {
    expect(evaluateUsageDebit(grant, 61, 500)).toEqual({ status: "denied", reason: "exhausted" });
    expect(evaluateUsageDebit(grant, 1, 1000)).toEqual({ status: "denied", reason: "expired" });
  });
});
