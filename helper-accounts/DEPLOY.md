# 先部署未啟用的登入後端

這一步只準備新服務，不會切換任何人的登入方式，也不會替同學設定密碼。既有 Google 帳號、學生／表單／NAS 資料不變。

目前代理瀏覽器無法開啟 Google Cloud 主控台（回傳 403）。因此這一步需由具備專案權限的管理者，在自己的 Google Cloud Shell 執行，不需分享登入憑證、服務帳戶私鑰或 Firebase token。

## 操作

開啟 Google Cloud 主控台的 Cloud Shell，先確認選的是 `must-resource-center-portal` 專案。下載本分支後：

```bash
git clone --single-branch --branch test/helper-password-accounts-20261231 https://github.com/f00931must-hash/must-resource-center.git must-helper-login-pilot
cd must-helper-login-pilot
bash helper-accounts/deploy-disabled.sh --plan
```

確認畫面列出的專案為 `must-resource-center-portal`、新服務為 `must-helper-accounts` 後，執行：

```bash
bash helper-accounts/deploy-disabled.sh --deploy-disabled
```

程式最後顯示 `INACTIVE_BACKEND_URL=https://...run.app`。只需提供這個公開網址即可，不要提供密碼、權杖或金鑰。

若雲端要求付費帳戶、缺少 IAM 權限、API 啟用失敗或建置失敗，停在該步並提供錯誤訊息；不變更其他服務、付費設定或使用 Owner/Editor 權限來繞過。

## 此步驟會建立的資源與權限

- 新 Cloud Run 服務 `must-helper-accounts`，位於 `asia-east1`；最多一個執行個體、閒置零個，建置／執行可能有雲端費用。
- 獨立 runtime service account `must-helper-credentials`，以及 build service account `must-helper-build`。
- 自訂 runtime IAM 角色：只含 Auth 使用者讀取、建立與更新，以及本程式所需 Firestore 文件／交易權限。沒有 Auth 設定、使用者刪除、私鑰或 token 簽署權限。
- Firestore IAM 仍是資料庫層級，不是集合層級；程式本身限制只讀 portalUsers、只寫登入綁定／操作鎖。此界線不可宣稱是 IAM 的集合隔離。
- build service account 使用官方 `roles/run.builder`，不授予 Owner/Editor。
- HTTP 服務可公開呼叫，但帳號 API 開關為 false；之後啟用時，每個業務 API 仍會驗證 Firebase token、老師身分及歸屬。公開 `/healthz` 只回報服務名稱與是否啟用。
- 不部署 Firestore 規則、不開啟 Firebase Email/Password、不改入口設定、不觸碰其他 AI／NAS Worker 服務。
- 若同名 Cloud Run 服務已存在，腳本停止，避免直接覆蓋。

## 後續試用

先確認新服務的 `/healthz` 顯示 `enabled:false`。接著只接入隔離試用入口，選定一個專用小幫手測試帳號，完成 Google 原 UID／provider 保留、密碼登入、首次改密碼、老師重設、停用及 NAS 授權測試，才評估正式發布。

各子系統分屬不同 Firebase 專案，仍須逐套完成登入銜接。新後端上線不代表所有子系統已改好。不可提前全面切換或大量重設帳號。
