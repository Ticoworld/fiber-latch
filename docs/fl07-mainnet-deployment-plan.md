# FL07 controlled mainnet deployment plan

## Selected configuration

Use one dedicated Linux VM for the Fiber merchant node and the paid-resource service. Use a separate managed or isolated PostgreSQL database with point-in-time backups. Keep the Fiber RPC bound to loopback or a private network. Expose only the paid HTTP service through a TLS reverse proxy. Allow Fiber P2P TCP ingress on the configured port and record full peer multiaddresses including `/p2p/<peer-id>`.

DigitalOcean Basic 2 vCPU, 4 GiB, 80 GiB is the cost-effective reference option at $24/month with 4,000 GiB transfer. It is sufficient for the small invited-buyer pilot, with a separate database backup target. The Fiber documentation recommends a native node when persistent storage and inbound channels are required. [DigitalOcean pricing](https://www.digitalocean.com/pricing/droplets) · [Fiber run-a-node guide](https://www.fiber.world/docs/quick-start/run-a-node)

## 90-day budget

The CKB conversion uses $0.001392 per CKB observed on 19 December 2026. Crypto prices move, so the operator must refresh the conversion immediately before funding. [CKB market reference](https://www.mexc.com/price/CKB)

| Item | Amount | USD planning value | Type |
|---|---:|---:|---|
| Mainnet Fiber channel funding | 1,000 CKB | $1.39 | Recoverable channel capital |
| Maximum unsettled customer exposure | 1,000 CKB | $1.39 | Recoverable risk limit, held separately |
| VM, 3 months | — | $72.00 | Operating expense |
| VM backups, 3 months at 20% planning allowance | — | $14.40 | Operating expense |
| Database backup/object storage and transfer allowance | — | $5.00 | Operating expense |
| Domain/TLS/monitoring allowance | — | $5.00 | Operating expense |
| CKB transaction and channel-close reserve | 5,000 CKB | $6.96 | Operating reserve |
| **Recommended approval ceiling** | **7,000 CKB plus $96.40 cash** | **$106.14 equivalent** | **Capital plus operating ceiling** |

The 1,000 CKB channel allocation and 5,000 CKB transaction reserve are not expected to be spent in full. The $96.40 cash ceiling covers three months of hosting and the small backup and monitoring allowances. Keep the 1,000 CKB customer-exposure limit separate from the merchant's operating wallet. Do not accept a purchase when the exposure limit, route liquidity, settlement visibility or reconciliation worker is unavailable.

## Provisioning and isolation

1. Provision a fresh mainnet Fiber 0.10.1 node on a dedicated VM. Do not copy testnet databases, keys, channel data or signing keys.
2. Pin the exact Fiber image digest and record the binary version, commit, CKB genesis hash, merchant public key and configuration checksum.
3. Create a fresh mainnet signing key. Store it in a secret manager or encrypted file with a restricted service account. Keep the verification public key in the deployment configuration.
4. Create a fresh database and apply the reviewed schema. Record the deployment digest containing network, genesis hash, merchant key and signing-key public coordinate.
5. Bind Fiber RPC to loopback. Use a private administration path for maintenance. Never expose unauthenticated RPC to the public Internet.
6. Configure TLS, HTTP authentication, request limits, structured logs with tokens and customer content removed, and a health endpoint that does not expose secrets.
7. Establish the channel only after confirming the peer's full multiaddress, version, feature compatibility, inbound liquidity and `ChannelReady` state. Run a dry route before any customer purchase.

## Recovery and monitoring

- Reconcile invoices from the merchant Fiber node, not from client claims or browser success events.
- Bind network, merchant, provider, invoice, payment hash, native asset, integer amount, customer, order and line item before grant issuance.
- Run the reconciliation worker continuously with a lease, retry backoff and an exception queue. Unknown invoice creation outcomes remain unresolved until the node is queried.
- Back up the Fiber data directory before upgrades and daily while the node is stopped or checkpoint-safe. Back up the database daily and test restoration on a separate instance before opening sales.
- Alert on node health, chain mismatch, RPC failure, peer disconnect, channel state changes, zero route liquidity, unpaid invoices past their expiry, duplicate callbacks, unknown commit outcomes, database errors and recovery queue age.
- Stop new sales when settlement visibility, reconciliation, signing key access, database availability, route liquidity or backup verification fails.
- Preserve already paid orders and provide a manual reconciliation or refund decision. Never blindly create a second invoice or repeat an external fulfillment call after an unknown outcome.

## Go/no-go criteria

Go requires all of the following in the exact reviewed build.

- One invited buyer and one useful paid endpoint.
- A real mainnet payment with a separate payer and merchant identity.
- Exact settlement-to-order binding and one grant after duplicate notification.
- Recovery of a result after the response is deliberately lost.
- Concurrent final-use protection and rejection of a fourth use.
- Revocation and expiry behavior verified.
- Testnet/mainnet profile and database isolation verified.
- Restore test completed for the database and Fiber data directory.
- Monitoring alerts tested and a named operator assigned.
- Budget ceiling and exposure limit approved.
- Refund and emergency-stop procedures written before sales open.

No mainnet funds should move until the operator approves the budget and every go/no-go item has evidence. A testnet result does not authorize a mainnet claim.

## Owner actions for release

The source branch contains the release candidates and must be merged through the existing protected workflow before tags are created.

1. Confirm npm Trusted Publisher for `@fiberlatch/access` with owner `Ticoworld`, repository `fiber-latch`, workflow `.github/workflows/release-access.yml`, package version `0.1.2`.
2. Confirm npm Trusted Publisher for `@fiberlatch/postgres-store` with owner `Ticoworld`, repository `fiber-latch`, workflow `.github/workflows/release-postgres-store.yml`, package version `0.2.0`.
3. After source approval, create annotated tags `access-v0.1.2` and `postgres-store-v0.2.0` at the exact approved master commit. Do not tag a later or unrelated commit.
4. Verify each tag's peeled SHA, checkout SHA, workflow SHA, required `validate (22)` and `validate (24)` checks, and registry 404 for the exact version.
5. Dispatch the Access workflow with version `0.1.2`, the full source SHA, and `RELEASE @fiberlatch/access 0.1.2`.
6. Dispatch the PostgreSQL workflow with version `0.2.0`, the full source SHA, and `RELEASE @fiberlatch/postgres-store 0.2.0`.
7. Verify the uploaded archive, public install, provenance and clean consumer imports. The publish jobs remain disabled until these owner actions are explicitly approved.
