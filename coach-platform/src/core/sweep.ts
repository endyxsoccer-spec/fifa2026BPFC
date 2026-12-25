import { audit, notifyAdmins, notifyClub, notifyCoach, type Env } from './context.ts';
import type { Config } from './config.ts';
import { RULES } from './config.ts';
import { releaseSlots } from './booking.ts';
import { voidContract } from './contracts.ts';
import type { Db } from './db.ts';
import { one } from './db.ts';
import { dispatchTransfers, settleSession } from './payments.ts';
import { revealReviews } from './reviews.ts';
import { DAY, plus } from './util.ts';

/** 每次處理一列、各自獨立交易；一列失敗不影響其他列，多台伺服器同時執行也安全。 */
async function each(db: Db, ids: Promise<any[]>, fn: (tx: Db, id: string) => Promise<void>) {
  for (const { id } of await ids) {
    try { await db.tx((tx) => fn(tx, id)); } catch (err) { console.error('sweep item failed', id, err); }
  }
}

export async function sweepInvitations(db: Db, cfg: Config, now: Date) {
  await each(db, db.query("SELECT id FROM invitations WHERE status IN ('holding','sent') AND expires_at <= $1 LIMIT 200", [now]), async (tx, id) => {
    const i = await one(tx, "SELECT * FROM invitations WHERE id=$1 AND status IN ('holding','sent') AND expires_at <= $2 FOR UPDATE SKIP LOCKED", [id, now]);
    if (!i) return;
    const e: Env = { db: tx, cfg, now };
    await tx.query("UPDATE invitations SET status='expired' WHERE id=$1", [id]);
    await releaseSlots(e, id);
    if (i.status === 'sent') await notifyClub(e, i.club_id, `「${i.title}」邀約逾時未獲回覆，時段已釋出`, 'deals');
  });
}

export async function sweep(db: Db, cfg: Config, now: Date) {
  await sweepInvitations(db, cfg, now);

  await each(db, db.query("SELECT id FROM contracts WHERE status IN ('awaiting_signatures','awaiting_payment') AND due_at <= $1 LIMIT 200", [now]), async (tx, id) => {
    const k = await one(tx, "SELECT * FROM contracts WHERE id=$1 AND status IN ('awaiting_signatures','awaiting_payment') AND due_at <= $2 FOR UPDATE SKIP LOCKED", [id, now]);
    if (!k) return;
    const e: Env = { db: tx, cfg, now };
    await voidContract(e, id, k.status === 'awaiting_payment' ? '逾期未付款' : '逾期未完成簽署');
    await audit(e, null, 'contract.expire', 'contract', id);
    await notifyClub(e, k.club_id, `「${k.terms.title}」逾期，合約已自動取消`, `contract-${id}`);
    await notifyCoach(e, k.coach_id, `「${k.terms.title}」逾期，合約已自動取消，時段已釋出`, `contract-${id}`);
  });

  // 課後日誌滿 48 小時未提異議 → 自動確認；下課 72 小時仍無日誌 → 轉平台處理
  const missing = plus(now, -RULES.missingLogMs);
  await each(db, db.query("SELECT s.id FROM service_sessions s JOIN contracts k ON k.id=s.contract_id WHERE k.status='active' AND ((s.status='logged' AND s.auto_confirm_at <= $1) OR (s.status='scheduled' AND s.ends_at <= $2)) ORDER BY s.ends_at LIMIT 200", [now, missing]), async (tx, id) => {
    const ref = await one(tx, 'SELECT contract_id FROM service_sessions WHERE id=$1', [id]);
    const k = await one(tx, "SELECT * FROM contracts WHERE id=$1 AND status='active' FOR UPDATE", [ref.contract_id]);
    const s = await one(tx, 'SELECT * FROM service_sessions WHERE id=$1 FOR UPDATE', [id]);
    const e: Env = { db: tx, cfg, now };
    if (k && s.status === 'logged' && s.auto_confirm_at <= now) {
      await audit(e, null, 'session.auto_confirm', 'session', id);
      await settleSession(e, k, s, { payable: s.fee_amount, outcome: 'settled' });
    } else if (k && s.status === 'scheduled' && s.ends_at <= missing) {
      await tx.query("UPDATE service_sessions SET status='disputed', dispute_kind='missing_log', dispute_reason='下課後 72 小時未提交日誌' WHERE id=$1", [id]);
      await notifyAdmins(e, `「${k.terms.title}」第 ${s.seq} 堂逾期未交日誌`, 'review');
    }
  });

  await each(db, db.query('SELECT DISTINCT contract_id AS id FROM reviews WHERE revealed_at IS NULL AND reveal_at <= $1 LIMIT 200', [now]), (tx, id) => revealReviews({ db: tx, cfg, now }, id));

  await each(db, db.query("SELECT id FROM coach_certifications WHERE review_status='approved' AND expiry_notified_at IS NULL AND expires_on <= $1::date LIMIT 200", [plus(now, 30 * DAY).toISOString().slice(0, 10)]), async (tx, id) => {
    const r = await one(tx, 'UPDATE coach_certifications SET expiry_notified_at=$2 WHERE id=$1 AND expiry_notified_at IS NULL RETURNING coach_id, expires_on::text AS d', [id, now]);
    if (r) await notifyCoach({ db: tx, cfg, now }, r.coach_id, `您有證照將於 ${r.d} 到期，請儘早更新`, 'profile');
  });

  await dispatchTransfers(db, cfg, now);
}
