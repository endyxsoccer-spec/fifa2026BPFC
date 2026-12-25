import { sql as m001 } from './migrations/001_init.ts';

export interface Db {
  query<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string): Promise<void>;
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
}

const migrations: [string, string][] = [['001_init', m001]];

export async function migrate(db: Db) {
  await db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  for (const [name, sql] of migrations) {
    await db.tx(async (tx) => {
      await tx.exec('LOCK TABLE schema_migrations IN EXCLUSIVE MODE');
      if ((await tx.query('SELECT 1 FROM schema_migrations WHERE name = $1', [name])).length) return;
      await tx.exec(sql);
      await tx.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
    });
  }
}

/** 組 INSERT；值為 undefined 的欄位略過。欄位名只來自程式碼，不來自使用者。 */
export async function insert(db: Db, table: string, row: Record<string, unknown>) {
  const keys = Object.keys(row).filter((k) => row[k] !== undefined);
  await db.query(
    `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`,
    keys.map((k) => row[k]),
  );
}

export async function one<T = any>(db: Db, sql: string, params: unknown[] = []): Promise<T | undefined> {
  return (await db.query<T>(sql, params))[0];
}
