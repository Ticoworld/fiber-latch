import { describe, expect, it } from "vitest";
import { buildPaymentChallenge, paymentRequiredResponse } from "../src/index.js";
const challenge = { scheme: "fiber" as const, amount: "1000", asset: "CKB", network: "testnet",
  recipient: "fiber-recipient", resource: "api/report", intent_id: "intent-1", expires_at: 2_000_000_000 };
describe("provider-neutral HTTP 402 challenge", () => {
  it("builds a stable quote and response envelope", () => {
    const result = paymentRequiredResponse(buildPaymentChallenge(challenge));
    expect(result.status).toBe(402); expect(result.headers["www-authenticate"]).toContain("fiber");
    expect(result.body).toEqual(challenge);
  });
  it.each([{ ...challenge, amount: "1.5" }, { ...challenge, expires_at: 0 }, { ...challenge, recipient: "" }])
    ("rejects malformed quote %#", (invalid) => { expect(() => buildPaymentChallenge(invalid)).toThrow(); });

  it("encodes header parameters and only exposes fields in the quote contract", () => {
    const input = { ...challenge, resource: 'reports"\r\nX-Injected: value', privateNote: "internal" };
    const result = paymentRequiredResponse(input);
    expect(result.headers["www-authenticate"]).toContain('realm="reports%22%0D%0AX-Injected%3A%20value"');
    expect(result.body).not.toHaveProperty("privateNote");
  });
});
