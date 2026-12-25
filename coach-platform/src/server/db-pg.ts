import pg from 'pg';
import type { Db } from '../core/db.ts';

pg.types.setTypeParser(20, Number); // BIGINT：金額上限遠低於 2^53

const RETRY = new Set(['40001', '40P01']); // 序列化失敗、死結

export function pgDb(url: string): Db & { close(): Promise<void> } {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  pool.on('error', (err) => console.error('pg pool', err));
  const wrap = (q: pg.Pool | pg.PoolClient): Db => ({
    query: async (sql, params) => (await q.query(sql, params as any[])).rows,
    exec: async (sql) => { await q.query(sql); },
    tx: () => { throw new Error('nested transaction'); },
  });
  return {
    ...wrap(pool),
    async tx(fn) {
      for (let n = 1; ; n++) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const r = await fn(wrap(client));
          await client.query('COMMIT');
          return r;
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          if (n < 4 && RETRY.has((err as any)?.code)) continue;
          throw err;
        } finally {
          client.release();
        }
      }
    },
    close: () => pool.end(),
  };
}
