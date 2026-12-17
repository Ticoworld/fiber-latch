# FL03 recoverable paid reports

For actual settlement and the operator quickstart, see the [FL05 Fiber testnet guide](../../docs/fl05-fiber-testnet.md).

This merchant-owned example sells three prepaid report jobs. It compares authenticated PostgreSQL rows with FiberLatch Access 0.1.1 and PostgreSQL Store 0.1.0, built from the checked-out source. Both paths use the same purchase, job and result contract.

## Reproduce

Use Node 22.12 or later and an empty, disposable PostgreSQL database. From the repository root, set `FL03_DATABASE_URL` to its connection string and run:

```sh
npm ci
npm run build:access
npm run build --workspace @fiberlatch/postgres-store
node examples/paid-reports/acceptance.mjs
```

The runner installs the fixture schema and leaves its evidence rows in the database. Use a fresh database for each run. It first reproduces the old behavior by committing the final standalone redemption and discarding its reply. The retry observes exhaustion and the job count is zero. It then runs the same recovery assertions on both implementations in one service and in separate checkout and worker processes. In the split case, the processes exit after committing the grant and final job, before replying to the harness. New processes serve the recovery requests using the same database.

## Where state lives

| State | Owner and location |
|---|---|
| Order and verified settlement | Merchant-owned lookups. The trusted fixtures provide settled status, merchant, network, provider, purchase, payment reference, asset and integer amount. |
| Grant identity, beneficiary, budget and deadline | `report_grants`. A duplicate callback resolves to the same grant. Recover by authenticated order reference even if the original grant ID never arrived. |
| Bounded consumption | SQL mode updates `report_grants.used`. SDK mode verifies an Ed25519 receipt and updates `access_receipts.redemption_count` on the same transaction client. Checkout alone has the private key in the split fixture. |
| Operation and result | `report_jobs`. The grant lock serializes requests. A normalized topic must match any prior request for the same grant and retry key. The debit and pending job commit together. A worker fills the result in one statement and subsequent calls return the saved result. |

The host supplies the authenticated customer on every customer call. The fixture passes that identity directly through trusted test calls and IPC. A production HTTP adapter must authenticate it independently. An exact retry and direct result lookup use authenticated ownership and remain available until one day after the grant deadline, including after revocation. New work requires an active grant and, in SDK mode, an authorized signed receipt. The fixture leaves result rows in the database and uses no external job provider.

Each payment funds one order line in this example. Multi-line allocations, unknown invoice creation, refunds, live settlement, operational reconciliation, real authentication, key rotation and data-retention cleanup remain outside this fixture. The same result may be returned repeatedly during its retrieval window. External delivery and externally executed jobs need their own recovery contract.
