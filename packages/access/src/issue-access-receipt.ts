import {
  buildAccessReceiptClaims,
  type AccessReceiptClaims,
  type BuildAccessReceiptClaimsInput,
} from "./receipt-claims.js";
import type { AccessReceiptSigner } from "./receipt-signer.js";

/**
 * Durable authority boundary for idempotent receipt issuance.
 * `createIfAbsent` must perform its uniqueness check and insert atomically and
 * must return the persisted winner when another delivery wins the race.
 */
export interface AccessReceiptEntitlementStore {
  readonly find: (key: string) => Promise<AccessReceiptClaims | null>;
  readonly createIfAbsent: (
    key: string,
    proposed: AccessReceiptClaims,
  ) => Promise<{ readonly created: boolean; readonly claims: AccessReceiptClaims }>;
}

export interface IssueAccessReceiptInput {
  readonly key: string;
  readonly proposed: BuildAccessReceiptClaimsInput;
  readonly signer: AccessReceiptSigner;
  readonly store: AccessReceiptEntitlementStore;
}

export type IssueAccessReceiptResult =
  | { readonly status: "created"; readonly claims: AccessReceiptClaims; readonly token: string }
  | { readonly status: "replayed"; readonly claims: AccessReceiptClaims; readonly token: string };

/** Find or atomically create one entitlement, then sign only persisted authority. */
export async function issueAccessReceipt(
  input: IssueAccessReceiptInput,
): Promise<IssueAccessReceiptResult> {
  if (
    typeof input.key !== "string" || input.key.length === 0 ||
    typeof input.signer !== "function" ||
    typeof input.store?.find !== "function" ||
    typeof input.store.createIfAbsent !== "function"
  ) {
    throw new TypeError("Invalid access receipt issuance configuration.");
  }

  const existing = await input.store.find(input.key);
  let claims: AccessReceiptClaims;
  let status: "created" | "replayed";

  if (existing !== null) {
    claims = buildAccessReceiptClaims(existing as unknown as BuildAccessReceiptClaimsInput);
    status = "replayed";
  } else {
    const proposed = buildAccessReceiptClaims(input.proposed);
    const persisted = await input.store.createIfAbsent(input.key, proposed);
    if (
      typeof persisted !== "object" || persisted === null ||
      typeof persisted.created !== "boolean"
    ) {
      throw new TypeError("Invalid persisted access receipt authority.");
    }
    claims = buildAccessReceiptClaims(
      persisted.claims as unknown as BuildAccessReceiptClaimsInput,
    );
    status = persisted.created ? "created" : "replayed";
  }

  return { status, claims, token: await input.signer(claims) };
}
