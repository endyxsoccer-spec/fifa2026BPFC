// 用法：DATABASE_URL=... node src/server/create-admin.ts <手機或電子郵件> <姓名>
import { normalizeIdentifier } from '../core/auth.ts';
import { migrate } from '../core/db.ts';
import { createAdmin } from '../core/seed.ts';
import { pgDb } from './db-pg.ts';

const [identifier, name] = process.argv.slice(2);
if (!process.env.DATABASE_URL || !identifier || !name) { console.error('用法：DATABASE_URL=... npm run create-admin -- <手機或電子郵件> <姓名>'); process.exit(1); }
const db = pgDb(process.env.DATABASE_URL);
await migrate(db);
const { column, value } = normalizeIdentifier(identifier);
await createAdmin(db, new Date(), { [column]: value }, name);
await db.close();
console.log(`已建立平台管理員：${name}`);
