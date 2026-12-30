# Google 登入與資料夾 API 測試部署

2026-12-30。本機測試及獨立測試頁部署已完成；線上真人 Google 登入仍待驗證。

## 這版新增什麼

- login-test.html / login-test.mjs：使用入口相同 Firebase 專案的 Google 登入；在入口載入時可沿用同一個 Firebase app。同個 Firebase 專案不代表不同網域會自動共用登入狀態，獨立 Worker 測試頁可能仍需選帳號。
- api-client.mjs：向固定測試 API 送 Firebase SDK 提供的 ID token；不要求使用者複製 TEST_TOKEN，不在 URL、手動儲存區或日誌加入 token。
- api/：獨立 Cloudflare Worker，驗證 Google 簽章、RS256、kid、專案、issuer、有效時間、Google 登入來源及已驗證 Email；以目前登入者的 ID token 透過 Firestore REST **僅讀取** portalUsers。
- 分享與資料夾索引改存獨立 Durable Object SQLite 儲存區，不建立 nasFolders Firestore 集合，不需更改現有 Firestore rules。README.md 第一階段中提議 nasFolders 的方案已由本方案取代。
- 每個老師的工作區獨立，最多 100 個資料夾／每資料夾 20 位小家長。儲存分享使用版本條件與 transaction；版本衝突回 409，需重新整理。
- 目前「建立資料夾」建立的是測試區的資料夾索引，尚未在 NAS 建立實體目錄；API 未提供任何檔案傳輸路由。

## 已執行驗證

在 nas-storage/api 執行 `npm test`：26 項通過，包含前階段 12 項政策測試、以臨時測試金鑰產生的 JWT 功能驗證、API 權限與並行衝突、客戶端傳送方式、CORS，以及真正 workerd + SQLite Durable Object 執行測試。所有身分與授權資料都是假資料，無正式 Firebase／NAS 網路讀寫。

runtime 測試亦執行 Wrangler dry-run，成功打包。套件鎖檔已產生；Cloudflare 可用 npm ci 安裝。尚未做真實瀏覽器 Google 登入與線上 NAS 傳輸測試。

## Cloudflare 獨立測試 Worker 設定

保留既有 must-nas-connection-poc，另建 Worker，設定如下：

| 設定 | 值 |
| --- | --- |
| 倉庫 | f00931must-hash/must-resource-center |
| 分支 | test/nas-storage-controls-20261230 |
| Worker 名稱 | must-nas-storage-access-test |
| 根目錄 | /nas-storage/api |
| Build command | 留空；Wrangler build 會自動執行 build-assets.mjs |
| Deploy command | npm run deploy |

wrangler.jsonc 已設定獨立 WORKSPACES SQLite Durable Object、portal projectId、入口 Origin、靜態登入頁。沒有 NAS 金鑰、服務帳號金鑰或舊 PoC 綁定；不要填 AGENT_TOKEN 或 TEST_TOKEN。

預期網址為 https://must-nas-storage-access-test.f00931-must.workers.dev 。這只是預期網址，須以 Cloudflare 部署成功後的實際網址為準。若 Worker 名稱或帳戶 workers.dev 子網域不同，先同步 api-client.mjs 的 API_ORIGIN；不可讓一般使用者輸入任意 API 網址接收 token。

靜態頁只打包登入 HTML、兩個前端模組、入口公開 Firebase config。api 原始碼、node_modules、鎖檔與任何 .dev.vars 不放入靜態資源。

## Firebase 可能需補的設定

若在獨立 Worker 網域測試，請在 **must-resource-center-portal → Authentication → Settings → Authorized domains** 加入部署後的 Worker 主機名稱（不含 https://、路徑）。這只設定 Google 登入可使用的網域，不更改老師／學生資料或 Firestore 規則。

若已存在不需重加。不要把其他 Firebase 子系統專案的網域設定誤認為入口專案設定。

## 線上驗證順序

1. 使用入口已有且啟用的老師 Google 帳號登入。API 不接受前端傳入角色／工作區；portalUsers.enabled 必須明確為 true。
2. 建立一個無敏感名稱的測試資料夾，確認重新整理後仍存在。
3. 從入口既有「我的小幫手」管理所屬帳號；在此測試空間只對其中一位設定查看／上傳／刪除，再用該帳號確認可見範圍。既有 portalUsers 記錄須有可信 createdAt，缺少時不授權，先回報，勿擅自修改既有帳號資料。
4. 取消分享、停用、改派的真實測試會影響既有小幫手入口權限；僅對專門測試帳號操作，不拿實際在用帳號停權測試。前述功能已用假資料測試，不能直接等同真人多帳號驗證。
5. 檔案傳輸仍未開放；此階段不需修改 NAS 容器。

## 權限生命週期限制

每次 API 都會重新讀 portalUsers，不沿用長效的角色快取。helper createdAt 作為授權的成員版本，刪除重建且建立時間改變時，舊分享拒絕。但入口既有規則未強制 createdAt 不可變；改派出去又改回、且 createdAt 沒變時，無法識別未被觀察的歷史變更。正式多人上線前，仍需不可偽造的成員版本或完整撤權事件流程，不能把原型宣告為完成所有撤權情境。

這版驗證 token 簽章和時效，沒有 Firebase Admin SDK 的 checkRevoked 帳號層級撤銷檢查；入口停用以 portalUsers 的即時狀態拒絕。Firebase Authentication 單獨停用／撤銷 refresh token 的生效要求需在正式上線前補齊驗證。已傳出的資料無法收回。

## 回退

正式 main 不變；停止／刪除獨立測試 Worker 即停止本測試。備份分支 backup/nas-controls-before-login-20261230 可回到純操作預覽；不刪任何 Google Drive 歷史資料或 NAS 檔案。測試資料夾／分享 metadata 存於獨立 Worker DO，刪除測試 Worker 的資料前需另行確認是否要保留。

## 官方參考

- https://firebase.google.com/docs/auth/admin/verify-id-tokens
- https://firebase.google.com/docs/firestore/use-rest-api
- https://github.com/panva/jose


## 2026-12-30 部署紀錄

- GitHub App 僅選取 must-admin-document-system 與 must-resource-center；入口倉庫由使用者自行儲存授權，未選全部倉庫。
- 15:36（Asia/Taipei）首次部署成功，Build `c458dd7e-987e-4140-9b8c-442c043eb964`，Active version 短 ID `5b7d09f6`。
- 建站畫面無分支欄位，因此首次建置從 root 執行 git fetch／checkout，鎖定已測試 commit `c16f14757de72436cd8f86ec9aeb5cd1e2cfbb7a`，再於 nas-storage/api 安裝與部署；不是部署 main 的入口程式。
- 隨後已保存正常設定：Production branch = test/nas-storage-controls-20261230、Root directory = /nas-storage/api、Build command 留空、Deploy command = npm run deploy。後續不再執行上述鎖定 commit 的暫時建置命令。
- Build token 使用既有 nas-poc-build；沒有建立新的 NAS 或 Firebase 金鑰。Preview builds 關閉。
- 已以瀏覽器確認 https://must-nas-storage-access-test.f00931-must.workers.dev/ 能開啟，顯示 NAS 儲存空間、使用 Google 登入、獨立登入測試版及檔案傳輸未開放。靜態服務會把登入頁 URL 正規化為 /nas-storage/login-test。
- 尚未確認 Firebase authorized domains 是否包含此 Worker，亦未做真人登入或多人分享驗證。不能把部署成功等同正式 NAS 儲存功能完成。
- 原 NAS PoC、入口 main、正式資料與 NAS 容器設定維持原狀。


## 2026-12-30 登入網域問題

真人測試回報按鈕不開啟登入。瀏覽器重現後，Firebase Auth iframe 明確警告 `The current domain is not authorized for OAuth operations`，指出缺少 must-nas-storage-access-test.f00931-must.workers.dev 的授權。尚未修改 Firebase 線上設定。

前端已改成依固定錯誤代碼顯示處理方式，區分 unauthorized-domain、popup-blocked、使用者關閉與網路問題；不輸出原始登入錯誤或憑證。登入初始化完成前按鈕停用，按鈕點擊後直接開 popup，不先 await authStateReady，避免延遲使用者手勢。

下一步：入口 Firebase 專案 must-resource-center-portal 的 Authentication → Settings → Authorized domains，加入上述精確主機名稱（不含協定及路徑）。此設定允許新測試網站發起 Google 登入，不更動 Firestore 文件、老師角色或學生資料；仍須完成真人登入驗證。


## 2026-12-30 後端驗證相容性修正

使用者已成功完成 Google 登入，但後端回覆 invalid_token。已在 workerd 重現根因：本測試 Worker 的 compatibility_date 為 2026-12-01，尚未啟用 fetch_redirect_error；使用 redirect: error 會在發出 Google 公開憑證請求之前立即失敗。此前 catch 把此伺服器問題錯誤歸類為登入憑證無效。

修正 Google 公開憑證與 Firestore 請求為 redirect: manual，且仍拒絕所有非成功回應，包含 3xx；不會自動跟隨重新導向或轉送憑證。公開憑證讀取／解析或執行環境錯誤改回 503 identity_service_unavailable，前端不再要求使用者反覆登入。JWT 的簽章、演算法、專案及時間等檢查保留。

新增真實 workerd 憑證請求路徑的回歸驗證：修正前 outbound 呼叫次數為 0，測試失敗；修正後請求到達 mock transport，錯誤簽章仍回 401、服務重新導向回 503 且不接觸目標網址。27 項測試全部通過（含 Worker dry-run）。公開憑證 fixture 僅含 Google 公開 X.509 資料，沒有任何使用者 ID token 或私鑰；測試沒有向 Google 或正式 Firebase 傳送測試 token。

官方依據：https://developers.cloudflare.com/workers/runtime-apis/fetch/ （redirect: error 預設啟用日期 2026-12-22）。真人重新整理後的成功登入仍待確認。


## 2026-12-30 NAS 原有資料夾清單

使用者已確認 Google 登入，並提供 F00931 的 QNAP 權限畫面。舊的資料夾索引是操作測試，無法代表 NAS 原有資料夾。新版新增獨立原有清單區，連線未完成會顯示明確狀態；舊操作測試收進摺疊區，不冒充實體 NAS。

API 新增唯讀 /v1/nas-folders 與獨立 CATALOG Durable Object；新增 v2 migration，保留原 WORKSPACES。需另設 CATALOG_TOKEN，與原 PoC 金鑰分開。NAS 密碼僅由管理者在新容器的隱藏終端機輸入，保存在專用具名儲存空間，不送 Cloudflare。設定詳見 [NATIVE_CATALOG_SETUP.md](./NATIVE_CATALOG_SETUP.md)。

31 項網站／API 測試及 7 項 Python 假 SMB 測試通過。尚未連上真實 NAS、未啟用檔案傳輸或對原資料夾分享。正式入口 main、既有 PoC 與 NAS ACL 未修改。備份分支 backup/nas-before-native-catalog-20261230 保留前一版。
