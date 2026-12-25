import { en } from './en.ts';
import { zhCN } from './zh-CN.ts';

/**
 * 多語。原文（繁體中文）就是鍵值；其他語言各一個檔案。
 * 新增語言：複製 en.ts、翻譯右側文字、在 LANGS 與 DICT 加一筆。測試會檢查有無漏譯。
 */
export const LANGS = ['zh-TW', 'zh-CN', 'en'] as const;
export type Lang = (typeof LANGS)[number];
export const LANG_NAMES: Record<Lang, string> = { 'zh-TW': '繁體中文', 'zh-CN': '简体中文', en: 'English' };
export type Dict = Record<string, string>;
const DICT: Record<Lang, Dict> = { 'zh-TW': {}, 'zh-CN': zhCN, en };

const MARK = '\u0001';
const key = (s: TemplateStringsArray) => s.reduce((a, x, i) => (i ? `${a}{${i - 1}}${x}` : x), '');
const isEmpty = (v: unknown) => v === false || v === null || v === undefined || v === true;

/** 伺服器端訊息：保留原文與參數，送出時才依使用者語言組字。可巢狀，也可存入資料庫。 */
export function L(s: TemplateStringsArray, ...args: unknown[]): string {
  // 巢狀訊息直接內嵌為陣列，避免層層跳脫
  return MARK + JSON.stringify([key(s), ...args.map((a) => (isEmpty(a) ? '' : typeof a === 'string' && a.startsWith(MARK) ? JSON.parse(a.slice(1)) : a))]);
}
/** 同 L，用於已存在常數中的原文。 */
export const msg = (text: string) => MARK + JSON.stringify([text]);
/** {0} 代入參數；{0#session|sessions} 依參數選單複數。 */
function fill(k: string, args: unknown[], lang: Lang): string {
  const text = DICT[lang][k] ?? k;
  return args.length ? text.replace(/\{(\d+)(?:#([^|}]*)\|([^}]*))?\}/g, (_, i, one, many) => (many === undefined ? String(render(args[Number(i)], lang) ?? '') : Number(args[Number(i)]) === 1 ? one : many)) : text;
}
function render(v: unknown, lang: Lang): unknown {
  if (Array.isArray(v)) return fill(v[0], v.slice(1), lang);
  if (typeof v !== 'string') return v;
  if (!v.startsWith(MARK)) return DICT[lang][v] ?? v;
  return render(JSON.parse(v.slice(1)), lang);
}
/** 將回應內所有 L 訊息轉為指定語言；使用者輸入的內容不受影響。 */
export function renderAll(v: unknown, lang: Lang): any {
  if (typeof v === 'string') return v.startsWith(MARK) ? render(v, lang) : v;
  if (Array.isArray(v)) return v.map((x) => renderAll(x, lang));
  if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, renderAll(x, lang)]));
  return v;
}

/** 介面語言。 */
let current: Lang = 'zh-TW';
export const lang = () => current;
export const setLang = (l: Lang) => { current = l; };
export const isLang = (v: unknown): v is Lang => LANGS.includes(v as Lang);
/** 依瀏覽器偏好挑選；中文以外一律英文。 */
export function detectLang(prefs: readonly string[]): Lang {
  for (const p of prefs) {
    const s = p.toLowerCase();
    if (/^zh\b.*(cn|sg|hans)/.test(s)) return 'zh-CN';
    if (s.startsWith('zh')) return 'zh-TW';
    if (s.startsWith('en')) return 'en';
  }
  return 'en';
}
/** 介面文字：t`第 ${n} 堂` 或 t(變數)。 */
export function t(s: TemplateStringsArray | string, ...args: unknown[]): string {
  return typeof s === 'string' ? (DICT[current][s] ?? s) : fill(key(s), args.map((a) => (isEmpty(a) ? '' : a)), current);
}
