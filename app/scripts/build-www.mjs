// 把共用的網頁版 ../stopwatch/index.html 轉成 App 用的離線版本 www/
// - 改用 App 內建字型（不需網路）
// - 移除只有網頁版才需要的 PWA manifest
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, rmSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, '..', 'stopwatch');
const out = join(root, 'www');
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'fonts'), { recursive: true });

let html = readFileSync(join(src, 'index.html'), 'utf8');
const fontLinks = /<link rel="preconnect"[^>]*>\s*<link rel="preconnect"[^>]*>\s*<link href="https:\/\/fonts\.googleapis\.com[^>]*>/;
if (!fontLinks.test(html)) throw new Error('找不到 Google Fonts 連結，請更新 build-www.mjs');
html = html.replace(fontLinks, '<link rel="stylesheet" href="fonts/fonts.css">');
html = html.replace(/<link rel="manifest"[^>]*>\s*/, '');
writeFileSync(join(out, 'index.html'), html);
for (const f of ['icon-192.png', 'icon-512.png', 'apple-touch-icon.png']) copyFileSync(join(src, f), join(out, f));

// Chakra Petch（計時數字字型），只帶拉丁字元子集
const fontDir = join(root, 'node_modules', '@fontsource', 'chakra-petch', 'files');
const files = readdirSync(fontDir);
let css = '';
for (const w of [500, 600, 700]) {
  const f = `chakra-petch-latin-${w}-normal.woff2`;
  if (!files.includes(f)) throw new Error('缺少字型檔 ' + f);
  copyFileSync(join(fontDir, f), join(out, 'fonts', f));
  css += `@font-face{font-family:'Chakra Petch';font-style:normal;font-weight:${w};font-display:swap;src:url(${f}) format('woff2')}\n`;
}
writeFileSync(join(out, 'fonts', 'fonts.css'), css);
console.log('www/ 已更新');
