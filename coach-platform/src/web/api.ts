import { lang, t } from '../i18n/index.ts';

export type Transport = (method: string, path: string, body: unknown, key: string) => Promise<{ status: number; body: any }>;

export const httpTransport: Transport = async (method, path, body, key) => {
  const r = await fetch(`/api${path}`, {
    method, headers: { 'x-app': '1', 'x-lang': lang(), 'idempotency-key': key, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
};

let transport: Transport = httpTransport;
export const setTransport = (x: Transport) => { transport = x; };

export class ApiError extends Error {
  status: number; code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  // 斷線重試沿用同一把鍵，伺服器只會執行一次
  const key = crypto.randomUUID();
  for (let n = 1; ; n++) {
    try {
      const r = await transport(method, path, body, key);
      if (r.status !== 200) throw new ApiError(r.status, r.body.error, r.body.message);
      return r.body;
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (n >= 3) throw new ApiError(0, 'network', t`連線中斷，請檢查網路後再試`);
      await new Promise((ok) => setTimeout(ok, 600 * n));
    }
  }
}
export const get = <T = any>(path: string) => api<T>('GET', path);
export const post = <T = any>(path: string, body: unknown = {}) => api<T>('POST', path, body);
