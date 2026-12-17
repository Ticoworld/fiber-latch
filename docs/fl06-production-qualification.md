# FL06 production qualification

17 December 2026 · Testnet qualification in progress

## Gate status

| Gate | Result | Evidence |
|---|---|---|
| FL05 integration merged | Pass | PR #7 merged as `06add8377fe680f4bc59174f65d40595c1ea52f9` |
| Access and PostgreSQL package checks | Pass | Node 22 and Node 24 CI, recovery job, and packed-consumer checks passed on PR #7 |
| Fiber 0.9.0-rc3 native testnet payment | Pass | 1 CKB payment, payer `Success`, merchant `Paid`, recovered report result. See [FL05 evidence](fl05-fiber-testnet.md) |
| Fiber 0.10.1 installation and migration | Pass | Two copies migrated from database version `20260518120000` to `20260925120000` with the explicit migration confirmation |
| Fiber 0.10.1 identity and chain check | Pass | Both nodes reported version `0.10.1`, CKB testnet chain hash `0x10639e0895502b5688a6be8cf69460d76541bfa4821629d86d62ba0aae3f9606`, and the preserved merchant and payer public keys |
| Fiber 0.10.1 preserved channel record | Pass | The prior private channel remained `ChannelReady` with the same channel ID and balances on both copied nodes |
| Fiber 0.10.1 new paid settlement | Blocked | Payer `send_payment` dry-run returned `Insufficient balance: max outbound liquidity 0 is insufficient` for 100,000,000 shannons. No payment was submitted and no grant was issued |
| Testnet and mainnet isolation | Pass in application tests, pending deployment test | The profile requires an exact network, chain hash, merchant key and version. The deployment database identity includes network, chain hash, merchant key and signing-key public coordinate. A mainnet profile cannot open the recorded testnet database |
| Mainnet spend | Pending | No mainnet node or funds used during FL06 preparation |

The 0.10.1 result is a real compatibility finding. The old channel's persisted balance was preserved, but the upgraded node could not route a new outbound payment. The copied databases and original 0.9.0-rc3 state remain separate. Qualification needs a fresh pair of 0.10.1-compatible nodes and a newly established channel, or a documented Fiber migration procedure that restores usable outbound liquidity. The prior payment remains valid historical evidence for 0.9.0-rc3.

The 0.10.1 image used `nervos/fiber:0.10.1`, reporting commit `d9b6bbd-dirty 2026-11-14`. The copied nodes used the earlier channel data and the same CKB testnet RPC configuration. The migration prompt was accepted explicitly. The process emitted peer-not-found and gossip queue messages during reconnection, then served RPC successfully. The payment failure was observed through the current 0.10.1 payment RPC and the channel returned `enabled: true` while its route builder reported zero outbound liquidity.

## Isolation checks

The paid-reports Fiber profile uses `testnet` and `mainnet` currency prefixes, requires the expected chain hash, merchant public key and node version, and rejects authenticated RPC URLs with embedded credentials. Reconciliation checks the exact invoice address, payment hash, native CKB currency, integer amount, merchant payee, absence of an UDT script and the terminal invoice status. The database install records a deployment digest over network, chain hash, merchant key and signing-key public coordinate. A testnet database opened with a mainnet profile therefore fails before reconciliation.

These checks protect application configuration. They do not establish that a real mainnet node has been operated. The mainnet profile, node, database, signing key, RPC credentials and wallet must be provisioned independently before a pilot.

## Operating budget worksheet

No spending approval is requested or implied by this document. Fill the amounts from the selected operator setup before the mainnet gate.

| Item | Amount | Evidence required |
|---|---:|---|
| Merchant Fiber node hosting for the pilot window | TBD | Provider, region, term and backup plan |
| Payer or buyer channel funding | TBD | Dedicated wallet and maximum exposure |
| Merchant inbound channel funding or LSP fee | TBD | Current route and inbound capacity |
| CKB transaction and channel close reserve | TBD | Current fee estimate and operator approval |
| Database and backup hosting | TBD | Dedicated instance, retention and restore test |
| Monitoring and alerting | TBD | On-call owner and stop conditions |
| Maximum unsettled customer exposure | TBD | Explicit CKB limit and emergency stop |

The pilot cannot open sales until a named operator approves the budget, verifies the route and inbound liquidity, tests backup and restore, and documents the correction or refund path. Mainnet acceptance requires one invited buyer, one useful paid endpoint, exact build and network records, recovered fulfillment after an induced response loss, and reconciliation evidence.

## Release and distribution

PR #5 merged the two Trusted Publishing workflow definitions. Their publish jobs remain disabled. The public registry still reports Access `0.1.1` and PostgreSQL Store `0.1.0`. Owner confirmation of the npm publisher records and explicit release approval remain required before publishing Access `0.1.2` and PostgreSQL Store `0.1.1`. The standalone FiberGate example passed its 21 local tests with the candidate package archives, but its repository is private and its live Fiber settlement is unqualified.

## Next qualification action

Create two clean Fiber 0.10.1 testnet roots with separate keys, connect them over a controlled testnet route, establish a new channel with measurable payer outbound liquidity, and repeat the FL05 order, reconciliation and recovery flow. Keep the copied migrated channel available for investigating the zero-liquidity behavior. Do not reuse it for a mainnet decision.
