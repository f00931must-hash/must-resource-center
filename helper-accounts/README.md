# 小家長／幫手平台密碼登入：隔離草稿

狀態：程式草稿，功能開關預設關閉。尚未部署或啟用 Firebase 電子郵件密碼登入；尚不能交付一般使用者使用。正式入口及 NAS Worker 不受本分支影響。

## 使用方式

老師原本的 Google 登入保留。小家長／幫手的帳號密碼表單分開顯示；原小幫手的 Google 按鈕保留。

獨立試用頁位於 `helper-accounts/pilot/`，只讀取帳號名單；正式入口尚未改用本草稿。

第一版採電子郵件為登入帳號，直接接續既有 portalUsers 身分，沒有改成學號或重建帳號。老師先透過既有「新增小幫手」建立名單，再在自己小幫手列按「登入帳號／重設密碼」。既有帳號可直接啟用。設定／重設時老師輸入臨時密碼，可以切換顯示；密碼僅送到登入後端，不寫入資料表、日誌或前端儲存空間。

同學首次以臨時密碼登入，必須自行更改密碼；使用 Google 登入不受此流程影響。老師之後只可重設，無法查看同學的私人密碼。這與「老師永遠能看到學生的現有密碼」不同，尚需向使用者明確說明。

## 資料邊界

- 沒有執行任何正式資料遷移、刪除、密碼設定或角色變更。
- 後端不寫入 portalUsers、systems、學生、ISP、服務紀錄、經費、活動、學分或 NAS 資料。
- 啟用或重設已存在的 Auth 使用者，只更新 password，保留 UID、email、emailVerified、Google provider 和其他個人欄位。新 Auth 使用者僅能對既有、啟用中且屬於呼叫老師的 assistant 名單建立。
- 新增 helperPasswordBindings（登入綁定，不含密碼）和 helperPasswordLocks（操作互斥鎖）。前端沒有這兩個集合的直接讀寫權限。Firebase 管理密碼雜湊。
- 正式環境不能預先大量設定密碼；必須由老師明確操作，後端查詢最新身分和歸屬。
- 帳號歸屬仍是一位主要老師；本草稿沒有提供轉移功能。原名單的刪除／重建會改變文件建立身分，舊綁定在後端被拒絕。

## 程式

- `client.mjs`：分開的小幫手登入表單、老師密碼設定對話框、首次修改密碼；使用 session persistence，密碼不持久保存。
- `server/policy.mjs`：老師 Google 身分、最近五分鐘重新驗證、歸屬、帳號存續及登入綁定檢查。
- `server/server.mjs`：Cloud Run HTTP 服務，Firebase Admin SDK + Application Default Credentials。無服務帳戶私鑰檔。
- `config.mjs`：開關目前為 false，API URL 留空。
- 根目錄 `firestore.rules`：草稿新增登入方式限制，老師仍須 Google；小幫手密碼需有效綁定及完成首次改密碼。未發布。
- NAS Worker：草稿支援經後端確認的 helper password 身分；未設定 HELPER_ACCOUNT_API 時拒絕密碼登入。Google 路徑無新增後端相依。未部署。

## 目前明確未完成的部分

1. Cloud Run 後端部署、服務身分權限與 Firebase Email/Password provider 設定：本工作環境的 Google Cloud 主控台回傳 403；目前無法從代理瀏覽器部署。一次性未啟用後端部署步驟見 `DEPLOY.md`。
2. 正式 Firestore 規則發布：已通過本機 Auth／Firestore Emulator 整合測試，尚未發布，沒有存取正式 Firestore。
3. 各子系統分屬不同 Firebase 專案，入口登入不會自動登入其他專案。服務紀錄、行政文書、學分等尚需逐套接入、驗證。不得假稱入口改完就已全部可用，也不能提前打開功能開關。
4. 尚無 iPhone／實際使用者的端對端登入測試。

## 部署順序（完成前開關維持關閉）

已在隔離的 `demo-must-helper-accounts` 本機 Auth／Firestore 模擬器驗證 Google 原 UID／provider 保留、平台密碼登入、首次修改密碼及正式規則的存取邊界。下一步可先依 `DEPLOY.md` 部署開關關閉的新後端，再選定試用帳號；不可直接大量啟用。

正式部署使用獨立 Cloud Run 服務 `must-helper-accounts`，專案 `must-resource-center-portal`，不要改現有 AI 服務。使用獨立 runtime service account，部署腳本使用自訂角色限定 Auth 使用者 get/create/update 及必要的 Firestore 文件／交易權限，不包含 Auth provider 設定或 Auth 帳號刪除；禁止使用 Owner/Editor 或下載私鑰。後端資料操作已限縮於上述集合，但 IAM Firestore 權限通常為資料庫層級，應在部署前確認。

Cloud Run 預設 HELPER_PASSWORD_ENABLED 不設或 false；健康檢查不代表已啟用。CORS 固定 GitHub Pages origin；所有業務端點都驗證 Firebase token（含撤銷）。老師修改密碼另要求 Google 驗證時間不超過五分鐘。

確認各子系統登入與後端驗證都完成，才發布規則、開啟 Firebase Email/Password、設定後端 HELPER_PASSWORD_ENABLED=true、NAS HELPER_ACCOUNT_API 與前端 API URL，最後設前端 enabled=true。新 provider 啟用後不可讓只知道老師 email 的密碼註冊者取得老師權限，所有受影響入口皆須有伺服器端限制。

不會建立公開的學生自行註冊入口。即使 Firebase 公開 API 可建立無權限 Auth 使用者，沒有已核准名單及後端綁定仍不得存取資料。

## 測試

`node --test helper-accounts/server/test/*.test.mjs`

`cd nas-storage/api && npm test`

另執行 `cd helper-accounts/server && npm ci && npm run test:emulator`（Java 21、Firebase CLI 15）。

帳號政策與部署安全檢查共 29 項通過；Auth／Firestore 模擬器整合與規則共 12 項通過；既有 NAS／Worker 回歸 69 項通過。本機模擬器使用 demo 專案，不連線正式 Firebase 或 NAS。密碼測試驗證沒有變更任何 portalUsers 內容；NAS 測試驗證新登入需後端綁定確認，保留既有共享邊界與 Google 行為。

## 回復

本分支沒有發行；棄用本分支即可，不需還原資料。日後若已啟用，先關閉新登入開關並保留 Google provider；不要刪除帳號或清空資料。不能在 Email/Password 仍開啟時，回退到沒有登入方式限制的舊規則。
