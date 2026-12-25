import { L } from '../i18n/index.ts';
import { RULES } from './config.ts';
import { audit, notifyAdmins, notifyClub, notifyCoach, type Ctx, type Env } from './context.ts';
import { loadContract, notifyOther } from './contracts.ts';
import { insert, one } from './db.ts';
import { conflict, forbidden, isUuid, notFound, plus, uuidv7 } from './util.ts';

export async function submitReview(c: Ctx) {
  const { k, party } = await loadContract(c, c.params.id, true);
  if (party === 'platform') throw forbidden();
  const until = k.completed_at && plus(k.completed_at, RULES.reviewMs);
  if (k.status !== 'completed' || until <= c.now) throw conflict('review_closed', L`目前不在評價期間`);
  const direction = party === 'club' ? 'club_to_coach' : 'coach_to_club';
  if (await one(c.db, 'SELECT 1 FROM reviews WHERE contract_id=$1 AND direction=$2', [k.id, direction])) throw conflict('already_reviewed', L`您已送出評價，送出後不可修改`);
  await insert(c.db, 'reviews', { id: uuidv7(), contract_id: k.id, direction, reviewer_id: c.user.id, coach_id: k.coach_id, club_id: k.club_id,
    score: c.input.int('score', L`評分`, 1, 5), comment: c.input.str('comment', L`評語`, { max: 1000, optional: true }), reveal_at: until, submitted_at: c.now });
  await audit(c, c.user.id, 'review.submit', 'contract', k.id, { direction });
  const n = await one(c.db, 'SELECT count(*)::int AS n FROM reviews WHERE contract_id=$1', [k.id]);
  if (n.n === 2) await revealReviews(c, k.id);
  else await notifyOther(c, k, party, L`「${k.terms.title}」對方已送出評價，您完成評價後雙方內容同時公開`);
  return { revealed: n.n === 2 };
}

export async function revealReviews(e: Env, contractId: string) {
  const rows = await e.db.query('UPDATE reviews SET revealed_at=$2 WHERE contract_id=$1 AND revealed_at IS NULL RETURNING coach_id, club_id, direction', [contractId, e.now]);
  for (const r of rows) await recompute(e, r);
}
/** 評分＝已公開且未移除評價的平均；無評價時為 NULL。 */
async function recompute(e: Env, r: { direction: string; coach_id: string; club_id: string }) {
  const [table, col, id] = r.direction === 'club_to_coach' ? ['coaches', 'coach_id', r.coach_id] : ['clubs', 'club_id', r.club_id];
  await e.db.query(`UPDATE ${table} SET (reputation_score, review_count) = (SELECT round(avg(score), 2), count(*) FROM reviews WHERE ${col}=$1 AND direction=$2 AND revealed_at IS NOT NULL AND removed_at IS NULL) WHERE id=$1`, [id, r.direction]);
}

export async function appealReview(c: Ctx) {
  const r = isUuid(c.params.id) ? await one(c.db, 'SELECT * FROM reviews WHERE id=$1 AND revealed_at IS NOT NULL FOR UPDATE', [c.params.id]) : undefined;
  if (!r) throw notFound(L`找不到評價`);
  const { party } = await loadContract(c, r.contract_id);
  if (party !== (r.direction === 'club_to_coach' ? 'coach' : 'club')) throw forbidden(L`僅被評價方可申訴`);
  if (r.appeal_status) throw conflict('already_appealed', L`此評價已申訴過`);
  await c.db.query("UPDATE reviews SET appeal_status='open', appeal_reason=$2 WHERE id=$1", [r.id, c.input.str('reason', L`申訴理由`, { max: 1000 })]);
  await audit(c, c.user.id, 'review.appeal', 'review', r.id);
  await notifyAdmins(c, L`有一則評價申訴待處理`, 'review');
  return { ok: true };
}
export async function decideAppeal(c: Ctx) {
  const uphold = c.input.bool('uphold');
  const r = await one(c.db, "UPDATE reviews SET appeal_status=$2, removed_at=$3::timestamptz WHERE id=$1 AND appeal_status='open' RETURNING *", [c.params.id, uphold ? 'upheld' : 'rejected', uphold ? c.now : null]);
  if (!r) throw notFound(L`沒有待處理的申訴`);
  await recompute(c, r);
  await audit(c, c.user.id, 'review.appeal_decide', 'review', r.id, { uphold });
  const msg = uphold ? L`您的評價申訴成立，該評價已移除` : L`您的評價申訴未成立，評價維持公開`;
  await (r.direction === 'club_to_coach' ? notifyCoach(c, r.coach_id, msg) : notifyClub(c, r.club_id, msg));
  return { ok: true };
}
