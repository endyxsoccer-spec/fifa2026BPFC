import { L } from '../i18n/index.ts';
import { COACH_SURVEY } from './surveys.ts';
import { AGE_GROUPS, CERT_TYPES, COURSE_TYPES, RULES } from './config.ts';
import { audit, myClub, myCoach, notifyAdmins, notifyClub, notifyCoach, type Ctx, type Env } from './context.ts';
import { insert, one } from './db.ts';
import { MARKETS, marketOf } from './markets.ts';
import { addDays, AppError, bad, conflict, isUuid, localDate, notFound, plus, sha256, uuidv7, zonedTime } from './util.ts';

// ── 俱樂部 ───────────────────────────────────────────────
export async function saveClub(c: Ctx) {
  const i = c.input;
  const m = MARKETS[i.oneOf('market', L`市場`, c.cfg.markets)];
  const row = {
    name: i.str('name', L`俱樂部名稱`, { max: 80 }), tax_id: i.str('tax_id', m.taxIdLabel, { max: 30 }).toUpperCase(),
    market: m.code, region: i.oneOf('region', L`地區`, m.regions), currency: m.currency,
    survey_email: i.str('survey_email', L`問卷收件信箱`, { max: 120 }).toLowerCase(),
  };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.survey_email)) throw bad(L`請輸入正確的電子郵件`);
  if (!m.taxIdPattern.test(row.tax_id)) throw bad(L`${m.taxIdLabel}格式不正確（${m.taxIdHint}）`);
  const mine = await one(c.db, 'SELECT c.* FROM clubs c JOIN club_members m ON m.club_id = c.id WHERE m.user_id = $1 FOR UPDATE OF c', [c.user.id]);
  const dup = await one(c.db, 'SELECT id FROM clubs WHERE tax_id = $1', [row.tax_id]);
  if (dup && dup.id !== mine?.id) throw conflict('tax_id_taken', L`此統一編號已註冊，請聯絡平台加入既有俱樂部`);
  if (mine) {
    if (mine.market !== row.market) throw conflict('market_locked', L`建立後不可變更市場，請聯絡平台`);
    // 名稱或稅號變更影響合約主體，須重新審核
    const recheck = mine.name !== row.name || mine.tax_id !== row.tax_id || mine.status === 'rejected';
    await c.db.query('UPDATE clubs SET name=$2, tax_id=$3, region=$4, survey_email=$6, status = CASE WHEN $5 AND status <> \'suspended\' THEN \'pending\' ELSE status END WHERE id=$1',
      [mine.id, row.name, row.tax_id, row.region, recheck, row.survey_email]);
    await audit(c, c.user.id, 'club.update', 'club', mine.id, row);
    return { id: mine.id };
  }
  const id = uuidv7();
  await insert(c.db, 'clubs', { id, ...row, created_at: c.now });
  await insert(c.db, 'club_members', { club_id: id, user_id: c.user.id, member_role: 'owner' });
  await audit(c, c.user.id, 'club.create', 'club', id, row);
  await notifyAdmins(c, L`新俱樂部待審核：${row.name}`, 'review');
  return { id };
}

export const listClubs = (c: Ctx) => c.db.query("SELECT id, name, region, market FROM clubs WHERE status = 'verified' ORDER BY name");

export async function affiliatedCoaches(c: Ctx) {
  const club = await myClub(c);
  return c.db.query('SELECT id, full_name, home_share_bps, home_club_confirmed_at FROM coaches WHERE home_club_id = $1 ORDER BY home_club_confirmed_at NULLS FIRST, full_name', [club.id]);
}
/** 原屬俱樂部須主動確認，介紹分成才會生效。 */
export async function confirmAffiliation(c: Ctx) {
  const club = await myClub(c, true);
  const accept = c.input.bool('accept');
  const rows = await c.db.query(
    `UPDATE coaches SET home_club_confirmed_at = $3::timestamptz, home_club_id = CASE WHEN $4 THEN home_club_id END, home_share_bps = CASE WHEN $4 THEN home_share_bps ELSE 0 END
     WHERE id = $1 AND home_club_id = $2 AND home_club_confirmed_at IS NULL RETURNING id`,
    [c.params.id, club.id, accept ? c.now : null, accept]);
  if (!rows.length) throw notFound(L`沒有待確認的所屬關係`);
  await audit(c, c.user.id, accept ? 'affiliation.confirm' : 'affiliation.reject', 'coach', c.params.id!);
  await notifyCoach(c, c.params.id!, accept ? L`${club.name} 已確認您的所屬關係` : L`${club.name} 已婉拒您的所屬關係`, 'profile');
  return { ok: true };
}

// ── 教練檔案 ─────────────────────────────────────────────
export async function saveCoach(c: Ctx) {
  const i = c.input;
  const home = i.raw.home_club_id ? i.id('home_club_id', L`原屬俱樂部`) : null;
  const share = home ? i.int('home_share_bps', L`原屬俱樂部分成`, 0, c.cfg.maxHomeShareBps) : 0;
  const m = MARKETS[i.oneOf('market', L`市場`, c.cfg.markets)];
  const row = {
    full_name: i.str('full_name', L`姓名`, { max: 40 }), bio: i.str('bio', L`自我介紹`, { max: 1000, optional: true }),
    emergency_contact_name: i.str('emergency_contact_name', L`緊急聯絡人`, { max: 40 }),
    emergency_contact_phone: i.str('emergency_contact_phone', L`緊急聯絡電話`, { max: 30 }),
    coaching_years: i.int('coaching_years', L`執教年資`, 0, 60),
    service_regions: i.many('service_regions', L`服務地區`, m.regions), age_groups: i.many('age_groups', L`年齡層`, AGE_GROUPS),
    course_types: i.many('course_types', L`課程類型`, COURSE_TYPES), equipment: i.str('equipment', L`自備器材`, { max: 200, optional: true }),
    market: m.code, currency: m.currency,
    rate_min: i.int('rate_min', L`期望時薪下限`, 0, 100_000_000), rate_max: i.int('rate_max', L`期望時薪上限`, 0, 100_000_000),
    // 扣繳功能關閉時不詢問；日後啟用前一律視為待核定
    tax_residency: c.cfg.taxInvoice ? i.oneOf('tax_residency', L`稅務身分`, ['resident', 'other'] as const) : 'other',
  };
  if (row.rate_max < row.rate_min) throw bad(L`期望時薪上限不可低於下限`);
  if (!i.bool('no_violation')) throw bad(L`請確認無違規紀錄聲明`);
  if (home && !(await one(c.db, "SELECT 1 FROM clubs WHERE id = $1 AND status = 'verified' AND market = $2", [home, m.code]))) throw bad(L`找不到原屬俱樂部`);

  const old = await one(c.db, 'SELECT * FROM coaches WHERE user_id = $1 FOR UPDATE', [c.user.id]);
  if (!old) {
    const id = uuidv7();
    await insert(c.db, 'coaches', { id, user_id: c.user.id, ...row, home_club_id: home, home_share_bps: share, no_violation_declared_at: c.now, created_at: c.now });
    await audit(c, c.user.id, 'coach.create', 'coach', id);
    if (home) await notifyClub(c, home, L`${row.full_name} 申請登記為貴俱樂部所屬教練`, 'club');
    return { id };
  }
  if (old.market !== m.code) throw conflict('market_locked', L`建立後不可變更市場，請聯絡平台`);
  const sameHome = old.home_club_id === home && old.home_share_bps === share;
  const recheck = old.full_name !== row.full_name || old.verification_status === 'rejected';
  const cols = { ...row, home_club_id: home, home_share_bps: share, home_club_confirmed_at: sameHome ? old.home_club_confirmed_at : null,
    verification_status: recheck && old.verification_status !== 'suspended' ? 'pending' : old.verification_status };
  const keys = Object.keys(cols) as (keyof typeof cols)[];
  await c.db.query(`UPDATE coaches SET ${keys.map((k, n) => `${k} = $${n + 2}`).join(', ')} WHERE id = $1`, [old.id, ...keys.map((k) => cols[k])]);
  await audit(c, c.user.id, 'coach.update', 'coach', old.id);
  if (home && !sameHome) await notifyClub(c, home, L`${row.full_name} 申請登記為貴俱樂部所屬教練`, 'club');
  return { id: old.id };
}

const CERT_COLS = 'id, cert_type, level, issuer, cert_number, expires_on::text AS expires_on, file_id, review_status, review_note, created_at';
export async function myProfile(c: Ctx) {
  const coach = await one(c.db, 'SELECT co.*, h.name AS home_club_name FROM coaches co LEFT JOIN clubs h ON h.id = co.home_club_id WHERE co.user_id = $1', [c.user.id]);
  if (!coach) return { coach: null, certs: [], missing: [] };
  const certs = await c.db.query(`SELECT ${CERT_COLS} FROM coach_certifications WHERE coach_id = $1 ORDER BY created_at DESC`, [coach.id]);
  return { coach, certs, missing: await missingCerts(c, coach.id, c.now) };
}

const MAGIC: [string, number[]][] = [['application/pdf', [0x25, 0x50, 0x44, 0x46]], ['image/jpeg', [0xff, 0xd8, 0xff]], ['image/png', [0x89, 0x50, 0x4e, 0x47]]];

export async function addCert(c: Ctx) {
  const coach = await myCoach(c);
  const i = c.input;
  const cert_type = i.oneOf('cert_type', L`證照類型`, CERT_TYPES);
  const expires_on = i.date('expires_on', L`有效期限`);
  if (expires_on <= localDate(c.now, marketOf(coach.market).timeZone)) throw bad(L`證照已過期，請上傳有效證照`);
  // 犯罪前科為特種／敏感個資，須取得獨立於一般告知的書面同意
  if (cert_type === 'background_check' && !i.bool('consent')) throw bad(L`請先同意平台蒐集無犯罪紀錄證明的說明`);
  const b64 = i.str('file_base64', L`證照檔案`, { max: Math.ceil(RULES.maxFileBytes / 3) * 4 + 4 });
  let bytes: Uint8Array;
  try { bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0)); } catch { throw bad(L`檔案內容無法讀取`); }
  if (bytes.length > RULES.maxFileBytes) throw bad(L`檔案不可超過 5 MB`);
  // 依檔頭判斷格式，不信任副檔名或瀏覽器宣告
  const mime = MAGIC.find(([, sig]) => sig.every((x, n) => bytes[n] === x))?.[0];
  if (!mime) throw bad(L`僅接受 PDF、JPG 或 PNG 檔案`);
  const file_id = uuidv7();
  await insert(c.db, 'files', { id: file_id, owner_user_id: c.user.id, mime_type: mime, sha256: await sha256(bytes), size_bytes: bytes.length, bytes, created_at: c.now });
  const id = uuidv7();
  await insert(c.db, 'coach_certifications', { id, coach_id: coach.id, cert_type, level: i.str('level', L`級別`, { max: 40, optional: true }),
    issuer: i.str('issuer', L`發證單位`, { max: 80 }), cert_number: i.str('cert_number', L`證號`, { max: 60, optional: true }), expires_on, file_id, created_at: c.now });
  if (cert_type === 'background_check') await insert(c.db, 'consents', { user_id: c.user.id, kind: 'background_check', version: id, granted_at: c.now });
  await audit(c, c.user.id, 'cert.upload', 'cert', id, { cert_type });
  await notifyAdmins(c, L`${coach.full_name} 上傳證照待審`, 'review');
  return { id };
}

/** 證照原檔僅本人與平台審核人員可讀，每次讀取都留稽核紀錄。俱樂部只看得到審核結果。 */
export async function readFile(c: Ctx) {
  const f = isUuid(c.params.id) ? await one(c.db, 'SELECT * FROM files WHERE id = $1', [c.params.id]) : undefined;
  if (!f || (f.owner_user_id !== c.user.id && c.user.role !== 'platform_admin')) throw notFound(L`找不到檔案`);
  if (!f.bytes) throw new AppError(410, 'purged', L`此檔案已於審核後依個資最小化原則刪除`);
  await audit(c, c.user.id, 'file.read', 'file', f.id);
  return { mime: f.mime_type as string, base64: btoa(Array.from(f.bytes as Uint8Array, (b) => String.fromCharCode(b)).join('')) };
}

/** 回傳在指定時間點前會失效或缺少的必備證照。 */
export async function missingCerts(e: Env, coachId: string, until: Date): Promise<string[]> {
  const m = marketOf((await one(e.db, 'SELECT market FROM coaches WHERE id = $1', [coachId]))?.market);
  const rows = await e.db.query("SELECT DISTINCT cert_type FROM coach_certifications WHERE coach_id = $1 AND review_status = 'approved' AND expires_on >= $2::date", [coachId, localDate(until, m.timeZone)]);
  const have = new Set(rows.map((r) => r.cert_type));
  return m.requiredCerts.filter((t) => !have.has(t));
}
export async function assertEligible(e: Env, coachId: string, until: Date) {
  const co = await one(e.db, 'SELECT verification_status FROM coaches WHERE id = $1', [coachId]);
  if (co?.verification_status !== 'verified') throw conflict('coach_not_verified', L`此教練目前未通過平台審核`);
  if ((await missingCerts(e, coachId, until)).length) throw conflict('certs_invalid', L`教練的必備證照缺漏，或會在最後一堂課之前到期`);
}

// ── 可授課時段 ────────────────────────────────────────────
export async function addSlots(c: Ctx) {
  const coach = await myCoach(c);
  const { timeZone } = marketOf(coach.market);
  const date = c.input.date('date', L`日期`), from = c.input.clock('start', L`開始`), to = c.input.clock('end', L`結束`);
  const weeks = c.input.int('repeat_weeks', L`重複週數`, 1, 26);
  for (let w = 0; w < weeks; w++) {
    // 逐週以當地時刻換算，跨越日光節約時間切換時仍是同一個鐘點
    const d = addDays(date, w * 7);
    const s = zonedTime(d, from, timeZone), e = zonedTime(d, to, timeZone), len = e.getTime() - s.getTime();
    if (len < 30 * 60_000 || len > 8 * 3600_000) throw bad(L`每個時段須介於 30 分鐘至 8 小時`);
    if (s <= c.now) throw bad(L`時段須晚於現在時間`);
    if (await one(c.db, 'SELECT 1 FROM coach_availabilities WHERE coach_id = $1 AND tstzrange(slot_start, slot_end) && tstzrange($2::timestamptz, $3::timestamptz)', [coach.id, s, e]))
      throw conflict('slot_overlap', L`與既有時段重疊（${d}）`);
    await insert(c.db, 'coach_availabilities', { id: uuidv7(), coach_id: coach.id, slot_start: s, slot_end: e });
  }
  return { added: weeks };
}
export async function mySlots(c: Ctx) {
  const coach = await myCoach(c);
  return c.db.query(
    `SELECT a.id, a.slot_start, a.slot_end, a.status, coalesce(h.title, k.terms->>'title') AS title
     FROM coach_availabilities a LEFT JOIN jobs h ON h.id = a.held_by_job_id
     LEFT JOIN service_sessions s ON s.availability_id = a.id AND s.status <> 'cancelled' LEFT JOIN contracts k ON k.id = s.contract_id
     WHERE a.coach_id = $1 AND a.slot_end > $2 ORDER BY a.slot_start LIMIT 300`, [coach.id, c.now]);
}
export async function removeSlot(c: Ctx) {
  const coach = await myCoach(c);
  const r = await c.db.query("DELETE FROM coach_availabilities WHERE id = $1 AND coach_id = $2 AND status = 'open' RETURNING id", [c.params.id, coach.id]);
  if (!r.length) throw conflict('slot_in_use', L`此時段已被保留或預訂，無法刪除`);
  return { ok: true };
}

// ── 搜尋教練 ─────────────────────────────────────────────
const PUBLIC = `co.id, co.full_name, co.bio, co.coaching_years, co.service_regions, co.age_groups, co.course_types, co.equipment,
  co.market, co.currency, co.rate_min, co.rate_max, co.reputation_score::float8 AS reputation_score, co.review_count,
  CASE WHEN co.home_club_confirmed_at IS NOT NULL THEN h.name END AS home_club_name`;
/** 履約紀錄：只呈現可稽核的客觀結果。 */
const METRICS = `(SELECT json_build_object(
    'delivered', count(*) FILTER (WHERE s.outcome = 'settled' AND s.payable_amount > 0),
    'on_time', count(*) FILTER (WHERE s.outcome = 'settled' AND s.checked_in_at <= s.starts_at),
    'coach_cancelled', count(*) FILTER (WHERE s.cancelled_by = 'coach'))
   FROM service_sessions s JOIN contracts k ON k.id = s.contract_id WHERE k.coach_id = co.id) AS metrics`;

export async function searchCoaches(c: Ctx) {
  const q = c.query;
  const m = marketOf(c.user.role === 'club_admin' ? (await myClub(c)).market : (q.get('market') ?? c.cfg.markets[0]!));
  const p: unknown[] = [localDate(c.now, m.timeZone), [...m.requiredCerts], c.now, m.code];
  const where = ["co.market = $4", "co.verification_status = 'verified'",
    `(SELECT count(DISTINCT cc.cert_type) FROM coach_certifications cc WHERE cc.coach_id = co.id AND cc.review_status = 'approved' AND cc.expires_on >= $1::date AND cc.cert_type = ANY($2::text[])) = cardinality($2::text[])`];
  const add = (sql: string, v: unknown) => { p.push(v); where.push(sql.replaceAll('?', `$${p.length}`)); };
  if (q.get('region')) add('? = ANY(co.service_regions)', q.get('region'));
  if (q.get('age_group')) add('? = ANY(co.age_groups)', q.get('age_group'));
  if (q.get('course_type')) add('? = ANY(co.course_types)', q.get('course_type'));
  if (q.get('q')) add("(co.full_name ILIKE '%' || ? || '%' OR co.bio ILIKE '%' || ? || '%')", q.get('q')!.slice(0, 50).replace(/[\\%_]/g, '\\$&'));
  if (/^\d{4}-\d{2}-\d{2}$/.test(q.get('date') ?? '')) {
    p.push(m.timeZone);
    add(`EXISTS (SELECT 1 FROM coach_availabilities a WHERE a.coach_id = co.id AND a.status = 'open' AND (a.slot_start AT TIME ZONE $${p.length})::date = ?::date AND a.slot_start > $3)`, q.get('date'));
  }
  return c.db.query(
    `SELECT ${PUBLIC}, ${METRICS}, ${COACH_SURVEY}, (SELECT count(*)::int FROM coach_availabilities a WHERE a.coach_id = co.id AND a.status = 'open' AND a.slot_start > $3) AS open_slots
     FROM coaches co LEFT JOIN clubs h ON h.id = co.home_club_id WHERE ${where.join(' AND ')}
     ORDER BY co.reputation_score DESC NULLS LAST, open_slots DESC, co.id LIMIT 60`, p);
}
export async function coachDetail(c: Ctx) {
  if (!isUuid(c.params.id)) throw notFound(L`找不到教練`);
  const coach = await one(c.db, `SELECT ${PUBLIC}, ${METRICS}, ${COACH_SURVEY}, co.home_club_id, CASE WHEN co.home_club_confirmed_at IS NULL THEN 0 ELSE co.home_share_bps END AS home_share_bps
    FROM coaches co LEFT JOIN clubs h ON h.id = co.home_club_id WHERE co.id = $1 AND co.verification_status = 'verified'`, [c.params.id]);
  if (!coach) throw notFound(L`找不到教練`);
  const certs = await c.db.query("SELECT cert_type, max(level) AS level, max(expires_on)::text AS expires_on FROM coach_certifications WHERE coach_id = $1 AND review_status = 'approved' AND expires_on >= $2::date GROUP BY cert_type", [coach.id, localDate(c.now, marketOf(coach.market).timeZone)]);
  const slots = await c.db.query(`SELECT a.id, a.slot_start, a.slot_end FROM coach_availabilities a LEFT JOIN jobs h ON h.id = a.held_by_job_id
    WHERE a.coach_id = $1 AND a.slot_start > $2 AND (a.status = 'open' OR (a.status = 'held' AND h.status = 'awaiting_payment' AND h.due_at <= $3)) ORDER BY a.slot_start LIMIT 120`, [coach.id, plus(c.now, RULES.minLeadMs), c.now]);
  const reviews = await c.db.query("SELECT r.score, r.comment, r.revealed_at, cl.name AS club_name FROM reviews r JOIN clubs cl ON cl.id = r.club_id WHERE r.coach_id = $1 AND r.direction = 'club_to_coach' AND r.revealed_at IS NOT NULL AND r.removed_at IS NULL ORDER BY r.revealed_at DESC LIMIT 20", [coach.id]);
  return { coach, certs, slots, reviews, platform_fee_bps: c.user.role === 'club_admin' ? ((await myClub(c)).platform_fee_bps ?? c.cfg.platformFeeBps) : c.cfg.platformFeeBps, payment_fee_bps: c.cfg.paymentFeeBps };
}
