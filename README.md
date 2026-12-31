# 未來製造所線上預約系統

架構：**GitHub Pages（前台）→ Apps Script 網頁應用程式（後端）→ Google 試算表（資料庫）**

```
index.html  --fetch POST(JSON)-->  Code.gs doPost()  -->  Google 試算表
(GitHub Pages)                     (Apps Script Web App)   Bookings / Blocks / Redemptions
```

管理後台用管理密碼登入。密碼明文不進程式碼、不進 GitHub：
後端只把 SHA-256 雜湊存在 Apps Script「指令碼屬性」`ADMIN_PASSWORD_HASH`，
登入成功後發給前端一組 HMAC 簽章 token（有效 8 小時，存 sessionStorage）。

## 檔案

| 檔案 | 用途 |
|---|---|
| `index.html` | 前台完整程式（Vue 3 CDN 單檔版，Composition API，不用 build） |
| `Code.gs` | 後端完整程式（Apps Script） |
| `appsscript.json` | Apps Script 專案設定（clasp 用；手動貼上時可略） |

## 部署步驟

### 1. 後端（Apps Script + 試算表）

1. 到 [script.google.com](https://script.google.com) 新增專案，貼上 `Code.gs` 內容。
   （進階：用 [clasp](https://github.com/google/clasp) `clasp push` 同步本 repo。）
2. 在編輯器執行 `setup()` 一次：自動建立資料試算表與
   `Bookings` / `Blocks` / `Redemptions` 工作表，並產生 `SESSION_SECRET`。
3. 設定管理密碼：在編輯器執行 `setAdminPassword('你的管理密碼')`（至少 8 字元）。
   執行完把參數改回空字串再存檔，避免明文留在程式碼裡。
   也可以在「專案設定 → 指令碼屬性」確認 `ADMIN_PASSWORD_HASH` 已寫入。
4. 部署 → 新增部署作業 → 類型選「網頁應用程式」：
   - 執行身分：**我**
   - 存取權：**所有人**
5. 複製部署後的 `/exec` 網址。

> 之後每次改 `Code.gs`，要「部署 → 管理部署作業 → 編輯 → 版本選新版本」，
> `/exec` 網址不變，前端不用改。

### 2. 前台（GitHub Pages）

1. 把 `index.html` 裡的 `API_URL` 改成上一步的 `/exec` 網址：
   ```js
   var API_URL = 'https://script.google.com/macros/s/XXXX/exec';
   ```
2. Push 到 GitHub repo，Settings → Pages → Source 選 `main` 分支根目錄。
3. 開 GitHub Pages 網址即可使用；管理後台在頁面分頁「管理後台」。

### 替代部署：前台也放 Apps Script

把 `index.html` 內容加入 Apps Script 專案（新增 HTML 檔，檔名 `index`），
直接開 `/exec` 網址就是完整網站，前端會自動改用 `google.script.run`，
`API_URL` 不用填。GitHub 仍可當程式碼版控平台（clasp 同步）。

## 功能

- 使用須知、預約總覽（7 天切換、節次 × 區域四色格線、點格直接預約、不顯示姓名）
- 我要預約：30 天內、週一至週五、節次複選、區域人數上限（後端 LockService 防超賣）、
  全區須備註事由並進入待審核
- 取消預約：Email + 取消代碼（代碼在後端只存雜湊）
- 集點：每組已成立預約 1 點，滿 10 點後台兌換咖啡包
- 🎮 探險遊戲：收集 5 片茶葉片、與 4 位夥伴對話、守護者測驗（純前端）
- 管理後台：密碼登入、全區審核、取消預約、封鎖時段、集點兌換、CSV 匯出

## 後端 API（doPost，body 為 JSON 字串）

前端以 `Content-Type: text/plain` 送出（避免 CORS preflight），格式：
`{ "action": "...", "payload": { ... } }`，回傳 `{ "ok": true, "data": ... }`
或 `{ "ok": false, "error": "..." }`。

| action | 說明 | 需管理 token |
|---|---|---|
| `config` | 區域 / 節次 / 用途設定 | |
| `overview` | 某日格線人數與狀態（不含姓名） | |
| `createBooking` | 建立預約，回傳取消代碼 | |
| `lookup` / `cancel` | Email + 代碼查詢 / 取消 | |
| `adminLogin` | 管理密碼換 token | |
| `adminList` | 預約、封鎖、集點清單 | ✓ |
| `adminReview` | 全區核准 / 駁回 | ✓ |
| `adminCancel` | 管理者取消預約 | ✓ |
| `adminBlock` / `adminUnblock` | 封鎖 / 解除時段 | ✓ |
| `adminRedeem` | 集點兌換（扣 10 點） | ✓ |

## 試算表結構

- `Bookings`：id, groupId, createdAt, date, periodId, periodLabel, areaId,
  areaName, headcount, purpose, name, email, note, status
  （confirmed / pending / rejected / cancelled）, cancelCodeHash
- `Blocks`：id, createdAt, date, periodId, areaId（空 = 全部）, reason
- `Redemptions`：id, createdAt, email, points, item

## 注意

- 目前沒有寄 Email 確認信；取消靠預約成立時顯示的取消代碼。
  要寄信可在 `createBooking_` 後加 `MailApp.sendEmail`（注意每日配額）。
- 試算表不要公開分享；Apps Script 以部署者身分讀寫即可。
