import { describe, expect, it, vi } from "vitest";

import {
  buildAccessReceiptClaims,
  issueAccessReceipt,
  type AccessReceiptClaims,
} from "../src/index.js";
import { validClaims } from "./test-helpers.js";

function store(initial: AccessReceiptClaims | null = null) {
  let current = initial;
  return {
    find: vi.fn(async () => current),
    createIfAbsent: vi.fn(async (_key: string, proposed: AccessReceiptClaims) => {
      if (current) return { created: false, claims: current };
      current = proposed;
      return { created: true, claims: proposed };
    }),
  };
}

describe("issueAccessReceipt", () => {
  it("creates once and signs the persisted authority", async () => {
    const persistence = store();
    const signer = vi.fn(async (claims: AccessReceiptClaims) => `token:${claims.jti}`);

    const result = await issueAccessReceipt({
      key: "purchase:one",
      proposed: validClaims(),
      signer,
      store: persistence,
    });

    expect(result.status).toBe("created");
    expect(result.token).toBe("token:jti_test_01");
    expect(persistence.createIfAbsent).toHaveBeenCalledOnce();
    expect(signer).toHaveBeenCalledWith(result.claims);
  });

  it("replays an existing entitlement without proposing or creating a new grant", async () => {
    const existing = buildAccessReceiptClaims(validClaims({ jti: "winner", max_redemptions: 3, grant_type: "multi_redemption" }));
    const persistence = store(existing);
    const proposed = validClaims({ jti: "loser", max_redemptions: 1 });

    const result = await issueAccessReceipt({
      key: "purchase:one",
      proposed,
      signer: async (claims) => claims.jti,
      store: persistence,
    });

    expect(result).toMatchObject({ status: "replayed", token: "winner", claims: existing });
    expect(persistence.createIfAbsent).not.toHaveBeenCalled();
  });

  it("uses the persisted race winner and never signs the losing proposal", async () => {
    const winner = buildAccessReceiptClaims(validClaims({ jti: "winner" }));
    const persistence = {
      find: vi.fn(async () => null),
      createIfAbsent: vi.fn(async () => ({ created: false, claims: winner })),
    };
    const signer = vi.fn(async (claims: AccessReceiptClaims) => claims.jti);

    const result = await issueAccessReceipt({
      key: "purchase:race",
      proposed: validClaims({ jti: "loser" }),
      signer,
      store: persistence,
    });

    expect(result).toMatchObject({ status: "replayed", token: "winner" });
    expect(signer).toHaveBeenCalledWith(winner);
  });

  it("fails closed on malformed persisted authority and does not sign it", async () => {
    const signer = vi.fn(async () => "should-not-sign");
    await expect(issueAccessReceipt({
      key: "purchase:bad",
      proposed: validClaims(),
      signer,
      store: {
        find: async () => null,
        createIfAbsent: async () => ({ created: true, claims: { jti: "bad" } as AccessReceiptClaims }),
      },
    })).rejects.toThrow();
    expect(signer).not.toHaveBeenCalled();
  });
});
