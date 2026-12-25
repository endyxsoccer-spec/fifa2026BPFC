import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Client, inviteBody, makeContract, seedDemo, sign, signAndPay } from '../src/core/seed.ts';
import { DAY, HOUR, plus } from '../src/core/util.ts';
import { LOG, openDb, PG_URL, webhook, world } from './helpers.ts';
import { createApp } from '../src/core/app.ts';

type W = Awaited<ReturnType<typeof world>>;
let w: W, club: Awaited<ReturnType<W['club']>>, coach: Awaited<ReturnType<W['coach']>>;
before(async () => { w = await world(); club = await w.club(); coach = await w.coach(); });
after(() => w.close());
// 每個測試用不同日期的時段，並把時鐘撥回起點，避免互相影響
let day = 3;
const fresh = async (c: Client = coach, n = 1) => { w.app.setClock(w.T0); await w.db.query("UPDATE auth_sessions SET expires_at='2027-01-01'"); const ids: string[] = [], days: number[] = []; for (let i = 0; i < n; i++) { days.push(day); ids.push(await w.slot(c, day++)); } return { ids, days }; };
const code = (c: string) => (e: any) => { assert.equal(e.code, c); return true; };
const detail = (id: string, c: Client = club) => c.get(`/contracts/${id}`);
const ledger = async (id: string) => Object.fromEntries((await w.db.query('SELECT tx_type, sum(amount)::float8 AS a FROM escrow_ledger WHERE contract_id=$1 GROUP BY tx_type', [id])).map((r) => [r.tx_type, r.a]));
const active = async (n = 1, o: object = {}) => {
  const { ids, days } = await fresh(coach, n);
  const id = await makeContract(club, coach, inviteBody(coach.id, ids, o));
  await signAndPay(club, coach, id);
  return { id, days, sessions: (await detail(id)).sessions };
};
const teach = async (s: any, d: number) => { w.app.setClock(plus(w.start(d), 2 * HOUR)); await coach.post(`/sessions/${s.id}/log`, LOG); };

test('併發搶約：多家俱樂部同時搶同一時段，只有一家成功', { skip: !PG_URL && '需要 TEST_DATABASE_URL' }, async () => {
  const clubs = await Promise.all(Array.from({ length: 8 }, () => 0)).then(async (a) => { const r = []; for (const _ of a) r.push(await w.club()); return r; });
  for (let round = 0; round < 5; round++) {
    const { ids } = await fresh(coach, 2);
    const res = await Promise.all(clubs.map((c, i) => c.raw('POST', '/invitations', inviteBody(coach.id, i % 2 ? ids : [...ids].reverse()))));
    assert.deepEqual(res.map((r) => r.status).sort(), [200, ...Array(7).fill(409)]);
  }
});
test('時段鎖定 5 分鐘後可由其他俱樂部接手，原邀約無法再送出', async () => {
  const other = await w.club();
  const { ids } = await fresh();
  const { id } = await club.post('/invitations', inviteBody(coach.id, ids));
  await assert.rejects(other.post('/invitations', inviteBody(coach.id, ids)), code('slot_taken'));
  w.app.setClock(plus(w.T0, 5 * 60_000 + 1000));
  await other.post('/invitations', inviteBody(coach.id, ids));
  await assert.rejects(club.post(`/invitations/${id}/send`), code('invitation_closed'));
});
test('教練逾期未回覆：邀約失效、時段釋出', async () => {
  const { ids } = await fresh();
  const { id } = await club.post('/invitations', inviteBody(coach.id, ids));
  await club.post(`/invitations/${id}/send`);
  w.app.setClock(plus(w.T0, 25 * HOUR));
  await assert.rejects(coach.post(`/invitations/${id}/respond`, { accept: true }), code('invitation_closed'));
  await w.app.sweep();
  assert.equal((await coach.get('/slots')).find((s: any) => s.id === ids[0]).status, 'open');
});
test('資料庫層拒絕重疊時段', async () => {
  const { ids } = await fresh();
  const s = (await w.db.query('SELECT * FROM coach_availabilities WHERE id=$1', [ids[0]]))[0];
  await assert.rejects(w.db.query('INSERT INTO coach_availabilities (id, coach_id, slot_start, slot_end) VALUES (gen_random_uuid(),$1,$2,$3)', [coach.id, plus(s.slot_start, HOUR), plus(s.slot_end, HOUR)]), /conflicting key|exclusion/);
});
test('證照在最後一堂課前到期：禁止邀約', async () => {
  const c2 = await w.coach();
  const { ids } = await fresh(c2);
  await w.db.query("UPDATE coach_certifications SET expires_on='2026-03-03' WHERE coach_id=$1 AND cert_type='cpr_aed'", [c2.id]);
  await assert.rejects(club.post('/invitations', inviteBody(c2.id, ids)), code('certs_invalid'));
  w.app.setClock(plus(w.T0, 2 * DAY));
  assert.ok(!(await club.get('/coaches')).some((x: any) => x.id === c2.id), '過期後不出現在搜尋結果');
});
test('冪等：同一鍵重送只建立一次；同鍵不同內容被拒', async () => {
  const { ids } = await fresh();
  const body = inviteBody(coach.id, ids);
  const [a, b] = await Promise.all([club.post('/invitations', body, 'same-key-1'), club.post('/invitations', body, 'same-key-1')]);
  assert.equal(a.id, b.id);
  assert.equal((await club.raw('POST', '/invitations', { ...body, title: '別的' }, 'same-key-1')).status, 422);
  await club.post(`/invitations/${a.id}/cancel`);
});
test('條款修訂：版本遞增、舊簽章失效、舊版本無法簽署', async () => {
  const { ids } = await fresh();
  const id = await makeContract(club, coach, inviteBody(coach.id, ids));
  const v1 = (await detail(id)).contract;
  await sign(coach, id, '教練'); await sign(club, id, '代表');
  assert.equal((await detail(id)).contract.status, 'awaiting_payment');
  await club.post(`/contracts/${id}/revise`, { fee_per_session: 40000, venue: '新場地', headcount: 12, note: '' });
  const v2 = (await detail(id)).contract;
  assert.deepEqual([v2.version, v2.status, v2.total_amount], [2, 'awaiting_signatures', 40000]);
  await assert.rejects(coach.post(`/contracts/${id}/sign`, { version: 1, document_sha256: v1.document_sha256, signer_name: '教練' }), code('stale_version'));
  await assert.rejects(club.post(`/contracts/${id}/pay`), code('not_payable'));
  await signAndPay(club, coach, id);
  assert.equal((await detail(id)).contract.status, 'active');
});
test('完整流程：逐堂結算、恆等式成立、雙向盲評', async () => {
  const { id, days, sessions } = await active(2, { fee_per_session: 33333 });
  await teach(sessions[0], days[0]!);
  await club.post(`/sessions/${sessions[0].id}/confirm`);
  assert.deepEqual(await ledger(id), { deposit: 66666, platform_fee: 3334, coach_payout: 29999 });
  await teach(sessions[1], days[1]!);
  w.app.setClock(plus(w.app.now(), 48 * HOUR + 1000));
  await w.app.sweep(); // 俱樂部未回應 → 自動確認
  const d = await detail(id);
  assert.equal(d.contract.status, 'completed');
  assert.deepEqual(await ledger(id), { deposit: 66666, platform_fee: 6668, coach_payout: 59998 });
  assert.ok((await w.db.query("SELECT status FROM escrow_ledger WHERE contract_id=$1", [id])).every((r) => r.status === 'settled'));

  await club.post(`/contracts/${id}/review`, { score: 2, comment: '遲到' });
  const seen = (await detail(id, coach)).reviews[0];
  assert.equal(seen.hidden, true);
  assert.equal('score' in seen || 'comment' in seen, false, '盲評期間不得洩漏內容');
  assert.equal((await w.db.query('SELECT review_count FROM coaches WHERE id=$1', [coach.id]))[0].review_count, 0);
  await coach.post(`/contracts/${id}/review`, { score: 4 });
  const open = (await detail(id, coach)).reviews.find((r: any) => r.direction === 'club_to_coach');
  assert.equal(open.score, 2);
  assert.equal(Number((await w.db.query('SELECT reputation_score FROM coaches WHERE id=$1', [coach.id]))[0].reputation_score), 2);
  await assert.rejects(club.post(`/reviews/${open.id}/appeal`, { reason: 'x' }), code('forbidden'));
  await coach.post(`/reviews/${open.id}/appeal`, { reason: '簽到紀錄顯示準時' });
  await w.admin.post(`/admin/reviews/${open.id}`, { uphold: true });
  assert.equal((await w.db.query('SELECT reputation_score FROM coaches WHERE id=$1', [coach.id]))[0].reputation_score, null);
});
test('單方評價在期限屆滿後公開', async () => {
  const { id, days, sessions } = await active();
  await teach(sessions[0], days[0]!);
  await club.post(`/sessions/${sessions[0].id}/confirm`);
  await club.post(`/contracts/${id}/review`, { score: 5 });
  w.app.setClock(plus(w.app.now(), 14 * DAY + 1000));
  await w.app.sweep();
  assert.equal((await detail(id, coach)).reviews[0].score, 5);
  await assert.rejects(coach.post(`/contracts/${id}/review`, { score: 1 }), code('review_closed'));
});
test('取消：俱樂部依級距補償、教練取消全額退款、時段釋出', async () => {
  const { id, days, sessions } = await active(3);
  w.app.setClock(plus(w.start(days[0]!), -30 * HOUR));
  assert.equal((await club.post(`/sessions/${sessions[0].id}/cancel`, { reason: '場地維修' })).payable, 18000);
  assert.deepEqual(await ledger(id), { deposit: 108000, platform_fee: 1800, coach_payout: 16200, refund: 18000 });
  assert.equal((await coach.post(`/sessions/${sessions[1].id}/cancel`, { reason: '生病' })).payable, 0);
  await club.post(`/sessions/${sessions[2].id}/cancel`, { reason: '改期' });
  assert.equal((await detail(id)).contract.status, 'cancelled');
  assert.equal((await ledger(id)).refund, 18000 + 36000 + 36000);
});
test('爭議裁決按裁定金額拆帳；未交日誌自動轉爭議', async () => {
  const { id, days, sessions } = await active();
  w.app.setClock(plus(w.start(days[0]!), 1.5 * HOUR + 72 * HOUR));
  await w.app.sweep();
  assert.equal((await detail(id)).sessions[0].dispute_kind, 'missing_log');
  await w.admin.post(`/admin/sessions/${sessions[0].id}/resolve`, { payable_amount: 10001, note: '部分履行' });
  assert.deepEqual(await ledger(id), { deposit: 36000, platform_fee: 1001, coach_payout: 9000, refund: 25999 });
});
test('Webhook：偽造簽章與過期時間戳被拒；重複、亂序、金額不符皆安全', async () => {
  const { ids } = await fresh();
  const id = await makeContract(club, coach, inviteBody(coach.id, ids));
  await sign(coach, id, 'a'); await sign(club, id, 'b');
  const ev = (type: string, eid: string, data: object, min = 0) => ({ id: eid, type, occurred_at: plus(w.app.now(), min * 60_000).toISOString(), data: { contract_id: id, ...data } });
  const good = ev('deposit.succeeded', 'e1', { amount: 36000, currency: 'CNY' });
  assert.equal((await webhook(w.app, good, { secret: 'wrong' })).status, 401);
  assert.equal((await webhook(w.app, good, { ts: w.app.now().getTime() - 6 * 60_000 })).status, 401);
  await club.post(`/contracts/${id}/pay`);
  assert.equal((await webhook(w.app, ev('deposit.succeeded', 'e0', { amount: 1, currency: 'CNY' }))).body.result, 'amount_mismatch');
  assert.equal((await detail(id)).contract.status, 'awaiting_payment');
  // 拒付勝訴（較新）先到，拒付開啟（較舊）後到 → 不得凍結
  assert.equal((await webhook(w.app, ev('chargeback.closed', 'c2', { outcome: 'won' }, 2))).body.result, 'applied');
  assert.equal((await webhook(w.app, ev('chargeback.opened', 'c1', {}, 1))).body.result, 'ignored');
  const many = await Promise.all(Array.from({ length: 6 }, () => webhook(w.app, good)));
  assert.ok(many.every((r) => r.status === 200));
  assert.equal(many.filter((r) => r.body.duplicate).length, 5);
  assert.equal((await webhook(w.app, { ...good, id: 'e1-again' })).body.result, 'ignored');
  assert.deepEqual(await ledger(id), { deposit: 36000 });
  assert.equal((await webhook(w.app, ev('deposit.succeeded', 'e9', { contract_id: 'nope' }))).status, 200);
});
test('逾期付款取消後款項才到：全額退回', async () => {
  const { ids } = await fresh();
  const id = await makeContract(club, coach, inviteBody(coach.id, ids));
  await sign(coach, id, 'a'); await sign(club, id, 'b');
  await club.post(`/contracts/${id}/pay`);
  w.app.setClock(plus(w.T0, 49 * HOUR)); await w.app.sweep();
  assert.equal((await detail(id)).contract.status, 'cancelled');
  await webhook(w.app, { id: 'late', type: 'deposit.succeeded', occurred_at: w.app.now().toISOString(), data: { contract_id: id, amount: 36000, currency: 'CNY' } });
  assert.deepEqual(await ledger(id), { deposit: 36000, refund: 36000 });
});
test('拒付凍結撥款，勝訴後恢復', async () => {
  const { id, days, sessions } = await active();
  await teach(sessions[0], days[0]!);
  const cb = (type: string, eid: string, ms: number, data = {}) => webhook(w.app, { id: eid, type, occurred_at: plus(w.app.now(), ms).toISOString(), data: { contract_id: id, ...data } });
  await cb('chargeback.opened', 'f1', 0);
  await club.post(`/sessions/${sessions[0].id}/confirm`);
  await w.app.sweep();
  const states = async () => (await w.db.query("SELECT status FROM escrow_ledger WHERE contract_id=$1 AND tx_type<>'deposit'", [id])).map((r) => r.status);
  assert.ok((await states()).every((s) => s === 'pending'));
  await cb('chargeback.closed', 'f2', 1000, { outcome: 'won' });
  await w.app.sweep();
  assert.ok((await states()).every((s) => s === 'settled'));
});
test('越權存取：非當事人看不到合約、課堂與證照檔案', async () => {
  const { id, sessions } = await active();
  const [otherClub, otherCoach] = [await w.club(), await w.coach()];
  for (const x of [otherClub, otherCoach]) assert.equal((await x.raw('GET', `/contracts/${id}`)).status, 404);
  assert.equal((await otherClub.raw('POST', `/contracts/${id}/pay`)).status, 404);
  assert.equal((await otherCoach.raw('POST', `/sessions/${sessions[0].id}/check-in`)).status, 404);
  assert.equal((await club.raw('POST', `/sessions/${sessions[0].id}/log`, LOG)).status, 403);
  assert.equal((await club.raw('GET', '/admin/queue')).status, 403);
  assert.equal((await new Client(w.app).raw('GET', '/me')).status, 401);
  const files = await w.db.query('SELECT f.id, cc.cert_type FROM files f JOIN coach_certifications cc ON cc.file_id=f.id WHERE cc.coach_id=$1', [coach.id]);
  const lic = files.find((f) => f.cert_type === 'coach_license').id, bg = files.find((f) => f.cert_type === 'background_check').id;
  assert.equal((await club.raw('GET', `/files/${lic}`)).status, 404);
  assert.equal((await coach.raw('GET', `/files/${lic}`)).status, 200);
  assert.equal((await w.admin.raw('GET', `/files/${bg}`)).status, 410, '無犯罪紀錄原檔審核後即刪除');
});
test('聯絡方式在付款生效前不揭露', async () => {
  const { ids } = await fresh();
  const pub = JSON.stringify(await club.get(`/coaches/${coach.id}`));
  assert.ok(!/@test\.invalid|0900000000/.test(pub));
  const id = await makeContract(club, coach, inviteBody(coach.id, ids));
  assert.equal((await detail(id)).contact, null);
  await signAndPay(club, coach, id);
  assert.match((await detail(id)).contact.email, /@test\.invalid/);
});
test('原屬俱樂部分成：確認後才生效，且不得自邀自抽', async () => {
  const home = await w.club('母隊');
  const c = await w.coach({ home_club_id: home.id, home_share_bps: 500 });
  const run = async (by: typeof club) => { const { ids } = await fresh(c); return ledgerSplit(await makeContract(by, c, inviteBody(c.id, ids))); };
  const ledgerSplit = async (id: string) => (await w.db.query('SELECT terms FROM contracts WHERE id=$1', [id]))[0].terms.split.homeShare;
  assert.equal(await run(club), 0);
  await home.post(`/club/coaches/${c.id}/affiliation`, { accept: true });
  assert.equal(await run(club), 1800);
  assert.equal(await run(home), 0);
});
test('非居民教練：稅額須人工核定才撥款；俱樂部看不到稅額', async () => {
  const c = await w.coach({ tax_residency: 'other' });
  const { ids, days } = await fresh(c);
  const id = await makeContract(club, c, inviteBody(c.id, ids));
  await signAndPay(club, c, id);
  const s = (await detail(id)).sessions[0];
  w.app.setClock(plus(w.start(days[0]!), 2 * HOUR));
  await c.post(`/sessions/${s.id}/log`, LOG);
  await club.post(`/sessions/${s.id}/confirm`);
  assert.deepEqual(await ledger(id), { deposit: 36000 });
  await w.admin.post(`/admin/sessions/${s.id}/tax`, { amount: 4400 });
  assert.deepEqual(await ledger(id), { deposit: 36000, platform_fee: 3600, tax_withholding: 4400, coach_payout: 28000 });
  const seen = (await detail(id)).ledger;
  assert.ok(!seen.some((l: any) => l.tx_type === 'tax_withholding'));
  assert.equal(seen.find((l: any) => l.tx_type === 'coach_payout').amount, 32400);
});
test('驗證碼：錯誤 5 次即失效', async () => {
  const c = new Client(w.app);
  const { demo_code } = await c.post('/auth/code', { identifier: 'admin@test.invalid' });
  const wrong = demo_code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) assert.equal((await c.raw('POST', '/auth/verify', { identifier: 'admin@test.invalid', code: wrong })).status, 400);
  assert.equal((await c.raw('POST', '/auth/verify', { identifier: 'admin@test.invalid', code: demo_code })).status, 400);
});
test('稽核、簽章不可改；金流帳金額不可改、不可刪', async () => {
  await assert.rejects(w.db.query('DELETE FROM audit_logs'), /append-only/);
  await assert.rejects(w.db.query("UPDATE contract_signatures SET signer_name='x'"), /append-only/);
  await assert.rejects(w.db.query('UPDATE escrow_ledger SET amount = amount + 1'), /immutable/);
  await assert.rejects(w.db.query('DELETE FROM escrow_ledger'), /append-only/);
});
test('全部合約對帳平衡', async () => {
  const { contracts } = await w.admin.get('/admin/reconcile');
  assert.ok(contracts.length >= 8);
  assert.deepEqual(contracts.filter((r: any) => !r.balanced), []);
});
test('示範資料可完整建立', async () => {
  const { db, close } = await openDb();
  try {
    const app = createApp(db, { ...w.cfg, sweepOnRequest: true });
    await seedDemo(app, db);
    const q = await (await Client.signIn(app, 'admin@demo.invalid')).get('/admin/queue');
    assert.deepEqual([q.coaches.length, q.disputes.length, q.taxes.length], [1, 1, 1]);
  } finally { await close(); }
});
