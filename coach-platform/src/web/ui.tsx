import type { ComponentChildren } from 'preact';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { CURRENCIES, marketOf } from '../core/markets.ts';
import { LANG_NAMES, LANGS, lang, setLang, t, type Lang } from '../i18n/index.ts';
import { ApiError, get } from './api.ts';

// ── 格式 ────────────────────────────────────────────────
const cur = (c: string) => CURRENCIES[c] ?? { digits: 2, symbol: `${c} ` };
export const money = (minor: number, c: string) => {
  const { digits, symbol } = cur(c), unit = 10 ** digits;
  return `${symbol}${(minor / unit).toLocaleString('en-US', { minimumFractionDigits: minor % unit ? digits : 0 })}`;
};
/** 使用者輸入（元）轉最小單位；以字串處理避免浮點誤差。無效時回傳 NaN。 */
export function toMinor(s: string, c: string) {
  const { digits } = cur(c), m = /^(\d{1,9})(?:\.(\d+))?$/.exec(s.replaceAll(',', '').trim());
  if (!m || (m[2] ?? '').length > digits) return NaN;
  return Number(m[1] + (m[2] ?? '').padEnd(digits, '0'));
}
export const toMajor = (minor: number, c: string) => String(minor / 10 ** cur(c).digits);
let zone = '';
let fDay: Intl.DateTimeFormat, fTime: Intl.DateTimeFormat, fIso: Intl.DateTimeFormat;
/** 設定畫面使用的時區（依使用者所屬市場）。 */
export function setZone(timeZone: string) {
  if (zone === timeZone + lang()) return;
  zone = timeZone + lang();
  const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(lang() === 'en' ? 'en-GB' : lang(), { timeZone, hourCycle: 'h23', ...o });
  fDay = f({ month: 'numeric', day: 'numeric', weekday: 'short' }); fTime = f({ hour: '2-digit', minute: '2-digit' });
  fIso = new Intl.DateTimeFormat('sv-SE', { timeZone });
}
setZone('Asia/Taipei');
export const day = (d: string) => fDay.format(new Date(d));
export const time = (d: string) => fTime.format(new Date(d));
export const when = (d: string) => `${day(d)} ${time(d)}`;
export const span = (a: string, b: string) => `${day(a)} ${time(a)}–${time(b)}`;
export const isoDate = (d: string | Date) => fIso.format(new Date(d));

export const CERT: Record<string, string> = { coach_license: '教練證', referee_license: '裁判證', cpr_aed: 'CPR＋AED', background_check: '無犯罪紀錄', liability_insurance: '責任保險' };
export const TX: Record<string, string> = { deposit: '業主付款', payment_fee: '支付手續費', platform_fee: '平台抽成費', home_club_share: '原屬俱樂部分成', coach_payout: '教練費', tax_withholding: '代扣稅款', refund: '退回業主' };
export const DISPUTE: Record<string, string> = { no_show: '教練未到', quality: '課程內容不符', weather: '天候或不可抗力', other: '其他', missing_log: '未回報完成' };

// ── 全域狀態：提示、重新載入、時鐘 ──────────────────────────────
let toastFn: (m: string, bad?: boolean) => void = () => {};
const listeners = new Set<(only?: string) => void>();
/** 重新載入畫面上的資料；only 限定單一路徑。 */
export const refresh = (only?: string) => listeners.forEach((l) => l(only));
/** 伺服器時間與本機時間的差（示範模式可快轉）。 */
export const clock = { offset: 0, now: () => Date.now() + clock.offset };

export function Toast() {
  const [x, set] = useState<{ m: string; bad?: boolean } | null>(null);
  useEffect(() => { toastFn = (m, bad) => set({ m, bad }); }, []);
  useEffect(() => { if (x) { const id = setTimeout(() => set(null), x.bad ? 6000 : 3500); return () => clearTimeout(id); } }, [x]);
  return <div role="status" aria-live="polite">{x && <div class={`toast ${x.bad ? 'bad' : ''}`}>{x.m}</div>}</div>;
}
export async function run(fn: () => Promise<unknown>, ok?: string, only?: string): Promise<boolean> {
  try { await fn(); if (ok) toastFn(ok); refresh(only); return true; }
  catch (e) { if (!(e instanceof ApiError)) console.error(e); toastFn(e instanceof ApiError ? e.message : t`發生錯誤，請再試一次`, true); if (e instanceof ApiError && e.status === 409) refresh(); return false; }
}

export function useData<T = any>(path: string | null) {
  const [s, set] = useState<{ path?: string | null; data?: T; error?: string }>({});
  const load = useCallback(() => {
    if (!path) return () => {};
    let live = true;
    get<T>(path).then((data) => live && set({ path, data }), (e) => live && set((o) => ({ ...(o.path === path && e.status !== 401 ? o : {}), path, error: e.message })));
    return () => { live = false; };
  }, [path]);
  useEffect(() => { let stop = load(); const again = (only?: string) => { if (only && only !== path) return; stop(); stop = load(); }; listeners.add(again); return () => { stop(); listeners.delete(again); }; }, [load]);
  return s.path === path ? s : {};
}
export function Load<T>({ d, children }: { d: { data?: T; error?: string }; children: (data: T) => ComponentChildren }) {
  if (d.data !== undefined) return <>{children(d.data)}</>;
  return d.error ? <div class="note bad">{d.error}</div> : <p class="mute">{t`載入中…`}</p>;
}

// ── 元件 ────────────────────────────────────────────────
export function Btn({ onClick, children, kind = '', disabled }: { onClick: () => unknown; children: ComponentChildren; kind?: string; disabled?: boolean }) {
  const [busy, set] = useState(false);
  return <button type="button" class={kind} disabled={busy || disabled} onClick={async () => { set(true); try { await onClick(); } finally { set(false); } }}>{children}</button>;
}
export type Vals = { s: (k: string) => string; n: (k: string) => number; all: (k: string) => string[]; b: (k: string) => boolean; file: (k: string) => File };
export function Form({ onSubmit, children, submit, extra }: { onSubmit: (v: Vals) => Promise<unknown>; children: ComponentChildren; submit: string; extra?: ComponentChildren }) {
  const [busy, set] = useState(false);
  return (
    <form onSubmit={async (e) => {
      e.preventDefault();
      const d = new FormData(e.currentTarget);
      const s = (k: string) => String(d.get(k) ?? '');
      set(true);
      try { await onSubmit({ s, n: (k) => Number(s(k)), all: (k) => d.getAll(k).map(String), b: (k) => d.has(k), file: (k) => d.get(k) as File }); } finally { set(false); }
    }}>
      {children}
      <div class="row"><button class="primary" disabled={busy}>{busy ? t`處理中…` : submit}</button>{extra}</div>
    </form>
  );
}
export const Field = ({ label, hint, children }: { label: string; hint?: string; children: ComponentChildren }) => <label class="field">{label}{children}{hint && <span class="hint">{hint}</span>}</label>;
/** 列舉值以中文存放，顯示時翻譯。 */
export const names = (list: string[]) => list.map((x) => t(x)).join(t`、`);
export const Select = ({ name, options, value, any, onChange }: { name: string; options: readonly (string | [string, string])[]; value?: string; any?: string; onChange?: (v: string) => void }) => (
  <select id={`f-${name}`} name={name} defaultValue={value ?? ''} required={!any} onChange={(e) => onChange?.(e.currentTarget.value)}>
    {any ? <option value="">{any}</option> : <option value="" disabled hidden>{t`請選擇`}</option>}
    {options.map((o) => { const [v, l] = typeof o === 'string' ? [o, t(o)] : o; return <option key={v} value={v} selected={v === value}>{l}</option>; })}
  </select>
);
/** 部署只啟用一個市場時不顯示。 */
export const MarketField = ({ me, value, onChange }: { me: any; value: string; onChange: (v: string) => void }) => me.markets.length < 2 ? null
  : <Field label={t`國家／地區`} hint={t`建立後不可變更，決定結算幣別、證照與稅務規則`}><Select name="market" value={value} onChange={onChange} options={me.markets.map((x: string) => [x, t(marketOf(x).name)] as [string, string])} /></Field>;
export const Checks = ({ legend, name, options, value = [] }: { legend: string; name: string; options: readonly string[]; value?: string[] }) => (
  <fieldset><legend>{legend}</legend><div class="opts">{options.map((o) => <label key={o}><input type="checkbox" name={name} value={o} defaultChecked={value.includes(o)} />{t(o)}</label>)}</div></fieldset>
);
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ComponentChildren }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current!; d.showModal(); return () => d.close(); }, []);
  return <dialog ref={ref} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }}><div><div class="row between"><h2>{title}</h2><button type="button" class="link" onClick={onClose}>{t`關閉`}</button></div>{children}</div></dialog>;
}
export function Tag({ kind = '', children }: { kind?: string; children: ComponentChildren }) { return <span class={`tag ${kind}`}>{children}</span>; }
export const Score = ({ s, n }: { s: number | null; n: number }) => <span class="num">{s == null ? t`尚無評價` : t`${s.toFixed(1)} 分（${n} 則）`}</span>;
export const Empty = ({ children }: { children: ComponentChildren }) => <div class="empty">{children}</div>;

/** 每堂酬勞的去向：長條與明細。 */
export function Cut({ split, cur, homeClub }: { split: { platformFee: number; paymentFee: number; homeShare: number; coachGross: number }; cur: string; homeClub?: string | null }) {
  const rows: [string, number, string][] = [[t`教練費`, split.coachGross, '1'], ...(split.homeShare ? [[homeClub ? t`${homeClub} 分成` : t`原屬俱樂部分成`, split.homeShare, '2'] as [string, number, string]] : []), [t`平台抽成費`, split.platformFee, '3'], ...(split.paymentFee ? [[t`第三方支付手續費`, split.paymentFee, '4'] as [string, number, string]] : [])];
  return <div class="cutkey"><div class="cut" aria-hidden="true">{rows.map(([l, v, k]) => <i key={l} class={`c${k}`} style={{ flex: `${v} 0 0` }} />)}</div>{rows.map(([l, v, k]) => <div key={l}><span class={`k${k}`}>{l}</span><b class="num">{money(v, cur)}</b></div>)}</div>;
}
/** 切換語言不重新載入頁面；onChange 由 App 重新繪製。 */
export function LangPicker({ onChange }: { onChange: () => void }) {
  return <select id="lang" class="lang" aria-label="Language" value={lang()} onChange={(e) => { chooseLang(e.currentTarget.value as Lang); onChange(); refresh(); }}>{LANGS.map((l) => <option key={l} value={l} selected={l === lang()}>{LANG_NAMES[l]}</option>)}</select>;
}
export function chooseLang(l: Lang, save = true) {
  setLang(l);
  document.documentElement.lang = l;
  document.title = t(t`課程承攬派案平台`);
  if (save) try { localStorage.setItem('lang', l); } catch { /* 無痕模式或沙箱環境不保存 */ }
}
export const go = (page: string) => { location.hash = page; };
/** 並列資訊的分隔點。 */
export const dot = () => (lang() === 'en' ? ' · ' : '・');
export const link = (page: string) => ({ href: `#${page}` });
