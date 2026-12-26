# FiberLatch mainnet pilot

On December 26, 2026, a controlled **1 CKB payment over Fiber mainnet** unlocked three JSON inspections. Separate payer and merchant nodes ran Fiber v0.10.1 and were funded by the same operator. The application was available over HTTPS to an invited buyer. The channel has been closed and checkout is closed.

## Verify the on-chain transactions

| Step | CKB mainnet transaction |
| --- | --- |
| Fund the two pilot nodes | [Wallet funding](https://explorer.nervos.org/transaction/0x713408941d7e1890d82a065a661da41bcb5eeccce9a6c73af51aeecc639ba4b1) |
| Lock 202 CKB in the private channel | [Channel opening](https://explorer.nervos.org/transaction/0x6f5a0740029e11b88e3bbb0b7b298790ca061fb1a3e4720215b61ff9546a2405) |
| Settle the channel to the original wallet | [Cooperative close](https://explorer.nervos.org/transaction/0x4a20fee4321df7f8ffa634b1c0e8cf444ebbdbd68244a04444cb6d8d8f0578d2) |
| Return remaining funding change | [Return sweep](https://explorer.nervos.org/transaction/0x6186192e4e1c42f3bb13e9494057967bb6177e9af13fefac5a400bd1f766167b) |

Two public mainnet RPC endpoints reported identical committed transactions, capacities and input references. The two return transactions credited 324.01930800 CKB to the original wallet. Total fees for the run were 0.00092120 CKB. [RPC records](evidence/fiberlatch-mainnet-2026-12-26/chain-and-fiber-rpc.json) · [CKB RPC documentation](https://docs.nervos.org/docs/getting-started/rpcs)

## Inspect the payment, application and source evidence

The Fiber payment was off-chain. Operator-controlled node records show payer `Success` and merchant `Paid` for the same native CKB invoice, with a zero routing fee. Payment hash `0xa21235978847489b7c2288ddb5dcf45e92d300c819a26ed9a9f9870d6a58b780`. The on-chain transactions establish funding, closure and return. The payment and application outcomes are evidenced by the operator records. [Node records](evidence/fiberlatch-mainnet-2026-12-26/chain-and-fiber-rpc.json) · [Fiber invoice lifecycle](https://www.fiber.world/docs/concept/payments/invoice-guide)

The host app checked settlement against the pinned merchant node and the order. The run recorded one entitlement, three completed inspections, and denial of a fourth use. The verifier discarded the first successful HTTP response body, then retried with the original input and request key. The app returned the same saved operation and result without another debit. A changed input under the same key was denied. [Application and PostgreSQL evidence](evidence/fiberlatch-mainnet-2026-12-26/app-evidence.json)

The [historical source snapshot](evidence/fiberlatch-mainnet-2026-12-26/source/) contains the app files used in the pilot and the exact dependency lockfile. The installed packages matched the public Access 0.2.0 and PostgreSQL Store 0.3.0 npm archives. Post-pilot changes to the example live separately under `examples/paid-reports`. [Source hashes](evidence/fiberlatch-mainnet-2026-12-26/SOURCE-SHA256.txt) · [Access release](https://github.com/Ticoworld/fiber-latch/releases/tag/access-v0.2.0) · [Store release](https://github.com/Ticoworld/fiber-latch/releases/tag/postgres-store-v0.3.0)

The pilot exercised bounded receipt redemption and recovery of a saved result. Variable-unit accounting, worker leases, independent customer use and ongoing merchant operations remain outside the pilot’s scope.
