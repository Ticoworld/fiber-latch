import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { claimPostgresOutboxOperation, completePostgresOutboxOperation, retryPostgresOutboxOperation } from '../dist/index.js';
const url = new URL(process.env.FL_TESTNET_DATABASE_URL);
assert.equal(url.protocol, 'postgres:');
assert.equal(url.hostname, '127.0.0.1');

const pool = new pg.Pool({ connectionString: url.href, max: 8, connectionTimeoutMillis: 20000 });
try {
  await pool.query(await readFile(new URL('../sql/002_operation_outbox.sql', import.meta.url), 'utf8'));
  await pool.query(`INSERT INTO public.operation_outbox (operation_id, operation_key, payload)
    VALUES ('real-op-1', 'real-key-1', '{"kind":"paid-api"}'),
           ('real-op-2', 'real-key-2', '{"kind":"digital-resource"}')`);

  const query = (sql, parameters) => pool.query(sql, [...parameters]);
  const claims = await Promise.all([
    claimPostgresOutboxOperation(query, { worker_id: 'worker-a', lease_seconds: 30 }),
    claimPostgresOutboxOperation(query, { worker_id: 'worker-b', lease_seconds: 30 }),
  ]);
  const first = claims.find(operation => operation?.operation_id === 'real-op-1');
  const second = claims.find(operation => operation?.operation_id === 'real-op-2');
  assert(first && second, 'two queued operations should be claimed');
  const firstWorker = claims[0] === first ? 'worker-a' : 'worker-b';
  const secondWorker = claims[0] === second ? 'worker-a' : 'worker-b';
  assert.notEqual(first.operation_id, second.operation_id, 'SKIP LOCKED must prevent duplicate claims');

  assert.equal(await completePostgresOutboxOperation(query, {
    operation_id: first.operation_id, worker_id: 'wrong-worker', attempts: first.attempts,
  }), false, 'stale worker cannot complete');
  assert.equal(await retryPostgresOutboxOperation(query, {
    operation_id: first.operation_id, worker_id: firstWorker,
    attempts: first.attempts, delay_seconds: 0, error: 'simulated temporary failure',
  }), true);
  const recovered = await claimPostgresOutboxOperation(query, { worker_id: 'worker-recovery', lease_seconds: 30 });
  assert(recovered, 'retried operation should be claimable');
  assert.equal(recovered.attempts, 2, 'retry must increment attempts');

  await pool.query("UPDATE public.operation_outbox SET lease_until = clock_timestamp() - interval '1 second' WHERE operation_id = 'real-op-2'");
  const reclaimed = await claimPostgresOutboxOperation(query, { worker_id: secondWorker, lease_seconds: 30 });
  assert(reclaimed, 'expired lease should be reclaimed');
  assert.equal(reclaimed.operation_id, 'real-op-2');
  assert.equal(await completePostgresOutboxOperation(query, {
    operation_id: second.operation_id, worker_id: secondWorker, attempts: second.attempts,
  }), false, 'an old attempt cannot complete a renewed lease under the same worker ID');
  assert.equal(await completePostgresOutboxOperation(query, {
    operation_id: reclaimed.operation_id, worker_id: secondWorker, attempts: reclaimed.attempts,
  }), true);
  console.log('REAL OUTBOX QUALIFICATION: PASS (concurrent claims, stale completion denial, retry, lease recovery)');
} finally {
  await pool.end();
}
