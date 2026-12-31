# 小家長／幫手帳號登入：NAS 整合草稿

功能開關預設關閉，尚未提供正式使用者使用。老師繼續 Google 登入；既有小幫手保留原 Google 身分及資料，在同一 UID 加上平台密碼。

## 架構

帳號服務在既有 NAS 的獨立 Node 容器執行，透過既有 Worker 與 NAS 連線傳送請求。Cloud Run 部署已停用，不需要為這個方案綁定雲端帳單或信用卡。Firebase 與 Worker 仍受既有方案配額限制。

NAS 私有磁碟保存專用服務憑證。憑證只可經一次性加密設定傳送，不可放進 Git、聊天或學生資料夾。子系統使用遠端 IAM 簽章，不另下載各專案私鑰。具體安裝步驟見 [NAS_SETUP.md](NAS_SETUP.md)。

## 身分與權限

老師只可替自己既有且啟用中的小幫手設定／重設臨時密碼；同學首次登入必須改密碼。老師可查看帳號及重設密碼，不能查看同學目前的私人密碼。

既有 Auth 帳號只更新密碼，保留 UID、Google provider 與個人欄位。各子系統依原有帳號電子郵件查找當地 UID，並重新檢查原有名單、歸屬及系統權限；不遷移或重建既有學生資料。沒有公開自行註冊入口。

接入範圍為服務紀錄、行政文書／ISP、學分、公告、活動、物品管理及 NAS。經費維持原有小幫手不可使用的設定。各系統保留原有資料授權範圍，不新增原先沒有的權限。

後端只寫入新登入綁定、鎖及短期登入工作階段集合，不修改原有業務資料、角色或 NAS 權限。子系統工作階段十分鐘到期，每三分鐘續期；續期重新檢查歸屬及權限。平台密碼登入最長四小時。公共電腦使用完畢仍須登出。

## 程式與狀態

- `server/server-nas.mjs`、`firebase-adapter.mjs`：NAS 服務與 Firebase 管理操作。
- `server/policy.mjs`、`broker.mjs`、`systems.mjs`：原身分保留、歸屬檢查與跨系統登入。
- `client.mjs`、`child-session.mjs`、`session-bridge.mjs`：登入、首次改密碼及子系統登入橋接。
- `feature-flags.json`：預設關閉；開關不能取代後端授權。
- `nas-compose.yaml`：獨立容器及私有磁碟，不掛載原 NAS 密碼設定。
- `deploy-disabled.sh`：舊 Cloud Run 安裝指令已停用。
- `server/server.mjs`：保留供舊模擬器整合測試使用，正式 NAS 使用 `server-nas.mjs`。

NAS 安裝、專用憑證、正式規則發布與實際跨系統試用仍待完成；不能提前開啟功能。程式測試不能代替正式環境 IAM 與手機端測試。

## 驗證

```sh
cd helper-accounts/server
npm test
npm run test:emulator
```

另在 `nas-storage/api` 執行 `npm test`，驗證既有 NAS Google 行為與共享邊界。模擬器只使用 demo 專案，不連線正式 Firebase 或 NAS。

## 停用

關閉新登入開關並保留 Google provider。不要刪除帳號、綁定或業務資料；Email/Password 仍開啟時，不可回退到缺少登入方式限制的舊規則。
