# 課程承攬派案平台

球隊與俱樂部（業主）發派課程工作並選擇教練。上架時付款並分配各方費用；教練完成後，業主確認並撥款。介面有繁體中文、簡體中文與英文。

架構說明、與原規格的差異、法規查證與待決事項，見 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。待決定的營運議題見 [docs/DISCUSSION.md](docs/DISCUSSION.md)。

## 在自己的電腦試用

安裝 [Node.js](https://nodejs.org) 22.18 以上版本後：

```bash
cd coach-platform
npm install
npm start
```

開啟 http://localhost:3000 。不需要安裝資料庫；示範資料存在記憶體，重新啟動即重置。畫面上方可切換身分與快轉時間。

## 測試

```bash
npm run typecheck
npm test                                                   # 內嵌資料庫，略過併發測試
TEST_DATABASE_URL=postgres://user@host/db npm test         # 真 PostgreSQL，含併發搶單
```

## 部署（已在 PostgreSQL 16 驗證，需可安裝 btree_gist 擴充）

| 環境變數 | 說明 |
| --- | --- |
| `NODE_ENV=production` | 正式模式：關閉示範功能，強制檢查以下設定 |
| `DATABASE_URL` | PostgreSQL 連線字串 |
| `WEBHOOK_SECRET` | 金流通知驗簽密鑰，至少 32 字元 |
| `OTP_WEBHOOK_URL`、`OTP_WEBHOOK_TOKEN` | 驗證碼發送服務；平台以 POST 送出 `{to, code}` |
| `MARKETS` | 啟用的市場，預設 `TW`；可填 `TW,CN`。中國大陸應獨立部署於境內主機 |
| `PLATFORM_FEE_BPS` | 平台抽成預設值，預設 1000（10%）；平台可在業主付款前逐案調整 |
| `PAYMENT_FEE_BPS` | 支付業者手續費率，預設 280（2.8%，暫定，依簽約費率修改） |
| `EMAIL_WEBHOOK_URL`、`EMAIL_WEBHOOK_TOKEN` | 寄信服務；平台以 POST 送出 `{to, subject, text}`。未設定時不能建立家長問卷 |
| `TAX_INVOICE=1` | 開啟代扣稅款與發票登錄。預設關閉，由業主與教練自行處理 |
| `ALLOW_SANDBOX_PAYMENTS=1` | 支付機構接入前，僅供測試站使用 |
| `TRUST_PROXY=1` | 位於反向代理後方時設定 |

```bash
npm ci && npm run build:web
DATABASE_URL=... npm run create-admin -- 0912345678 "管理員姓名"
node src/server/main.ts      # 啟動時自動套用資料庫遷移
```

正式模式的登入 Cookie 僅限 HTTPS，請在前方配置 TLS。

## 程式結構

| 路徑 | 內容 |
| --- | --- |
| `src/core/` | 業務規則、資料庫遷移與 API 路由；不依賴特定伺服器 |
| `src/core/config.ts` | 期限、取消級距等營運規則 |
| `src/core/markets.ts` | 各國市場設定：幣別、時區、地區、必備證照、稅務規則 |
| `src/i18n/` | 介面語言。原文為繁體中文，`en.ts`、`zh-CN.ts` 為譯文；新增文字若漏譯，測試會失敗 |
| `src/server/` | HTTP 伺服器與資料庫連線 |
| `src/web/` | 網頁介面 |
| `src/demo/` | 整套系統在瀏覽器內執行的示範版（`npm run build:demo`） |
