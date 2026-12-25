import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { build, type Plugin } from 'esbuild';

/** PGlite 內含只在 Node 使用的檔案系統分支，瀏覽器版以空模組取代。 */
const noNode: Plugin = {
  name: 'no-node',
  setup(b) {
    b.onResolve({ filter: /^(node:.*|fs|fs\/promises|path|module|url|crypto|stream|util|zlib)$/ }, (a) => ({ path: a.path, namespace: 'no-node' }));
    b.onLoad({ filter: /.*/, namespace: 'no-node' }, () => ({ contents: 'module.exports = {}', loader: 'js' }));
  },
};
const target = process.argv[2] === 'demo' ? 'demo' : 'web';
const out = `dist/${target}`;
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await build({
  entryPoints: { app: target === 'demo' ? 'src/demo/main.tsx' : 'src/web/main.tsx' }, bundle: true, minify: true, format: 'esm', outdir: out, target: 'es2022',
  jsx: 'automatic', jsxImportSource: 'preact', logLevel: 'warning', plugins: [noNode],
});
await cp('src/web/index.html', `${out}/index.html`);
await cp('src/web/logo.png', `${out}/logo.png`);
if (target === 'demo') {
  const lite = 'node_modules/@electric-sql/pglite/dist';
  for (const f of ['pglite.wasm', 'initdb.wasm']) await cp(`${lite}/${f}`, `${out}/${f}`);
  // 部分靜態主機不提供二進位資料檔，因此以 base64 文字檔發布（資料檔先壓縮）
  await writeFile(`${out}/pglite-data.txt`, gzipSync(await readFile(`${lite}/pglite.data`), { level: 9 }).toString('base64'));
  await writeFile(`${out}/btree-gist.txt`, (await readFile(`${lite}/btree_gist.tar.gz`)).toString('base64'));
}
console.log(`${out} 建置完成`);
