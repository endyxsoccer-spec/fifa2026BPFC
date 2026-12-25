import { L } from '../i18n/index.ts';
import { audit, notifyAdmins, notifyClub, notifyCoach, type Env } from './context.ts';
import type { Config } from './config.ts';
import { RULES } from './config.ts';
import { closeJob } from './jobs.ts';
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

/** 逾期案件：未付款取消、指定教練未回覆或開課前仍無人承攬則退款結案。 */
export async function sweepJobs(db: Db, cfg: Config, now: Date) {
  await each(db, db.query("SELECT id FROM jobs WHERE status IN ('awaiting_payment','open') AND due_at <= $1 LIMIT 200", [now]), async (tx, id) => {
    const j = await one(tx, "SELECT * FROM jobs WHERE id=$1 AND status IN ('awaiting_payment','open') AND due_at <= $2 FOR UPDATE SKIP LOCKED", [id, now]);
    if (!j) return;
    const e: Env = { db: tx, cfg, now };
    const reason = j.status === 'awaiting_payment' ? L`逾期未付款` : j.direct_coach_id ? L`教練逾期未回覆` : L`開課前未選定教練`;
    await closeJob(e, j, reason);
    await audit(e, null, 'job.expire', 'job', id);
    await notifyClub(e, j.club_id, j.status === 'awaiting_payment' ? L`「${j.title}」逾期未付款，案件已取消` : L`「${j.title}」${reason}，款項將全額退回`, 'jobs');
  });
}

export async function sweep(db: Db, cfg: Config, now: Date) {
  await sweepJobs(db, cfg, now);

  await each(db, db.query("SELECT id FROM contracts WHERE status='awaiting_signatures' AND due_at <= $1 LIMIT 200", [now]), async (tx, id) => {
    const k = await one(tx, "SELECT * FROM contracts WHERE id=$1 AND status='awaiting_signatures' AND due_at <= $2 FOR UPDATE SKIP LOCKED", [id, now]);
    if (!k) return;
    const e: Env = { db: tx, cfg, now };
    await voidContract(e, k, L`逾期未完成簽署`);
    await audit(e, null, 'contract.expire', 'contract', id);
    await notifyClub(e, k.club_id, L`「${k.terms.title}」逾期，合約已自動取消`, `contract-${id}`);
    await notifyCoach(e, k.coach_id, L`「${k.terms.title}」逾期，合約已自動取消，時段已釋出`, `contract-${id}`);
  });

  // 完成滿 48 小時未提異議 → 自動撥款；下課 72 小時仍未回報完成 → 轉平台處理
  const missing = plus(now, -RULES.missingLogMs);
  await each(db, db.query("SELECT s.id FROM service_sessions s JOIN contracts k ON k.id=s.contract_id WHERE k.status='active' AND ((s.status='done' AND s.auto_confirm_at <= $1) OR (s.status='scheduled' AND s.ends_at <= $2)) ORDER BY s.ends_at LIMIT 200", [now, missing]), async (tx, id) => {
    const ref = await one(tx, 'SELECT contract_id FROM service_sessions WHERE id=$1', [id]);
    const k = await one(tx, "SELECT * FROM contracts WHERE id=$1 AND status='active' FOR UPDATE", [ref.contract_id]);
    const s = await one(tx, 'SELECT * FROM service_sessions WHERE id=$1 FOR UPDATE', [id]);
    const e: Env = { db: tx, cfg, now };
    if (k && s.status === 'done' && s.auto_confirm_at <= now) {
      await audit(e, null, 'session.auto_release', 'session', id);
      await settleSession(e, k, s, { payable: s.fee_amount, outcome: 'settled' });
    } else if (k && s.status === 'scheduled' && s.ends_at <= missing) {
      await tx.query("UPDATE service_sessions SET status='disputed', dispute_kind='missing_log', dispute_reason=$2 WHERE id=$1", [id, L`下課後 72 小時未回報完成`]);
      await notifyAdmins(e, L`「${k.terms.title}」第 ${s.seq} 堂逾期未回報完成`, 'review');
    }
  });

  await each(db, db.query('SELECT DISTINCT contract_id AS id FROM reviews WHERE revealed_at IS NULL AND reveal_at <= $1 LIMIT 200', [now]), (tx, id) => revealReviews({ db: tx, cfg, now }, id));

  await each(db, db.query("SELECT id FROM coach_certifications WHERE review_status='approved' AND expiry_notified_at IS NULL AND expires_on <= $1::date LIMIT 200", [plus(now, 30 * DAY).toISOString().slice(0, 10)]), async (tx, id) => {
    const r = await one(tx, 'UPDATE coach_certifications SET expiry_notified_at=$2 WHERE id=$1 AND expiry_notified_at IS NULL RETURNING coach_id, expires_on::text AS d', [id, now]);
    if (r) await notifyCoach({ db: tx, cfg, now }, r.coach_id, L`您有證照將於 ${r.d} 到期，請儘早更新`, 'profile');
  });

  await dispatchTransfers(db, cfg, now);
  await dispatchEmails(db, cfg, now);
}

/** 寄信出件匣：成功後立即清除內容，平台不留家長個資；失敗則 10 分鐘後重試。 */
export async function dispatchEmails(db: Db, cfg: Config, now: Date) {
  if (!cfg.sendEmail) return;
  const rows = await db.query(`UPDATE outbox_emails SET claimed_at=$1, attempts=attempts+1 WHERE id IN (
    SELECT id FROM outbox_emails WHERE sent_at IS NULL AND (claimed_at IS NULL OR claimed_at < $2) ORDER BY created_at LIMIT 50 FOR UPDATE SKIP LOCKED) RETURNING *`, [now, plus(now, -600_000)]);
  for (const m of rows) {
    try {
      await cfg.sendEmail({ to: m.to_addr, subject: m.subject, text: m.body });
      await db.query('UPDATE outbox_emails SET sent_at=$2, body=NULL WHERE id=$1', [m.id, now]);
    } catch (err) { console.error(`email ${m.id} failed, will retry`, (err as Error).message); }
  }
}
