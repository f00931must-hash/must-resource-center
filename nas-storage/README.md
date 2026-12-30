# 入口 NAS 儲存空間：第一階段操作與權限原型

最新：使用者已驗證雙方上傳／下載與撤權，本輪統一入口介面及資料夾路徑並整合正式入口。操作見 [PORTAL_INTERFACE.md](./PORTAL_INTERFACE.md)，不需更新 NAS 程式。

最新階段：建立／分享與下載已收到使用者正常回報，本輪加入網頁上傳、完整 NAS 讀回比對及老師設定小家長上傳權限。每檔最多 25 MiB，不覆蓋同名檔案；本輪上傳待更新 reader 後實機驗證。操作與限制以 [UPLOAD_SETUP.md](./UPLOAD_SETUP.md) 為準，以下保留先前紀錄。

目前已由使用者確認 NAS 瀏覽及下載正常。本輪新增真正 NAS 子資料夾建立、原有資料夾加入分享管理、小家長查看／下載授權及取消，以及其他老師的網頁首次綁定（不需容器指令或金鑰）。上傳／刪除與正式入口發布仍未開放。本輪新增功能尚待更新 reader 後實機驗證，最新操作以 [PORTAL_CONTROLS_SETUP.md](./PORTAL_CONTROLS_SETUP.md) 為準；下方為較早紀錄。

目前 Google 登入已由使用者驗證。NAS 原有資料夾的唯讀清單程式已加入獨立測試版，仍需設定新的 CATALOG_TOKEN 與 NAS 本機帳號綁定，尚未取得真實 NAS 清單結果。設定與金鑰說明見 [NATIVE_CATALOG_SETUP.md](./NATIVE_CATALOG_SETUP.md)。以下保留早期原型紀錄；測試資料夾不等於原有 NAS 實體資料夾。

後續 Google 登入與 API 已加入獨立測試版，詳見 [LOGIN_SETUP.md](./LOGIN_SETUP.md)。以下保留第一階段紀錄；其中 nasFolders Firestore 集合方案已改為獨立 Durable Object 索引，不需修改現有 Firestore 規則。線上部署及真人登入仍待驗證。

2026-12-30。依老師要求：在入口取代已關閉的 Google Drive 交換空間；老師自行建立資料夾、逐一開給所屬小家長，沿用 Google 登入辨識身分。

## 目前完成

- 入口 main 基準 commit `44155d5a08fedbea8b05895b59f8bd435a39a415`；備份分支 `backup/before-nas-storage-20261230`。
- 確認 index.html 未載入 file-exchange-addon.js、file-exchange-v2.js、file-exchange-download-fix.js；舊程式保留，本次不重新啟用 Drive API，也不動 fileExchange 歷史資料。
- 操作預覽 preview.html：老師建立資料夾、設定個別小家長的查看／上傳／刪除檔案權限、取消分享、切換假身分驗證可見範圍。
- folder-policy.mjs：預設拒絕、只有擁有老師可分享、受邀者須為該老師目前啟用的小家長、每個資料夾獨立授權、停用／改派／帳號重建後拒絕舊授權。
- 12 項離線政策測試通過。未執行瀏覽器端到端測試；未部署至正式入口。

本目錄所有帳號均為 example.invalid 假帳號。預覽只操作記憶體，重新整理還原；不能登入、上傳或下載真正的 NAS 檔案。

本機預覽：在此倉庫根目錄執行 `python3 -m http.server 8080`，開啟 `http://localhost:8080/nas-storage/preview.html`。測試：`node --test nas-storage/folder-policy.test.mjs`。

## 第一版行為

| 操作 | 老師本人 | 被授權小家長 |
| --- | --- | --- |
| 建立資料夾 | 可以，新資料夾私人 | 不開放 |
| 查看／下載 | 自己資料夾 | 須有 read |
| 上傳 | 自己資料夾 | 須有 read + upload |
| 刪除檔案 | 自己資料夾 | 須有 read + delete |
| 管理分享對象 | 自己資料夾 | 不開放 |

權限針對個別資料夾；第一版為單層資料夾，尚未設計子資料夾繼承、移動、資料夾刪除及回收桶。管理員個人空間只涵蓋自己的資料夾；跨老師管理權限需另接既有管理員設定，原型未自行放寬。

系統附件和個人分享空間分開：行政文書／服務紀錄等附件依各系統文件權限，不能用個人資料夾的授權取得系統附件。老師自開資料夾的 delete 僅指這個空間的檔案，不改變小幫手不能刪除 ISP 的規則。

## 正式接線順序與阻擋條件

1. 建立入口專用的測試 API。驗證入口 Firebase 專案 ID token 的簽章、issuer、audience、有效時間與 email_verified；角色不能由請求內容指定。ID token 保留在記憶體／Authorization header，不放 URL、localStorage 或日誌。NAS 的 AGENT_TOKEN 繼續只放伺服器與 NAS；TEST_TOKEN 不提供給一般使用者。
2. 每次操作由可信伺服器重新讀取 portalUsers/{email} 與資料夾／附件關聯。principal() 輸入必須是已驗證身分，對應欄位 emailVerified 必須由驗證結果 email_verified 映射；不是瀏覽器自行宣告。本模組不驗證 token，也不讀 Firestore。
3. 資料夾與權限索引建議使用獨立 nasFolders 集合；只有測試後端可寫，瀏覽器不直接寫。現有 firestore.rules 沒有此集合，會預設拒絕；本次沒有部署規則或建立集合。需決定後端可信讀取方式及最小服務帳號權限，不把服務帳號金鑰放 GitHub 或前端。
4. 授權須綁定可信的成員版本，原型使用 portalUsers.createdAt。正式 adapter 要確認此欄位存在且不隨編輯變動；缺少時先拒絕，不能默默補值。現有入口規則未強制此欄位不可變，正式接線前需增加後端管理的不可偽造成員版本，或完成欄位不可變的規則與相容性檢查。登入帳號刪除、重建或重新指派後，舊 grant 不應復活。
5. 每次授權變更與檔案提交須有交易／版本檢查，避免同時儲存互相覆蓋。下載、分段上傳／讀回每段重新檢查授權與 token 時效；取消分享後阻擋後續請求，不承諾收回已下載內容。
6. NAS agent 僅接受伺服器產生的 opaque folderId/fileId，綁定專用系統測試根目錄；名稱只是顯示標籤。不能直接使用請求提供的主機路徑。實作安全建檔、大小限制、未完成檔案、同名處理、刪除／回收及稽核紀錄後，才開真正上傳。
7. 在獨立部署先接假資料與合成檔，再做 Google 登入、跨老師拒絕、停權／取消分享、多人並行、上傳與下載整合測試。NAS 現有 PoC 只有一個 tester，不能直接拿來承載多人正式入口。
8. 通過後把控制介面接到入口導覽中的 NAS 儲存空間，沿用入口登入。正式發布前再檢查 main 是否有新版本，保留原入口、小家長管理與子系統同步功能。Google Drive 舊檔不自動搬移或刪除。

## 已確認的入口來源

- index.html blob `7d956f9add79267cf16e2b7b13b4a77a424aad4c`：舊交換模組未載入。
- app.js blob `992cbd56303124fa7038f83798447fc72e9060d6`：Google 登入、portalUsers、老師管理所屬 assistant 的既有介面與跨系統同步。
- firestore.rules blob `99dc612538e155111361a8561f04620e3a5f81e8`：activeUser 要求 enabled == true。前端僅拒絕 enabled === false，這項差異不帶進新後端。

上述是倉庫程式，不代表已核對 Firebase 線上規則。現階段未存取正式學生、老師檔案、授權記錄或 NAS 正式資料夾。
