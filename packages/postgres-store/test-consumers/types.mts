import pg from 'pg';
import { admitPostgresOperation, createPostgresAccessReceiptStore, type PostgresQueryExecutor } from '@fiberlatch/postgres-store';
import { redeemAccessReceipt, type AccessReceiptStore, type RedeemAccessReceiptInput } from '@fiberlatch/access';

const pool = new pg.Pool();
const query: PostgresQueryExecutor = (sql, parameters) => pool.query(sql, [...parameters]);
const store: AccessReceiptStore = createPostgresAccessReceiptStore(query);
declare const hostInput: Omit<RedeemAccessReceiptInput, 'store'>;
void redeemAccessReceipt({ ...hostInput, store });
// @ts-expect-error Boolean parameters are outside the executor contract.
void query('SELECT $1', [true]);

void admitPostgresOperation({
  connect: () => pool.connect(),
  fingerprint: 'archive-input',
  async lockGrant(client) {
    const result = await client.query<{ id: string }>('SELECT $1::text AS id', ['grant']);
    return result.rows[0]!.id;
  },
  async findOperation() { return null; },
  async consume(client, grant) { await client.query('SELECT $1::text', [grant]); },
  async insertOperation(_client, grant) { return { id: grant }; },
}).then(({ operation }) => operation.id.toUpperCase());
