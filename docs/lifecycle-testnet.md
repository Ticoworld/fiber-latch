# Qualify the FiberLatch paid lifecycle on CKB testnet

Use Node.js 22.12 or later, a disposable local PostgreSQL database, and two
fresh Fiber 0.10.1 nodes. The runner creates and pays one 1 CKB testnet invoice,
then leaves the resulting database rows available for inspection.

1. Download the [Fiber 0.10.1 release](https://github.com/nervosnetwork/fiber/releases/tag/v0.10.1).
   Follow the [two-node guide](https://www.fiber.world/docs/quick-start/basic-transfer)
   to create independent CKB keys, node stores, and passwords. Start from the
   release testnet config. Bind RPC and P2P to loopback on distinct ports. This
   run used RPC ports 18227 and 18237, P2P ports 18228 and 18238, and
   `https://testnet.ckb.dev/` for CKB RPC.
2. Request the faucet's smallest allotment for each fresh `ckt1` address and
   wait for both funding outputs to be committed. Get the addresses from the
   CKB key setup or from `ckb-cli util key-info --lock-arg` using each node's
   `node_info.default_funding_lock_script.args`. [Nervos Pudge Faucet](https://faucet.nervos.org/)
3. Connect the payer to the merchant with `connect_peer`. On first contact,
   use the merchant pubkey, loopback P2P address and `save: false`. Read the
   negotiated `/p2p/<peer-id>` suffix from `list_peers` and persist the full
   listening multiaddresses in both directions. Open a private channel from
   the payer with `funding_amount: "0xba43b7400"` (500 CKB) and `public: false`.
   The merchant can use the release's auto-accept policy. Wait until both
   `list_channels` results report `ChannelReady` and the payer has outbound
   balance. [Fiber 0.10.1 RPC reference](https://github.com/nervosnetwork/fiber/blob/v0.10.1/crates/fiber-lib/src/rpc/README.md)
4. Create an empty local PostgreSQL database and run the example. Use an
   explicit local connection string and a fresh database for each run.

```sh
npm ci
npm run build:access
npm run build --workspace @fiberlatch/postgres-store
export FL_TESTNET_PAYER_RPC=http://127.0.0.1:18227
export FL_TESTNET_MERCHANT_RPC=http://127.0.0.1:18237
export FL_TESTNET_DATABASE_URL=postgres://localhost-user:password@127.0.0.1:5432/fiberlatch_test
node examples/paid-reports/qualify-testnet.mjs
```

The runner pins both nodes to the CKB testnet genesis and Fiber version. It
checks the merchant order before accepting settlement, races duplicate issuance,
verifies the signed receipt, submits two priced operations, and recovers the
original result reference by retry key. It verifies that changed retries and
over-budget operations fail, and that an expired lease can be reclaimed under
the same worker ID while the old attempt cannot complete or retry.

The runner uses a local test customer and an ephemeral signing key. Its database
stands in for worker delivery. Integrations own authentication, durable signing
keys, the order store and idempotent side effects.

## Recorded run

On 24 December 2026, two fresh native Fiber 0.10.1 nodes on public CKB testnet
opened private channel
`0xc7a47b1d3c4b3feff20df376b8c592d074240a3ff8b0567ec31c1dfe6af41a62`.
The payer reported `Success` and the merchant reported `Paid` for payment
`0xbeab17fbb2feed512645ab12e17a5fa7b5451260305b55a2d5bb575f36549b90`.
The run used PostgreSQL 18.3, debited exactly five units across two completed
operations, recovered the existing operation after retry, and verified same-worker
lease fencing. The packages were qualified as integration libraries on testnet.
