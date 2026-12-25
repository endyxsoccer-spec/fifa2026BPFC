import '../web/style.css';
import { PGlite } from '@electric-sql/pglite';
import { createApp } from '../core/app.ts';
import { sandboxProvider } from '../core/config.ts';
import { pgliteDb } from '../core/db-pglite.ts';
import { migrate } from '../core/db.ts';
import { seedDemo } from '../core/seed.ts';
import { lang } from '../i18n/index.ts';
import { setTransport } from '../web/api.ts';
import { mount } from '../web/app.tsx';

/** 瀏覽器示範：同一套後端程式與真正的 PostgreSQL（WASM）全部在訪客的瀏覽器內執行，重新整理即重置。 */
const boot = document.getElementById('boot')!;
const file = (n: string) => new URL(n, document.baseURI).href;
const got = [0, 0, 0, 0];
async function load(name: string, i: number) {
  const r = await fetch(file(name));
  if (!r.ok || !r.body) throw new Error(`${name}: ${r.status}`);
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  for (const rd = r.body.getReader(); ;) {
    const { done, value } = await rd.read();
    if (done) break;
    chunks.push(value as Uint8Array<ArrayBuffer>);
    got[i]! += value.length / 1e6;
    boot.textContent = `載入示範環境 ${got.reduce((a, b) => a + b, 0).toFixed(1)} MB`;
  }
  return new Blob(chunks);
}
try {
  const [wasm, data, initdb, gist] = await Promise.all(['pglite.wasm', 'pglite-data.txt', 'initdb.wasm', 'btree-gist.txt'].map(load));
  boot.textContent = '建立資料庫與示範資料…';
  const decode = async (b: Blob) => new Blob([Uint8Array.from(atob(await b.text()), (c) => c.charCodeAt(0))]);
  const fsBundle = await new Response((await decode(data!)).stream().pipeThrough(new DecompressionStream('gzip'))).blob();
  const compile = async (b: Blob) => WebAssembly.compile(await b.arrayBuffer());
  const gistUrl = URL.createObjectURL(await decode(gist!));
  const lite = await PGlite.create({
    pgliteWasmModule: await compile(wasm!), initdbWasmModule: await compile(initdb!), fsBundle,
    extensions: { btree_gist: { name: 'btree_gist', setup: async () => ({ bundlePath: new URL(gistUrl) }) } },
  });
  const db = pgliteDb(lite);
  await migrate(db);
  const mailbox: { to: string; subject: string; text: string }[] = [];
  const app = createApp(db, { markets: ['TW'], demo: true, sweepOnRequest: true, webhookSecret: crypto.randomUUID(), sendOtp: async () => {}, provider: sandboxProvider, platformFeeBps: 1000, paymentFeeBps: 280, maxHomeShareBps: 2000, taxInvoice: false, sendEmail: async (m) => { mailbox.unshift(m); }, demoMailbox: () => mailbox });
  await seedDemo(app, db);
  let token: string | undefined;
  setTransport(async (method, path, body, key) => {
    const [p, q] = path.split('?');
    const r = await app.handle({ method, path: p!, query: new URLSearchParams(q), token, headers: { 'idempotency-key': key, 'x-lang': lang() }, body: body === undefined ? undefined : JSON.parse(JSON.stringify(body)) });
    if (r.token !== undefined) token = r.token ?? undefined;
    return { status: r.status, body: JSON.parse(JSON.stringify(r.body)) };
  });
  mount();
} catch (err) {
  console.error(err);
  boot.textContent = '示範環境無法在此瀏覽器啟動，請改用新版 Chrome、Edge 或 Safari。';
}
