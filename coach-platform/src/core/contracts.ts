import { cancelTiersText, RULES, type CancelTier } from './config.ts';
import { audit, notifyClub, notifyCoach, type Ctx, type Env } from './context.ts';
import { insert, one } from './db.ts';
import { marketOf, type Market } from './markets.ts';
import { splitFee } from './money.ts';
import { assertEligible } from './profiles.ts';
import { canonicalJson, conflict, earliest, forbidden, isUuid, notFound, plus, sha256, uuidv7 } from './util.ts';

export type Party = 'club' | 'coach' | 'platform';

/** 條款範本。上線前須由當地律師定稿；修改範本只影響新合約，已簽合約保留當時快照。 */
const clauses = (m: Market, tiers: CancelTier[]) => [
  '合作性質：教練以獨立承攬人身分提供本合約所列課程，自行決定教學方法；雙方不因本合約成立勞動關係。',
  '課程安全：教練應於課前檢查場地與器材，課中依學員狀況安排暖身、補水與休息；發生傷病時應立即處置，並於當日通知俱樂部。',
  '保險：教練應於合約期間維持有效之責任保險；俱樂部應為參與學員投保適當之意外保險。',
  '未成年人保護：雙方均不得將學員個資或影像上傳至平台或作其他用途，除非已取得監護人書面同意。',
  '款項：俱樂部應於簽約後付清全部款項，由合作之合法支付機構保管；每堂課經俱樂部確認，或教練提交課後日誌滿 48 小時未提出異議，即撥付該堂款項。',
  `稅務：${m.taxNote}`,
  `俱樂部取消：${cancelTiersText(tiers)}。補償金額依本合約比例拆帳，其餘退還俱樂部。`,
  '教練取消：該堂全額退款予俱樂部，並計入教練履約紀錄。',
  '天候或不可抗力：任一方可提出，由平台依事實決定退款或補課補償。',
  '電子締約：雙方同意以電子文件及電子簽章簽訂本合約，並以平台留存之簽署時間與文件雜湊為憑。',
  '媒合關係：合約期間及終止後六個月內，雙方就本平台媒合之合作應透過平台締約。',
];

const contractDue = (now: Date, ms: number, first: Date) => earliest(plus(now, ms), first);

async function buildTerms(e: Env, inv: any, version: number) {
  const club = await one(e.db, 'SELECT name, tax_id, market FROM clubs WHERE id = $1', [inv.club_id]);
  const coach = await one(e.db, 'SELECT full_name FROM coaches WHERE id = $1', [inv.coach_id]);
  const home = inv.home_club_id ? await one(e.db, 'SELECT name FROM clubs WHERE id = $1', [inv.home_club_id]) : null;
  const slots = await e.db.query('SELECT slot_start, slot_end FROM invitation_slots WHERE invitation_id = $1 ORDER BY slot_start', [inv.id]);
  const split = splitFee(inv.fee_per_session, inv.platform_fee_bps, inv.home_share_bps);
  return {
    version, title: inv.title, club: { name: club.name, tax_id: club.tax_id }, coach: { name: coach.full_name },
    course: { type: inv.course_type, age_group: inv.age_group, venue: inv.venue, headcount: inv.headcount, note: inv.note },
    sessions: slots.map((s, n) => ({ seq: n + 1, starts_at: s.slot_start.toISOString(), ends_at: s.slot_end.toISOString() })),
    currency: inv.currency, fee_per_session: inv.fee_per_session, total: inv.fee_per_session * slots.length,
    split: { platform_fee_bps: inv.platform_fee_bps, home_share_bps: inv.home_share_bps, home_club: home?.name ?? null, ...split },
    market: club.market as string, time_zone: marketOf(club.market).timeZone,
    cancel_tiers: RULES.clubCancelTiers, clauses: clauses(marketOf(club.market), RULES.clubCancelTiers),
  };
}

export async function createContract(c: Ctx, inv: any) {
  const id = uuidv7();
  const terms = await buildTerms(c, inv, 1);
  const document_sha256 = await sha256(canonicalJson(terms));
  await insert(c.db, 'contracts', {
    id, invitation_id: inv.id, club_id: inv.club_id, coach_id: inv.coach_id, terms: JSON.stringify(terms), document_sha256,
    total_amount: terms.total, market: terms.market, currency: inv.currency, status: 'awaiting_signatures',
    due_at: contractDue(c.now, RULES.signMs, new Date(terms.sessions[0]!.starts_at)), created_at: c.now,
  });
  await insert(c.db, 'contract_versions', { contract_id: id, version: 1, terms: JSON.stringify(terms), document_sha256, created_by: c.user.id, created_at: c.now });
  const slots = await c.db.query('SELECT * FROM invitation_slots WHERE invitation_id = $1 ORDER BY slot_start', [inv.id]);
  for (const [n, s] of slots.entries())
    await insert(c.db, 'service_sessions', { id: uuidv7(), contract_id: id, availability_id: s.availability_id, seq: n + 1, starts_at: s.slot_start, ends_at: s.slot_end, fee_amount: inv.fee_per_session });
  await audit(c, c.user.id, 'contract.create', 'contract', id, { document_sha256 });
  return id;
}

/** 載入合約並判斷身分。非當事人一律回 404，不洩漏合約是否存在。 */
export async function loadContract(c: Ctx, id: string | undefined, lock = false): Promise<{ k: any; party: Party }> {
  const k = isUuid(id) ? await one(c.db, `SELECT * FROM contracts WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id]) : undefined;
  if (k) {
    if (c.user.role === 'platform_admin') return { k, party: 'platform' };
    if (c.user.role === 'coach' && (await one(c.db, 'SELECT 1 FROM coaches WHERE id = $1 AND user_id = $2', [k.coach_id, c.user.id]))) return { k, party: 'coach' };
    if (c.user.role === 'club_admin' && (await one(c.db, 'SELECT 1 FROM club_members WHERE club_id = $1 AND user_id = $2', [k.club_id, c.user.id]))) return { k, party: 'club' };
  }
  throw notFound('找不到合約');
}
export const notifyOther = (c: Env, k: any, me: Party, msg: string) =>
  me === 'club' ? notifyCoach(c, k.coach_id, msg, `contract-${k.id}`) : notifyClub(c, k.club_id, msg, `contract-${k.id}`);

export async function contractDetail(c: Ctx) {
  const { k, party } = await loadContract(c, c.params.id);
  const signatures = await c.db.query('SELECT version, party, signer_name, document_sha256, provider, signed_at FROM contract_signatures WHERE contract_id = $1 ORDER BY signed_at', [k.id]);
  const sessions = await c.db.query('SELECT id, seq, starts_at, ends_at, fee_amount, status, lesson_plan, plan_at, checked_in_at, log, logged_at, auto_confirm_at, dispute_kind, dispute_reason, resolution_note, outcome, payable_amount, cancelled_by FROM service_sessions WHERE contract_id = $1 ORDER BY seq', [k.id]);
  let ledger = await c.db.query('SELECT l.id, l.session_id, s.seq, l.tx_type, l.amount, l.status, l.created_at FROM escrow_ledger l LEFT JOIN service_sessions s ON s.id = l.session_id WHERE l.contract_id = $1 ORDER BY l.created_at, l.id', [k.id]);
  if (party === 'club' && marketOf(k.market).tax.kind === 'cn_cumulative') {
    // 累計預扣的稅額會透露教練在平台的全年收入，俱樂部只看得到稅前總額
    const tax = new Map(ledger.filter((l) => l.tx_type === 'tax_withholding').map((l) => [l.session_id, l.amount]));
    const paid = new Set(ledger.filter((l) => l.tx_type === 'coach_payout').map((l) => l.session_id));
    ledger = ledger.filter((l) => l.tx_type !== 'tax_withholding' || !paid.has(l.session_id))
      .map((l) => (l.tx_type === 'coach_payout' ? { ...l, amount: l.amount + (tax.get(l.session_id) ?? 0) } : l.tx_type === 'tax_withholding' ? { ...l, tx_type: 'coach_payout' } : l));
  }
  const mine = party === 'club' ? 'club_to_coach' : 'coach_to_club';
  const reviews = (await c.db.query('SELECT id, direction, score, comment, reveal_at, revealed_at, removed_at, appeal_status, submitted_at FROM reviews WHERE contract_id = $1', [k.id]))
    .map((r) => (r.revealed_at || (party !== 'platform' && r.direction === mine) ? r : { id: r.id, direction: r.direction, hidden: true, reveal_at: r.reveal_at }));
  // 付款生效後才揭露聯絡方式
  const contact = party !== 'platform' && ['active', 'completed'].includes(k.status)
    ? party === 'club'
      ? await one(c.db, 'SELECT co.full_name AS name, u.phone, u.email FROM coaches co JOIN users u ON u.id = co.user_id WHERE co.id = $1', [k.coach_id])
      : await one(c.db, "SELECT u.display_name AS name, u.phone, u.email FROM club_members m JOIN users u ON u.id = m.user_id WHERE m.club_id = $1 ORDER BY m.member_role LIMIT 1", [k.club_id])
    : null;
  const deposit = await one(c.db, "SELECT status FROM escrow_ledger WHERE contract_id = $1 AND tx_type = 'deposit'", [k.id]);
  return { contract: k, party, signatures, sessions, ledger, reviews, contact, deposit_status: deposit?.status ?? null, sandbox: c.cfg.provider.name === 'sandbox' };
}

/** 俱樂部修訂條款：版本遞增，舊簽章自動失效（簽章綁定版本與文件雜湊）。 */
export async function reviseContract(c: Ctx) {
  const { k, party } = await loadContract(c, c.params.id, true);
  if (party !== 'club') throw forbidden('僅俱樂部可修訂條款');
  if (!['awaiting_signatures', 'awaiting_payment'].includes(k.status)) throw conflict('contract_locked', '合約已生效或結束，無法修訂');
  if (await one(c.db, "SELECT 1 FROM escrow_ledger WHERE contract_id = $1 AND tx_type = 'deposit'", [k.id])) throw conflict('payment_started', '已開始付款，無法修訂條款');
  const i = c.input;
  const fee = i.int('fee_per_session', '每堂酬勞', 1, 100_000_000);
  const inv = await one(c.db, 'UPDATE invitations SET fee_per_session=$2, venue=$3, headcount=$4, note=$5 WHERE id=$1 RETURNING *',
    [k.invitation_id, fee, i.str('venue', '場地', { max: 120 }), i.int('headcount', '預計人數', 1, 200), i.str('note', '備註', { max: 1000, optional: true })]);
  const version = k.version + 1;
  const terms = await buildTerms(c, inv, version);
  const hash = await sha256(canonicalJson(terms));
  await insert(c.db, 'contract_versions', { contract_id: k.id, version, terms: JSON.stringify(terms), document_sha256: hash, created_by: c.user.id, created_at: c.now });
  await c.db.query("UPDATE contracts SET version=$2, terms=$3, document_sha256=$4, total_amount=$5, status='awaiting_signatures', due_at=$6 WHERE id=$1",
    [k.id, version, JSON.stringify(terms), hash, terms.total, contractDue(c.now, RULES.signMs, new Date(terms.sessions[0]!.starts_at))]);
  await c.db.query('UPDATE service_sessions SET fee_amount = $2 WHERE contract_id = $1', [k.id, fee]);
  await audit(c, c.user.id, 'contract.revise', 'contract', k.id, { version, document_sha256: hash });
  await notifyOther(c, k, party, `「${inv.title}」條款已修訂為第 ${version} 版，請重新簽署`);
  return { version };
}

export async function signContract(c: Ctx) {
  const { k, party } = await loadContract(c, c.params.id, true);
  if (party === 'platform') throw forbidden('僅合約當事人可簽署');
  if (k.status !== 'awaiting_signatures' || k.due_at <= c.now) throw conflict('contract_locked', '合約目前不在簽署階段');
  if (c.input.raw.version !== k.version || c.input.raw.document_sha256 !== k.document_sha256) throw conflict('stale_version', '條款已更新，請重新閱讀最新版本後再簽署');
  if (await one(c.db, 'SELECT 1 FROM contract_signatures WHERE contract_id=$1 AND version=$2 AND party=$3', [k.id, k.version, party])) throw conflict('already_signed', '您已簽署此版本');
  await assertEligible(c, k.coach_id, new Date(k.terms.sessions.at(-1).ends_at));
  await insert(c.db, 'contract_signatures', { contract_id: k.id, version: k.version, party, signer_user_id: c.user.id, signer_name: c.input.str('signer_name', '簽署人姓名', { max: 40 }),
    document_sha256: k.document_sha256, provider: 'platform_click', signed_at: c.now });
  await audit(c, c.user.id, 'contract.sign', 'contract', k.id, { version: k.version, party, document_sha256: k.document_sha256 });
  const n = await one(c.db, 'SELECT count(*)::int AS n FROM contract_signatures WHERE contract_id=$1 AND version=$2', [k.id, k.version]);
  if (n.n === 2) {
    await c.db.query("UPDATE contracts SET status='awaiting_payment', due_at=$2 WHERE id=$1", [k.id, contractDue(c.now, RULES.payMs, new Date(k.terms.sessions[0].starts_at))]);
    await notifyClub(c, k.club_id, `「${k.terms.title}」雙方已簽署，請完成付款`, `contract-${k.id}`);
  } else await notifyOther(c, k, party, `「${k.terms.title}」對方已簽署，請確認並簽署`);
  return { ok: true };
}

/** 付款前取消整份合約。付款後改用逐堂取消，以套用退費級距。 */
export async function cancelContract(c: Ctx) {
  const { k, party } = await loadContract(c, c.params.id, true);
  if (party === 'platform') throw forbidden('僅合約當事人可取消');
  if (!['awaiting_signatures', 'awaiting_payment'].includes(k.status)) throw conflict('contract_locked', '合約已生效，請改為取消個別課堂');
  await voidContract(c, k.id, c.input.str('reason', '取消原因', { max: 300 }));
  await audit(c, c.user.id, 'contract.cancel', 'contract', k.id, { party });
  await notifyOther(c, k, party, `「${k.terms.title}」合約已取消`);
  return { ok: true };
}
export async function voidContract(e: Env, contractId: string, reason: string) {
  await e.db.query("UPDATE contracts SET status='cancelled', cancel_reason=$2, due_at=NULL WHERE id=$1", [contractId, reason]);
  await e.db.query("UPDATE coach_availabilities SET status='open' WHERE status='booked' AND id IN (SELECT availability_id FROM service_sessions WHERE contract_id=$1 AND status='scheduled')", [contractId]);
  await e.db.query("UPDATE service_sessions SET status='cancelled', outcome='cancelled', payable_amount=0, closed_at=$2 WHERE contract_id=$1", [contractId, e.now]);
}
