import { L } from '../i18n/index.ts';
import type { Ctx, Env, User } from './context.ts';
import { audit } from './context.ts';
import { insert, one } from './db.ts';
import { AppError, bad, DAY, plus, randomToken, sha256, uuidv7 } from './util.ts';

export const PRIVACY_VERSION = '2026-12';
const SESSION_MS = 30 * DAY;
const CODE_MS = 10 * 60_000;

export function normalizeIdentifier(raw: string) {
  const s = raw.trim().toLowerCase();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return { value: s, column: 'email' as const };
  const p = s.replace(/[\s()-]/g, '');
  if (/^\+[1-9]\d{7,14}$/.test(p)) return { value: p, column: 'phone' as const };
  if (/^09\d{8}$/.test(p)) return { value: `+886${p.slice(1)}`, column: 'phone' as const };
  if (/^1[3-9]\d{9}$/.test(p)) return { value: `+86${p}`, column: 'phone' as const };
  throw bad(L`請輸入正確的手機號碼或電子郵件`);
}

export async function requestCode(c: Ctx) {
  const { value } = normalizeIdentifier(c.input.str('identifier', L`手機號碼或電子郵件`));
  const recent = await one(c.db, 'SELECT count(*)::int AS n FROM auth_codes WHERE identifier = $1 AND created_at > $2', [value, plus(c.now, -3600_000)]);
  if (recent.n >= 5) throw new AppError(429, 'too_many_codes', L`驗證碼索取次數過多，請一小時後再試`);
  // 6 位數，以拒絕取樣避免取模偏差
  let n: number;
  do n = crypto.getRandomValues(new Uint32Array(1))[0]!; while (n >= 4_294_000_000);
  const code = String(n % 1_000_000).padStart(6, '0');
  const id = uuidv7();
  await insert(c.db, 'auth_codes', { id, identifier: value, code_hash: await sha256(`${id}:${code}`), expires_at: plus(c.now, CODE_MS), created_at: c.now });
  await c.cfg.sendOtp(value, code);
  return c.cfg.demo ? { sent: true, demo_code: code } : { sent: true };
}

/** 失敗次數必須寫入資料庫，因此錯誤用「回傳」而非丟出（丟出會 rollback）。 */
export async function verifyCode(c: Ctx): Promise<AppError | { token?: string; needs_registration?: boolean }> {
  const { value, column } = normalizeIdentifier(c.input.str('identifier', L`手機號碼或電子郵件`));
  const code = c.input.str('code', L`驗證碼`, { max: 6 });
  const row = await one(c.db, 'SELECT * FROM auth_codes WHERE identifier = $1 AND used_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1 FOR UPDATE', [value]);
  const wrong = new AppError(400, 'bad_code', L`驗證碼錯誤或已失效，請重新確認`);
  if (!row || row.expires_at <= c.now || row.attempts >= 5) return wrong;
  if (row.code_hash !== (await sha256(`${row.id}:${code}`))) {
    await c.db.query('UPDATE auth_codes SET attempts = attempts + 1 WHERE id = $1', [row.id]);
    return wrong;
  }
  let user = await one<User>(c.db, `SELECT * FROM users WHERE ${column} = $1`, [value]);
  if (!user) {
    if (!c.input.raw.role) return { needs_registration: true };
    const role = c.input.oneOf('role', L`身分`, ['coach', 'club_admin'] as const);
    const display_name = c.input.str('display_name', L`姓名`, { max: 40 });
    if (!c.input.bool('accept_privacy')) throw bad(L`請先閱讀並同意個人資料告知事項`);
    user = { id: uuidv7(), role, display_name, phone: null, email: null, status: 'active', [column]: value };
    await insert(c.db, 'users', { ...user, created_at: c.now });
    await insert(c.db, 'consents', { user_id: user.id, kind: 'privacy', version: PRIVACY_VERSION, granted_at: c.now });
    await audit(c, user.id, 'user.register', 'user', user.id, { role });
  }
  if (user.status !== 'active') return new AppError(403, 'suspended', L`此帳號已停用，請聯絡平台`);
  await c.db.query('UPDATE auth_codes SET used_at = $2 WHERE id = $1', [row.id, c.now]);
  return { token: await createSession(c, user.id) };
}

export async function createSession(e: Env, userId: string) {
  const token = randomToken();
  await insert(e.db, 'auth_sessions', { token_hash: await sha256(token), user_id: userId, expires_at: plus(e.now, SESSION_MS), created_at: e.now });
  return token;
}
export async function userByToken(e: Env, token: string | undefined): Promise<User | undefined> {
  if (!token) return;
  return one<User>(e.db,
    "SELECT u.* FROM auth_sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > $2 AND u.status = 'active'",
    [await sha256(token), e.now]);
}

export async function me(c: Ctx) {
  const club = c.user.role === 'club_admin'
    ? await one(c.db, 'SELECT c.* FROM clubs c JOIN club_members m ON m.club_id = c.id WHERE m.user_id = $1', [c.user.id]) : undefined;
  const coach = c.user.role === 'coach' ? await one(c.db, 'SELECT id, full_name, verification_status, review_note, market, currency FROM coaches WHERE user_id = $1', [c.user.id]) : undefined;
  const unread = await one(c.db, 'SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL', [c.user.id]);
  const { id, display_name, role } = c.user;
  return { user: { id, display_name, role }, club: club ?? null, coach: coach ?? null, unread: unread.n, now: c.now, demo: c.cfg.demo, markets: c.cfg.markets, platform_fee_bps: club?.platform_fee_bps ?? c.cfg.platformFeeBps, payment_fee_bps: c.cfg.paymentFeeBps, tax_invoice: c.cfg.taxInvoice };
}
