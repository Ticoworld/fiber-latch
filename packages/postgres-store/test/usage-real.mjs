import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { consumePostgresUsage } from '../dist/index.js';
const url = new URL(process.env.FL_TESTNET_DATABASE_URL);
assert.equal(url.protocol, 'postgres:');
assert.equal(url.hostname, '127.0.0.1');
const pool = new pg.Pool({ connectionString: url.href, max: 32, connectionTimeoutMillis: 20000 });
try {
  await pool.query(await readFile(new URL('../sql/003_usage_grants.sql', import.meta.url), 'utf8'));
  await pool.query("INSERT INTO public.usage_grants (grant_id, subject, resource_id, unit, allowance_units, expires_at) VALUES ('real-meter', 's', 'r', 'tokens', 100, 4102444800), ('real-expired', 's', 'r', 'tokens', 100, 1)");
  const query = (sql, parameters) => pool.query(sql, [...parameters]);
  const results = await Promise.all(Array.from({ length: 24 }, () => consumePostgresUsage(query, { grant_id: 'real-meter', requested_units: 5, current_time: 100 })));
  assert.equal(results.filter((r) => r.status === 'accepted').length, 20);
  assert.equal(results.filter((r) => r.status === 'denied').length, 4);
  const row = (await pool.query("SELECT consumed_units::text FROM public.usage_grants WHERE grant_id = 'real-meter'")).rows[0];
  assert.equal(row.consumed_units, '100');
  assert.deepEqual(await consumePostgresUsage(query, { grant_id: 'real-expired', requested_units: 1, current_time: 1 }), { status: 'denied', reason: 'expired' });
  console.log('REAL USAGE QUALIFICATION: PASS (24 concurrent debits, exact allowance, expiry)');
} finally {
  await pool.end();
}
