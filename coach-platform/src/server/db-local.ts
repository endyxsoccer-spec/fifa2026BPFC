import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { pgliteDb } from '../core/db-pglite.ts';

/** dataDir 省略時資料只存在記憶體。 */
export async function openPglite(dataDir?: string) {
  const lite = await PGlite.create({ dataDir, extensions: { btree_gist } });
  return { db: pgliteDb(lite), close: () => lite.close() };
}
