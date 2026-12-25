import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../core/app.ts';
import { sandboxProvider, type Config } from '../core/config.ts';
import { migrate, one, type Db } from '../core/db.ts';
import { MARKETS, type MarketCode } from '../core/markets.ts';
import { seedDemo } from '../core/seed.ts';
import { isLang, L, renderAll } from '../i18n/index.ts';

const env = process.env;
const prod = env.NODE_ENV === 'production';
const demo = !prod && env.DEMO !== '0';
const die = (msg: string): never => { console.error(`啟動失敗：${msg}`); process.exit(1); };

if (prod) {
  if (!env.DATABASE_URL) die('正式環境必須設定 DATABASE_URL');
  if (!env.WEBHOOK_SECRET || env.WEBHOOK_SECRET.length < 32) die('正式環境必須設定至少 32 字元的 WEBHOOK_SECRET');
  if (!env.OTP_WEBHOOK_URL) die('正式環境必須設定 OTP_WEBHOOK_URL（簡訊／郵件驗證碼發送服務）');
  if (env.ALLOW_SANDBOX_PAYMENTS !== '1') die('尚未接入持牌支付機構。若僅供測試站使用，請設定 ALLOW_SANDBOX_PAYMENTS=1');
}
const feeBps = Number(env.PLATFORM_FEE_BPS ?? 1000);
if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > 5000) die('PLATFORM_FEE_BPS 須為 0–5000 的整數');
// 暫定值；接入支付機構後改為簽約費率
const payBps = Number(env.PAYMENT_FEE_BPS ?? 280);
if (!Number.isInteger(payBps) || payBps < 0 || payBps > 1000) die('PAYMENT_FEE_BPS 須為 0–1000 的整數');

async function sendOtp(to: string, code: string) {
  if (!env.OTP_WEBHOOK_URL) { if (!demo) console.log(`[開發] ${to} 驗證碼：${code}`); return; }
  const r = await fetch(env.OTP_WEBHOOK_URL, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${env.OTP_WEBHOOK_TOKEN ?? ''}` }, body: JSON.stringify({ to, code }), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`OTP service responded ${r.status}`);
}

/** 家長問卷寄送。示範模式存於記憶體供檢視；未設定寄信服務則停用問卷。 */
const mailbox: { to: string; subject: string; text: string }[] = [];
async function postEmail(m: { to: string; subject: string; text: string }) {
  const r = await fetch(env.EMAIL_WEBHOOK_URL!, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${env.EMAIL_WEBHOOK_TOKEN ?? ''}` }, body: JSON.stringify(m), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`email service responded ${r.status}`);
}
const sendEmail = env.EMAIL_WEBHOOK_URL ? postEmail : demo ? async (m: typeof mailbox[number]) => { mailbox.unshift(m); mailbox.length = Math.min(mailbox.length, 50); } : undefined;

const markets = (env.MARKETS ?? 'TW').split(',').map((x) => x.trim()) as MarketCode[];
if (!markets.length || markets.some((x) => !Object.hasOwn(MARKETS, x))) die(`MARKETS 僅支援 ${Object.keys(MARKETS).join('、')}`);

const cfg: Config = {
  markets,
  demo, sweepOnRequest: false, sendOtp, provider: sandboxProvider,
  webhookSecret: env.WEBHOOK_SECRET ?? randomBytes(32).toString('hex'), platformFeeBps: feeBps, paymentFeeBps: payBps, maxHomeShareBps: 2000,
  taxInvoice: env.TAX_INVOICE === '1', sendEmail, demoMailbox: () => mailbox,
};

let db: Db;
if (env.DATABASE_URL) db = (await import('./db-pg.ts')).pgDb(env.DATABASE_URL);
else ({ db } = await (await import('./db-local.ts')).openPglite());
await migrate(db);
const app = createApp(db, cfg);
if (demo && !(await one(db, 'SELECT 1 FROM users LIMIT 1'))) { console.log('建立示範資料…'); await seedDemo(app, db); }

let sweeping = false;
setInterval(async () => {
  if (sweeping) return;
  sweeping = true;
  try { await app.sweep(); } catch (err) { console.error('sweep', err); } finally { sweeping = false; }
}, 30_000).unref();
setInterval(() => app.purge().catch((err) => console.error('purge', err)), 6 * 3600_000).unref();

// ── HTTP ────────────────────────────────────────────────
const webRoot = join(fileURLToPath(new URL('../..', import.meta.url)), 'dist/web');
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png' };
const COOKIE = prod ? '__Host-session' : 'session';
const MAX_BODY = 8 * 1024 * 1024;
const SECURITY = {
  'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  ...(prod ? { 'strict-transport-security': 'max-age=31536000' } : {}),
};

async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const ch of req) { size += ch.length; if (size > MAX_BODY) return null; chunks.push(ch); }
  return Buffer.concat(chunks).toString('utf8');
}
/** 每個來源 IP 每 10 分鐘 30 次登入相關請求；多台部署時應改由閘道或 Redis 限流。 */
const hits = new Map<string, number>();
setInterval(() => hits.clear(), 600_000).unref();
const clientIp = (req: IncomingMessage) => (env.TRUST_PROXY === '1' && String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)?.trim()) || req.socket.remoteAddress || '';

const server = createServer(async (req, res) => {
  const lang = isLang(req.headers['x-lang']) ? req.headers['x-lang'] : 'zh-TW';
  const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SECURITY, ...headers });
    res.end(JSON.stringify(renderAll(body, lang)));
  };
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/healthz') { await db.query('SELECT 1'); return send(200, { ok: true }); }
    if (url.pathname.startsWith('/api/')) {
      const path = url.pathname.slice(4), method = req.method ?? 'GET';
      const isWebhook = path === '/webhooks/payment';
      // 自訂標頭會觸發瀏覽器跨站預檢，與 SameSite Cookie 一起防止 CSRF
      if (method !== 'GET' && !isWebhook && req.headers['x-app'] !== '1') return send(403, { error: 'csrf', message: L`請求來源不正確` });
      if (path.startsWith('/auth/') || (path.startsWith('/survey/') && method !== 'GET')) {
        const ip = clientIp(req), n = (hits.get(ip) ?? 0) + 1;
        hits.set(ip, n);
        if (n > 30) return send(429, { error: 'rate_limited', message: L`操作過於頻繁，請稍後再試` });
      }
      const raw = method === 'GET' ? '' : await readBody(req);
      if (raw === null) return send(413, { error: 'too_large', message: L`上傳內容過大` });
      let body: unknown;
      if (raw && !isWebhook) try { body = JSON.parse(raw); } catch { return send(400, { error: 'bad_json', message: L`請求格式不正確` }); }
      const token = req.headers.cookie?.split(/;\s*/).find((x) => x.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
      const r = await app.handle({ method, path, query: url.searchParams, headers: req.headers as Record<string, string>, token, body, raw });
      const attrs = `Path=/; HttpOnly; SameSite=Lax${prod ? '; Secure' : ''}`;
      return send(r.status, r.body, r.token === undefined ? {} : { 'set-cookie': r.token ? `${COOKIE}=${r.token}; Max-Age=2592000; ${attrs}` : `${COOKIE}=; Max-Age=0; ${attrs}` });
    }
    const file = normalize(join(webRoot, url.pathname === '/' ? 'index.html' : url.pathname));
    if (!file.startsWith(webRoot)) return send(404, { error: 'not_found' });
    const data = await readFile(file).catch(() => null);
    if (!data) return send(404, { error: 'not_found', message: L`找不到頁面` });
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache', ...SECURITY });
    res.end(data);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) send(500, { error: 'internal', message: L`系統發生錯誤，請稍後再試` });
  }
});
const port = Number(env.PORT ?? 3000);
server.listen(port, () => console.log(`課程承攬派案平台已啟動：http://localhost:${port}${demo ? '（示範模式）' : ''}`));
for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); });
