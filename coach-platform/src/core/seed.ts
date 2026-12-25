import type { App } from './app.ts';
import { insert, type Db } from './db.ts';
import { DAY, HOUR, localDate, plus, uuidv7, zonedTime } from './util.ts';

/** 走正式 API 的小型用戶端；種子資料與測試共用，確保示範資料符合所有業務規則。 */
export class Client {
  app: App; token?: string;
  constructor(app: App, token?: string) { this.app = app; this.token = token; }
  async raw(method: string, path: string, body?: unknown, key: string = uuidv7()) {
    const [p, q] = path.split('?');
    return this.app.handle({ method, path: p!, query: new URLSearchParams(q), token: this.token, body, headers: { 'idempotency-key': key } });
  }
  async call(method: string, path: string, body?: unknown, key?: string): Promise<any> {
    const r = await this.raw(method, path, body, key);
    if (r.status !== 200) throw Object.assign(new Error(`${method} ${path} → ${r.status} ${r.body.error}: ${r.body.message}`), { status: r.status, code: r.body.error });
    if (r.token) this.token = r.token;
    return r.body;
  }
  get(path: string) { return this.call('GET', path); }
  post(path: string, body: unknown = {}, key?: string) { return this.call('POST', path, body, key); }
  put(path: string, body: unknown) { return this.call('PUT', path, body); }

  static async signUp(app: App, identifier: string, role: 'coach' | 'club_admin', display_name: string) {
    const c = new Client(app);
    const { demo_code: code } = await c.post('/auth/code', { identifier });
    await c.post('/auth/verify', { identifier, code, role, display_name, accept_privacy: true });
    return c;
  }
  static async signIn(app: App, identifier: string) {
    const c = new Client(app);
    const { demo_code: code } = await c.post('/auth/code', { identifier });
    await c.post('/auth/verify', { identifier, code });
    return c;
  }
}

/** 平台管理員不開放自助註冊，只能由伺服器端建立。 */
export async function createAdmin(db: Db, now: Date, id: { email?: string; phone?: string }, name = '平台管理員') {
  await insert(db, 'users', { id: uuidv7(), role: 'platform_admin', display_name: name, email: id.email, phone: id.phone, created_at: now });
}

/** 示範證照圖（PNG）。 */
const SAMPLE = 'iVBORw0KGgoAAAANSUhEUgAAAeAAAAEsAgMAAABmkIjJAAAADFBMVEX///+2trZaWloqKipqwssVAAAFSklEQVR42u3bQWgcVRjA8f/bzCYxPexAk4LtIT0UWis2OZul+4oXMQcDzS6hCF4qtKVgLnrTrvbg0VCKIl4iREiTFBahgijmrSRn99BG1B5yEFE2wQnUNiav+TzsJt3NbtJ06WYL/b7TzLyZ/e17875vHswuaGhoaGg862GAqX1XMxBrVY9jrRzuyf0GT/I8DrXCCiussMIKK6ywwgorrLDCCiussMIKK6ywwgorrLDCCiussMIKK6ywwgorrLDCCteJI/8BvYsgDvoiRP6mLQJSIg+B9tkJEJF7CZEJRESiFAkRsR4Ob4wBV7KkRMQnRMTuFTZ/tBcgDIEQQoBD2coTLtpzW9vntl/8tbkAWLt7j4N6B7v+fP8LSJTbLGyMdH10FYAMAubTzMlC/8YI6yxkL2UzTI6sAwtZHLS/mpmyjuQdFjInF6R8tG7U/DyyN2tW4YNV2FiE7yM8sXuloQag4x4HIjyQcCQK4CFFwgGe3gJ9DvNgsXR6oo66488jQyfzkJoDCSEJIJVD03mXB1v7q2H1xUdHuRti1sMGJlfoyEMyDwQYXwMfzbHRubnjtwlXHKtHMf8EjaXTNMbnQQJMVPvFspDf6RNPgwQEDcGR5ReMXwHm6sEpYGaHDzQeJEcQzTUCjwEmiizky/O+NOAV8OdbeRHVwm8RuHwD8NIpC8EmHNXAUnly52L1xb48TfIN5PED810HQeQtrIB7BXhxqdSUZj1HqTaYNMWfYXSrtPSkZQazOT/7Ko/uMY95V8ZIZDsK+F7b+1qEiGQ3S+a9zU6JSCEhsspmHot4fFtUnmK9tpTHpSK7tzzmWu484Z2hECJbqjtr2Sd7BqTSj6uZdXtM+0P6RCL8AXeqLeJhGioq1w9bNzNxJ/0jVZUrVurxrIjbtXLtkG1reUIIwIcJQKarZ+6jzeL0b9bVmTW2/HB54gKS57SJBeDLndzWCBcqkr4yJAAzbv41nQ3Ak+BIIQFImKxTJIDrW3BtnsSGjK8ppXuBewCThPwOcM5W5vW2HuchiOJRdXXfI5yHFL4Ex33dyvYI3t7+kyWIaBDOkjIlmPnaUs1fx3hh6dEjo7pxfIxjueCxcN3Wxfd+H4hHpXkzf2jzaDxNUdLIDOtd6UvjmDTrs7U9XnopMxnrdVvPr54003vN43aRwoEC9GY9KddWWmy0iUihvNi7IhvlxZ6jY7F6BWJEVumz8OFm5apZ7O1YudYur/UH5R5H9RZMn7hr7LQQkCPyOqHb5Ym9W+VqbuhfUhRWWGGFFVZYYYUVVlhhhRVWWGGFFVYYxqt3TzQLjk1drz3YvR89Ls63Cr5pW3SP14fiE7HPxi4SvwHxCcwNPs4eHoNzY12HhzjBsSbBQve3NnFo2fbcHKP7G+I37awbvI0Z/JWBYVawzZrV4eCkLV6dsV1TIYPTHJyxs/mX5zBffkUxS4RvWjp5CSMRLHN4oQhIDgK8dQGG/qbB5bFM4rDgh4F5S+A8gD/TvALSdaO8EQC0W+D81jfyNS+/nhZsovuZ0fKYAxy8DOa4A3CAnHHN6nHkjAWYw+IgAZgIvC29RepuFhx3QQl2JAlMecAtnsABIk26xz1n3a0RB3A/E3FrmJVhVlI9FnnnbcBwu1nwAMtvOIDi2VGW32R5gJXU7Rxy6ziwgjxh2Xxq7532WjGf+nunZItWIPH+VsG5FsH3XYtgXd4qrLDCCiussMIKK6ywwgorrLDCCiussMIKK6ywwgorrLDCCiussMIKK6ywwgorrLDCCiussMIKK6zwswQbYGrf1czzONQaGhoaGs9+/A9B+d1aVcgO3AAAAABJRU5ErkJggg==';

export async function addCerts(c: Client, now: Date, level: string) {
  const d = (days: number) => localDate(plus(now, days * DAY), 'Asia/Taipei');
  for (const [cert_type, lv, issuer, exp] of [
    ['coach_license', level, '足球協會', d(700)], ['cpr_aed', '', '紅十字會', d(400)],
    ['background_check', '', '警察局', d(300)], ['liability_insurance', '保額 100 萬', '示範產險', d(320)],
  ]) await c.post('/profile/certs', { cert_type, level: lv, issuer, cert_number: 'SAMPLE', expires_on: exp, file_base64: SAMPLE, consent: true });
}
export async function approveCoach(admin: Client, coachId: string) {
  const q = await admin.get('/admin/queue');
  for (const x of q.certs) await admin.post(`/admin/certs/${x.id}`, { approve: true });
  await admin.post(`/admin/coaches/${coachId}`, { status: 'verified' });
}
export const clubBody = (name: string, tax_id: string, region = '台北市', market = 'TW') => ({ name, tax_id, region, market, survey_email: 'club@example.invalid' });
export const coachBody = (full_name: string, o: object = {}) => ({
  full_name, bio: '', emergency_contact_name: '家屬', emergency_contact_phone: '0900000000', coaching_years: 5, service_regions: ['台北市'], age_groups: ['U8', 'U10'],
  course_types: ['團體訓練'], equipment: '', market: 'TW', rate_min: 800, rate_max: 1600, tax_residency: 'resident', no_violation: true, ...o,
});
export const jobBody = (o: object = {}) => ({
  title: 'U10 週間團訓', course_type: '團體訓練', age_group: 'U10', region: '台北市', venue: '河濱公園足球場', headcount: 16, note: '', fee_per_session: 1800, ...o,
});

/** 發案並付款；案件隨即上架（或通知指定教練）。 */
export async function publish(club: Client, body: object) {
  const { id, platform_fee_bps } = await club.post('/jobs', body);
  await club.post(`/jobs/${id}/pay`, { platform_fee_bps });
  await club.post(`/jobs/${id}/sandbox-pay`);
  return id as string;
}
/** 指定教練的案件：發案、付款、教練接受，回傳合約 id。 */
export async function makeContract(club: Client, coach: Client & { id: string }, slot_ids: string[], o: object = {}) {
  const id = await publish(club, jobBody({ coach_id: coach.id, slot_ids, ...o }));
  return (await coach.post(`/jobs/${id}/respond`, { accept: true })).contract_id as string;
}
export async function sign(c: Client, contractId: string, signer_name: string) {
  const { contract: k } = await c.get(`/contracts/${contractId}`);
  return c.post(`/contracts/${contractId}/sign`, { version: k.version, document_sha256: k.document_sha256, signer_name });
}
export async function signBoth(club: Client, coach: Client, id: string, names = ['教練', '業主代表']) {
  await sign(coach, id, names[0]!);
  await sign(club, id, names[1]!);
}
export const surveyBody = (n: number, scores: number[] = [5, 5, 5, 5, 5], o: object = {}) => ({
  parent_name: `家長${n}`, phone: `09${String(n).padStart(8, '0')}`, email: `parent${n}@example.invalid`, child_name: `孩子${n}`,
  prepared: scores[0], teaching: scores[1], progress: scores[2], safety: scores[3], communication: scores[4], renew: 'yes', comment: '', consent: true, ...o,
});
const LOG = { attendance: 15, content: '動態暖身 10 分鐘；2 對 1 傳切配合；小場比賽 20 分鐘；收操伸展。', incident: false };

/** 示範資料：以可控時鐘從四週前開始，實際走完各種流程。所有人名、單位均為虛構。 */
export async function seedDemo(app: App, db: Db) {
  const real = new Date();
  const TZ = 'Asia/Taipei', midnight = zonedTime(localDate(real, TZ), '00:00', TZ);
  const at = (day: number, hour: number) => plus(midnight, day * DAY + hour * HOUR);
  const go = (d: Date) => app.setClock(d);
  go(at(-28, 9));
  await createAdmin(db, app.now(), { email: 'admin@demo.invalid' }, '平台審核員');
  const admin = await Client.signIn(app, 'admin@demo.invalid');

  const club = async (mail: string, person: string, body: object) => {
    const c = await Client.signUp(app, `${mail}@demo.invalid`, 'club_admin', person);
    const { id } = await c.put('/club', body);
    await admin.post(`/admin/clubs/${id}`, { status: 'verified' });
    return { c, id };
  };
  const lu = await club('club-a', '王經理', { ...clubBody('北辰少年足球俱樂部', '00000001'), survey_email: 'office@beichen.invalid' });
  const rong = await club('club-b', '蔡主任', { ...clubBody('南灣青訓足球俱樂部', '00000002', '高雄市'), survey_email: 'office@nanwan.invalid' });

  const coach = async (mail: string, level: string, body: { full_name: string }, approve = true) => {
    const c = await Client.signUp(app, `${mail}@demo.invalid`, 'coach', body.full_name);
    const { id } = await c.put('/profile', body);
    await addCerts(c, real, level);
    if (approve) await approveCoach(admin, id);
    return Object.assign(c, { id: id as string });
  };
  const lin = await coach('coach-lin', 'C 級', coachBody('林家豪', { coaching_years: 8, service_regions: ['台北市', '新北市'], age_groups: ['U8', 'U10', 'U12'], course_types: ['團體訓練', '校園社團'], bio: '專注 U8–U12 基本功與小場對抗，課堂節奏明快。', equipment: '標誌碟、小球門 2 座', rate_min: 1000, rate_max: 1400, home_club_id: rong.id, home_share_bps: 500 }));
  await rong.c.post(`/club/coaches/${lin.id}/affiliation`, { accept: true });
  const chen = await coach('coach-chen', 'B 級', coachBody('陳思穎', { coaching_years: 11, service_regions: ['台北市', '桃園市', '高雄市'], age_groups: ['U10', 'U12', 'U15'], course_types: ['守門員訓練', '個人訓練'], bio: '前職業門將，提供守門員專項與心理建設課程。', equipment: '守門員手套、反彈網', rate_min: 1400, rate_max: 2200 }));
  const huang = await coach('coach-huang', 'C 級', coachBody('黃冠宇', { coaching_years: 6, service_regions: ['台北市', '高雄市'], age_groups: ['U12', 'U15', 'U18'], course_types: ['體能訓練', '團體訓練'], bio: '運動科學背景，擅長青少年體能與傷害預防。', rate_min: 1200, rate_max: 1800}));
  await coach('coach-zheng', 'D 級', coachBody('鄭凱文', { coaching_years: 2, service_regions: ['高雄市'], bio: '大學足球校隊出身，投入幼兒足球啟蒙。', age_groups: ['U6', 'U8'] }), false);

  const slots = async (c: Client, hour: number, days: number[]) => {
    const ids: Record<number, string> = {};
    for (const d of days) await c.post('/slots', { date: localDate(at(d, hour), TZ), start: `${hour}:00`, end: `${hour + 1}:30`, repeat_weeks: 1 });
    for (const s of await c.get('/slots')) ids[Math.round((s.slot_start.getTime() - at(0, hour).getTime()) / DAY)] = s.id;
    return ids;
  };
  const L = await slots(lin, 18, [-21, -19, 3, 5, 7, 10, 12, 14, 17]);
  const C = await slots(chen, 16, [-6, -1, 4, 6, 8, 11, 13, 15]);
  const H = await slots(huang, 19, [2, 6, 9, 13, 16]);
  const teach = async (c: Client, id: string, n: number, d: number, h: number, log: object = LOG) => {
    const s = (await c.get(`/contracts/${id}`)).sessions[n];
    go(at(d, h - 0.4)); await c.post(`/sessions/${s.id}/check-in`);
    go(at(d, h + 1.8)); await c.post(`/sessions/${s.id}/complete`, log);
    return s.id as string;
  };
  const time = (d: number, start: string, end: string) => ({ date: localDate(at(d, 12), TZ), start, end });

  // 1. 已完成並互評，家長問卷結果已公開
  const k1 = await makeContract(lu.c, lin, [L[-21]!, L[-19]!], { title: 'U10 傳控基礎班', fee_per_session: 2000 });
  await signBoth(lu.c, lin, k1, ['林家豪', '王經理']);
  for (const [n, d] of [[0, -21], [1, -19]] as const) { const s = await teach(lin, k1, n, d, 18); await lu.c.post(`/sessions/${s}/release`); }
  await lu.c.post(`/contracts/${k1}/review`, { score: 5, comment: '準時、教案清楚，孩子們很投入。' });
  await lin.post(`/contracts/${k1}/review`, { score: 5, comment: '場地與器材都準備妥當，溝通順暢。' });
  const parents = new Client(app);
  const survey = async (contract: string, answers: number[][]) => {
    const { survey_token: token } = await lu.c.post(`/contracts/${contract}/survey`, { lang: 'zh-TW' });
    for (const [n, a] of answers.entries()) await parents.post(`/survey/${token}`, surveyBody(n + 1, a, { renew: a[2]! > 3 ? 'yes' : 'no' }));
    return (await admin.get('/admin/surveys')).surveys.find((x: any) => x.contract_id === contract).id as string;
  };
  await admin.post(`/admin/surveys/${await survey(k1, [[5, 5, 5, 5, 4], [5, 4, 5, 5, 5], [5, 5, 4, 5, 4], [4, 4, 3, 5, 4], [5, 5, 5, 5, 5], [5, 4, 4, 5, 3]])}/publish`);

  // 2. 進行中：一堂待撥款、一堂即將到來；問卷回收中
  go(at(-8, 10));
  const k2 = await makeContract(lu.c, chen, [C[-1]!, C[4]!], { title: 'U12 守門員專項', course_type: '守門員訓練', age_group: 'U12', headcount: 6, fee_per_session: 2800 });
  await signBoth(lu.c, chen, k2, ['陳思穎', '王經理']);
  // 3. 爭議中
  const k3 = await makeContract(rong.c, chen, [C[-6]!], { title: '門將體驗課', course_type: '守門員訓練', region: '高雄市', venue: '高雄河濱球場', fee_per_session: 2400 });
  await signBoth(rong.c, chen, k3, ['陳思穎', '蔡主任']);
  const s3 = await teach(chen, k3, 0, -6, 16, { ...LOG, attendance: 4, content: '因大雨於 40 分鐘後中止，改於室內講解站位。' });
  await rong.c.post(`/sessions/${s3}/dispute`, { kind: 'quality', reason: '課程因雨只上了約一半，希望按比例退款。' });
  await teach(chen, k2, 0, -1, 16, { ...LOG, attendance: 6, content: '接球手型與倒地撲救；1 對 1 出擊時機；腳下出球。' });
  await survey(k2, [[5, 5, 4, 5, 5], [5, 4, 4, 5, 4], [1, 1, 1, 1, 1]]);

  // 4. 待簽署、指定教練待回覆、公開徵求（已有應徵）、待付款
  go(real);
  const k5 = await makeContract(lu.c, huang, [H[6]!, H[13]!], { title: 'U15 週末體能班', course_type: '體能訓練', age_group: 'U15', fee_per_session: 2400 });
  await sign(huang, k5, '黃冠宇');
  await publish(lu.c, jobBody({ coach_id: lin.id, slot_ids: [L[5]!, L[12]!], title: '校園社團助攻班', course_type: '校園社團', age_group: 'U8', venue: '河濱國小操場', headcount: 20 }));
  const open = await publish(lu.c, jobBody({ title: 'U8 啟蒙班主教練', age_group: 'U8', headcount: 18, note: '需能帶領幼齡學員，現場配一名助教。', sessions: [8, 15, 22, 29].map((d) => time(d, '09:00', '10:30')) }));
  await publish(rong.c, jobBody({ title: '盃賽帶隊教練', course_type: '賽事帶隊', age_group: 'U12', region: '高雄市', venue: '高雄市立足球場', headcount: 14, fee_per_session: 6000, sessions: [time(20, '08:00', '16:00'), time(21, '08:00', '16:00')] }));
  await lin.post(`/jobs/${open}/apply`, { message: '長期帶 U8 梯隊，上午可固定配合。' });
  await huang.post(`/jobs/${open}/apply`, { message: '可搭配體能遊戲。' });
  await lu.c.post('/jobs', jobBody({ title: 'U12 暑期集訓', age_group: 'U12', headcount: 24, fee_per_session: 3000, sessions: [30, 31, 32].map((d) => time(d, '09:00', '12:00')) }));
  await db.query('UPDATE notifications SET read_at = created_at WHERE created_at < $1', [plus(real, -2 * DAY)]);
  app.setClock(real);
}
