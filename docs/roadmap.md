# FiberLatch deployment roadmap

This roadmap uses existing local FiberFlow and FiberLatch infrastructure until a mainnet pilot has an approved budget. No new hosting is required for release and distribution work.

## Current baseline

FL03 through FL06 are complete and preserved. FL06 qualified Fiber 0.10.1 settlement, recoverable operations, peer routing, environment isolation and package distribution checks. Do not repeat those tests unless later source or package changes invalidate them.

## Release and distribution

1. Keep Access at `0.1.2`.
2. Release PostgreSQL Store as `0.2.0` because `admitPostgresOperation` is new public functionality.
3. Merge the release-preparation commits into protected `master` through the existing review process.
4. Configure both npm Trusted Publishers, create exact package tags only after approval, dispatch the disabled workflows, and verify clean consumer installation and provenance.
5. Reinstall the standalone FiberGate example from the final archives. Keep its repository private. Prepare public README, compatibility and reproducible local fixture documentation without changing visibility.

Fiber's community SDK page selects projects with a usable published implementation, public source and documentation, a clear Fiber-specific use case, testing or release evidence, and compatibility information. FiberLatch should meet those criteria through its published packages, paid-reports example, Fiber 0.10.1 compatibility record and FiberGate integration. [Fiber community SDK criteria](https://www.fiber.world/docs/build/community-sdk)

## Zero-new-hosting-cost FL07 path

Use the existing local FiberFlow merchant and payer data, local Fiber 0.10.1 runtime pattern and a private one-way or funded merchant channel for qualification rehearsal. Do not purchase a VM, managed database, LSP service or monitoring subscription during preparation.

The minimum safe mainnet qualification needs one dedicated merchant identity, one separate payer identity, a mainnet channel with at least 1,000 CKB capacity, a dry route with nonzero outbound and inbound liquidity, one fixed native-CKB invoice, a persisted order binding, the candidate package archives, a separate mainnet database and signing key, backups, reconciliation, refund handling and an emergency stop.

The 1,000 CKB channel allocation is recoverable capital. A 1 CKB pilot purchase is customer exposure. Add a 5,000 CKB transaction and close reserve only after operator approval. Hosting cost is zero for preparation. Refresh the CKB conversion immediately before funding.

## Mainnet go/no-go

Do not spend mainnet funds until the owner approves channel capital, exposure and reserve, confirms the route and full peer multiaddresses, verifies backups, and names the operator. Stop sales on route failure, settlement ambiguity, duplicate debit, cross-environment acceptance, database failure, lost reconciliation visibility or unresolved paid fulfillment.

## Adoption work

Use FiberGate and paid-reports as the two onboarding paths. Measure local setup steps. Recruit independent developers through existing community channels only after explicit approval. Do not claim adoption from downloads, self-payment or CI runs.
