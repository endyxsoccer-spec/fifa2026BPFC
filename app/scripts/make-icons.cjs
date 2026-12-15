// 由 ../stopwatch/icon.svg 產生 Android 與 iOS 的 App 圖示和啟動畫面（需 Playwright）
const {chromium}=require('playwright');const fs=require('fs');const path=require('path');const {execFileSync}=require('child_process');
const root=path.join(__dirname,'..');
const svg=fs.readFileSync(path.join(root,'..','stopwatch','icon.svg'),'utf8');
const mark=svg.replace(/<rect width="512" height="512"[^>]*\/>/,''); // 只有圖案、無底色
const BG='#0e1012';
const sizeOf=f=>JSON.parse(execFileSync('python3',['-c',`from PIL import Image;import json;print(json.dumps(Image.open(${JSON.stringify(f)}).size))`]).toString());
(async()=>{const b=await chromium.launch();const pg=await b.newPage();
 async function shot(file,w,h,inner,scale,transparent){
  await pg.setViewportSize({width:w,height:h});const s=Math.round(Math.min(w,h)*scale);
  await pg.setContent(`<html><body style="margin:0;width:${w}px;height:${h}px;display:grid;place-items:center;background:${transparent?'transparent':BG}"><div style="width:${s}px;height:${s}px">${inner.replace('<svg ','<svg width="100%" height="100%" ')}</div></body></html>`);
  await pg.screenshot({path:file,omitBackground:!!transparent});}
 const res=path.join(root,'android','app','src','main','res');
 for(const d of fs.readdirSync(res)){const dir=path.join(res,d);for(const f of fs.readdirSync(dir)){const p=path.join(dir,f);if(!f.endsWith('.png'))continue;const [w,h]=sizeOf(p);
  if(f==='ic_launcher.png')await shot(p,w,h,svg,1);
  else if(f==='ic_launcher_round.png'){await shot(p,w,h,`<div style="width:100%;height:100%;border-radius:50%;background:${BG};display:grid;place-items:center"><div style="width:78%;height:78%">${mark.replace('<svg ','<svg width="100%" height="100%" ')}</div></div>`,1,true);}
  else if(f==='ic_launcher_foreground.png')await shot(p,w,h,mark,0.58,true);
  else if(f==='splash.png')await shot(p,w,h,svg,0.28);}}
 fs.writeFileSync(path.join(res,'drawable','ic_launcher_background.xml'),`<?xml version="1.0" encoding="utf-8"?>\n<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">\n    <solid android:color="${BG}" />\n</shape>\n`);
 const ios=path.join(root,'ios','App','App','Assets.xcassets');
 await shot(path.join(ios,'AppIcon.appiconset','AppIcon-512@2x.png'),1024,1024,mark.replace('<svg ',`<svg style="background:${BG}" `),1);
 for(const f of fs.readdirSync(path.join(ios,'Splash.imageset')))if(f.endsWith('.png'))await shot(path.join(ios,'Splash.imageset',f),2732,2732,svg,0.18);
 await b.close();console.log('icons ok');})();
