import { L } from '../i18n/index.ts';
export class AppError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export const bad = (message: string, code = 'invalid') => new AppError(400, code, message);
export const forbidden = (message = L`您沒有權限執行此操作`) => new AppError(403, 'forbidden', message);
export const notFound = (message = L`找不到資料`) => new AppError(404, 'not_found', message);
export const conflict = (code: string, message: string) => new AppError(409, code, message);

export const HOUR = 3600_000;
export const DAY = 24 * HOUR;
export const plus = (d: Date, ms: number) => new Date(d.getTime() + ms);
export const earliest = (...ds: Date[]) => new Date(Math.min(...ds.map((d) => d.getTime())));
/** 某時區當地的日期（YYYY-MM-DD）。 */
export const localDate = (d: Date, timeZone: string) => new Intl.DateTimeFormat('sv-SE', { timeZone }).format(d);
/** 當地日期與時刻轉為 UTC；依時區資料計算，含日光節約時間。 */
export function zonedTime(date: string, time: string, timeZone: string): Date {
  const wall = Date.parse(`${date}T${time}:00Z`);
  const f = new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'medium' });
  const offset = (t: number) => Date.parse(`${f.format(t).replace(' ', 'T')}Z`) - t;
  const guess = wall - offset(wall);
  return new Date(wall - offset(guess));
}
export const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

let lastMs = 0;
let seq = 0;
/** UUIDv7：毫秒時間戳＋同毫秒遞增序號，確保單一行程內排序穩定。 */
export function uuidv7(): string {
  const ms = Math.max(Date.now(), lastMs);
  seq = ms === lastMs ? seq + 1 : 0;
  lastMs = ms;
  if (seq > 0xfff) { lastMs = ms + 1; seq = 0; }
  const b = crypto.getRandomValues(new Uint8Array(8));
  b[0] = (b[0]! & 0x3f) | 0x80;
  const h = lastMs.toString(16).padStart(12, '0');
  const r = hex(b);
  return `${h.slice(0, 8)}-${h.slice(8)}-7${seq.toString(16).padStart(3, '0')}-${r.slice(0, 4)}-${r.slice(4)}`;
}

export const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const enc = new TextEncoder();
export async function sha256(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === 'string' ? enc.encode(data) : data;
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource)));
}
const hmacKey = (secret: string) =>
  crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
export async function hmacSign(secret: string, data: string) {
  return hex(new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(data))));
}
export async function hmacVerify(secret: string, data: string, sig: string) {
  if (!/^[0-9a-f]{64}$/.test(sig)) return false;
  const bytes = Uint8Array.from(sig.match(/../g)!, (x) => parseInt(x, 16));
  return crypto.subtle.verify('HMAC', await hmacKey(secret), bytes, enc.encode(data));
}
export const randomToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));

/** 鍵值排序後的 JSON，讓同一份條款永遠得到同一個雜湊。 */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isUuid = (s: unknown): s is string => typeof s === 'string' && UUID.test(s);

/** 請求內容驗證。label 直接用在回給使用者的訊息中。 */
export class Input {
  raw: Record<string, unknown>;
  constructor(raw: unknown) {
    this.raw = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  }
  str(key: string, label: string, o: { max?: number; optional?: boolean } = {}): string {
    const v = this.raw[key];
    // 去除控制字元；\u0001 保留給多語訊息使用（見 src/i18n）
    const s = typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim() : '';
    if (!s && !o.optional) throw bad(L`請填寫${label}`);
    if (s.length > (o.max ?? 200)) throw bad(L`${label}過長（上限 ${o.max ?? 200} 字）`);
    return s;
  }
  int(key: string, label: string, min: number, max: number): number {
    const v = this.raw[key];
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) throw bad(L`${label}須為 ${min}–${max} 的整數`);
    return v;
  }
  oneOf<T extends string>(key: string, label: string, opts: readonly T[]): T {
    const v = this.raw[key];
    if (!opts.includes(v as T)) throw bad(L`${label}選項不正確`);
    return v as T;
  }
  many<T extends string>(key: string, label: string, opts: readonly T[]): T[] {
    const v = this.raw[key];
    if (!Array.isArray(v) || !v.length || v.some((x) => !opts.includes(x))) throw bad(L`請至少選擇一項${label}`);
    return [...new Set(v)] as T[];
  }
  id(key: string, label: string): string {
    const v = this.raw[key];
    if (!isUuid(v)) throw bad(L`${label}不正確`);
    return v;
  }
  ids(key: string, label: string, max: number): string[] {
    const v = this.raw[key];
    if (!Array.isArray(v) || !v.length || !v.every(isUuid)) throw bad(L`請選擇${label}`);
    const u = [...new Set(v as string[])].sort();
    if (u.length > max) throw bad(L`${label}一次最多 ${max} 個`);
    return u;
  }
  /** 物件陣列；逐項以相同規則驗證。 */
  list(key: string, label: string, max: number): Input[] {
    const v = this.raw[key];
    if (!Array.isArray(v) || !v.length) throw bad(L`請填寫${label}`);
    if (v.length > max) throw bad(L`${label}一次最多 ${max} 個`);
    return v.map((x) => new Input(x));
  }
  bool(key: string): boolean { return this.raw[key] === true; }
  date(key: string, label: string): string {
    const v = this.raw[key];
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || new Date(`${v}T00:00:00Z`).toJSON()?.slice(0, 10) !== v) throw bad(L`${label}日期格式不正確`);
    return v;
  }
  clock(key: string, label: string): string {
    const v = this.raw[key];
    if (typeof v !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw bad(L`${label}時間格式不正確`);
    return v;
  }
}
