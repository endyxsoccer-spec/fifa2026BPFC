import * as admin from './admin.ts';
import * as auth from './auth.ts';
import type { Config } from './config.ts';
import * as contracts from './contracts.ts';
import type { Ctx, Role, User } from './context.ts';
import { one, type Db } from './db.ts';
import * as jobs from './jobs.ts';
import * as pay from './payments.ts';
import * as profiles from './profiles.ts';
import * as reviews from './reviews.ts';
import * as sessions from './sessions.ts';
import { dispatchEmails, sweep, sweepJobs } from './sweep.ts';
import * as surveys from './surveys.ts';
import { isLang, L, renderAll } from '../i18n/index.ts';
import { AppError, canonicalJson, DAY, forbidden, HOUR, Input, notFound, plus, sha256 } from './util.ts';

export interface Req {
  method: string; path: string; query?: URLSearchParams; token?: string;
  headers?: Record<string, string | undefined>; body?: unknown; raw?: string;
}
/** token：字串＝登入並設定 Cookie；null＝登出。 */
export interface Res { status: number; body: any; token?: string | null }
type Handler = (c: Ctx) => Promise<unknown> | unknown;
interface Route { method: string; re: RegExp; keys: string[]; roles: Role[] | 'public'; fn: Handler; idem: boolean; before?: 'sweepJobs' }

const routes: Route[] = [];
const on = (spec: string, roles: Role[] | 'public', fn: Handler, o: { idem?: boolean; before?: Route['before'] } = {}) => {
  const [method, path] = spec.split(' ') as [string, string];
  const keys: string[] = [];
  const re = new RegExp(`^${path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
  routes.push({ method, re, keys, roles, fn, idem: o.idem ?? false, before: o.before });
};
const ALL: Role[] = ['coach', 'club_admin', 'platform_admin'], CLUB: Role[] = ['club_admin'], COACH: Role[] = ['coach'], ADMIN: Role[] = ['platform_admin'], BOTH: Role[] = ['coach', 'club_admin'];

on('POST /auth/code', 'public', auth.requestCode);
on('POST /auth/verify', 'public', auth.verifyCode);
on('GET /me', ALL, auth.me);
on('GET /survey/:token', 'public', surveys.viewSurvey);
on('POST /survey/:token', 'public', surveys.answerSurvey);
on('GET /notifications', ALL, (c) => c.db.query('SELECT id, message, link, read_at, created_at FROM notifications WHERE user_id=$1 ORDER BY created_at DESC, id DESC LIMIT 50', [c.user.id]));
on('POST /notifications/read', ALL, async (c) => { await c.db.query('UPDATE notifications SET read_at=$2 WHERE user_id=$1 AND read_at IS NULL', [c.user.id, c.now]); return { ok: true }; });

on('PUT /club', CLUB, profiles.saveClub);
on('GET /clubs', ALL, profiles.listClubs);
on('GET /club/coaches', CLUB, profiles.affiliatedCoaches);
on('POST /club/coaches/:id/affiliation', CLUB, profiles.confirmAffiliation);
on('GET /profile', COACH, profiles.myProfile);
on('PUT /profile', COACH, profiles.saveCoach);
on('POST /profile/certs', COACH, profiles.addCert);
on('GET /files/:id', ALL, profiles.readFile);
on('GET /slots', COACH, profiles.mySlots);
on('POST /slots', COACH, profiles.addSlots);
on('DELETE /slots/:id', COACH, profiles.removeSlot);
on('GET /coaches', ['club_admin', 'platform_admin'], profiles.searchCoaches);
on('GET /coaches/:id', ['club_admin', 'platform_admin'], profiles.coachDetail);

on('GET /jobs', BOTH, jobs.listJobs);
on('POST /jobs', CLUB, jobs.createJob, { idem: true, before: 'sweepJobs' });
on('POST /jobs/:id/pay', CLUB, pay.startPayment, { idem: true });
on('POST /jobs/:id/sandbox-pay', CLUB, pay.sandboxPay);
on('POST /jobs/:id/cancel', CLUB, jobs.cancelJob);
on('POST /jobs/:id/select', CLUB, jobs.selectCoach, { idem: true });
on('POST /jobs/:id/apply', COACH, jobs.applyJob);
on('POST /jobs/:id/withdraw', COACH, jobs.withdrawApplication);
on('POST /jobs/:id/respond', COACH, jobs.respondJob, { idem: true });
on('GET /deals', BOTH, jobs.listDeals);

on('GET /contracts/:id', ALL, contracts.contractDetail);
on('POST /contracts/:id/revise', CLUB, contracts.reviseContract, { idem: true });
on('POST /contracts/:id/sign', BOTH, contracts.signContract, { idem: true });
on('POST /contracts/:id/cancel', BOTH, contracts.cancelContract);
on('POST /contracts/:id/survey', CLUB, surveys.openSurvey);
on('POST /contracts/:id/review', BOTH, reviews.submitReview, { idem: true });
on('POST /reviews/:id/appeal', BOTH, reviews.appealReview);

on('POST /sessions/:id/plan', COACH, sessions.submitPlan);
on('POST /sessions/:id/check-in', COACH, sessions.checkIn);
on('POST /sessions/:id/complete', COACH, sessions.completeSession, { idem: true });
on('POST /sessions/:id/release', CLUB, sessions.releaseSession, { idem: true });
on('POST /sessions/:id/cancel', BOTH, sessions.cancelSession, { idem: true });
on('POST /sessions/:id/dispute', BOTH, sessions.disputeSession);

on('GET /admin/queue', ADMIN, admin.queue);
on('POST /admin/clubs/:id', ADMIN, admin.reviewClub);
on('POST /admin/coaches/:id', ADMIN, admin.reviewCoach);
on('POST /admin/certs/:id', ADMIN, admin.reviewCert);
on('POST /admin/sessions/:id/resolve', ADMIN, sessions.resolveDispute, { idem: true });
on('POST /admin/sessions/:id/tax', ADMIN, sessions.setTax, { idem: true });
on('POST /admin/reviews/:id', ADMIN, reviews.decideAppeal);
on('GET /admin/jobs', ADMIN, jobs.adminJobs);
on('POST /admin/jobs/:id/fee', ADMIN, jobs.setJobFee);
on('GET /admin/surveys', ADMIN, surveys.adminSurveys);
on('POST /admin/surveys/:id/publish', ADMIN, surveys.publishSurvey);
on('POST /admin/survey-responses/:id', ADMIN, surveys.excludeResponse);
on('GET /admin/reconcile', ADMIN, admin.reconcile);
on('POST /admin/contracts/:id/invoice', ADMIN, admin.addInvoice, { idem: true });
on('POST /admin/ledger/:id/retry', ADMIN, admin.retryTransfer);
on('GET /admin/income-report', ADMIN, admin.incomeReport);
on('GET /admin/metrics', ADMIN, admin.metrics);
on('GET /admin/audit', ADMIN, admin.auditLog);

export function createApp(db: Db, cfg: Config) {
  let offset = 0;
  const now = () => new Date(Date.now() + offset);

  async function handle(req: Req): Promise<Res> {
    const r = await respond(req);
    const lang = req.headers?.['x-lang'];
    return { ...r, body: renderAll(r.body, isLang(lang) ? lang : 'zh-TW') };
  }
  async function respond(req: Req): Promise<Res> {
    try {
      return await route(req);
    } catch (err) {
      if (err instanceof AppError) return fail(err);
      // 唯一鍵或時段排除約束衝突：代表另一個請求先完成
      const code = (err as any)?.code;
      if (code === '23505' || code === '23P01') return fail(new AppError(409, 'conflict', L`資料剛被更新，請重新整理後再試`));
      console.error(`${req.method} ${req.path}`, err);
      return fail(new AppError(500, 'internal', L`系統發生錯誤，請稍後再試`));
    }
  }
  const fail = (e: AppError): Res => ({ status: e.status, body: { error: e.code, message: e.message } });

  async function route(req: Req): Promise<Res> {
    const t = now();
    if (req.method === 'POST' && req.path === '/webhooks/payment')
      return { status: 200, body: await db.tx((tx) => pay.receiveWebhook({ db: tx, cfg, now: t }, req.raw ?? '', req.headers ?? {})) };
    if (req.method === 'POST' && req.path === '/auth/logout') {
      if (req.token) await db.query('DELETE FROM auth_sessions WHERE token_hash=$1', [await sha256(req.token)]);
      return { status: 200, body: { ok: true }, token: null };
    }
    if (cfg.demo && req.path.startsWith('/demo/')) return demo(req, t);

    const r = routes.find((x) => x.method === req.method && x.re.test(req.path));
    if (!r) throw notFound(L`找不到此功能`);
    let user: User | undefined;
    if (r.roles !== 'public') {
      user = await auth.userByToken({ db, cfg, now: t }, req.token);
      if (!user) throw new AppError(401, 'unauthenticated', L`請先登入`);
      if (!r.roles.includes(user.role)) throw forbidden();
    }
    if (cfg.sweepOnRequest) await sweep(db, cfg, t);
    else if (r.before === 'sweepJobs') await sweepJobs(db, cfg, t);

    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(r.re.exec(req.path)![i + 1]!)]));
    const ctx = (d: Db): Ctx => ({ db: d, cfg, now: t, user: user as User, params, query: req.query ?? new URLSearchParams(), input: new Input(req.body) });
    if (req.method === 'GET' && !req.path.startsWith('/files/')) return { status: 200, body: await r.fn(ctx(db)) };

    const idemKey = req.headers?.['idempotency-key'];
    if (r.idem && !(idemKey && /^[\w-]{8,100}$/.test(idemKey))) throw new AppError(400, 'idempotency_key_required', L`缺少 Idempotency-Key`);
    const out = await db.tx(async (tx) => {
      if (!r.idem) return r.fn(ctx(tx));
      // 與業務寫入同一交易：重複請求會等第一個請求提交，再取得同一份結果
      const hash = await sha256(canonicalJson([req.method, req.path, req.body ?? null]));
      const claimed = await tx.query('INSERT INTO idempotency_keys (user_id, key, request_hash, created_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING key', [user!.id, idemKey, hash, t]);
      if (!claimed.length) {
        const prev = await one(tx, 'SELECT * FROM idempotency_keys WHERE user_id=$1 AND key=$2', [user!.id, idemKey]);
        if (prev.request_hash !== hash) throw new AppError(422, 'idempotency_mismatch', L`相同的 Idempotency-Key 用於不同請求`);
        return prev.response;
      }
      const body = await r.fn(ctx(tx));
      await tx.query('UPDATE idempotency_keys SET response=$3 WHERE user_id=$1 AND key=$2', [user!.id, idemKey, JSON.stringify(body)]);
      return body;
    });
    if (out instanceof AppError) return fail(out);
    if (cfg.sweepOnRequest) { await pay.dispatchTransfers(db, cfg, t); await dispatchEmails(db, cfg, t); }
    const { token, ...body } = (out ?? {}) as { token?: string };
    return token ? { status: 200, body: { ok: true, ...body }, token } : { status: 200, body: out };
  }

  /** 僅示範模式存在：快速切換角色、快轉時間。 */
  async function demo(req: Req, t: Date): Promise<Res> {
    const input = new Input(req.body);
    if (req.path === '/demo/accounts')
      return { status: 200, body: await db.query("SELECT u.id, u.display_name, u.role, cl.name AS club_name FROM users u LEFT JOIN club_members m ON m.user_id=u.id LEFT JOIN clubs cl ON cl.id=m.club_id WHERE u.email LIKE '%@demo.invalid' ORDER BY u.created_at, u.id") };
    if (req.path === '/demo/login') {
      const u = await one(db, "SELECT id FROM users WHERE id=$1 AND email LIKE '%@demo.invalid'", [input.id('user_id', L`帳號`)]);
      if (!u) throw notFound();
      return { status: 200, body: { ok: true }, token: await auth.createSession({ db, cfg, now: t }, u.id) };
    }
    if (req.path === '/demo/mailbox') return { status: 200, body: cfg.demoMailbox?.() ?? [] };
    if (req.path === '/demo/advance') {
      offset += input.int('hours', L`小時`, 1, 24 * 60) * HOUR;
      await sweep(db, cfg, now());
      return { status: 200, body: { now: now() } };
    }
    throw notFound();
  }

  return {
    handle, now,
    sweep: () => sweep(db, cfg, now()),
    /** 測試與種子資料用。 */
    setClock: (d: Date) => { offset = d.getTime() - Date.now(); },
    purge: () => db.query('DELETE FROM idempotency_keys WHERE created_at < $1', [plus(now(), -30 * DAY)]),
  };
}
export type App = ReturnType<typeof createApp>;
