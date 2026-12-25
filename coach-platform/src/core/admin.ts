import { L } from '../i18n/index.ts';
import { audit, notifyClub, notifyCoach, type Ctx } from './context.ts';
import { missingCerts } from './profiles.ts';
import { insert, one } from './db.ts';
import { MARKETS, type MarketCode } from './markets.ts';
import { bad, conflict, DAY, notFound, plus, uuidv7, zonedTime } from './util.ts';

export async function queue(c: Ctx) {
  const q = (sql: string) => c.db.query(sql);
  const coaches = await q("SELECT co.id, co.full_name, co.coaching_years, co.service_regions, co.verification_status FROM coaches co WHERE co.verification_status = 'pending' ORDER BY co.created_at");
  for (const co of coaches) co.missing = await missingCerts(c, co.id, c.now);
  return {
    coaches,
    clubs: await q("SELECT id, name, tax_id, market, region FROM clubs WHERE status = 'pending' ORDER BY created_at"),
    certs: await q("SELECT cc.id, cc.cert_type, cc.level, cc.issuer, cc.cert_number, cc.expires_on::text AS expires_on, cc.file_id, co.full_name FROM coach_certifications cc JOIN coaches co ON co.id = cc.coach_id WHERE cc.review_status = 'pending' ORDER BY cc.created_at"),
    disputes: await q(`SELECT s.id, s.contract_id, s.seq, s.starts_at, s.fee_amount, s.dispute_kind, s.dispute_reason, s.log, s.checked_in_at, k.currency, k.terms->>'title' AS title, k.terms->'club'->>'name' AS club_name, k.terms->'coach'->>'name' AS coach_name
      FROM service_sessions s JOIN contracts k ON k.id = s.contract_id WHERE s.status = 'disputed' ORDER BY s.starts_at`),
    taxes: await q(`SELECT s.id, s.contract_id, s.seq, s.payable_amount, k.currency, k.terms->'split' AS split, (SELECT tax_residency FROM coaches co WHERE co.id = k.coach_id) AS tax_residency, k.terms->>'title' AS title, k.terms->'coach'->>'name' AS coach_name
      FROM service_sessions s JOIN contracts k ON k.id = s.contract_id WHERE s.status = 'tax_review' ORDER BY s.starts_at`),
    appeals: await q("SELECT r.id, r.contract_id, r.direction, r.score, r.comment, r.appeal_reason FROM reviews r WHERE r.appeal_status = 'open' ORDER BY r.submitted_at"),
  };
}

export async function reviewClub(c: Ctx) {
  const status = c.input.oneOf('status', L`審核結果`, ['verified', 'rejected', 'suspended'] as const);
  const note = c.input.str('note', L`說明`, { max: 500, optional: status === 'verified' });
  const r = await c.db.query('UPDATE clubs SET status=$2, review_note=$3 WHERE id=$1 RETURNING id', [c.params.id, status, note]);
  if (!r.length) throw notFound();
  await audit(c, c.user.id, `club.${status}`, 'club', c.params.id!, { note });
  await notifyClub(c, c.params.id!, status === 'verified' ? L`俱樂部已通過審核，可以開始發案` : L`俱樂部審核未通過：${note}`, 'club');
  return { ok: true };
}
export async function reviewCoach(c: Ctx) {
  const status = c.input.oneOf('status', L`審核結果`, ['verified', 'rejected', 'suspended'] as const);
  const note = c.input.str('note', L`說明`, { max: 500, optional: status === 'verified' });
  if (status === 'verified' && (await missingCerts(c, c.params.id!, c.now)).length) throw conflict('certs_missing', L`必備證照尚未全部通過審核`);
  const r = await c.db.query('UPDATE coaches SET verification_status=$2, review_note=$3 WHERE id=$1 RETURNING id', [c.params.id, status, note]);
  if (!r.length) throw notFound();
  await audit(c, c.user.id, `coach.${status}`, 'coach', c.params.id!, { note });
  await notifyCoach(c, c.params.id!, status === 'verified' ? L`教練檔案已通過審核，可以開始接案` : L`教練審核未通過：${note}`, 'profile');
  return { ok: true };
}
export async function reviewCert(c: Ctx) {
  const approve = c.input.bool('approve');
  const note = c.input.str('note', L`退回原因`, { max: 500, optional: approve });
  const r = await one(c.db, "UPDATE coach_certifications SET review_status=$2, review_note=$3, reviewed_by=$4, reviewed_at=$5 WHERE id=$1 AND review_status='pending' RETURNING *", [c.params.id, approve ? 'approved' : 'rejected', note, c.user.id, c.now]);
  if (!r) throw notFound(L`此證照已審核`);
  // 無犯罪紀錄證明屬敏感個資：審核後即刪除原檔，只留結果、效期與雜湊
  if (r.cert_type === 'background_check') await c.db.query('UPDATE files SET bytes=NULL, purged_at=$2 WHERE id=$1', [r.file_id, c.now]);
  await audit(c, c.user.id, approve ? 'cert.approve' : 'cert.reject', 'cert', r.id, { note });
  if (!approve) await notifyCoach(c, r.coach_id, L`證照審核未通過：${note}`, 'profile');
  return { ok: true };
}

/** 逐案對帳：入帳＝各方所得＋退款＋保管中。balanced=false 代表帳務有誤，須立即處理。 */
export async function reconcile(c: Ctx) {
  const rows = await c.db.query(`SELECT j.id, j.title, j.status, j.currency, j.frozen_at, k.id AS contract_id, k.status AS contract_status, cl.name AS club_name,
      (SELECT count(*)::int FROM contract_signatures g WHERE g.contract_id=k.id AND g.version=k.version) AS signatures,
      (SELECT count(*)::int FROM job_sessions s WHERE s.job_id=j.id) AS sessions,
      (SELECT count(*)::int FROM service_sessions s WHERE s.contract_id=k.id AND s.status IN ('settled','cancelled')) AS closed_sessions,
      (SELECT coalesce(sum(s.fee_amount),0)::float8 FROM service_sessions s WHERE s.contract_id=k.id AND s.status NOT IN ('settled','cancelled')) AS open_fees,
      (SELECT coalesce(sum(i.amount),0)::float8 FROM invoices i WHERE i.contract_id=k.id) AS invoiced,
      l.* FROM jobs j JOIN clubs cl ON cl.id=j.club_id LEFT JOIN contracts k ON k.job_id=j.id AND k.status<>'cancelled' CROSS JOIN LATERAL (SELECT
        coalesce(sum(amount) FILTER (WHERE tx_type='deposit' AND status='settled'),0)::float8 AS deposit,
        coalesce(sum(amount) FILTER (WHERE tx_type='payment_fee'),0)::float8 AS payment_fee,
        coalesce(sum(amount) FILTER (WHERE tx_type='platform_fee'),0)::float8 AS platform_fee, coalesce(sum(amount) FILTER (WHERE tx_type='home_club_share'),0)::float8 AS home_club_share,
        coalesce(sum(amount) FILTER (WHERE tx_type='coach_payout'),0)::float8 AS coach_payout, coalesce(sum(amount) FILTER (WHERE tx_type='tax_withholding'),0)::float8 AS tax_withholding,
        coalesce(sum(amount) FILTER (WHERE tx_type='refund'),0)::float8 AS refund
        FROM escrow_ledger WHERE job_id=j.id) l
    WHERE l.deposit > 0 ORDER BY j.created_at DESC LIMIT 200`);
  for (const r of rows) {
    r.held = r.status === 'open' ? r.deposit : r.open_fees;
    r.balanced = r.payment_fee + r.platform_fee + r.home_club_share + r.coach_payout + r.tax_withholding + r.refund + r.held === r.deposit;
    r.to_invoice = r.deposit - r.refund;
  }
  const failed = await c.db.query("SELECT l.id, l.contract_id, l.tx_type, l.amount, l.currency, l.attempt, j.title FROM escrow_ledger l JOIN jobs j ON j.id=l.job_id WHERE l.status='failed' ORDER BY l.created_at");
  const events = await c.db.query("SELECT event_id, event_type, result, received_at FROM webhook_events WHERE result NOT IN ('applied','ignored') ORDER BY received_at DESC LIMIT 50");
  return { jobs: rows, failed, events, tax_invoice: c.cfg.taxInvoice };
}
export async function retryTransfer(c: Ctx) {
  const r = await one(c.db, "UPDATE escrow_ledger SET status='pending', attempt=attempt+1, provider_ref=NULL WHERE id=$1 AND status='failed' RETURNING id", [c.params.id]);
  if (!r) throw notFound(L`此筆撥款不需重試`);
  await audit(c, c.user.id, 'ledger.retry', 'ledger', r.id);
  return { ok: true };
}
export async function addInvoice(c: Ctx) {
  if (!c.cfg.taxInvoice) throw notFound(L`找不到此功能`);
  const k = await one(c.db, 'SELECT id FROM contracts WHERE id=$1', [c.params.id]);
  if (!k) throw notFound(L`找不到合約`);
  const invoice_no = c.input.str('invoice_no', L`發票號碼`, { max: 40 });
  if (await one(c.db, 'SELECT 1 FROM invoices WHERE invoice_no=$1', [invoice_no])) throw conflict('invoice_exists', L`此發票號碼已登錄`);
  const id = uuidv7();
  await insert(c.db, 'invoices', { id, contract_id: k.id, invoice_no, amount: c.input.int('amount', L`發票金額`, 1, Number.MAX_SAFE_INTEGER), issued_on: c.input.date('issued_on', L`開立`), created_by: c.user.id, created_at: c.now });
  await audit(c, c.user.id, 'invoice.add', 'contract', k.id, { invoice_no });
  return { id };
}

/** 收入彙總底稿。台灣：俱樂部按年各自申報所得憑單；中國大陸：平台按季報送（國務院令第 810 號）。 */
export async function incomeReport(c: Ctx) {
  if (!c.cfg.taxInvoice) throw notFound(L`找不到此功能`);
  const m = MARKETS[(c.query.get('market') ?? '') as MarketCode];
  if (!m || !c.cfg.markets.includes(m.code)) throw bad(L`市場不正確`);
  const p = /^(\d{4})(?:Q([1-4]))?$/.exec(c.query.get('period') ?? '');
  if (!p || (m.report === 'coach_quarter') !== !!p[2]) throw bad(m.report === 'coach_quarter' ? L`期間格式須為 2026Q1` : L`期間格式須為 2026`);
  const first = p[2] ? (Number(p[2]) - 1) * 3 + 1 : 1, len = p[2] ? 3 : 12;
  const at = (n: number) => zonedTime(`${Number(p[1]) + Math.floor((n - 1) / 12)}-${String(((n - 1) % 12) + 1).padStart(2, '0')}-01`, '00:00', m.timeZone);
  const club = m.report === 'club_year';
  return c.db.query(`SELECT co.id AS coach_id, co.full_name, co.tax_residency${club ? ', cl.name AS club_name' : ''}, count(DISTINCT l.session_id)::int AS sessions, sum(l.amount)::float8 AS income,
      coalesce(sum(l.amount) FILTER (WHERE l.tx_type='tax_withholding'),0)::float8 AS tax
    FROM escrow_ledger l JOIN coaches co ON co.id=l.coach_id JOIN contracts k ON k.id=l.contract_id JOIN clubs cl ON cl.id=k.club_id
    WHERE k.market=$1 AND l.tx_type IN ('coach_payout','tax_withholding') AND l.created_at >= $2 AND l.created_at < $3
    GROUP BY co.id${club ? ', cl.id' : ''} ORDER BY ${club ? 'cl.name, ' : ''}income DESC`, [m.code, at(first), at(first + len)]);
}

/** 首季營運指標（近 90 天、全平台合計）。刻意不輸出個別教練分數，避免形成對承攬人的考核。 */
export async function metrics(c: Ctx) {
  const since = plus(c.now, -90 * DAY);
  const s = await one(c.db, `SELECT count(*)::int AS taught,
      count(*) FILTER (WHERE s.plan_at <= s.starts_at - interval '48 hours')::int AS plan_ok,
      count(*) FILTER (WHERE s.checked_in_at <= s.starts_at - interval '20 minutes')::int AS arrive_ok,
      count(*) FILTER (WHERE s.done_at <= s.ends_at + interval '2 hours')::int AS done_ok,
      count(*) FILTER (WHERE (s.log->>'incident')::boolean)::int AS incidents
    FROM service_sessions s JOIN contracts k ON k.id=s.contract_id
    WHERE k.activated_at IS NOT NULL AND s.cancelled_by IS NULL AND s.status <> 'cancelled' AND s.ends_at <= $1 AND s.ends_at > $2`, [c.now, since]);
  const r = await one(c.db, "SELECT count(*)::int AS n, avg(score)::float8 AS avg FROM reviews WHERE direction='club_to_coach' AND revealed_at > $1 AND removed_at IS NULL", [since]);
  const again = await one(c.db, `SELECT count(*)::int AS pairs, count(*) FILTER (WHERE n > 1)::int AS again
    FROM (SELECT count(*) AS n, bool_or(status='completed') AS done FROM contracts WHERE activated_at IS NOT NULL GROUP BY club_id, coach_id) x WHERE done`);
  const survey = await one(c.db, "SELECT coalesce(sum((result->>'n')::int),0)::int AS n, (sum((result->>'overall')::numeric * (result->>'n')::int) / sum((result->>'n')::int))::float8 AS avg, coalesce(sum((result->>'renew')::int),0)::int AS renew FROM surveys WHERE status='published' AND published_at > $1", [since]);
  return { ...s, survey, reviews: r.n, review_avg: r.avg, pairs: again.pairs, again: again.again };
}
export const auditLog = (c: Ctx) => c.db.query('SELECT a.action, a.entity, a.entity_id, a.detail, a.created_at, u.display_name AS actor FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id ORDER BY a.created_at DESC, a.id DESC LIMIT 200');
