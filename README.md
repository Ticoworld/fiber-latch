# FiberLatch

FiberLatch helps a Node.js app turn a trusted payment or permission decision
into a signed receipt for limited access to a protected resource. Its reusable
package, `@fiberlatch/access`, creates and checks receipts while your app keeps
control of payment trust, storage, and the final decision to serve the
resource.

Your app verifies payment and binds it to the authenticated buyer and order
before issuing access. A receipt is authorization to use a resource, not proof
of payment.

## Start here with three uses

Use Node.js 22.12 or later and an empty local PostgreSQL database. From your
Node.js project, install the published packages and the PostgreSQL driver:

```sh
npm install @fiberlatch/access@0.2.0 @fiberlatch/postgres-store@0.3.0 pg
```

Save [three-uses.mjs](examples/paid-reports/three-uses.mjs) as `three-uses.mjs`
in that project. Set `DATABASE_URL` to the empty local database and run
`node three-uses.mjs`. No server, wallet, or Fiber node is required. The demo
uses a verified-order fixture and rolls back its schema and writes. It checks
duplicate issuance, the wrong buyer, three allowed uses, and a denied fourth.

In your app, apply the package schema through your migrations. Replace the
fixture with your verified order, and supply durable signing keys. For paid
access, verify settlement with your provider and match the merchant, network,
asset, amount, order and purchaser. Uniquely assign the verified payment to the
intended order before issuing. At redemption, use the authenticated user and
trusted order and resource data. Serve only when the result is `success`. See the
[integration responsibilities](#responsibility-boundary) below.

## Do you need receipts?

If one application authenticates every request and already has an entitlement
row in PostgreSQL, start with an atomic counter. For example, given an existing
row with three uses:

```sql
UPDATE entitlements
SET remaining = remaining - 1
WHERE id = $1 AND buyer_id = $2 AND resource_id = $3
  AND remaining > 0 AND revoked_at IS NULL AND expires_at > clock_timestamp()
RETURNING remaining;
```

Bind the values from trusted request and application context. One returned row
admits one use, including the use that leaves zero. The host still needs
create-once issuance and must handle failures or retries after a debit.

FiberLatch is useful when a client needs to present a signed grant later,
especially across service boundaries where the original order need not travel
with the request. The packages standardize issuer, audience, buyer, resource and
policy checks, typed denials, and atomic use recording. Signing keys and stored
receipt authority add work. Durable result recovery is a separate choice and
can be built around a plain SQL counter as well.

The historical Fastify/Prisma service under `src/` is **not approved for
operational paid-resource authorization**. Its payment-status lookup does not
establish payment-to-purchase ownership, expected amount/asset, or intended
resource binding. Its network server is retired; the code remains for historical
tests and in-process demonstrations. This is separate from the maintained npm
packages. See the [legacy service status](docs/legacy-service-status.md).

## Install

```sh
npm install @fiberlatch/access
```

The package supports Node.js `>=22.12.0`. It is native ESM, with supported
CommonJS package-root usage through Node's `require(esm)` behavior. There is no
browser runtime.

Access 0.2.0 adds idempotent issuance, payment quotes and variable-unit accounting.
PostgreSQL Store 0.3.0 adds durable usage debits and worker leases for recoverable
delivery.

```sh
npm install @fiberlatch/access@0.2.0 @fiberlatch/postgres-store@0.3.0
```

See the [PostgreSQL store guide](packages/postgres-store/README.md) for schema
setup and [testnet qualification](docs/lifecycle-testnet.md) for the integrated
example and a reproducible run.

## Why use FiberLatch?

Use FiberLatch when your app needs to give limited access after it has already
trusted a payment or another business decision, such as:

- a paid API or private service
- a paid article, file, or download
- access to a course or module
- one-time or limited-use access

It handles the signed receipt, checks that the receipt matches the expected
user and resource, returns clear allow-or-deny results, and gives your app a
safe store boundary for recording use. Your app still owns payment
verification, trusted storage, revocation, and the final serve-or-deny
decision.

## 60-second model

```text
your app decides access should be granted
            |
            v
create and sign receipt
            |
            v
client presents receipt later
            |
            v
check receipt and expected user/resource/rules
            |
            v
your app records one use safely, then serves or denies the resource
```

FiberLatch Access does not decide whether payment happened. The host makes
that decision before issuance and keeps the final serve-or-deny decision.

## Package preview

The package-root API is framework-independent:

```js
import {
  buildAccessReceiptClaims,
  createAccessReceiptSigner,
  createAccessReceiptVerifier,
  redeemAccessReceipt,
} from "@fiberlatch/access";
```

The normal flow is to build receipt claims after your app trusts a payment or
permission decision, sign them with a trusted Ed25519 key, then check the
receipt against trusted request context and record its use in your app's store.

See the [FiberLatch Access package guide](packages/access/README.md) for the
complete issuance, redemption, error, store, and CommonJS documentation.
It also explains [idempotent entitlement issuance and receipt retrieval](packages/access/README.md#idempotent-entitlement-issuance)
and walks through [one purchase granting three API uses](packages/access/README.md#worked-lifecycle-one-purchase-three-api-uses).

## What FiberLatch Access provides

- Access-receipt claim validation
- Ed25519 receipt signing and verification
- Checks that a receipt matches the trusted subject, resource, policy, and
  intent context
- Safe use recording through your app's atomic `AccessReceiptStore`
- Typed success, denial, and fail-closed system results

## Responsibility boundary

FiberLatch Access owns the receipt boundary. The host owns the surrounding
business and persistence decisions, including payment trust, authentication,
identity, entitlement creation, business policy, receipt delivery, database
connections, transactions, retries, and the final protected action.

Before signing a paid-access receipt, the host must authenticate the purchaser,
validate the trusted payment's amount, asset and intended purchase, and bind it
to the subject, resource, policy and one durable entitlement. A client-supplied
payment reference or a paid status alone is insufficient.

| FiberLatch Access | Host application |
| --- | --- |
| Receipt claim validation | Payment or business verification |
| Ed25519 signing and verification | Subject and identity decisions |
| Receipt matching against trusted context | Resource, policy, and intent meaning |
| Redemption result boundary | Trusted key configuration |
| Store command/result boundary | Storage, revocation, and redemption counts |
| Fail-closed redemption result mapping | Final resource access decision |

`payment_ref` is a reference that can link a receipt to a payment record, not
payment proof. The core package does not perform payment verification, call Fiber
RPC during normal verification or redemption, persist receipts, revoke
receipts, or own database operation. The core remains persistence-neutral;
an optional PostgreSQL `AccessReceiptStore` implementation is available as
`@fiberlatch/postgres-store`. It enforces persisted authority, revocation,
validity, and bounded consumption while the host keeps the responsibilities above.

## Runnable example

The [paid-resource example](examples/paid-resource) demonstrates the native
HTTP integration for a single use. It uses server-side demo data for a payment
the app already trusts, receipt issuance, a protected-resource request, first-use
success, replay denial, and the single-process atomic consume behavior of its
demonstration store.

The example is intentionally honest: its payment fixture is not a real Fiber
payment, and its in-memory store is not distributed replay protection.

## Runtime and limitations

- Node.js `>=22.12.0`
- Native ESM, with supported package-root CommonJS usage on compatible Node
  versions
- No browser runtime
- No payment verification inside `@fiberlatch/access`
- No normal-redemption Fiber RPC call
- Persistence-neutral core; optional PostgreSQL store for bounded consumption
- Distributed bounded consumption requires authoritative PostgreSQL state or
  another host-provided atomic store; the example's in-memory store is local only
- No production-readiness or mainnet-readiness claim
- No formal security-audit claim

## Development

The repository also contains the historical FiberLatch backend and the
reusable access package. From a fresh checkout, the focused development path
is:

```sh
npm ci
npm run prisma:generate
npm test
npm run build
npm run verify:access:package
npm run verify:access:example
```

The root `npm run dev` and `npm start` intentionally refuse server startup.
The historical app also refuses network listening when imported directly;
there is no environment flag to enable it. Existing backend tests and demos
use in-process injection. Retirement does not add the missing authorization
checks or make the retained service logic safe to embed operationally.

Package adopters should use npm. Contributors can inspect the package source
under `packages/access/src`, its tests under `packages/access/test`, and the
integration example under `examples/paid-resource`.

Report product bugs or documentation issues through
[GitHub Issues](https://github.com/Ticoworld/fiber-latch/issues).

## Project history

Project and delivery records are available for reviewers and contributors.
They are not required to install or use the package.

- [Approved proposal](https://talk.nervos.org/t/dis-fiberlatch-access-open-source-access-control-for-fiber-payments/10414)
- [Weeks 1-2 public update](https://talk.nervos.org/t/dis-fiberlatch-access-open-source-access-control-for-fiber-payments/10414/4?u=ticoworld)
- [Weeks 3-4 public update](https://talk.nervos.org/t/dis-fiberlatch-access-open-source-access-control-for-fiber-payments/10414/5?u=ticoworld)
- [Package verification guide](docs/fiberlatch-access-verification.md)
- [FL03 and FL04 recovery benchmarks and reproduction](docs/fl03-fl04-recovery.md)
- [FL06 production qualification](docs/fl06-production-qualification.md)
- [Deployment roadmap and no-spend FL07 plan](docs/roadmap.md)
- [FL07 mainnet deployment plan](docs/fl07-mainnet-deployment-plan.md)
- [Final/pre-final delivery report](docs/fiberlatch-access-final-report.md)
- [Grant ledger](docs/fiberlatch-access-grant-ledger.md)
- [Access specifications](docs/fiberlatch-access-scope.md)

## License

ISC. See [LICENSE](LICENSE).
