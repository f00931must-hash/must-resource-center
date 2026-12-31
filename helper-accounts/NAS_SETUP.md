# NAS 小幫手帳號服務：設定與驗收

狀態：隔離實作與測試中。密碼登入開關維持 false，正式登入尚未切換。Cloud Run 舊部署路線已停用，不要綁定信用卡或重跑舊部署指令。

## 邊界

老師仍以 Google 登入。既有小幫手加上平台密碼後沿用原入口 Auth UID；跨專案登入會依電子郵件找回各專案原 Auth UID，不改 Google provider、不重建名單、不搬移資料。每套系統都同時核對入口權限與該套系統現有的小幫手／歸屬資料，名單不一致時拒絕登入，不能自動補權限。

帳號管理後端在現有 NAS 執行。既有 Worker 與 NAS 的連線只增加一種受限 RPC，不開 NAS 對外連接埠。Firebase 維持原方案及免費額度限制；本流程不啟用付費計費。NAS 仍有既有設備／網路成本，免費服務額度用完可能暫停，不能宣稱無限免費。

## 1. NAS 服務

先確認 `resource-nas-agent-auto` 容器正常運作及名稱相同，不刪除或重建它。

將此分支 `helper-accounts/server` 的程式放到 NAS 一個新的程式資料夾。這裡只有公開程式，不要放服務帳戶憑證或任何同學密碼。

在 Container Station 建立新的 Compose 應用程式，使用 `nas-compose.yaml`。設定 `HELPER_SOURCE_DIR` 為這個 **server 程式資料夾的 NAS 絕對路徑**。例如 `/share/…/helper-auth-server`，實際路徑要以 NAS 顯示為準，不能沿用 Windows 磁碟代號。

新容器 `resource-helper-auth` 與既有 NAS agent 共用網路命名空間，僅監聽 `127.0.0.1:18081`，沒有 ports 映射；掛載公開程式唯讀、獨立 runtime volume 與獨立 private volume。它不掛載原 NAS 帳密 volume 或學生資料夾。首次啟動由官方 Node 映像安裝鎖定版本的正式依賴，後續相同依賴不重新下載。

本階段 `HELPER_PASSWORD_ENABLED=false` 保持不變。若既有 agent 被重啟、重建或更換名稱，需要重新檢查共用網路，不可直接猜容器 IP。若帳號容器自己的 healthz 成功、但 agent 連到 127.0.0.1:18081 被拒絕，保持 agent 運作，再於帳號應用程式「編輯 → 重新建立」套用原 YAML，重新加入目前的網路命名空間。

將更新版 `nas_catalog_reader.py` 覆蓋既有程式檔，再重啟 agent，並重新建立新帳號容器。只更新程式，不重跑 enroll、不變更既有 NAS 帳密綁定、不重建資料夾。此為全系統一次更新，不是每位老師／每個資料夾都要做。

## 2. 專用憑證

先審閱 `prepare-nas-credentials.sh --plan`。在原先已登入的 Cloud Shell 執行本分支腳本的 `--prepare` 模式，建立專用中央服務帳戶、各子專案最小必要存取／簽署權限，以及 **一份**中央 JSON key。

腳本不啟用 Cloud Run／Cloud Build／Artifact Registry，不連結計費，不建立同學帳號或設定密碼。若任何 API 要求計費或權限不足，腳本即停止；不要自行升級方案。IAM 的 Firestore 權限仍屬資料庫層級，程式只允許讀既有權限文件、寫新的登入狀態／操作鎖；這不等於 IAM 能限制集合。

中央 key 可為多套系統簽發登入，因此必須保密。子專案使用 IAM 簽署，不產生額外私鑰檔。從 Cloud Shell 私下下載 `PRIVATE_CREDENTIAL_FILE` 指定的 JSON，再以管理員 Google 登入試用頁，先重新驗證，選檔按「加密設定到 NAS」。檔案在瀏覽器加密後經既有通道送到 NAS；Worker 不收到明文私鑰。NAS 存於獨立 private volume，目錄 0700、檔案 0600。這是檔案權限保護，不是硬碟層級加密。

不要把 key 內容貼到聊天、GitHub、Library 或共用資料夾。設定成功只需回報 configured／enabled 狀態，不要提供檔案內容。

## 3. 規則與試用

先將本分支已測試的規則逐套發布；不修改任何既有權限文件或學生資料。入口的 Email/Password 僅在明確確認仍為原免費方案、規則已發布後啟用；子系統使用自訂登入憑證，不需要開啟各子專案的 Email/Password。

新登入目前預設關閉。只有完成 NAS 服務、權限／跨專案設定、規則發布並選定專用測試帳號，才設定 NAS `HELPER_PASSWORD_ENABLED=true` 與前端 enabled=true。不是看到介面就代表可正式使用。

## 驗收

- 老師 Google 登入、原小幫手 Google 登入保持正常。
- 既有小幫手新增平台密碼後，每個專案的原 UID、Google provider、姓名、歸屬、權限和資料不變。
- 入口、NAS、服務紀錄、行政文書、學分、公告、活動、物資管理依原授權逐套試用；未授權系統拒絕，不能看到其他老師的資料。
- 小幫手只輸入入口平台密碼，各系統新分頁接續登入；登出或換帳號時清除原小幫手工作階段。
- 老師只能替自己名下小幫手設定／重設臨時密碼；同學首次需改密碼，私人密碼不供老師查詢。
- 舊 Google 授權流程不依賴 NAS 帳號服務；新密碼登入及跨專案續期會依賴 NAS 可用性。
- 子系統登入憑證的存取狀態十分鐘到期，三分鐘續期；入口密碼身分最長四小時需重新登入。停用、歸屬變更或移除權限後拒絕續期；子系統自己的權限變更也會直接阻擋原工作階段。

只有全部驗收通過才全面切換。經費系統仍不開放小幫手，未新增任何經費或管理員權限。
