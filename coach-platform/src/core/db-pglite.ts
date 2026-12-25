import type { PGlite } from '@electric-sql/pglite';
import type { Db } from './db.ts';

/** 內嵌 PostgreSQL（免安裝資料庫的試用模式、瀏覽器示範）。單一連線，交易依序執行。 */
export function pgliteDb(lite: PGlite): Db {
  const wrap = (q: Pick<PGlite, 'query' | 'exec'>): Db => ({
    query: async (sql, params) => (await q.query(sql, params as any[])).rows as any[],
    exec: async (sql) => { await q.exec(sql); },
    tx: () => { throw new Error('nested transaction'); },
  });
  return { ...wrap(lite), tx: (fn) => lite.transaction((t) => fn(wrap(t as any))) as Promise<any> };
}
