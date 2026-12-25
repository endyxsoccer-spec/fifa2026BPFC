import { L } from '../i18n/index.ts';
import { AGE_GROUPS, COURSE_TYPES, RULES } from './config.ts';
import { audit, myClub, myCoach, notifyAdmins, notifyClub, notifyCoach, type Ctx, type Env } from './context.ts';
import { createContract } from './contracts.ts';
import { insert, one } from './db.ts';
import { marketOf } from './markets.ts';
import { assertEligible } from './profiles.ts';
import { refundJob } from './payments.ts';
import { bad, conflict, earliest, isUuid, notFound, plus, uuidv7, zonedTime } from './util.ts';

/**
 * 案件（課程承攬工作）。唯一的發派流程：
 * 發案 → 付款並分配費用 → 上架 → 教練應徵 → 業主選定 → 簽約 → 執行。
 * 指定教練的案件不公開，由該教練接受或婉拒。
 */
export async function createJob(c: Ctx) {
  const club = await myClub(c, true);
  const i = c.input, m = marketOf(club.market);
  const fields = {
    title: i.str('title', L`案件名稱`, { max: 80 }), course_type: i.oneOf('course_type', L`課程類型`, COURSE_TYPES), age_group: i.oneOf('age_group', L`年齡層`, AGE_GROUPS),
    region: i.oneOf('region', L`地區`, m.regions), venue: i.str('venue', L`場地`, { max: 120 }), headcount: i.int('headcount', L`預計人數`, 1, 200),
    note: i.str('note', L`工作說明`, { max: 1000, optional: true }), fee_per_session: i.int('fee_per_session', L`每堂費用`, 1, RULES.maxFee),
  };
  const id = uuidv7();
  let direct: string | null = null;
  let times: { start: Date; end: Date; slot?: string }[];
  if (i.raw.coach_id) {
    direct = i.id('coach_id', L`教練`);
    const coach = await one(c.db, 'SELECT * FROM coaches WHERE id = $1', [direct]);
    if (!coach) throw notFound(L`找不到教練`);
    if (coach.market !== club.market) throw conflict('market_mismatch', L`教練與業主屬於不同市場，目前不支援跨國合約`);
    const ids = i.ids('slot_ids', L`時段`, RULES.maxSessions);
    // 依固定順序鎖列；後到的業主會等前一筆交易結束，再看到「已被鎖定」
    const slots = await c.db.query('SELECT * FROM coach_availabilities WHERE id = ANY($1::uuid[]) AND coach_id = $2 ORDER BY id FOR UPDATE', [ids, direct]);
    if (slots.length !== ids.length || slots.some((s) => s.status !== 'open')) throw conflict('slot_taken', L`部分時段剛被其他業主選走，請重新選擇`);
    times = slots.map((s) => ({ start: s.slot_start, end: s.slot_end, slot: s.id }));
  } else {
    times = i.list('sessions', L`上課時間`, RULES.maxSessions).map((x) => {
      const d = x.date('date', L`上課`);
      return { start: zonedTime(d, x.clock('start', L`開始`), m.timeZone), end: zonedTime(d, x.clock('end', L`結束`), m.timeZone) };
    });
    for (const t of times) {
      const len = t.end.getTime() - t.start.getTime();
      if (len < 30 * 60_000 || len > 8 * 3600_000) throw bad(L`每堂課須介於 30 分鐘至 8 小時`);
    }
  }
  times.sort((a, b) => a.start.getTime() - b.start.getTime());
  if (times.some((t, n) => n > 0 && t.start < times[n - 1]!.end)) throw bad(L`上課時間互相重疊`);
  if (times[0]!.start < plus(c.now, RULES.minLeadMs)) throw bad(L`最早一堂課須在 3 小時之後`);
  if (direct) await assertEligible(c, direct, times.at(-1)!.end);

  const due_at = earliest(plus(c.now, direct ? RULES.holdMs : RULES.payMs), plus(times[0]!.start, -RULES.closeLeadMs));
  await insert(c.db, 'jobs', {
    id, club_id: club.id, direct_coach_id: direct, ...fields, market: club.market, currency: club.currency,
    platform_fee_bps: club.platform_fee_bps ?? c.cfg.platformFeeBps, payment_fee_bps: c.cfg.paymentFeeBps, status: 'awaiting_payment', due_at, created_at: c.now,
  });
  for (const [n, t] of times.entries()) await insert(c.db, 'job_sessions', { job_id: id, seq: n + 1, starts_at: t.start, ends_at: t.end, availability_id: t.slot });
  if (direct) await c.db.query("UPDATE coach_availabilities SET status = 'held', held_by_job_id = $2 WHERE id = ANY($1::uuid[])", [times.map((t) => t.slot), id]);
  await audit(c, c.user.id, 'job.create', 'job', id, { direct: !!direct, sessions: times.length });
  await notifyAdmins(c, L`${club.name} 發案「${fields.title}」，可於付款前調整抽成`, 'jobs');
  return { id, due_at, platform_fee_bps: club.platform_fee_bps ?? c.cfg.platformFeeBps };
}

const SESSIONS = "(SELECT json_agg(json_build_object('start', s.starts_at, 'end', s.ends_at) ORDER BY s.seq) FROM job_sessions s WHERE s.job_id = j.id) AS sessions";
const FIELDS = `j.id, j.title, j.course_type, j.age_group, j.region, j.venue, j.headcount, j.note, j.fee_per_session, j.currency, j.platform_fee_bps, j.payment_fee_bps, j.status, j.due_at, j.close_reason, j.created_at, ${SESSIONS}`;

/** 業主：自己的案件與應徵者。教練：公開徵求中的案件。 */
export async function listJobs(c: Ctx) {
  if (c.user.role === 'club_admin') {
    const club = await myClub(c);
    return c.db.query(`SELECT ${FIELDS}, d.full_name AS direct_coach,
        (SELECT k.id FROM contracts k WHERE k.job_id = j.id AND k.status <> 'cancelled') AS contract_id,
        (SELECT coalesce(json_agg(json_build_object('coach_id', co.id, 'full_name', co.full_name, 'message', a.message, 'coaching_years', co.coaching_years, 'reputation_score', co.reputation_score::float8, 'review_count', co.review_count) ORDER BY a.created_at), '[]')
         FROM job_applications a JOIN coaches co ON co.id = a.coach_id WHERE a.job_id = j.id AND a.status = 'applied') AS applicants
      FROM jobs j LEFT JOIN coaches d ON d.id = j.direct_coach_id WHERE j.club_id = $1 ORDER BY (j.status IN ('awaiting_payment','open')) DESC, j.created_at DESC LIMIT 100`, [club.id]);
  }
  const coach = await one(c.db, 'SELECT id, market FROM coaches WHERE user_id = $1', [c.user.id]);
  return c.db.query(`SELECT ${FIELDS}, cl.name AS club_name, cl.reputation_score::float8 AS club_score, cl.review_count AS club_review_count,
      (SELECT a.status FROM job_applications a WHERE a.job_id = j.id AND a.coach_id = $1) AS my_status
    FROM jobs j JOIN clubs cl ON cl.id = j.club_id WHERE j.status = 'open' AND j.direct_coach_id IS NULL AND cl.status = 'verified' AND j.market = coalesce($2, j.market) AND j.due_at > $3
    ORDER BY j.created_at DESC LIMIT 100`, [coach?.id ?? null, coach?.market ?? null, c.now]);
}

/** 平台檢視所有案件；抽成於付款前可逐案調整。 */
export const adminJobs = (c: Ctx) => c.db.query(`SELECT ${FIELDS}, cl.name AS club_name, cl.platform_fee_bps AS club_fee_bps, d.full_name AS direct_coach,
    (SELECT count(*)::int FROM job_applications a WHERE a.job_id = j.id AND a.status = 'applied') AS applicants,
    (SELECT k.id FROM contracts k WHERE k.job_id = j.id AND k.status <> 'cancelled') AS contract_id
  FROM jobs j JOIN clubs cl ON cl.id = j.club_id LEFT JOIN coaches d ON d.id = j.direct_coach_id ORDER BY (j.status = 'awaiting_payment') DESC, j.created_at DESC LIMIT 200`);
export async function setJobFee(c: Ctx) {
  const bps = c.input.int('platform_fee_bps', L`平台抽成`, 0, 5000);
  const j = await lockJob(c, c.params.id);
  if (j.status !== 'awaiting_payment' || (await one(c.db, "SELECT 1 FROM escrow_ledger WHERE job_id = $1 AND tx_type = 'deposit'", [j.id]))) throw conflict('payment_started', L`業主已開始付款，無法調整抽成`);
  await c.db.query('UPDATE jobs SET platform_fee_bps = $2 WHERE id = $1', [j.id, bps]);
  if (c.input.bool('club_default')) await c.db.query('UPDATE clubs SET platform_fee_bps = $2 WHERE id = $1', [j.club_id, bps]);
  await audit(c, c.user.id, 'job.fee', 'job', j.id, { from: j.platform_fee_bps, to: bps, club_default: c.input.bool('club_default') });
  await notifyClub(c, j.club_id, L`「${j.title}」的平台抽成已調整為 ${bps / 100}%，請確認後付款`, 'jobs');
  return { ok: true };
}

export async function lockJob(c: Env, id: string | undefined, where = '', args: unknown[] = []) {
  const j = isUuid(id) ? await one(c.db, `SELECT * FROM jobs WHERE id = $1 ${where} FOR UPDATE`, [id, ...args]) : undefined;
  if (!j) throw notFound(L`找不到案件`);
  return j;
}
const jobSessions = (e: Env, id: string) => e.db.query('SELECT * FROM job_sessions WHERE job_id = $1 ORDER BY seq', [id]);
const assertOpen = (c: Ctx, j: any) => { if (j.status !== 'open' || j.due_at <= c.now) throw conflict('job_closed', L`此案件已截止或已選定教練`); };

/** 應徵。確認證照效期涵蓋全部課堂，且該時間沒有其他已預訂的課。 */
export async function applyJob(c: Ctx) {
  const coach = await myCoach(c, true);
  const j = await lockJob(c, c.params.id, 'AND direct_coach_id IS NULL AND market = $2', [coach.market]);
  assertOpen(c, j);
  const s = await jobSessions(c, j.id);
  await assertEligible(c, coach.id, s.at(-1)!.ends_at);
  await assertFree(c, coach.id, s);
  const message = c.input.str('message', L`應徵說明`, { max: 500, optional: true });
  const r = await c.db.query(`INSERT INTO job_applications (job_id, coach_id, message, created_at) VALUES ($1,$2,$3,$4)
    ON CONFLICT (job_id, coach_id) DO UPDATE SET status = 'applied', message = EXCLUDED.message WHERE job_applications.status = 'withdrawn' RETURNING job_id`, [j.id, coach.id, message, c.now]);
  if (!r.length) throw conflict('already_applied', L`您已應徵過此案件`);
  await notifyClub(c, j.club_id, L`${coach.full_name} 應徵「${j.title}」`, 'jobs');
  return { ok: true };
}
export async function withdrawApplication(c: Ctx) {
  const coach = await myCoach(c);
  await c.db.query("UPDATE job_applications SET status = 'withdrawn' WHERE job_id = $1 AND coach_id = $2 AND status = 'applied'", [c.params.id, coach.id]);
  return { ok: true };
}

async function assertFree(e: Env, coachId: string, sessions: any[]) {
  for (const s of sessions)
    if (await one(e.db, "SELECT 1 FROM coach_availabilities WHERE coach_id = $1 AND status <> 'open' AND tstzrange(slot_start, slot_end) && tstzrange($2::timestamptz, $3::timestamptz)", [coachId, s.starts_at, s.ends_at]))
      throw conflict('coach_busy', L`教練在部分上課時間已有其他安排`);
}
/** 佔用教練時間。時段排除約束是最後防線：同一時間不可能被兩個案件訂走。 */
async function book(e: Env, coachId: string, sessions: any[]) {
  await e.db.query('SELECT 1 FROM coaches WHERE id = $1 FOR UPDATE', [coachId]);
  await assertFree(e, coachId, sessions);
  for (const s of sessions) {
    const own = await e.db.query("DELETE FROM coach_availabilities WHERE coach_id = $1 AND status = 'open' AND tstzrange(slot_start, slot_end) && tstzrange($2::timestamptz, $3::timestamptz) RETURNING id", [coachId, s.starts_at, s.ends_at]);
    s.availability_id = uuidv7();
    await insert(e.db, 'coach_availabilities', { id: s.availability_id, coach_id: coachId, slot_start: s.starts_at, slot_end: s.ends_at, status: 'booked', source: own.length ? 'coach' : 'job' });
  }
}

/** 業主從應徵者中選定教練，直接成立待簽合約。 */
export async function selectCoach(c: Ctx) {
  const club = await myClub(c, true);
  const j = await lockJob(c, c.params.id, 'AND club_id = $2', [club.id]);
  assertOpen(c, j);
  const coachId = c.input.id('coach_id', L`教練`);
  const a = await one(c.db, "SELECT 1 FROM job_applications WHERE job_id = $1 AND coach_id = $2 AND status = 'applied'", [j.id, coachId]);
  if (!a) throw notFound(L`此教練已撤回應徵`);
  const s = await jobSessions(c, j.id);
  await assertEligible(c, coachId, s.at(-1)!.ends_at);
  await book(c, coachId, s);
  await c.db.query("UPDATE job_applications SET status = 'selected' WHERE job_id = $1 AND coach_id = $2", [j.id, coachId]);
  const contract_id = await assign(c, j, coachId, s);
  await notifyCoach(c, coachId, L`您獲選承攬「${j.title}」，請簽署合約`, `contract-${contract_id}`);
  return { contract_id };
}
/** 指定教練回覆案件。婉拒即全額退款並結案。 */
export async function respondJob(c: Ctx) {
  const coach = await myCoach(c, true);
  const j = await lockJob(c, c.params.id, 'AND direct_coach_id = $2', [coach.id]);
  assertOpen(c, j);
  if (!c.input.bool('accept')) {
    await closeJob(c, j, L`教練婉拒`);
    await audit(c, c.user.id, 'job.decline', 'job', j.id);
    await notifyClub(c, j.club_id, L`${coach.full_name} 婉拒了「${j.title}」，款項將全額退回`, 'jobs');
    return { ok: true };
  }
  const s = await jobSessions(c, j.id);
  await assertEligible(c, coach.id, s.at(-1)!.ends_at);
  await c.db.query("UPDATE coach_availabilities SET status = 'booked', held_by_job_id = NULL WHERE held_by_job_id = $1", [j.id]);
  const contract_id = await assign(c, j, coach.id, s);
  await notifyClub(c, j.club_id, L`${coach.full_name} 接受了「${j.title}」，請簽署合約`, `contract-${contract_id}`);
  return { contract_id };
}
async function assign(c: Ctx, j: any, coachId: string, sessions: any[]) {
  await c.db.query("UPDATE jobs SET status = 'assigned', due_at = NULL WHERE id = $1", [j.id]);
  await audit(c, c.user.id, 'job.assign', 'job', j.id, { coach_id: coachId });
  return createContract(c, j, coachId, sessions);
}

/** 結案：釋出保留時段；已付款者全額退款。 */
export async function closeJob(e: Env, j: any, reason: string) {
  await e.db.query("UPDATE jobs SET status = 'closed', due_at = NULL, close_reason = $2 WHERE id = $1", [j.id, reason]);
  await e.db.query("UPDATE coach_availabilities SET status = 'open', held_by_job_id = NULL WHERE held_by_job_id = $1", [j.id]);
  await refundJob(e, j);
}
export async function cancelJob(c: Ctx) {
  const club = await myClub(c);
  const j = await lockJob(c, c.params.id, 'AND club_id = $2', [club.id]);
  if (!['awaiting_payment', 'open'].includes(j.status)) throw conflict('job_closed', L`此案件已截止或已選定教練`);
  await closeJob(c, j, L`業主撤回`);
  await audit(c, c.user.id, 'job.cancel', 'job', j.id);
  const who = j.direct_coach_id && j.status === 'open' ? [{ coach_id: j.direct_coach_id }] : await c.db.query("SELECT coach_id FROM job_applications WHERE job_id = $1 AND status = 'applied'", [j.id]);
  for (const a of who) await notifyCoach(c, a.coach_id, L`「${j.title}」已由業主撤回`, 'jobs');
  return { ok: true };
}

/** 款項入帳後上架；指定教練的案件改為通知該教練。 */
export async function publishJob(e: Env, j: any) {
  const first = await one(e.db, 'SELECT min(starts_at) AS t FROM job_sessions WHERE job_id = $1', [j.id]);
  const last = plus(first.t, -RULES.closeLeadMs);
  await e.db.query("UPDATE jobs SET status = 'open', due_at = $2 WHERE id = $1", [j.id, j.direct_coach_id ? earliest(plus(e.now, RULES.replyMs), last) : last]);
  if (j.direct_coach_id) {
    const club = await one(e.db, 'SELECT name FROM clubs WHERE id = $1', [j.club_id]);
    await notifyCoach(e, j.direct_coach_id, L`${club.name} 指定您承攬「${j.title}」，請於期限內回覆`, 'deals');
  }
  await notifyClub(e, j.club_id, j.direct_coach_id ? L`「${j.title}」付款完成，已通知教練` : L`「${j.title}」付款完成，案件已上架`, 'jobs');
}

/** 合約在生效前取消：公開案件重新上架，免重新付款；來不及再找人或指定案件則退款結案。 */
export async function releaseJob(e: Env, jobId: string, coachId: string, reason: string) {
  const j = await lockJob(e, jobId);
  await e.db.query("UPDATE job_applications SET status = 'dropped' WHERE job_id = $1 AND coach_id = $2", [jobId, coachId]);
  const first = await one(e.db, 'SELECT min(starts_at) AS t FROM job_sessions WHERE job_id = $1', [jobId]);
  const due = plus(first.t, -RULES.closeLeadMs);
  if (j.direct_coach_id || due <= e.now) return closeJob(e, j, reason);
  await e.db.query("UPDATE jobs SET status = 'open', due_at = $2 WHERE id = $1", [jobId, due]);
  await notifyClub(e, j.club_id, L`「${j.title}」已重新上架，您可改選其他教練`, 'jobs');
}

/** 首頁待辦：合約，加上需要處理的案件。 */
export async function listDeals(c: Ctx) {
  const side = c.user.role === 'club_admin' ? 'club' : 'coach';
  const owner = side === 'club' ? await myClub(c) : await myCoach(c);
  const jobs = side === 'club'
    ? await c.db.query(`SELECT ${FIELDS}, d.full_name AS direct_coach, (SELECT count(*)::int FROM job_applications a WHERE a.job_id = j.id AND a.status = 'applied') AS applicants
        FROM jobs j LEFT JOIN coaches d ON d.id = j.direct_coach_id WHERE j.club_id = $1 AND j.status IN ('awaiting_payment','open') ORDER BY j.created_at DESC`, [owner.id])
    : await c.db.query(`SELECT ${FIELDS}, cl.name AS club_name FROM jobs j JOIN clubs cl ON cl.id = j.club_id WHERE j.direct_coach_id = $1 AND j.status = 'open' ORDER BY j.created_at DESC`, [owner.id]);
  const contracts = await c.db.query(`SELECT k.id, k.status, k.version, k.total_amount, k.currency, k.due_at, j.frozen_at, j.title, j.venue, cl.name AS club_name, co.full_name AS coach_name,
      (SELECT count(*)::int FROM service_sessions s WHERE s.contract_id = k.id) AS sessions,
      (SELECT count(*)::int FROM service_sessions s WHERE s.contract_id = k.id AND s.status IN ('settled','cancelled')) AS closed_sessions,
      (SELECT count(*)::int FROM service_sessions s WHERE s.contract_id = k.id AND s.status = 'done') AS to_confirm,
      (SELECT count(*)::int FROM service_sessions s WHERE s.contract_id = k.id AND s.status = 'scheduled' AND s.ends_at <= $2) AS to_finish,
      (SELECT min(s.starts_at) FROM service_sessions s WHERE s.contract_id = k.id AND s.status = 'scheduled' AND s.ends_at > $2) AS next_at,
      EXISTS (SELECT 1 FROM contract_signatures g WHERE g.contract_id = k.id AND g.version = k.version AND g.party = '${side}') AS i_signed,
      EXISTS (SELECT 1 FROM reviews r WHERE r.contract_id = k.id AND r.direction LIKE '${side}_to_%') AS i_reviewed
    FROM contracts k JOIN jobs j ON j.id = k.job_id JOIN clubs cl ON cl.id = k.club_id JOIN coaches co ON co.id = k.coach_id
    WHERE k.${side}_id = $1 ORDER BY k.created_at DESC LIMIT 100`, [owner.id, c.now]);
  return { jobs, contracts };
}
