import { L } from '../i18n/index.ts';
import { cancelCompensationBps, RULES } from './config.ts';
import { audit, notifyAdmins, type Ctx } from './context.ts';
import { freeTime, loadContract, notifyOther, type Party } from './contracts.ts';
import { one } from './db.ts';
import { settleSession } from './payments.ts';
import { bad, conflict, forbidden, isUuid, notFound, plus } from './util.ts';

/** 先鎖合約、再鎖課堂，所有課堂操作順序一致以避免死結。 */
async function lockSession(c: Ctx, allowed: Party[]) {
  const ref = isUuid(c.params.id) ? await one(c.db, 'SELECT contract_id FROM service_sessions WHERE id = $1', [c.params.id]) : undefined;
  if (!ref) throw notFound(L`找不到課堂`);
  const { k, party } = await loadContract(c, ref.contract_id, true);
  if (!allowed.includes(party)) throw forbidden();
  const s = await one(c.db, 'SELECT * FROM service_sessions WHERE id = $1 FOR UPDATE', [c.params.id]);
  return { k, s, party, label: L`「${k.terms.title}」第 ${s.seq} 堂` };
}
const need = (ok: boolean, message: string) => { if (!ok) throw conflict('wrong_state', message); };

export async function submitPlan(c: Ctx) {
  const { k, s, party, label } = await lockSession(c, ['coach']);
  need(k.status === 'active' && s.status === 'scheduled' && s.starts_at > c.now, L`僅能在課前提交教案`);
  await c.db.query('UPDATE service_sessions SET lesson_plan = $2, plan_at = $3 WHERE id = $1', [s.id, c.input.str('text', L`教案`, { max: 4000 }), c.now]);
  await notifyOther(c, k, party, L`${label}教案已提交`);
  return { ok: true };
}
export async function checkIn(c: Ctx) {
  const { k, s } = await lockSession(c, ['coach']);
  need(k.status === 'active' && s.status === 'scheduled' && !s.checked_in_at, L`此課堂無法簽到`);
  need(c.now >= plus(s.starts_at, -RULES.checkInEarlyMs) && c.now <= s.ends_at, L`開課前 1 小時至下課前可簽到`);
  await c.db.query('UPDATE service_sessions SET checked_in_at = $2 WHERE id = $1', [s.id, c.now]);
  await audit(c, c.user.id, 'session.check_in', 'session', s.id);
  return { ok: true };
}
/** 教練點按「已完成工作」。附簡短日誌，通知業主確認並撥款。 */
export async function completeSession(c: Ctx) {
  const { k, s, party, label } = await lockSession(c, ['coach']);
  need(k.status === 'active' && s.status === 'scheduled', L`此課堂無法回報完成`);
  need(c.now >= s.ends_at, L`下課後才能回報完成`);
  const i = c.input;
  const incident = i.bool('incident');
  // 只收人數，不收學員姓名，平台不保存未成年人個資
  const log = { attendance: i.int('attendance', L`出席人數`, 0, 500), content: i.str('content', L`訓練內容`, { max: 2000 }), incident, incident_note: incident ? i.str('incident_note', L`傷病處置說明`, { max: 1000 }) : '' };
  await c.db.query("UPDATE service_sessions SET status='done', log=$2, done_at=$3, auto_confirm_at=$4 WHERE id=$1", [s.id, JSON.stringify(log), c.now, plus(c.now, RULES.autoConfirmMs)]);
  await audit(c, c.user.id, 'session.complete', 'session', s.id, { incident });
  await notifyOther(c, k, party, incident ? L`${label}有傷病通報，請立即查看` : L`教練已完成${label}，請確認並撥款`);
  if (incident) await notifyAdmins(c, L`${label}有傷病通報`, `contract-${k.id}`);
  return { ok: true };
}
/** 業主點按「確認並撥款」：依上架時的分配，由支付機構撥款。 */
export async function releaseSession(c: Ctx) {
  const { k, s, party, label } = await lockSession(c, ['club']);
  need(s.status === 'done', L`教練回報完成後才能撥款`);
  await audit(c, c.user.id, 'session.release', 'session', s.id);
  await settleSession(c, k, s, { payable: s.fee_amount, outcome: 'settled' });
  await notifyOther(c, k, party, L`${label}已確認，款項撥付中`);
  return { ok: true };
}
export async function cancelSession(c: Ctx) {
  const { k, s, party, label } = await lockSession(c, ['club', 'coach']);
  need(k.status === 'active' && s.status === 'scheduled' && s.starts_at > c.now, L`僅能在開課前取消`);
  const reason = c.input.str('reason', L`取消原因`, { max: 300 });
  const bps = party === 'coach' ? 0 : cancelCompensationBps(k.terms.cancel_tiers, s.starts_at.getTime() - c.now.getTime());
  const payable = Math.floor((s.fee_amount * bps) / 10000);
  await c.db.query('UPDATE service_sessions SET cancelled_by=$2, dispute_reason=$3 WHERE id=$1', [s.id, party, reason]);
  await freeTime(c, s.availability_id);
  await audit(c, c.user.id, 'session.cancel', 'session', s.id, { party, bps, reason });
  await settleSession(c, k, s, { payable, outcome: 'cancelled' });
  await notifyOther(c, k, party, L`${label}已取消：${reason}`);
  return { payable };
}
export async function disputeSession(c: Ctx) {
  const { k, s, party, label } = await lockSession(c, ['club', 'coach']);
  const kind = c.input.oneOf('kind', L`類型`, ['no_show', 'quality', 'weather', 'other'] as const);
  need(k.status === 'active', L`合約未生效或已結束`);
  if (kind === 'weather') need(['scheduled', 'done'].includes(s.status), L`此課堂已結案`);
  else if (party === 'club') need(s.status === 'done' || (s.status === 'scheduled' && c.now >= s.starts_at), L`開課後才能提出異議`);
  else throw bad(L`教練僅能就天候或不可抗力提出申請`);
  await c.db.query("UPDATE service_sessions SET status='disputed', dispute_kind=$2, dispute_reason=$3, disputed_by=$4, auto_confirm_at=NULL WHERE id=$1", [s.id, kind, c.input.str('reason', L`說明`, { max: 1000 }), c.user.id]);
  await audit(c, c.user.id, 'session.dispute', 'session', s.id, { kind });
  await notifyOther(c, k, party, L`${label}已提出異議，平台將介入處理`);
  await notifyAdmins(c, L`${label}待處理爭議`, 'review');
  return { ok: true };
}

export async function resolveDispute(c: Ctx) {
  const { k, s, label } = await lockSession(c, ['platform']);
  need(s.status === 'disputed', L`此課堂沒有待處理的爭議`);
  const payable = c.input.int('payable_amount', L`應付金額`, 0, s.fee_amount);
  const note = c.input.str('note', L`裁決說明`, { max: 1000 });
  await c.db.query('UPDATE service_sessions SET resolution_note=$2 WHERE id=$1', [s.id, note]);
  await audit(c, c.user.id, 'dispute.resolve', 'session', s.id, { payable, note });
  await settleSession(c, k, s, { payable, outcome: s.ends_at <= c.now || payable > 0 ? 'settled' : 'cancelled' });
  for (const p of ['club', 'coach'] as const) await notifyOther(c, k, p, L`${label}爭議已裁決：${note}`);
  return { ok: true };
}
export async function setTax(c: Ctx) {
  const { k, s } = await lockSession(c, ['platform']);
  need(s.status === 'tax_review', L`此課堂沒有待核定的稅額`);
  const amount = c.input.int('amount', L`代扣稅額`, 0, s.fee_amount);
  await audit(c, c.user.id, 'tax.set', 'session', s.id, { amount });
  await settleSession(c, k, s, { payable: s.payable_amount, outcome: s.outcome, manualTax: amount });
  return { ok: true };
}
