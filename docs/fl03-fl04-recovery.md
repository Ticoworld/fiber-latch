# FL03 and FL04 recovery evidence

## FL03 baseline

With Access 0.1.1 and PostgreSQL Store 0.1.0, the third standalone redemption could commit before its reply disappeared. Retrying observed exhaustion, and the database had zero recoverable jobs. Recording the job in the debit transaction fixed the example. Both the SQL control and FiberLatch then recovered the third job after a lost reply, rejected a fourth job and denied another customer access. The SQL control involved fewer moving parts in a single trusted service. The original split-process experiment still relied on a shared database and established no advantage from database isolation.

Representative FL03 local run on Windows, Node 22.14.0 and PostgreSQL 18.3. Times include fixture startup as applicable, connection setup, interruption and retry. They describe this run only.

| Path | Topology | Startup | Grant recovery | Job recovery | Final state |
|---|---|---:|---:|---:|---|
| SQL | Single | <1 ms | 215 ms | 255 ms | 3 jobs, 3 uses |
| FiberLatch | Single | 2 ms | 183 ms | 219 ms | 3 jobs, 3 uses |
| SQL | Split | 2,766 ms | 1,444 ms | 1,287 ms | 3 jobs, 3 uses |
| FiberLatch | Split | 2,695 ms | 1,783 ms | 1,765 ms | 3 jobs, 3 uses |

The original run used base source `b853a0c877636c27ca7bd435d89b1b4029dfd313` with the FL03 example. The current example retains the baseline reproduction and runs the same acceptance cases against the FL04 helper. [Paid reports reproduction](../examples/paid-reports/README.md)

## FL04 shared recovery

`admitPostgresOperation` centralizes the transaction and four ordered steps shared by report generation and archive exports. It checks out a client, locks the authorized grant, checks for a matching request and commits the debit with the durable work record. It returns a typed conflict for changed inputs and signals an unknown outcome when the commit reply is lost. It never re-executes callbacks automatically. The application retries with the same customer, grant, retry key and input. The helper works with plain SQL quota and with the existing receipt store on the same transaction client. [PostgreSQL transaction isolation](https://www.postgresql.org/docs/current/transaction-iso.html) · [node-postgres transaction contract](https://node-postgres.com/features/transactions)

The host still supplies customer authentication, tenant and resource scope, the grant lock, unique operation key, canonical request fingerprint, debit policy, storage callbacks and the result-retrieval policy. Merchant settlement and provider calls stay outside the admission transaction. An external provider needs its own idempotency or reconciliation mechanism. The existing access APIs and receipt-store API remain compatible and require no migration to continue using them.

## Independent archive processor

The second example models a merchant selling an archive export and delegating fulfillment to a separate processor. The merchant admits the operation using a regular SQL credit. After commit it signs a short-lived assertion for the operation, customer and archive digest. The processor has the issuer's public key and a separate password-authenticated PostgreSQL login. It can read and write its result ledger. PostgreSQL denied its attempted read of the merchant's operation table with SQLSTATE `42501`. [PostgreSQL privileges](https://www.postgresql.org/docs/current/ddl-priv.html)

| Processor authorization path | Merchant lookups during authorization | Outcome with processor credentials |
|---|---:|---|
| Direct SQL control | 1 attempted | Database denied read |
| Signed operation assertion | 0 | Verified and recovered one durable result after processor restart |

The processor's direct attempt to reset the merchant balance was also denied with `42501`. The merchant still observed zero remaining uses. The processor controls the integrity of its own results, while merchant-side admission and the balance remain protected by the merchant database role.

A merchant authorization RPC could also enforce the database boundary. It would put a live merchant dependency on each authorization. The signed path's measured advantage here is the eliminated lookup, with the tradeoff that assertions are verified against their signed terms through expiry. Revocation prevents new work at admission. The fixture allows recovery of already-admitted work and tests key overlap and retirement. Scope is restricted to authenticated fixture identities and a simulated external processor with a durable result ledger. The experiment uses no live payments.

## Reproduce both comparisons

Use Node 22.12 or later and two empty disposable PostgreSQL databases. Set `FL03_DATABASE_URL` for the paid reports fixture and `FL04_DATABASE_URL` for the archive fixture. The archive URL needs an admin role that can create a temporary restricted login and grant table permissions. Use PostgreSQL password authentication on the test connection. The archive fixture checks that a bad password is rejected before running the boundary comparison.

```sh
npm ci
npm run build:access
npm run build --workspace @fiberlatch/postgres-store
node examples/paid-reports/acceptance.mjs
node examples/archive-exports/acceptance.mjs
```

The fixtures leave their evidence tables in the disposable databases. The archive fixture removes its restricted role. The reports acceptance run exercises competing uses, conflicting retries, transaction rollback after an insert failure, recovery after restart and authorized retrieval. The archive run adds commit ambiguity on both sides of commit, revocation, a restricted database role, tampered bindings, key rotation and a processor restart after saving the result. The repository workflow runs both fixtures in a dedicated PostgreSQL job.
