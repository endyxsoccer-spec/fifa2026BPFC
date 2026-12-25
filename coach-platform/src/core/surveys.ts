import { RULES } from './config.ts';
import { audit, notifyClub, notifyCoach, type Ctx } from './context.ts';
import { loadContract } from './contracts.ts';
import { insert, one } from './db.ts';
import { normalizeIdentifier } from './auth.ts';
import { bad, conflict, forbidden, hmacSign, notFound, plus, randomToken, uuidv7 } from './util.ts';
import { L, LANGS, msg, renderAll, type Lang } from '../i18n/index.ts';

/**
 * 家長問卷。題目由平台統一製作。
 * 家長姓名、手機、電子郵件、孩子名字與文字意見只寄給業主，寄出後即從平台清除；
 * 平台只留分數、回覆編號，以及無法還原的手機雜湊（用來避免重複填寫）。
 */
export const QUESTIONS = {
  prepared: '教練準時到場並做好準備',
  teaching: '教學清楚，孩子聽得懂',
  progress: '孩子喜歡上課，而且有進步',
  safety: '教練重視孩子的安全',
  communication: '教練與家長溝通良好',
} as const;
const KEYS = Object.keys(QUESTIONS) as (keyof typeof QUESTIONS)[];

export async function openSurvey(c: Ctx) {
  const { k, party } = await loadContract(c, c.params.id, true);
  if (party !== 'club') throw forbidden(L`僅業主可發送問卷`);
  if (!k.activated_at) throw conflict('not_active', L`合約生效後才能發送問卷`);
  if (!c.cfg.sendEmail) throw conflict('email_unavailable', L`平台尚未設定寄信服務，暫時無法發送問卷`);
  if (await one(c.db, 'SELECT 1 FROM surveys WHERE contract_id = $1', [k.id])) throw conflict('survey_exists', L`此合約已建立問卷`);
  const id = uuidv7(), token = randomToken().slice(0, 32);
  await insert(c.db, 'surveys', { id, contract_id: k.id, club_id: k.club_id, coach_id: k.coach_id, token, lang: c.input.oneOf('lang', L`語言`, LANGS), status: 'open', closes_at: plus(c.now, RULES.surveyMs), created_at: c.now });
  await audit(c, c.user.id, 'survey.open', 'survey', id);
  return { survey_token: token };
}

async function bySurveyToken(c: Ctx, lock = '') {
  const s = await one(c.db, `SELECT s.*, k.terms->>'title' AS title, k.terms->'club'->>'name' AS club_name, k.terms->'coach'->>'name' AS coach_name, cl.survey_email
    FROM surveys s JOIN contracts k ON k.id = s.contract_id JOIN clubs cl ON cl.id = s.club_id WHERE s.token = $1 ${lock}`, [c.params.token]);
  if (!s) throw notFound(L`找不到此問卷`);
  return s;
}
/** 公開頁面：不需登入，只回傳課程名稱等非個資內容。 */
export async function viewSurvey(c: Ctx) {
  const s = await bySurveyToken(c);
  return { title: s.title, club_name: s.club_name, coach_name: s.coach_name, open: s.status === 'open' && s.closes_at > c.now, questions: KEYS.map((key) => ({ key, text: msg(QUESTIONS[key]) })) };
}
export async function answerSurvey(c: Ctx) {
  const s = await bySurveyToken(c, 'FOR UPDATE OF s');
  if (s.status !== 'open' || s.closes_at <= c.now) throw conflict('survey_closed', L`此問卷已截止`);
  const i = c.input;
  const parent = i.str('parent_name', L`家長姓名`, { max: 40 });
  const phone = normalizeIdentifier(i.str('phone', L`手機號碼`)), email = normalizeIdentifier(i.str('email', L`電子郵件`, { max: 120 }));
  if (phone.column !== 'phone') throw bad(L`請輸入正確的手機號碼`);
  if (email.column !== 'email') throw bad(L`請輸入正確的電子郵件`);
  const child = i.str('child_name', L`孩子名字`, { max: 40 });
  const scores = Object.fromEntries(KEYS.map((k) => [k, i.int(k, QUESTIONS[k], 1, 5)]));
  const renew = i.oneOf('renew', L`是否願意繼續參加`, ['yes', 'no'] as const) === 'yes';
  const comment = i.str('comment', L`其他意見`, { max: 1000, optional: true });
  if (!i.bool('consent')) throw bad(L`請先閱讀並同意個人資料說明`);

  const phone_hash = await hmacSign(c.cfg.webhookSecret, `survey:${s.id}:${phone.value}`);
  if (await one(c.db, 'SELECT 1 FROM survey_responses WHERE survey_id = $1 AND phone_hash = $2', [s.id, phone_hash])) throw conflict('already_answered', L`此手機號碼已填寫過這份問卷`);
  const id = uuidv7(), code = randomToken().slice(0, 6).toUpperCase();
  await insert(c.db, 'survey_responses', { id, survey_id: s.id, code, phone_hash, scores: JSON.stringify(scores), renew, created_at: c.now });
  const lang = s.lang as Lang;
  const line = (label: string, v: unknown) => `${renderAll(label, lang)}: ${v}`;
  await insert(c.db, 'outbox_emails', {
    id: uuidv7(), to_addr: s.survey_email, created_at: c.now,
    subject: renderAll(L`家長問卷回覆：${s.title}（${code}）`, lang),
    body: [
      line(L`課程`, s.title), line(L`教練`, s.coach_name), line(L`回覆編號`, code), '',
      line(L`家長姓名`, parent), line(L`手機號碼`, phone.value), line(L`電子郵件`, email.value), line(L`孩子名字`, child), '',
      ...KEYS.map((k) => line(msg(QUESTIONS[k]), scores[k])), line(L`是否願意繼續參加`, renderAll(renew ? L`願意` : L`不願意`, lang)), line(L`其他意見`, comment || '—'), '',
      renderAll(L`平台不保存以上個人資料。若此回覆不是本課程的家長，請提供回覆編號給平台排除。`, lang),
    ].join('\n'),
  });
  return { ok: true, code };
}

const valid = (rows: any[]) => rows.filter((r) => !r.excluded_at);
function summarize(rows: any[]) {
  const n = rows.length, avg = (k: string) => Math.round((rows.reduce((t, r) => t + r.scores[k], 0) / n) * 100) / 100;
  const items = Object.fromEntries(KEYS.map((k) => [k, avg(k)]));
  return { n, items, overall: Math.round((KEYS.reduce((t, k) => t + items[k]!, 0) / KEYS.length) * 100) / 100, renew: rows.filter((r) => r.renew).length };
}

/** 平台審視：只看得到分數與回覆編號。 */
export async function adminSurveys(c: Ctx) {
  const list = await c.db.query(`SELECT s.id, s.contract_id, s.status, s.closes_at, s.result, s.created_at, k.terms->>'title' AS title, k.terms->'club'->>'name' AS club_name, k.terms->'coach'->>'name' AS coach_name
    FROM surveys s JOIN contracts k ON k.id = s.contract_id ORDER BY (s.status = 'open') DESC, s.created_at DESC LIMIT 100`);
  const rows = await c.db.query('SELECT id, survey_id, code, scores, renew, excluded_at, created_at FROM survey_responses WHERE survey_id = ANY($1::uuid[]) ORDER BY created_at', [list.map((s) => s.id)]);
  return { min: RULES.surveyMin, surveys: list.map((s) => { const responses = rows.filter((r) => r.survey_id === s.id); return { ...s, responses, valid: valid(responses).length, preview: valid(responses).length ? summarize(valid(responses)) : null }; }) };
}
export async function excludeResponse(c: Ctx) {
  const r = await one(c.db, "SELECT r.id, r.survey_id FROM survey_responses r JOIN surveys s ON s.id = r.survey_id WHERE r.id = $1 AND s.status = 'open' FOR UPDATE OF r", [c.params.id]);
  if (!r) throw notFound(L`找不到回覆，或結果已公開`);
  const off = c.input.bool('exclude');
  await c.db.query('UPDATE survey_responses SET excluded_at = $2::timestamptz WHERE id = $1', [r.id, off ? c.now : null]);
  await audit(c, c.user.id, off ? 'survey.exclude' : 'survey.include', 'survey_response', r.id);
  return { ok: true };
}
/** 公開結果並截止填寫。有效回覆不足時不公開，避免推測出個別家長的答案。 */
export async function publishSurvey(c: Ctx) {
  const s = await one(c.db, "SELECT * FROM surveys WHERE id = $1 AND status = 'open' FOR UPDATE", [c.params.id]);
  if (!s) throw notFound(L`找不到問卷，或結果已公開`);
  const rows = valid(await c.db.query('SELECT * FROM survey_responses WHERE survey_id = $1', [s.id]));
  if (rows.length < RULES.surveyMin) throw conflict('too_few', L`有效回覆至少 ${RULES.surveyMin} 份才能公開`);
  await c.db.query("UPDATE surveys SET status = 'published', result = $2, published_at = $3 WHERE id = $1", [s.id, JSON.stringify(summarize(rows)), c.now]);
  await audit(c, c.user.id, 'survey.publish', 'survey', s.id, { n: rows.length });
  const k = await one(c.db, "SELECT terms->>'title' AS title FROM contracts WHERE id = $1", [s.contract_id]);
  await notifyClub(c, s.club_id, L`「${k.title}」的家長問卷結果已公開`, `contract-${s.contract_id}`);
  await notifyCoach(c, s.coach_id, L`「${k.title}」的家長問卷結果已公開`, `contract-${s.contract_id}`);
  return { ok: true };
}

/** 合約頁：業主可取得填寫連結；雙方可看已公開的結果。 */
export async function contractSurvey(c: Ctx, contractId: string, party: string) {
  const s = await one(c.db, 'SELECT id, token, status, closes_at, result, (SELECT count(*)::int FROM survey_responses r WHERE r.survey_id = s.id) AS responses FROM surveys s WHERE contract_id = $1', [contractId]);
  if (!s) return null;
  return { status: s.status, closes_at: s.closes_at, open: s.status === 'open' && s.closes_at > c.now, responses: party === 'coach' ? null : s.responses, result: s.result, survey_token: party === 'club' ? s.token : null, questions: KEYS.map((key) => ({ key, text: msg(QUESTIONS[key]) })) };
}
/** 教練頁：以有效回覆份數加權，彙總所有已公開的問卷。 */
export const COACH_SURVEY = `(SELECT json_build_object('n', sum((v.result->>'n')::int), 'overall', round(sum((v.result->>'overall')::numeric * (v.result->>'n')::int) / sum((v.result->>'n')::int), 2)::float8, 'renew', sum((v.result->>'renew')::int))
  FROM surveys v WHERE v.coach_id = co.id AND v.status = 'published' HAVING count(*) > 0) AS survey`;
