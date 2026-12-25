import { randomBytes } from 'node:crypto';
import { createApp, type App } from '../src/core/app.ts';
import { sandboxProvider, type Config } from '../src/core/config.ts';
import { migrate, type Db } from '../src/core/db.ts';
import { addCerts, approveCoach, Client, clubBody, coachBody, createAdmin } from '../src/core/seed.ts';
import { DAY, HOUR, hmacSign, plus } from '../src/core/util.ts';

export const PG_URL = process.env.TEST_DATABASE_URL;
export const SECRET = 'test-secret';

/** 有 TEST_DATABASE_URL 時每個測試檔使用獨立 schema 的真 PostgreSQL，否則用內嵌 PGlite。 */
export async function openDb(): Promise<{ db: Db; close: () => Promise<void> }> {
  if (PG_URL) {
    const { pgDb } = await import('../src/server/db-pg.ts');
    const schema = `t_${randomBytes(6).toString('hex')}`;
    const root = pgDb(PG_URL);
    await root.exec(`CREATE EXTENSION IF NOT EXISTS btree_gist; CREATE SCHEMA ${schema}`);
    const db = pgDb(`${PG_URL}${PG_URL.includes('?') ? '&' : '?'}options=-csearch_path%3D${schema},public`);
    await migrate(db);
    return { db, close: async () => { await db.close(); await root.exec(`DROP SCHEMA ${schema} CASCADE`); await root.close(); } };
  }
  const { openPglite } = await import('../src/server/db-local.ts');
  const { db, close } = await openPglite();
  await migrate(db);
  return { db, close };
}

export async function world(o: Partial<Config> = {}) {
  const { db, close } = await openDb();
  const cfg: Config = { demo: true, sweepOnRequest: false, webhookSecret: SECRET, sendOtp: async () => {}, provider: sandboxProvider, platformFeeBps: 1000, maxHomeShareBps: 2000, ...o };
  const app = createApp(db, cfg);
  const T0 = new Date('2026-03-02T01:00:00Z'); // 週一 09:00 (+08)
  app.setClock(T0);
  await createAdmin(db, T0, { email: 'admin@test.invalid' });
  const admin = await Client.signIn(app, 'admin@test.invalid');
  let n = 0;
  const club = async (name = '測試俱樂部', currency = 'CNY') => {
    const c = await Client.signUp(app, `club${++n}@test.invalid`, 'club_admin', '負責人');
    const { id } = await c.put('/club', clubBody(name + n, `TAX-${n}`, '廈門', currency));
    await admin.post(`/admin/clubs/${id}`, { status: 'verified' });
    return Object.assign(c, { id: id as string });
  };
  const coach = async (extra: object = {}) => {
    const c = await Client.signUp(app, `coach${++n}@test.invalid`, 'coach', `教練${n}`);
    const { id } = await c.put('/profile', coachBody(`教練${n}`, extra));
    await addCerts(c, app.now(), 'C 級');
    await approveCoach(admin, id);
    return Object.assign(c, { id: id as string });
  };
  /** 從 T0 起第 day 天 18:00 開始、90 分鐘的時段。 */
  const start = (day: number) => plus(T0, day * DAY + 9 * HOUR);
  const slot = async (c: Client, day: number) => {
    await c.post('/slots', { start: start(day).toISOString(), end: plus(start(day), 1.5 * HOUR).toISOString(), repeat_weeks: 1 });
    return (await c.get('/slots')).find((s: any) => s.slot_start.getTime() === start(day).getTime()).id as string;
  };
  return { db, app, cfg, admin, club, coach, slot, start, T0, close };
}

export async function webhook(app: App, ev: object, o: { secret?: string; ts?: number } = {}) {
  const raw = JSON.stringify(ev), ts = String(o.ts ?? app.now().getTime());
  return app.handle({ method: 'POST', path: '/webhooks/payment', raw, headers: { 'x-timestamp': ts, 'x-signature': await hmacSign(o.secret ?? SECRET, `${ts}.${raw}`) } });
}
export const LOG = { attendance: 10, content: '傳接球', incident: false };
