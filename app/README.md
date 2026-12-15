# 競技碼錶 PRO：原生 App（Android／iOS）

這個資料夾把網頁版 `../stopwatch/index.html` 用 [Capacitor](https://capacitorjs.com/) 包成可安裝的手機 App。
**功能程式只有一份**：改 `stopwatch/index.html`，網頁版與 App 同時更新。

## 直接安裝（Android）

`dist/sports-stopwatch-pro-debug.apk` 是已編譯好的測試版：

1. 把 APK 傳到 Android 手機（LINE、Email、雲端硬碟皆可）並點開
2. 依提示允許「安裝不明來源的應用程式」
3. 安裝後開啟「競技碼錶」

這是 **debug（測試）簽章**，適合自己與試用者安裝；上架 Google Play 需改用正式簽章（見下方）。

## App 版與網頁版的差異

| 功能 | 網頁版 | App 版 |
|---|---|---|
| 匯出 Excel／PDF | 瀏覽器下載 | 存到手機「文件／競技碼錶」資料夾，並跳出分享選單（存到雲端、傳 LINE、Email） |
| 自動轉檔 | 下載兩個檔案 | 安靜存到「文件／競技碼錶」，不跳選單 |
| 語音指令 | 瀏覽器語音辨識 | 手機原生語音辨識（Android SpeechRecognizer／iOS Speech） |
| 藍牙心率帶 | Web Bluetooth（iPhone 不支援） | 原生藍牙，Android 與 iPhone 都可 |
| 保持螢幕常亮 | Wake Lock API | 原生 |
| 震動 | navigator.vibrate（iPhone 不支援） | 原生觸覺回饋，Android 與 iPhone 都可 |
| 字型 | Google Fonts（需網路） | 內建，完全離線 |
| Android 返回鍵 | — | 關閉對話框 → 回到碼錶 → 縮小 App（計時不中斷） |
| 相機、GPS | 需 HTTPS | 直接可用（首次使用時詢問權限） |

## 開發

需要：Node.js 24 以上；Android 需 JDK 21 與 Android SDK（平台 37）；iOS 需 macOS 與 Xcode。

```bash
cd app
npm install
npm run sync              # 由 ../stopwatch 產生 www/，並同步到 android/ 與 ios/
```

### Android

```bash
npm run build:android     # 產生 android/app/build/outputs/apk/debug/app-debug.apk
```

或用 Android Studio 開啟 `app/android` 資料夾直接執行到手機。

**正式版（上架 Google Play）**：在 Android Studio 選 Build → Generate Signed App Bundle，建立自己的上傳金鑰（keystore）。
金鑰檔與密碼請自行妥善保存，**不要放進 git**（`.gitignore` 已排除 `*.keystore`、`*.jks`）；遺失就無法更新已上架的 App。

### iOS

在 Mac 上：

```bash
cd app
npm install && npm run sync
npx cap open ios          # 用 Xcode 開啟
```

在 Xcode 選擇你的 Apple 開發者團隊（Signing & Capabilities），接上 iPhone 執行。
權限說明文字（相機、麥克風、語音辨識、定位、藍牙）已寫在 `ios/App/App/Info.plist`。
上架 App Store 需要 Apple Developer Program 會員資格。

## 檔案

| 路徑 | 說明 |
|---|---|
| `capacitor.config.json` | App 名稱「競技碼錶」、App ID `app.sportsstopwatch.pro`（上架前可改成你自己的網域反寫） |
| `scripts/build-www.mjs` | 把 `../stopwatch` 轉成離線的 `www/`（換成內建字型） |
| `scripts/make-icons.cjs` | 由 `../stopwatch/icon.svg` 產生 Android／iOS 圖示與啟動畫面（需 Playwright） |
| `android/` | Android 專案（權限設定在 `app/src/main/AndroidManifest.xml`） |
| `ios/` | iOS 專案 |
| `dist/` | 已編譯好的 APK |

## 已知限制

- **尚未在實體手機上測試**。App 專用的程式路徑（存檔、分享、語音、藍牙、返回鍵、螢幕常亮、震動）是在瀏覽器中以模擬的原生外掛驗證，Android 版有實際編譯成功；iOS 版未編譯（需要 Mac）。
- **語音指令在 Android 上**：手機的語音辨識服務可能占用麥克風，導致「開口瞬間」偵測拿不到聲音；此時時間會偏晚，紀錄中會標註「無起音，偏晚」。部分手機每次重新聆聽會發出提示音。
- **App 在背景時**（切到其他 App 或關螢幕），間歇訓練與比賽的提示音可能暫停；計時本身不受影響，回到 App 會立即更新。
- **紀錄只存在這支手機**；為保護選手個資，App 已關閉 Android 雲端備份，所以移除 App 或換手機時紀錄會消失，請先匯出。
