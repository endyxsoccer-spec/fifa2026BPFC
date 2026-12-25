import { randomBytes } from 'node:crypto';
import { createApp, type App } from '../src/core/app.ts';
import { sandboxProvider, type Config } from '../src/core/config.ts';
import { migrate, type Db } from '../src/core/db.ts';
import { addCerts, approveCoach, Client, clubBody, coachBody, createAdmin, jobBody as job } from '../src/core/seed.ts';
import type { MarketCode } from '../src/core/markets.ts';
import { DAY, HOUR, hmacSign, localDate, plus } from '../src/core/util.ts';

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
  const mail: { to: string; subject: string; text: string }[] = [];
  const cfg: Config = { markets: ['TW', 'CN'], demo: true, sweepOnRequest: false, webhookSecret: SECRET, sendOtp: async () => {}, provider: sandboxProvider, platformFeeBps: 1000, paymentFeeBps: 0, maxHomeShareBps: 2000, taxInvoice: true, sendEmail: async (m) => { mail.push(m); }, ...o };
  const app = createApp(db, cfg);
  const T0 = new Date('2026-03-02T01:00:00Z'); // 週一 09:00 (+08)
  app.setClock(T0);
  await createAdmin(db, T0, { email: 'admin@test.invalid' });
  const admin = await Client.signIn(app, 'admin@test.invalid');
  let n = 0;
  const club = async (name = '測試俱樂部', market: MarketCode = 'CN') => {
    const c = await Client.signUp(app, `club${++n}@test.invalid`, 'club_admin', '負責人');
    const { id } = await c.put('/club', market === 'CN' ? clubBody(name + n, String(n).padStart(18, '0'), '廈門', 'CN') : clubBody(name + n, String(n).padStart(8, '0')));
    await admin.post(`/admin/clubs/${id}`, { status: 'verified' });
    return Object.assign(c, { id: id as string });
  };
  const coach = async (extra: object = {}) => {
    const c = await Client.signUp(app, `coach${++n}@test.invalid`, 'coach', `教練${n}`);
    const { id } = await c.put('/profile', coachBody(`教練${n}`, 'market' in extra ? extra : { ...CN, ...extra }));
    await addCerts(c, app.now(), 'C 級');
    await approveCoach(admin, id);
    return Object.assign(c, { id: id as string });
  };
  /** 從 T0 起第 day 天 18:00 開始、90 分鐘的時段。 */
  const start = (day: number) => plus(T0, day * DAY + 9 * HOUR);
  const slot = async (c: Client, day: number) => {
    await c.post('/slots', { date: localDate(start(day), 'Asia/Taipei'), start: '18:00', end: '19:30', repeat_weeks: 1 });
    return (await c.get('/slots')).find((s: any) => s.slot_start.getTime() === start(day).getTime()).id as string;
  };
  return { db, app, cfg, mail, admin, club, coach, slot, start, T0, close };
}

export async function webhook(app: App, ev: object, o: { secret?: string; ts?: number } = {}) {
  const raw = JSON.stringify(ev), ts = String(o.ts ?? app.now().getTime());
  return app.handle({ method: 'POST', path: '/webhooks/payment', raw, headers: { 'x-timestamp': ts, 'x-signature': await hmacSign(o.secret ?? SECRET, `${ts}.${raw}`) } });
}
const CN = { market: 'CN', service_regions: ['廈門'], rate_min: 20000, rate_max: 40000 };
/** 指定教練的案件內容（預設為 CN 市場、每堂 360 元）。 */
export const direct = (coach_id: string, slot_ids: string[], o: object = {}) => job({ region: '廈門', fee_per_session: 36000, coach_id, slot_ids, ...o });
export const LOG = { attendance: 10, content: '傳接球', incident: false };
