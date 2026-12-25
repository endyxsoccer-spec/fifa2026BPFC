import { L, renderAll } from '../i18n/index.ts';
import { cancelTiersText, RULES, type CancelTier } from './config.ts';
import { audit, notifyClub, notifyCoach, type Ctx, type Env } from './context.ts';
import { insert, one } from './db.ts';
import { marketOf, type Market } from './markets.ts';
import { splitFee } from './money.ts';
import { releaseJob } from './jobs.ts';
import { assertEligible } from './profiles.ts';
import { contractSurvey } from './surveys.ts';
import { canonicalJson, conflict, earliest, forbidden, isUuid, notFound, plus, sha256, uuidv7 } from './util.ts';

export type Party = 'club' | 'coach' | 'platform';

/** 條款範本。上線前須由當地律師定稿；修改範本只影響新合約，已簽合約保留當時快照。 */
const clauses = (m: Market, tiers: CancelTier[], taxInvoice: boolean) => [
  L`承攬性質：本合約為課程承攬。教練以獨立承攬人身分完成約定課程，自行決定教學方法與工作安排；雙方不因本合約成立僱傭或派遣關係。`,
  L`課程安全：教練應於課前檢查場地與器材，課中依學員狀況安排暖身、補水與休息；發生傷病時應立即處置，並於當日通知業主。`,
  L`保險：教練應於合約期間維持有效之責任保險；業主應為參與學員投保適當之意外保險。`,
  L`未成年人保護：雙方均不得將學員個資或影像上傳至平台或作其他用途，除非已取得監護人書面同意。`,
  L`款項：業主於發案時付清全部款項，由合作之合法支付機構保管並依本合約比例預先分配。教練回報完成工作後，經業主確認，或滿 48 小時未提出異議，即撥付該堂款項。`,
  taxInvoice ? L`稅務：${m.taxNote}` : L`稅務與發票：由業主與教練依法自行辦理，平台不代扣稅款，亦不代開發票。`,
  L`業主取消：${cancelTiersText(tiers)}。補償金額依本合約比例拆帳，其餘退還業主。`,
  L`教練取消：該堂全額退款予業主，並計入教練履約紀錄。`,
  L`天候或不可抗力：任一方可提出，由平台依事實決定退款或補課補償。`,
  L`電子締約：雙方同意以電子文件及電子簽章簽訂本合約，並以平台留存之簽署時間與文件雜湊為憑。`,
  L`合約語言：本合約以繁體中文版為準，其他語言僅供參考。`,
  L`媒合關係：合約期間及終止後六個月內，雙方就本平台媒合之合作應透過平台締約。`,
];

/** 合約以繁體中文版為準：雜湊對象固定為繁體中文內容，與閱讀語言無關。 */
const hashTerms = (terms: object) => sha256(canonicalJson(renderAll(terms, 'zh-TW')));
const contractDue = (now: Date, ms: number, first: Date) => earliest(plus(now, ms), first);

interface HomeShare { id: string | null; name: string | null; bps: number }
async function buildTerms(e: Env, j: any, coachId: string, home: HomeShare, sessions: { starts_at: Date | string; ends_at: Date | string }[], version: number) {
  const club = await one(e.db, 'SELECT name, tax_id FROM clubs WHERE id = $1', [j.club_id]);
  const coach = await one(e.db, 'SELECT full_name FROM coaches WHERE id = $1', [coachId]);
  const m = marketOf(j.market);
  return {
    version, title: j.title as string, club: { name: club.name, tax_id: club.tax_id }, coach: { name: coach.full_name },
    course: { type: j.course_type, age_group: j.age_group, venue: j.venue, headcount: j.headcount, note: j.note },
    sessions: sessions.map((s, n) => ({ seq: n + 1, starts_at: new Date(s.starts_at).toISOString(), ends_at: new Date(s.ends_at).toISOString() })),
    currency: j.currency, fee_per_session: j.fee_per_session, total: j.fee_per_session * sessions.length,
    split: { platform_fee_bps: j.platform_fee_bps, payment_fee_bps: j.payment_fee_bps, home_share_bps: home.bps, home_club: home.name, ...splitFee(j.fee_per_session, j.platform_fee_bps, home.bps, j.payment_fee_bps) },
    market: m.code, time_zone: m.timeZone, cancel_tiers: RULES.clubCancelTiers, clauses: clauses(m, RULES.clubCancelTiers, e.cfg.taxInvoice),
  };
}

export async function createContract(c: Ctx, j: any, coachId: string, sessions: any[]) {
  // 原屬俱樂部就是業主本身、或尚未確認所屬關係時，不拆介紹分成
  const h = await one(c.db, 'SELECT h.id, h.name, co.home_share_bps AS bps FROM coaches co JOIN clubs h ON h.id = co.home_club_id WHERE co.id = $1 AND co.home_club_confirmed_at IS NOT NULL AND h.id <> $2', [coachId, j.club_id]);
  const home: HomeShare = (h as HomeShare | undefined) ?? { id: null, name: null, bps: 0 };
  const id = uuidv7();
  const terms = await buildTerms(c, j, coachId, home, sessions, 1);
  const document_sha256 = await hashTerms(terms);
  await insert(c.db, 'contracts', {
    id, job_id: j.id, club_id: j.club_id, coach_id: coachId, home_club_id: home.id, terms: JSON.stringify(terms), document_sha256,
    total_amount: terms.total, market: j.market, currency: j.currency, status: 'awaiting_signatures',
    due_at: contractDue(c.now, RULES.signMs, sessions[0].starts_at), created_at: c.now,
  });
  await insert(c.db, 'contract_versions', { contract_id: id, version: 1, terms: JSON.stringify(terms), document_sha256, created_by: c.user.id, created_at: c.now });
  for (const s of sessions)
    await insert(c.db, 'service_sessions', { id: uuidv7(), contract_id: id, availability_id: s.availability_id, seq: s.seq, starts_at: s.starts_at, ends_at: s.ends_at, fee_amount: j.fee_per_session });
  await audit(c, c.user.id, 'contract.create', 'contract', id, { document_sha256 });
  return id;
}

/** 載入合約並判斷身分。非當事人一律回 404，不洩漏合約是否存在。 */
export async function loadContract(c: Ctx, id: string | undefined, lock = false): Promise<{ k: any; party: Party }> {
  const k = isUuid(id) ? await one(c.db, `SELECT k.*, (SELECT frozen_at FROM jobs j WHERE j.id = k.job_id) AS frozen_at FROM contracts k WHERE k.id = $1 ${lock ? 'FOR UPDATE OF k' : ''}`, [id]) : undefined;
  if (k) {
    if (c.user.role === 'platform_admin') return { k, party: 'platform' };
    if (c.user.role === 'coach' && (await one(c.db, 'SELECT 1 FROM coaches WHERE id = $1 AND user_id = $2', [k.coach_id, c.user.id]))) return { k, party: 'coach' };
    if (c.user.role === 'club_admin' && (await one(c.db, 'SELECT 1 FROM club_members WHERE club_id = $1 AND user_id = $2', [k.club_id, c.user.id]))) return { k, party: 'club' };
  }
  throw notFound(L`找不到合約`);
}
export const notifyOther = (c: Env, k: any, me: Party, msg: string) =>
  me === 'club' ? notifyCoach(c, k.coach_id, msg, `contract-${k.id}`) : notifyClub(c, k.club_id, msg, `contract-${k.id}`);

export async function contractDetail(c: Ctx) {
  const { k, party } = await loadContract(c, c.params.id);
  const signatures = await c.db.query('SELECT version, party, signer_name, document_sha256, provider, signed_at FROM contract_signatures WHERE contract_id = $1 ORDER BY signed_at', [k.id]);
  const sessions = await c.db.query('SELECT id, seq, starts_at, ends_at, fee_amount, status, lesson_plan, plan_at, checked_in_at, log, done_at, auto_confirm_at, dispute_kind, dispute_reason, resolution_note, outcome, payable_amount, cancelled_by FROM service_sessions WHERE contract_id = $1 ORDER BY seq', [k.id]);
  let ledger = await c.db.query('SELECT l.id, l.session_id, s.seq, l.tx_type, l.amount, l.status, l.created_at FROM escrow_ledger l LEFT JOIN service_sessions s ON s.id = l.session_id WHERE l.contract_id = $1 OR (l.job_id = $2 AND l.tx_type = \'deposit\') ORDER BY l.created_at, l.id', [k.id, k.job_id]);
  if (party === 'club' && c.cfg.taxInvoice && marketOf(k.market).tax.kind === 'cn_cumulative') {
    // 累計預扣的稅額會透露教練在平台的全年收入，俱樂部只看得到稅前總額
    const tax = new Map(ledger.filter((l) => l.tx_type === 'tax_withholding').map((l) => [l.session_id, l.amount]));
    const paid = new Set(ledger.filter((l) => l.tx_type === 'coach_payout').map((l) => l.session_id));
    ledger = ledger.filter((l) => l.tx_type !== 'tax_withholding' || !paid.has(l.session_id))
      .map((l) => (l.tx_type === 'coach_payout' ? { ...l, amount: l.amount + (tax.get(l.session_id) ?? 0) } : l.tx_type === 'tax_withholding' ? { ...l, tx_type: 'coach_payout' } : l));
  }
  const mine = party === 'club' ? 'club_to_coach' : 'coach_to_club';
  const reviews = (await c.db.query('SELECT id, direction, score, comment, reveal_at, revealed_at, removed_at, appeal_status, submitted_at FROM reviews WHERE contract_id = $1', [k.id]))
    .map((r) => (r.revealed_at || (party !== 'platform' && r.direction === mine) ? r : { id: r.id, direction: r.direction, hidden: true, reveal_at: r.reveal_at }));
  // 合約生效後才揭露聯絡方式
  const contact = party !== 'platform' && ['active', 'completed'].includes(k.status)
    ? party === 'club'
      ? await one(c.db, 'SELECT co.full_name AS name, u.phone, u.email FROM coaches co JOIN users u ON u.id = co.user_id WHERE co.id = $1', [k.coach_id])
      : await one(c.db, "SELECT u.display_name AS name, u.phone, u.email FROM club_members m JOIN users u ON u.id = m.user_id WHERE m.club_id = $1 ORDER BY m.member_role LIMIT 1", [k.club_id])
    : null;
  return { contract: k, party, signatures, sessions, ledger, reviews, contact, survey: await contractSurvey(c, k.id, party), can_survey: party === 'club' && !!k.activated_at && !!c.cfg.sendEmail, tax_invoice: c.cfg.taxInvoice };
}

/** 業主修訂場地等內容：版本遞增，舊簽章自動失效。金額已於上架時付款並分配，不可修改。 */
export async function reviseContract(c: Ctx) {
  const { k, party } = await loadContract(c, c.params.id, true);
  if (party !== 'club') throw forbidden(L`僅業主可修訂條款`);
  if (k.status !== 'awaiting_signatures') throw conflict('contract_locked', L`合約已生效或結束，無法修訂`);
  const i = c.input;
  const j = await one(c.db, 'UPDATE jobs SET venue=$2, headcount=$3, note=$4 WHERE id=$1 RETURNING *',
    [k.job_id, i.str('venue', L`場地`, { max: 120 }), i.int('headcount', L`預計人數`, 1, 200), i.str('note', L`工作說明`, { max: 1000, optional: true })]);
  const version = k.version + 1;
  const terms = await buildTerms(c, j, k.coach_id, { id: k.home_club_id, name: k.terms.split.home_club, bps: k.terms.split.home_share_bps }, k.terms.sessions, version);
  const hash = await hashTerms(terms);
  await insert(c.db, 'contract_versions', { contract_id: k.id, version, terms: JSON.stringify(terms), document_sha256: hash, created_by: c.user.id, created_at: c.now });
  await c.db.query('UPDATE contracts SET version=$2, terms=$3, document_sha256=$4, due_at=$5 WHERE id=$1',
    [k.id, version, JSON.stringify(terms), hash, contractDue(c.now, RULES.signMs, new Date(terms.sessions[0]!.starts_at))]);
  await audit(c, c.user.id, 'contract.revise', 'contract', k.id, { version, document_sha256: hash });
  await notifyOther(c, k, party, L`「${j.title}」條款已修訂為第 ${version} 版，請重新簽署`);
  return { version };
}

export async function signContract(c: Ctx) {
  const { k, party } = await loadContract(c, c.params.id, true);
  if (party === 'platform') throw forbidden(L`僅合約當事人可簽署`);
  if (k.status !== 'awaiting_signatures' || k.due_at <= c.now) throw conflict('contract_locked', L`合約目前不在簽署階段`);
  if (c.input.raw.version !== k.version || c.input.raw.document_sha256 !== k.document_sha256) throw conflict('stale_version', L`條款已更新，請重新閱讀最新版本後再簽署`);
  if (await one(c.db, 'SELECT 1 FROM contract_signatures WHERE contract_id=$1 AND version=$2 AND party=$3', [k.id, k.version, party])) throw conflict('already_signed', L`您已簽署此版本`);
  await assertEligible(c, k.coach_id, new Date(k.terms.sessions.at(-1).ends_at));
  await insert(c.db, 'contract_signatures', { contract_id: k.id, version: k.version, party, signer_user_id: c.user.id, signer_name: c.input.str('signer_name', L`簽署人姓名`, { max: 40 }),
    document_sha256: k.document_sha256, provider: 'platform_click', signed_at: c.now });
  await audit(c, c.user.id, 'contract.sign', 'contract', k.id, { version: k.version, party, document_sha256: k.document_sha256 });
  const n = await one(c.db, 'SELECT count(*)::int AS n FROM contract_signatures WHERE contract_id=$1 AND version=$2', [k.id, k.version]);
  if (n.n === 2) {
    // 款項已於上架時入帳，雙方簽署後立即生效
    await c.db.query("UPDATE contracts SET status='active', activated_at=$2, due_at=NULL WHERE id=$1", [k.id, c.now]);
    await notifyClub(c, k.club_id, L`「${k.terms.title}」雙方已簽署，合約生效`, `contract-${k.id}`);
    await notifyCoach(c, k.coach_id, L`「${k.terms.title}」雙方已簽署，合約生效`, `contract-${k.id}`);
  } else await notifyOther(c, k, party, L`「${k.terms.title}」對方已簽署，請確認並簽署`);
  return { ok: true };
}

/** 生效前取消整份合約。生效後改用逐堂取消，以套用退費級距。 */
export async function cancelContract(c: Ctx) {
  const { k, party } = await loadContract(c, c.params.id, true);
  if (party === 'platform') throw forbidden(L`僅合約當事人可取消`);
  if (k.status !== 'awaiting_signatures') throw conflict('contract_locked', L`合約已生效，請改為取消個別課堂`);
  const reason = c.input.str('reason', L`取消原因`, { max: 300 });
  await audit(c, c.user.id, 'contract.cancel', 'contract', k.id, { party });
  await notifyOther(c, k, party, L`「${k.terms.title}」合約已取消`);
  await voidContract(c, k, reason);
  return { ok: true };
}
export async function voidContract(e: Env, k: any, reason: string) {
  await e.db.query("UPDATE contracts SET status='cancelled', cancel_reason=$2, due_at=NULL WHERE id=$1", [k.id, reason]);
  for (const s of await e.db.query("UPDATE service_sessions SET status='cancelled', outcome='cancelled', payable_amount=0, closed_at=$2 WHERE contract_id=$1 RETURNING availability_id", [k.id, e.now]))
    await freeTime(e, s.availability_id);
  await releaseJob(e, k.job_id, k.coach_id, reason);
}
/** 釋出教練時間：教練自己開放的時段恢復開放，因案件產生的時段則刪除。 */
export async function freeTime(e: Env, availabilityId: string | null) {
  if (!availabilityId) return;
  await e.db.query("DELETE FROM coach_availabilities WHERE id=$1 AND status='booked' AND source='job'", [availabilityId]);
  await e.db.query("UPDATE coach_availabilities SET status='open' WHERE id=$1 AND status='booked'", [availabilityId]);
}
