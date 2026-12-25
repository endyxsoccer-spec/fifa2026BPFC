import { AGE_GROUPS, COURSE_TYPES, RULES } from './config.ts';
import { audit, myClub, myCoach, notifyClub, notifyCoach, type Ctx } from './context.ts';
import { createContract } from './contracts.ts';
import { insert, one } from './db.ts';
import { marketOf } from './markets.ts';
import { bad, conflict, earliest, isUuid, notFound, plus, uuidv7 } from './util.ts';
import { assertEligible } from './profiles.ts';

const MAX_FEE = 100_000_000;

// ── 需求單（俱樂部發布，教練應徵） ─────────────────────────────
export async function createRequest(c: Ctx) {
  const club = await myClub(c, true);
  const i = c.input;
  const id = uuidv7();
  await insert(c.db, 'course_requests', {
    id, club_id: club.id, title: i.str('title', '課程名稱', { max: 80 }), course_type: i.oneOf('course_type', '課程類型', COURSE_TYPES),
    age_group: i.oneOf('age_group', '年齡層', AGE_GROUPS), region: i.oneOf('region', '地區', marketOf(club.market).regions), venue: i.str('venue', '場地', { max: 120 }),
    headcount: i.int('headcount', '預計人數', 1, 200), schedule_text: i.str('schedule_text', '上課時間', { max: 200 }),
    session_count: i.int('session_count', '堂數', 1, 200), fee_per_session: i.int('fee_per_session', '每堂酬勞', 1, MAX_FEE),
    description: i.str('description', '補充說明', { max: 1000, optional: true }), created_at: c.now,
  });
  await audit(c, c.user.id, 'request.create', 'request', id);
  return { id };
}
export async function listRequests(c: Ctx) {
  if (c.user.role === 'club_admin') {
    const club = await myClub(c);
    return c.db.query(`SELECT r.*, cl.name AS club_name, cl.currency,
      (SELECT coalesce(json_agg(json_build_object('coach_id', co.id, 'full_name', co.full_name, 'message', a.message, 'status', a.status, 'coaching_years', co.coaching_years, 'reputation_score', co.reputation_score::float8) ORDER BY a.created_at), '[]')
       FROM course_applications a JOIN coaches co ON co.id = a.coach_id WHERE a.request_id = r.id AND a.status <> 'withdrawn') AS applicants
      FROM course_requests r JOIN clubs cl ON cl.id = r.club_id WHERE r.club_id = $1 ORDER BY r.status DESC, r.created_at DESC LIMIT 100`, [club.id]);
  }
  const coach = await one(c.db, 'SELECT id, market FROM coaches WHERE user_id = $1', [c.user.id]);
  return c.db.query(`SELECT r.*, cl.name AS club_name, cl.currency, cl.reputation_score::float8 AS club_score, cl.review_count AS club_review_count,
      (SELECT a.status FROM course_applications a WHERE a.request_id = r.id AND a.coach_id = $1) AS my_status
    FROM course_requests r JOIN clubs cl ON cl.id = r.club_id WHERE r.status = 'open' AND cl.status = 'verified' AND cl.market = coalesce($2, cl.market) ORDER BY r.created_at DESC LIMIT 100`, [coach?.id ?? null, coach?.market ?? null]);
}
export async function closeRequest(c: Ctx) {
  const club = await myClub(c);
  const r = await c.db.query("UPDATE course_requests SET status = 'closed' WHERE id = $1 AND club_id = $2 RETURNING id", [c.params.id, club.id]);
  if (!r.length) throw notFound('找不到需求單');
  return { ok: true };
}
export async function applyRequest(c: Ctx) {
  const coach = await myCoach(c, true);
  const r = await one(c.db, "SELECT * FROM course_requests WHERE id = $1 AND status = 'open'", [c.params.id]);
  if (!r) throw notFound('此需求單已關閉');
  const message = c.input.str('message', '應徵說明', { max: 500, optional: true });
  await c.db.query(`INSERT INTO course_applications (id, request_id, coach_id, message, created_at) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (request_id, coach_id) DO UPDATE SET status = CASE WHEN course_applications.status = 'withdrawn' THEN 'applied' ELSE course_applications.status END, message = EXCLUDED.message`,
    [uuidv7(), r.id, coach.id, message, c.now]);
  await notifyClub(c, r.club_id, `${coach.full_name} 應徵「${r.title}」`, 'requests');
  return { ok: true };
}
export async function withdrawApplication(c: Ctx) {
  const coach = await myCoach(c);
  await c.db.query("UPDATE course_applications SET status = 'withdrawn' WHERE request_id = $1 AND coach_id = $2 AND status = 'applied'", [c.params.id, coach.id]);
  return { ok: true };
}

// ── 邀約：鎖定時段 5 分鐘 → 送出 → 教練 24 小時內回覆 ──────────────
export async function holdInvitation(c: Ctx) {
  const club = await myClub(c, true);
  const i = c.input;
  const coachId = i.id('coach_id', '教練');
  const ids = i.ids('slot_ids', '時段', RULES.maxSlots);
  const coach = await one(c.db, 'SELECT * FROM coaches WHERE id = $1', [coachId]);
  if (!coach) throw notFound('找不到教練');
  if (coach.user_id === c.user.id) throw bad('不可邀約自己');
  if (coach.market !== club.market) throw conflict('market_mismatch', '教練與俱樂部屬於不同市場，目前不支援跨國合約');

  // 依固定順序鎖列；後到的俱樂部會等前一筆交易結束，再看到「已被鎖定」
  const slots = await c.db.query('SELECT * FROM coach_availabilities WHERE id = ANY($1::uuid[]) AND coach_id = $2 ORDER BY id FOR UPDATE', [ids, coachId]);
  if (slots.length !== ids.length || slots.some((s) => s.status !== 'open')) throw conflict('slot_taken', '部分時段剛被其他俱樂部選走，請重新選擇');
  slots.sort((a, b) => a.slot_start - b.slot_start);
  if (slots[0].slot_start < plus(c.now, RULES.minLeadMs)) throw bad('最早一堂課須在 3 小時之後');
  await assertEligible(c, coachId, slots.at(-1).slot_end);

  let requestId: string | null = null;
  if (i.raw.request_id) {
    requestId = i.id('request_id', '需求單');
    if (!(await one(c.db, 'SELECT 1 FROM course_requests WHERE id = $1 AND club_id = $2', [requestId, club.id]))) throw notFound('找不到需求單');
  }
  // 原屬俱樂部就是聘用方、或尚未確認所屬關係時，不拆介紹分成
  const homeApplies = coach.home_club_id && coach.home_club_confirmed_at && coach.home_club_id !== club.id;
  const id = uuidv7();
  await insert(c.db, 'invitations', {
    id, club_id: club.id, coach_id: coachId, request_id: requestId,
    title: i.str('title', '課程名稱', { max: 80 }), course_type: i.oneOf('course_type', '課程類型', COURSE_TYPES), age_group: i.oneOf('age_group', '年齡層', AGE_GROUPS),
    venue: i.str('venue', '場地', { max: 120 }), headcount: i.int('headcount', '預計人數', 1, 200), note: i.str('note', '備註', { max: 1000, optional: true }),
    fee_per_session: i.int('fee_per_session', '每堂酬勞', 1, MAX_FEE), currency: club.currency,
    platform_fee_bps: c.cfg.platformFeeBps, home_club_id: homeApplies ? coach.home_club_id : null, home_share_bps: homeApplies ? coach.home_share_bps : 0,
    status: 'holding', expires_at: plus(c.now, RULES.holdMs), created_at: c.now,
  });
  for (const s of slots) await insert(c.db, 'invitation_slots', { invitation_id: id, availability_id: s.id, slot_start: s.slot_start, slot_end: s.slot_end });
  await c.db.query("UPDATE coach_availabilities SET status = 'held', held_by_invitation_id = $2 WHERE id = ANY($1::uuid[])", [ids, id]);
  await audit(c, c.user.id, 'invitation.hold', 'invitation', id, { slots: ids.length });
  return { id, expires_at: plus(c.now, RULES.holdMs) };
}

async function lockInvitation(c: Ctx, side: 'club' | 'coach') {
  const owner = side === 'club' ? await myClub(c) : await myCoach(c);
  const inv = isUuid(c.params.id) ? await one(c.db, `SELECT * FROM invitations WHERE id = $1 AND ${side}_id = $2 FOR UPDATE`, [c.params.id, owner.id]) : undefined;
  if (!inv) throw notFound('找不到邀約');
  return { inv, owner };
}
const assertLive = (c: Ctx, inv: any, status: string) => {
  if (inv.status !== status || inv.expires_at <= c.now) throw conflict('invitation_closed', '此邀約已逾時或已處理');
};
export async function releaseSlots(c: Pick<Ctx, 'db'>, invitationId: string) {
  await c.db.query("UPDATE coach_availabilities SET status = 'open', held_by_invitation_id = NULL WHERE held_by_invitation_id = $1 AND status = 'held'", [invitationId]);
}

export async function sendInvitation(c: Ctx) {
  const { inv, owner } = await lockInvitation(c, 'club');
  assertLive(c, inv, 'holding');
  const first = await one(c.db, 'SELECT min(slot_start) AS t FROM invitation_slots WHERE invitation_id = $1', [inv.id]);
  const expires_at = earliest(plus(c.now, RULES.replyMs), plus(first.t, -3600_000));
  await c.db.query("UPDATE invitations SET status = 'sent', expires_at = $2 WHERE id = $1", [inv.id, expires_at]);
  if (inv.request_id) await c.db.query("UPDATE course_applications SET status = 'invited' WHERE request_id = $1 AND coach_id = $2", [inv.request_id, inv.coach_id]);
  await audit(c, c.user.id, 'invitation.send', 'invitation', inv.id);
  await notifyCoach(c, inv.coach_id, `${owner.name} 邀請您承攬「${inv.title}」，請於期限內回覆`, 'deals');
  return { id: inv.id, expires_at };
}
export async function cancelInvitation(c: Ctx) {
  const { inv } = await lockInvitation(c, 'club');
  if (!['holding', 'sent'].includes(inv.status)) throw conflict('invitation_closed', '此邀約已處理，無法撤回');
  await c.db.query("UPDATE invitations SET status = 'cancelled' WHERE id = $1", [inv.id]);
  await releaseSlots(c, inv.id);
  await audit(c, c.user.id, 'invitation.cancel', 'invitation', inv.id);
  if (inv.status === 'sent') await notifyCoach(c, inv.coach_id, `「${inv.title}」的邀約已被撤回`, 'deals');
  return { ok: true };
}
export async function respondInvitation(c: Ctx) {
  const { inv, owner } = await lockInvitation(c, 'coach');
  assertLive(c, inv, 'sent');
  if (!c.input.bool('accept')) {
    await c.db.query("UPDATE invitations SET status = 'declined' WHERE id = $1", [inv.id]);
    await releaseSlots(c, inv.id);
    await audit(c, c.user.id, 'invitation.decline', 'invitation', inv.id);
    await notifyClub(c, inv.club_id, `${owner.full_name} 婉拒了「${inv.title}」`, 'deals');
    return { ok: true };
  }
  const last = await one(c.db, 'SELECT max(slot_end) AS t FROM invitation_slots WHERE invitation_id = $1', [inv.id]);
  await assertEligible(c, inv.coach_id, last.t);
  await c.db.query("UPDATE invitations SET status = 'accepted' WHERE id = $1", [inv.id]);
  await c.db.query("UPDATE coach_availabilities SET status = 'booked', held_by_invitation_id = NULL WHERE held_by_invitation_id = $1", [inv.id]);
  const contractId = await createContract(c, inv);
  await notifyClub(c, inv.club_id, `${owner.full_name} 接受了「${inv.title}」，請簽署合約`, `contract-${contractId}`);
  return { contract_id: contractId };
}

/** 邀約與合約清單。 */
export async function listDeals(c: Ctx) {
  const side = c.user.role === 'club_admin' ? 'club' : 'coach';
  const owner = side === 'club' ? await myClub(c) : await myCoach(c);
  const invitations = await c.db.query(`SELECT i.id, i.title, i.venue, i.course_type, i.age_group, i.headcount, i.note, i.status, i.expires_at, i.fee_per_session, i.currency, i.platform_fee_bps, i.home_share_bps, hc.name AS home_club_name,
      cl.name AS club_name, co.full_name AS coach_name,
      (SELECT json_agg(json_build_object('start', s.slot_start, 'end', s.slot_end) ORDER BY s.slot_start) FROM invitation_slots s WHERE s.invitation_id = i.id) AS slots
    FROM invitations i JOIN clubs cl ON cl.id = i.club_id JOIN coaches co ON co.id = i.coach_id LEFT JOIN clubs hc ON hc.id = i.home_club_id
    WHERE i.${side}_id = $1 AND i.status <> 'accepted' ${side === 'coach' ? "AND i.status <> 'holding'" : ''} ORDER BY i.created_at DESC LIMIT 50`, [owner.id]);
  const contracts = await c.db.query(`SELECT k.id, k.status, k.version, k.total_amount, k.currency, k.due_at, k.frozen_at, i.title, i.venue, cl.name AS club_name, co.full_name AS coach_name,
      (SELECT count(*)::int FROM service_sessions s WHERE s.contract_id = k.id) AS sessions,
      (SELECT count(*)::int FROM service_sessions s WHERE s.contract_id = k.id AND s.status IN ('settled','cancelled')) AS closed_sessions,
      (SELECT count(*)::int FROM service_sessions s WHERE s.contract_id = k.id AND s.status = 'logged') AS to_confirm,
      (SELECT count(*)::int FROM service_sessions s WHERE s.contract_id = k.id AND s.status = 'scheduled' AND s.ends_at <= $2) AS to_log,
      (SELECT min(s.starts_at) FROM service_sessions s WHERE s.contract_id = k.id AND s.status = 'scheduled' AND s.ends_at > $2) AS next_at,
      EXISTS (SELECT 1 FROM contract_signatures g WHERE g.contract_id = k.id AND g.version = k.version AND g.party = '${side}') AS i_signed,
      EXISTS (SELECT 1 FROM reviews r WHERE r.contract_id = k.id AND r.direction LIKE '${side}_to_%') AS i_reviewed
    FROM contracts k JOIN invitations i ON i.id = k.invitation_id JOIN clubs cl ON cl.id = k.club_id JOIN coaches co ON co.id = k.coach_id
    WHERE k.${side}_id = $1 ORDER BY k.created_at DESC LIMIT 100`, [owner.id, c.now]);
  return { invitations, contracts };
}
