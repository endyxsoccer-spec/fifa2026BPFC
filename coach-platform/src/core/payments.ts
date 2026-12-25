import { L } from '../i18n/index.ts';
import { RULES, type Config } from './config.ts';
import { audit, myClub, notifyAdmins, notifyClub, notifyCoach, type Ctx, type Env } from './context.ts';
import { insert, one, type Db } from './db.ts';
import { lockJob, publishJob } from './jobs.ts';
import { marketOf, type Market } from './markets.ts';
import { cnCumulativeWithholding, splitFee } from './money.ts';
import { AppError, conflict, forbidden, hmacSign, hmacVerify, isUuid, localDate, plus, uuidv7, zonedTime } from './util.ts';

// ── 付款 ────────────────────────────────────────────────
/** 案件總額，以及上架時交給支付機構的費用分配。教練尚未選定，原屬俱樂部分成於選定後由教練費中拆出。 */
async function jobTotal(e: Env, j: any) {
  const { n } = (await one(e.db, 'SELECT count(*)::int AS n FROM job_sessions WHERE job_id = $1', [j.id]))!;
  const s = splitFee(j.fee_per_session, j.platform_fee_bps, 0, j.payment_fee_bps);
  return { amount: j.fee_per_session * n, allocation: [
    { type: 'payment_fee' as const, amount: s.paymentFee * n }, { type: 'platform_fee' as const, amount: s.platformFee * n }, { type: 'coach' as const, amount: s.coachGross * n },
  ] };
}
async function payableJob(c: Ctx) {
  const club = await myClub(c, true);
  const j = await lockJob(c, c.params.id, 'AND club_id = $2', [club.id]);
  if (j.status !== 'awaiting_payment' || j.due_at <= c.now) throw conflict('not_payable', L`案件目前不在付款階段`);
  return j;
}
export async function startPayment(c: Ctx) {
  const j = await payableJob(c);
  if (c.input.raw.platform_fee_bps !== j.platform_fee_bps) throw conflict('fee_changed', L`平台抽成剛調整過，請確認最新費用後再付款`);
  const key = `deposit:${j.id}`, { amount, allocation } = await jobTotal(c, j);
  const d = await c.cfg.provider.createDeposit({ key, amount, currency: j.currency, allocation });
  const first = await c.db.query(`INSERT INTO escrow_ledger (id, job_id, tx_type, amount, currency, club_id, status, provider_ref, idempotency_key, created_at)
    VALUES ($1,$2,'deposit',$3,$4,$5,'processing',$6,$7,$8) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`, [uuidv7(), j.id, amount, j.currency, j.club_id, d.ref, key, c.now]);
  // 首次前往付款時，至少保留 15 分鐘完成
  if (first.length) await c.db.query('UPDATE jobs SET due_at = LEAST(GREATEST(due_at, $2), (SELECT min(starts_at) FROM job_sessions WHERE job_id = $1) - $3 * interval \'1 millisecond\') WHERE id = $1', [j.id, plus(c.now, RULES.holdMs), RULES.closeLeadMs]);
  await audit(c, c.user.id, 'payment.start', 'job', j.id, { amount, allocation });
  return { pay_url: d.payUrl ?? null, amount };
}
/** 未派出的案件全額退款；尚未入帳則不動作（款項晚到時由 webhook 退回）。 */
export async function refundJob(e: Env, j: any) {
  const d = await one(e.db, "SELECT amount FROM escrow_ledger WHERE job_id = $1 AND tx_type = 'deposit' AND status = 'settled'", [j.id]);
  if (d) await addLedger(e, { job_id: j.id, tx_type: 'refund', amount: d.amount, currency: j.currency, club_id: j.club_id, key: `refund:job:${j.id}` });
}

export interface ProviderEvent {
  id: string;
  type: 'deposit.succeeded' | 'transfer.succeeded' | 'transfer.failed' | 'chargeback.opened' | 'chargeback.closed';
  occurred_at: string;
  data: { job_id?: string; key?: string; amount?: number; currency?: string; ref?: string; outcome?: 'won' | 'lost' };
}

/**
 * 金流 webhook。驗簽後：同一事件只處理一次；亂序事件不出錯；無法對應的事件留存並通知平台。
 * 除驗簽失敗外一律回 200，避免支付機構無限重送。
 */
export async function receiveWebhook(e: Env, raw: string, headers: Record<string, string | undefined>) {
  const ts = headers['x-timestamp'] ?? '';
  const fresh = Math.abs(e.now.getTime() - Number(ts)) < 5 * 60_000;
  if (!fresh || !(await hmacVerify(e.cfg.webhookSecret, `${ts}.${raw}`, headers['x-signature'] ?? ''))) throw new AppError(401, 'bad_signature', 'invalid signature');
  let ev: ProviderEvent;
  try { ev = JSON.parse(raw); } catch { throw new AppError(400, 'bad_json', 'invalid json'); }
  if (typeof ev?.id !== 'string' || typeof ev.type !== 'string' || !ev.data) throw new AppError(400, 'bad_event', 'invalid event');
  const claimed = await e.db.query('INSERT INTO webhook_events (provider, event_id, event_type, payload, result, received_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING event_id',
    [e.cfg.provider.name, ev.id, ev.type, raw, 'received', e.now]);
  if (!claimed.length) return { duplicate: true };
  const result = await applyEvent(e, ev);
  await e.db.query('UPDATE webhook_events SET result = $3 WHERE provider = $1 AND event_id = $2', [e.cfg.provider.name, ev.id, result]);
  await audit(e, null, `webhook.${ev.type}`, 'webhook', ev.id, { result });
  if (!['applied', 'ignored'].includes(result)) await notifyAdmins(e, L`金流事件需人工處理：${ev.type}（${result}）`, 'finance');
  return { result };
}

async function applyEvent(e: Env, ev: ProviderEvent): Promise<string> {
  const { data } = ev;
  if (ev.type === 'transfer.succeeded' || ev.type === 'transfer.failed') {
    const [key, attempt] = (data.key ?? '').split('#');
    const l = await one(e.db, 'SELECT * FROM escrow_ledger WHERE idempotency_key = $1 FOR UPDATE', [key]);
    if (!l) return 'unmatched';
    if (l.status === 'settled' || Number(attempt) !== l.attempt) return 'ignored';
    if (ev.type === 'transfer.succeeded') await settleLedger(e.db, l.id, e.now, data.ref);
    else {
      await e.db.query("UPDATE escrow_ledger SET status = 'failed' WHERE id = $1", [l.id]);
      await notifyAdmins(e, L`有一筆撥款失敗，請確認收款帳戶後重試`, 'finance');
    }
    return 'applied';
  }
  const j = isUuid(data.job_id) ? await one(e.db, 'SELECT * FROM jobs WHERE id = $1 FOR UPDATE', [data.job_id]) : undefined;
  if (!j) return 'unmatched';

  if (ev.type === 'deposit.succeeded') {
    const l = await one(e.db, "SELECT * FROM escrow_ledger WHERE job_id = $1 AND tx_type = 'deposit' FOR UPDATE", [j.id]);
    if (!l) return 'unmatched';
    if (l.status === 'settled') return 'ignored';
    if (data.amount !== l.amount || data.currency !== l.currency) return 'amount_mismatch';
    await settleLedger(e.db, l.id, e.now, data.ref);
    // 逾期或撤回後款項才到：全額退回
    if (j.status === 'awaiting_payment') await publishJob(e, j);
    else await refundJob(e, j);
    return 'applied';
  }
  if (ev.type === 'chargeback.opened' || ev.type === 'chargeback.closed') {
    const at = new Date(ev.occurred_at);
    if (isNaN(at.getTime())) return 'invalid_time';
    // 以事件發生時間為準：較舊的事件晚到時不覆蓋較新的狀態
    if (j.chargeback_event_at && at <= j.chargeback_event_at) return 'ignored';
    const freeze = ev.type === 'chargeback.opened' || data.outcome !== 'won';
    await e.db.query('UPDATE jobs SET frozen_at = $2::timestamptz, chargeback_event_at = $3 WHERE id = $1', [j.id, freeze ? (j.frozen_at ?? e.now) : null, at]);
    await notifyAdmins(e, ev.type === 'chargeback.opened' ? L`「${j.title}」發生拒付，已凍結撥款` : freeze ? L`「${j.title}」拒付敗訴，撥款維持凍結` : L`「${j.title}」拒付勝訴，已恢復撥款`, 'finance');
    return 'applied';
  }
  return 'unsupported_type';
}
const settleLedger = (db: Db, id: string, now: Date, ref?: string) =>
  db.query("UPDATE escrow_ledger SET status='settled', settled_at=$2, provider_ref=coalesce($3, provider_ref) WHERE id=$1", [id, now, ref ?? null]);

/** 沙箱：模擬支付機構送出已簽章的 webhook，走與正式環境相同的處理流程。 */
export async function sandboxEvent(e: Env, ev: Omit<ProviderEvent, 'id' | 'occurred_at'>) {
  const raw = JSON.stringify({ id: `sbx_evt_${uuidv7()}`, occurred_at: e.now.toISOString(), ...ev });
  const ts = String(e.now.getTime());
  return receiveWebhook(e, raw, { 'x-timestamp': ts, 'x-signature': await hmacSign(e.cfg.webhookSecret, `${ts}.${raw}`) });
}
export async function sandboxPay(c: Ctx) {
  if (c.cfg.provider.name !== 'sandbox') throw forbidden();
  const j = await payableJob(c);
  return sandboxEvent(c, { type: 'deposit.succeeded', data: { job_id: j.id, amount: (await jobTotal(c, j)).amount, currency: j.currency, ref: 'sandbox' } });
}

// ── 單堂結算 ─────────────────────────────────────────────
interface NewLedger { job_id: string; contract_id?: string; session_id?: string; tx_type: string; amount: number; currency: string; coach_id?: string; club_id?: string; key: string }
async function addLedger(e: Env, r: NewLedger) {
  if (r.amount <= 0) return;
  const { key, ...rest } = r;
  await insert(e.db, 'escrow_ledger', { id: uuidv7(), ...rest, idempotency_key: key, created_at: e.now });
}

/** 該教練本年度在平台的累計收入與已扣稅額（以結算入帳時間計）。 */
async function yearToDate(e: Env, coachId: string, m: Market) {
  const month = (d: Date) => Number(localDate(d, m.timeZone).slice(5, 7));
  const r = await one(e.db, `SELECT coalesce(sum(l.amount), 0)::float8 AS income, coalesce(sum(l.amount) FILTER (WHERE l.tx_type = 'tax_withholding'), 0)::float8 AS tax, min(l.created_at) AS first
    FROM escrow_ledger l JOIN contracts k ON k.id = l.contract_id WHERE l.coach_id = $1 AND k.market = $2 AND l.tx_type IN ('coach_payout','tax_withholding') AND l.created_at >= $3`,
    [coachId, m.code, zonedTime(`${localDate(e.now, m.timeZone).slice(0, 4)}-01-01`, '00:00', m.timeZone)]);
  return { priorIncome: r.income as number, priorTax: r.tax as number, months: month(e.now) - month(r.first ?? e.now) + 1 };
}
/** 代扣稅額；回傳 null 代表須人工核定。 */
async function withholding(e: Env, m: Market, coach: { id: string; tax_residency: string }, gross: number): Promise<number | null> {
  if (gross === 0 || !e.cfg.taxInvoice) return 0;
  if (coach.tax_residency !== 'resident') return null;
  switch (m.tax.kind) {
    case 'cn_cumulative': return cnCumulativeWithholding({ ...(await yearToDate(e, coach.id, m)), income: gross });
    case 'review_from': return gross < m.tax.amount ? 0 : null;
  }
}

/**
 * 結算一堂課：payable 拆給平台／原屬俱樂部／教練，其餘退回俱樂部。
 * 恆等式：支付手續費＋平台費＋原屬分成＋教練實領＋代扣稅＋退款＝該堂金額。
 * 呼叫前須已鎖定合約列。無法自動計稅時（非居民、達扣繳門檻）改由平台人工核定，核定前不撥款。
 */
export async function settleSession(e: Env, k: any, s: any, p: { payable: number; outcome: 'settled' | 'cancelled'; manualTax?: number }) {
  const { platform_fee_bps, home_share_bps, payment_fee_bps } = k.terms.split;
  const split = splitFee(p.payable, platform_fee_bps, home_share_bps, payment_fee_bps);
  const coach = await one(e.db, 'SELECT id, tax_residency FROM coaches WHERE id = $1 FOR UPDATE', [k.coach_id]);
  const tax = p.manualTax ?? (await withholding(e, marketOf(k.market), coach, split.coachGross));
  if (tax === null) {
    await e.db.query("UPDATE service_sessions SET status='tax_review', payable_amount=$2, outcome=$3 WHERE id=$1", [s.id, p.payable, p.outcome]);
    await notifyAdmins(e, L`「${k.terms.title}」第 ${s.seq} 堂需核定扣繳稅額`, 'review');
    return;
  }
  if (tax < 0 || tax > split.coachGross) throw new AppError(400, 'invalid', L`稅額不可超過教練酬勞`);
  const base = { job_id: k.job_id, contract_id: k.id, session_id: s.id, currency: k.currency };
  const key = (t: string) => `session:${s.id}:${t}`;
  await addLedger(e, { ...base, tx_type: 'payment_fee', amount: split.paymentFee, key: key('payment_fee') });
  await addLedger(e, { ...base, tx_type: 'platform_fee', amount: split.platformFee, key: key('platform_fee') });
  await addLedger(e, { ...base, tx_type: 'home_club_share', amount: split.homeShare, club_id: k.home_club_id ?? undefined, key: key('home_club_share') });
  // 台灣由俱樂部繳納扣繳稅款，故一併記錄 club_id；中國大陸由平台繳納
  await addLedger(e, { ...base, tx_type: 'tax_withholding', amount: tax, coach_id: coach.id, club_id: marketOf(k.market).tax.kind === 'cn_cumulative' ? undefined : k.club_id, key: key('tax_withholding') });
  await addLedger(e, { ...base, tx_type: 'coach_payout', amount: split.coachGross - tax, coach_id: coach.id, key: key('coach_payout') });
  await addLedger(e, { ...base, tx_type: 'refund', amount: s.fee_amount - p.payable, club_id: k.club_id, key: key('refund') });
  await e.db.query('UPDATE service_sessions SET status=$2, outcome=$2, payable_amount=$3, closed_at=$4 WHERE id=$1', [s.id, p.outcome, p.payable, e.now]);
  await finishIfDone(e, k);
}

async function finishIfDone(e: Env, k: any) {
  const r = await one(e.db, "SELECT count(*) FILTER (WHERE status NOT IN ('settled','cancelled'))::int AS open, count(*) FILTER (WHERE outcome='settled')::int AS held FROM service_sessions WHERE contract_id=$1", [k.id]);
  if (r.open) return;
  const done = r.held > 0;
  await e.db.query('UPDATE contracts SET status=$2, completed_at=$3, cancel_reason = CASE WHEN $4 THEN cancel_reason ELSE $5 END WHERE id=$1', [k.id, done ? 'completed' : 'cancelled', e.now, done, L`所有課堂均已取消`]);
  if (!done) return;
  const msg = L`「${k.terms.title}」已全部結束，請於 14 天內互評`;
  await notifyClub(e, k.club_id, msg, `contract-${k.id}`);
  await notifyCoach(e, k.coach_id, msg, `contract-${k.id}`);
}

/**
 * 撥款出件匣：先在交易內認領，再於交易外呼叫支付機構，最後寫回結果。
 * 中途當機的列 10 分鐘後以同一冪等鍵重送。凍結中的案件不會被認領。
 */
export async function dispatchTransfers(root: Db, cfg: Config, now: Date) {
  const rows = await root.query(`UPDATE escrow_ledger l SET status='processing', dispatched_at=$1
    WHERE l.id IN (SELECT l2.id FROM escrow_ledger l2 JOIN jobs j ON j.id = l2.job_id
      WHERE l2.tx_type <> 'deposit' AND j.frozen_at IS NULL AND (l2.status='pending' OR (l2.status='processing' AND l2.provider_ref IS NULL AND l2.dispatched_at < $2))
      ORDER BY l2.created_at LIMIT 100 FOR UPDATE OF l2 SKIP LOCKED) RETURNING l.*`, [now, plus(now, -600_000)]);
  for (const l of rows) {
    try {
      const r = await cfg.provider.transfer({ key: `${l.idempotency_key}#${l.attempt}`, type: l.tx_type, amount: l.amount, currency: l.currency, payee: l.tx_type === 'payment_fee' ? 'provider' : (l.tx_type === 'tax_withholding' ? l.club_id : l.coach_id ?? l.club_id) ?? 'platform' });
      if (r.status === 'settled') await settleLedger(root, l.id, now, r.ref);
      else await root.query('UPDATE escrow_ledger SET provider_ref=$2 WHERE id=$1 AND provider_ref IS NULL', [l.id, r.ref]);
    } catch (err) {
      console.error(`transfer ${l.id} failed, will retry`, err);
    }
  }
  return rows.length;
}
