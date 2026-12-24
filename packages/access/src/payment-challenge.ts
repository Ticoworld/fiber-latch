export type PaymentChallengeScheme = "fiber" | "custom";
export interface PaymentChallenge {
  readonly scheme: PaymentChallengeScheme; readonly amount: string; readonly asset: string;
  readonly network: string; readonly recipient: string; readonly resource: string;
  readonly intent_id: string; readonly expires_at: number; readonly payment_reference?: string;
}
export interface PaymentChallengeInput extends PaymentChallenge {}
function nonEmpty(value: unknown): value is string { return typeof value === "string" && value.trim().length > 0; }
/** Build a provider-neutral HTTP 402 quote. It is not payment proof. */
export function buildPaymentChallenge(input: PaymentChallengeInput): PaymentChallenge {
  if (!input || !["fiber", "custom"].includes(input.scheme) || !nonEmpty(input.amount)
    || !/^[1-9][0-9]*$/.test(input.amount) || !nonEmpty(input.asset) || !nonEmpty(input.network)
    || !nonEmpty(input.recipient) || !nonEmpty(input.resource) || !nonEmpty(input.intent_id)
    || !Number.isSafeInteger(input.expires_at) || input.expires_at <= 0
    || (input.payment_reference !== undefined && !nonEmpty(input.payment_reference))) {
    throw new TypeError("Invalid payment challenge.");
  }
  const { scheme, amount, asset, network, recipient, resource, intent_id, expires_at, payment_reference } = input;
  return Object.freeze({ scheme, amount, asset, network, recipient, resource, intent_id, expires_at,
    ...(payment_reference === undefined ? {} : { payment_reference }) });
}
export function paymentRequiredResponse(challenge: PaymentChallenge): {
  readonly status: 402; readonly headers: Readonly<Record<string, string>>; readonly body: PaymentChallenge;
} {
  const canonical = buildPaymentChallenge(challenge);
  return Object.freeze({ status: 402 as const,
    headers: Object.freeze({ "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
      "www-authenticate": `${canonical.scheme} realm="${encodeURIComponent(canonical.resource)}", intent="${encodeURIComponent(canonical.intent_id)}"` }),
    body: canonical });
}
