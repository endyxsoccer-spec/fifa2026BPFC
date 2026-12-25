import type { Config } from './config.ts';
import { audit, notifyAdmins, notifyClub, notifyCoach, type Ctx, type Env } from './context.ts';
import { loadContract } from './contracts.ts';
import { insert, one, type Db } from './db.ts';
import { marketOf, type Market } from './markets.ts';
import { cnCumulativeWithholding, splitFee } from './money.ts';
import { AppError, conflict, forbidden, hmacSign, hmacVerify, isUuid, localDate, plus, uuidv7, zonedTime } from './util.ts';

// ── 付款 ────────────────────────────────────────────────
export async function startPayment(c: Ctx) {
  const { k, party } = await loadContract(c, c.params.id, true);
  if (party !== 'club') throw forbidden('僅俱樂部可付款');
  if (k.status !== 'awaiting_payment' || k.due_at <= c.now) throw conflict('not_payable', '合約目前不在付款階段');
  const key = `deposit:${k.id}`;
  const d = await c.cfg.provider.createDeposit({ key, amount: k.total_amount, currency: k.currency });
  await c.db.query(`INSERT INTO escrow_ledger (id, contract_id, tx_type, amount, currency, club_id, status, provider_ref, idempotency_key, created_at)
    VALUES ($1,$2,'deposit',$3,$4,$5,'processing',$6,$7,$8) ON CONFLICT (idempotency_key) DO NOTHING`, [uuidv7(), k.id, k.total_amount, k.currency, k.club_id, d.ref, key, c.now]);
  await audit(c, c.user.id, 'payment.start', 'contract', k.id, { amount: k.total_amount });
  return { pay_url: d.payUrl ?? null, amount: k.total_amount };
}

export interface ProviderEvent {
  id: string;
  type: 'deposit.succeeded' | 'transfer.succeeded' | 'transfer.failed' | 'chargeback.opened' | 'chargeback.closed';
  occurred_at: string;
  data: { contract_id?: string; key?: string; amount?: number; currency?: string; ref?: string; outcome?: 'won' | 'lost' };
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
  if (!['applied', 'ignored'].includes(result)) await notifyAdmins(e, `金流事件需人工處理：${ev.type}（${result}）`, 'finance');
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
      await notifyAdmins(e, '有一筆撥款失敗，請確認收款帳戶後重試', 'finance');
    }
    return 'applied';
  }
  const k = isUuid(data.contract_id) ? await one(e.db, 'SELECT * FROM contracts WHERE id = $1 FOR UPDATE', [data.contract_id]) : undefined;
  if (!k) return 'unmatched';

  if (ev.type === 'deposit.succeeded') {
    const l = await one(e.db, "SELECT * FROM escrow_ledger WHERE contract_id = $1 AND tx_type = 'deposit' FOR UPDATE", [k.id]);
    if (!l) return 'unmatched';
    if (l.status === 'settled') return 'ignored';
    if (data.amount !== l.amount || data.currency !== l.currency) return 'amount_mismatch';
    await settleLedger(e.db, l.id, e.now, data.ref);
    if (k.status === 'awaiting_payment') {
      await e.db.query("UPDATE contracts SET status='active', activated_at=$2, due_at=NULL WHERE id=$1", [k.id, e.now]);
      await notifyCoach(e, k.coach_id, `「${k.terms.title}」款項已入擔保帳戶，合約生效`, `contract-${k.id}`);
      await notifyClub(e, k.club_id, `「${k.terms.title}」付款完成，合約生效`, `contract-${k.id}`);
    } else {
      // 逾期取消後款項才到：全額退回
      await addLedger(e, { contract_id: k.id, tx_type: 'refund', amount: l.amount, currency: l.currency, club_id: k.club_id, key: `refund:late:${k.id}` });
    }
    return 'applied';
  }
  if (ev.type === 'chargeback.opened' || ev.type === 'chargeback.closed') {
    const at = new Date(ev.occurred_at);
    if (isNaN(at.getTime())) return 'invalid_time';
    // 以事件發生時間為準：較舊的事件晚到時不覆蓋較新的狀態
    if (k.chargeback_event_at && at <= k.chargeback_event_at) return 'ignored';
    const freeze = ev.type === 'chargeback.opened' || data.outcome !== 'won';
    await e.db.query('UPDATE contracts SET frozen_at = $2::timestamptz, chargeback_event_at = $3 WHERE id = $1', [k.id, freeze ? (k.frozen_at ?? e.now) : null, at]);
    await notifyAdmins(e, `「${k.terms.title}」${ev.type === 'chargeback.opened' ? '發生拒付，已凍結撥款' : freeze ? '拒付敗訴，撥款維持凍結' : '拒付勝訴，已恢復撥款'}`, 'finance');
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
  const { k, party } = await loadContract(c, c.params.id, true);
  if (party !== 'club') throw forbidden();
  return sandboxEvent(c, { type: 'deposit.succeeded', data: { contract_id: k.id, amount: k.total_amount, currency: k.currency, ref: 'sandbox' } });
}

// ── 單堂結算 ─────────────────────────────────────────────
interface NewLedger { contract_id: string; session_id?: string; tx_type: string; amount: number; currency: string; coach_id?: string; club_id?: string; key: string }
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
  if (gross === 0) return 0;
  if (coach.tax_residency !== 'resident') return null;
  switch (m.tax.kind) {
    case 'cn_cumulative': return cnCumulativeWithholding({ ...(await yearToDate(e, coach.id, m)), income: gross });
    case 'review_from': return gross < m.tax.amount ? 0 : null;
  }
}

/**
 * 結算一堂課：payable 拆給平台／原屬俱樂部／教練，其餘退回俱樂部。
 * 恆等式：平台費＋原屬分成＋教練實領＋代扣稅＋退款＝該堂金額。
 * 呼叫前須已鎖定合約列。無法自動計稅時（非居民、達扣繳門檻）改由平台人工核定，核定前不撥款。
 */
export async function settleSession(e: Env, k: any, s: any, p: { payable: number; outcome: 'settled' | 'cancelled'; manualTax?: number }) {
  const { platform_fee_bps, home_share_bps } = k.terms.split;
  const split = splitFee(p.payable, platform_fee_bps, home_share_bps);
  const coach = await one(e.db, 'SELECT id, tax_residency FROM coaches WHERE id = $1 FOR UPDATE', [k.coach_id]);
  const tax = p.manualTax ?? (await withholding(e, marketOf(k.market), coach, split.coachGross));
  if (tax === null) {
    await e.db.query("UPDATE service_sessions SET status='tax_review', payable_amount=$2, outcome=$3 WHERE id=$1", [s.id, p.payable, p.outcome]);
    await notifyAdmins(e, `「${k.terms.title}」第 ${s.seq} 堂需核定扣繳稅額`, 'review');
    return;
  }
  if (tax < 0 || tax > split.coachGross) throw new AppError(400, 'invalid', '稅額不可超過教練酬勞');
  const inv = await one(e.db, 'SELECT home_club_id FROM invitations WHERE id = $1', [k.invitation_id]);
  const base = { contract_id: k.id, session_id: s.id, currency: k.currency };
  const key = (t: string) => `session:${s.id}:${t}`;
  await addLedger(e, { ...base, tx_type: 'platform_fee', amount: split.platformFee, key: key('platform_fee') });
  await addLedger(e, { ...base, tx_type: 'home_club_share', amount: split.homeShare, club_id: inv.home_club_id ?? undefined, key: key('home_club_share') });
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
  await e.db.query('UPDATE contracts SET status=$2, completed_at=$3, cancel_reason = CASE WHEN $4 THEN cancel_reason ELSE $5 END WHERE id=$1', [k.id, done ? 'completed' : 'cancelled', e.now, done, '所有課堂均已取消']);
  if (!done) return;
  const msg = `「${k.terms.title}」已全部結束，請於 14 天內互評`;
  await notifyClub(e, k.club_id, msg, `contract-${k.id}`);
  await notifyCoach(e, k.coach_id, msg, `contract-${k.id}`);
}

/**
 * 撥款出件匣：先在交易內認領，再於交易外呼叫支付機構，最後寫回結果。
 * 中途當機的列 10 分鐘後以同一冪等鍵重送。凍結中的合約不會被認領。
 */
export async function dispatchTransfers(root: Db, cfg: Config, now: Date) {
  const rows = await root.query(`UPDATE escrow_ledger l SET status='processing', dispatched_at=$1
    WHERE l.id IN (SELECT l2.id FROM escrow_ledger l2 JOIN contracts k ON k.id = l2.contract_id
      WHERE l2.tx_type <> 'deposit' AND k.frozen_at IS NULL AND (l2.status='pending' OR (l2.status='processing' AND l2.provider_ref IS NULL AND l2.dispatched_at < $2))
      ORDER BY l2.created_at LIMIT 100 FOR UPDATE OF l2 SKIP LOCKED) RETURNING l.*`, [now, plus(now, -600_000)]);
  for (const l of rows) {
    try {
      const r = await cfg.provider.transfer({ key: `${l.idempotency_key}#${l.attempt}`, type: l.tx_type, amount: l.amount, currency: l.currency, payee: (l.tx_type === 'tax_withholding' ? l.club_id : l.coach_id ?? l.club_id) ?? 'platform' });
      if (r.status === 'settled') await settleLedger(root, l.id, now, r.ref);
      else await root.query('UPDATE escrow_ledger SET provider_ref=$2 WHERE id=$1 AND provider_ref IS NULL', [l.id, r.ref]);
    } catch (err) {
      console.error(`transfer ${l.id} failed, will retry`, err);
    }
  }
  return rows.length;
}
