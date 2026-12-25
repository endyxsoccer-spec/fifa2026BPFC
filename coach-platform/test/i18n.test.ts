import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { en } from '../src/i18n/en.ts';
import { detectLang, L, renderAll, setLang, t } from '../src/i18n/index.ts';
import { zhCN } from '../src/i18n/zh-CN.ts';

const HAN = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/;
/** 掃描原始碼中的 t`…`、L`…` 與常數字串，取得所有需要翻譯的原文。 */
export function sourceKeys() {
  const keys = new Set<string>();
  const template = (s: string, i: number): number => {
    let key = '', n = 0;
    for (; s[i] !== '`'; i++) {
      if (s[i] === '\\') { key += s[++i]; continue; }
      if (s[i] === '$' && s[i + 1] === '{') {
        key += `{${n++}}`;
        i += 2;
        for (let depth = 1; ; i++) {
          if (s[i] === '`') { i = template(s, i + 1); continue; }
          if (s[i] === "'") { const e = s.indexOf("'", i + 1); i = e; continue; }
          if (s[i] === '{') depth++;
          if (s[i] === '}' && !--depth) break;
        }
      } else key += s[i];
    }
    if (HAN.test(key)) keys.add(key);
    return i;
  };
  for (const dir of ['core', 'web', 'server'])
    for (const f of readdirSync(new URL(`../src/${dir}`, import.meta.url)).filter((x) => /\.tsx?$/.test(x) && !/^(seed|create-admin)/.test(x))) {
      const s = readFileSync(new URL(`../src/${dir}/${f}`, import.meta.url), 'utf8').replace(/^\s*(\/\*\*|\*|\/\/).*$/gm, '').replace(/\/\*.*?\*\//g, '');
      for (const m of s.matchAll(/\b[tL]`/g)) template(s, m.index + 2);
      if (dir !== 'server') for (const m of s.matchAll(/'([^'\n`]*)'/g)) if (HAN.test(m[1]!)) keys.add(m[1]!);
    }
  return [...keys];
}
const holes = (s: string) => [...s.matchAll(/\{\d+\}/g)].map((m) => m[0]).sort().join();

test('多語：每一句介面文字都有英文與簡體中文，且參數一致', () => {
  const keys = sourceKeys();
  assert.ok(keys.length > 300);
  for (const [name, d] of Object.entries({ en, zhCN })) {
    assert.deepEqual(keys.filter((k) => !(k in d)), [], `${name} 缺少翻譯`);
    assert.deepEqual(Object.keys(d).filter((k) => !keys.includes(k)), [], `${name} 有多餘的翻譯`);
    assert.deepEqual(Object.entries(d).filter(([k, v]) => holes(k) !== holes(v)).map(([k]) => k), [], `${name} 參數不一致`);
  }
  assert.deepEqual(Object.entries(en).filter(([, v]) => HAN.test(v)), [], '英文不應殘留中文');
});
test('多語：伺服器訊息可巢狀翻譯，使用者輸入原樣保留', () => {
  const m = L`請填寫${L`場地`}`;
  assert.equal(renderAll({ a: [m] }, 'zh-TW').a[0], '請填寫場地');
  assert.equal(renderAll(m, 'en'), `Please fill in: ${en['場地']}`);
  assert.equal(renderAll('場地', 'en'), '場地');
  setLang('en');
  assert.equal(t`有 ${1} 件事等您處理`, '1 thing needs your attention');
  assert.equal(t`有 ${2} 件事等您處理`, '2 things need your attention');
  assert.equal(t`取消第 ${3} 堂`, en['取消第 {0} 堂']!.replace('{0}', '3'));
  setLang('zh-TW');
  assert.deepEqual(['zh-Hant-TW', 'zh-CN', 'zh-HK', 'en-US', 'ja'].map((x) => detectLang([x])), ['zh-TW', 'zh-CN', 'zh-TW', 'en', 'en']);
});
