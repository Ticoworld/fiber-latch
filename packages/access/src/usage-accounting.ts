export interface UsageGrant {
  readonly grant_id: string;
  readonly subject: string;
  readonly resource_id: string;
  readonly unit: string;
  readonly allowance: number;
  readonly consumed: number;
  readonly expires_at: number;
}

export type UsageDebitResult =
  | { readonly status: "accepted"; readonly consumed: number; readonly remaining: number }
  | { readonly status: "denied"; readonly reason: "invalid_request" | "expired" | "exhausted" };

/** Evaluate a variable-unit debit. Persistence must apply this transition atomically. */
export function evaluateUsageDebit(
  grant: UsageGrant,
  requestedUnits: number,
  currentTime: number,
): UsageDebitResult {
  if (!Number.isSafeInteger(requestedUnits) || requestedUnits <= 0
    || !Number.isSafeInteger(currentTime) || currentTime < 0
    || !Number.isSafeInteger(grant.allowance) || grant.allowance <= 0
    || !Number.isSafeInteger(grant.consumed) || grant.consumed < 0
    || grant.consumed > grant.allowance || !Number.isSafeInteger(grant.expires_at)) {
    return { status: "denied", reason: "invalid_request" };
  }
  if (currentTime >= grant.expires_at) return { status: "denied", reason: "expired" };
  const remaining = grant.allowance - grant.consumed;
  if (requestedUnits > remaining) return { status: "denied", reason: "exhausted" };
  return { status: "accepted", consumed: grant.consumed + requestedUnits, remaining: remaining - requestedUnits };
}
