# FL05 Fiber payment and fulfillment

The paid-reports operator CLI polls the merchant's Fiber node and reconciles a prebound order. When the exact invoice is `Paid`, it creates or returns the existing grant. Job submission uses the same transaction as the credit debit. Retry with the same job key and topic to recover the committed job and its saved result.

## Testnet quickstart

Use Node 22.12 or later, an empty dedicated PostgreSQL database and a merchant-controlled Fiber RPC endpoint. The evidence below uses Fiber 0.9.0-rc3 and native CKB. Use loopback RPC or trusted HTTPS. The operator supplies a profile and order record. Keep those files, the signing key and database credentials outside Git.

```sh
npm ci
npm run build:access
npm run build --workspace @fiberlatch/postgres-store
node examples/paid-reports/fiber-cli.mjs key reports-testnet > /private/reports-testnet.jwk
```

| Setting | Value |
|---|---|
| `FIBER_RPC_URL` | Merchant node JSON-RPC URL |
| `FL05_PROFILE` | JSON file with `network`, `genesis`, `merchant` and `version`. Pin the expected CKB genesis hash, compressed public key and version independently of the RPC connection. Use `testnet` or `mainnet`. |
| `FL05_ORDER` | Merchant-owned JSON file with `purchase`, `lineItem`, `customer`, `network`, `merchant`, `provider` set to `fiber`, `asset` set to `CKB`, `invoice` address, `payment` hash, `amount` as a decimal shannon string, integer `deadline` in Unix seconds and integer `budget`. |
| `FL05_DATABASE_URL` | Dedicated deployment database URL |
| `FL05_KEY` | Private signing JWK file created above |

Use the merchant node to create a fixed-amount invoice and persist the binding before handing the invoice to the payer. If invoice creation ends with an uncertain result, inspect the merchant's order and node records before creating another invoice. The CLI takes the persisted order as trusted input. In a service integration, load that order from merchant storage and authenticate the purchaser independently. [Fiber invoice guide](https://www.fiber.world/docs/concept/payments/invoice-guide)

```sh
node examples/paid-reports/fiber-cli.mjs install
node examples/paid-reports/fiber-cli.mjs reconcile
# Pay the bound invoice from a separate testnet payer.
node examples/paid-reports/fiber-cli.mjs reconcile
node examples/paid-reports/fiber-cli.mjs status
node examples/paid-reports/fiber-cli.mjs submit example-key weather
node examples/paid-reports/fiber-cli.mjs work
node examples/paid-reports/fiber-cli.mjs submit example-key weather
```

Re-run `reconcile` when notification delivery is interrupted. It checks chain, node identity and version, invoice address and hash, currency, native asset, exact amount, payee, and final status. RPC or binding errors fail closed. Use a distinct node, database and signing key per network. The same source accepts both profile types and derives different receipt issuer and audience values. The database binds to the deployment's network, genesis, merchant and key. The operator demonstration uses one order at a time and deterministic report content.

When connecting two operator-controlled nodes, persist the complete Fiber multiaddress including `/p2p/<peer-id>`. A bare `/ip4/<address>/tcp/8228` connection can appear connected while Fiber cannot save the peer identity for route gossip. The resulting channel may reach `ChannelReady` while a payment dry-run reports zero outbound liquidity.

## Recorded testnet evidence

On 17 December 2026, separate merchant and payer Fiber 0.9.0-rc3 processes connected on CKB testnet. A fresh fixed-amount invoice first returned `awaiting_paid_invoice`. A direct-channel dry run quoted no fee. A single 1 CKB testnet payment reported payer `Success` and merchant `Paid`. Payment hash `0xb99f413375771d867daa00009ab28c73a267cf675d7cbbee6c5c2e8ee437f38e`.

Two independent reconciliation processes returned the same grant ID. Three report operations completed. A fresh CLI process retried the third operation and returned the original job and result, which also matched a lookup by job ID. A distinct fourth operation was rejected and the remaining allowance was zero. The run used source builds of Access 0.1.2 and PostgreSQL Store 0.1.1 with the FL04 helper and PostgreSQL 18.3.

The operator run reused a funded testnet channel from stopped FiberFlow nodes and started working copies of the data. Those copies now contain the latest channel state. Earlier copies predate this payment.

## Release and distribution status

The source release candidates are Access 0.1.2 and PostgreSQL Store 0.2.0. The public registry remains at Access 0.1.1 and PostgreSQL Store 0.1.0. PR #5 merged both Trusted Publishing definitions with their publish jobs disabled. npm package-owner access is needed to confirm both publisher records before activating the release workflows. [Publishing PR](https://github.com/Ticoworld/fiber-latch/pull/5) · [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers)

The standalone FiberGate example at `bc214a4` passed 21 tests on Node 22.14.0 and PostgreSQL 18.3, including its signed-webhook fixture, duplicate delivery, interrupted fulfillment transaction and reload. Public distribution and live FiberGate settlement remain pending. [Standalone FiberGate repository](https://github.com/Ticoworld/fiberlatch-fibergate-paid-content)
