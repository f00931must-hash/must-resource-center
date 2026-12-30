# NAS 原有資料夾：接線歷程

最新階段：使用者已確認瀏覽與下載正常；本輪加入實體建立、分享與網頁綁定，請先看 [PORTAL_CONTROLS_SETUP.md](./PORTAL_CONTROLS_SETUP.md)。以下記錄保留供追溯，其「尚未開放」及手動 enroll 說明屬於較早階段。


## 已完成的實機接線與本輪更新

使用者已看到 NAS 原有資料夾清單，前一輪本機 enroll 回傳 9 個可讀資料夾。原先核心 SMB 常駐程式停用加密，使用者在 QTS 取消該加速選項後，SMB 3.1.1 的加密支援從 False 變為 True；另以小寫 f00931 完成本機綁定。NAS 帳號仍保留輸入大小寫，不替其他帳號自動轉換。Cloudflare Production 原缺少 CATALOG_TOKEN，已由使用者新增為 Secret，之後清單成功顯示。金鑰值、NAS 密碼不記錄在此。

本輪新增原有資料夾導覽、100 項分頁、檔案大小與修改時間、128 KiB 分段下載及取消下載。每檔最多 25 MiB；每次列目錄與每段下載都重新驗證 Google／入口角色及 NAS 原生帳號權限。下載前後比對 inode、大小及時間資訊的版本，變更就停止；這是版本一致性檢查，不宣稱做了整個原檔的內容雜湊驗證。

只使用 NAS 端簽發且綁定帳號的短效不透明 ID，網站不能提交 NAS 路徑。祖先目錄持有唯讀且拒絕寫入／重新命名的短期 SMB handle，拒絕 reparse point、DFS 及 Windows 路徑別名。每次請求使用獨立帳號 session，完成後關閉。目錄若被其他寫入 handle 占用，可能暫時無法讀取，請稍後再試。

本輪 38 項 Node／workerd 測試、18 項 Python 假 SMB 測試及前端語法／DOM ID 檢查通過；尚待 NAS 更新程式後的人工作業驗證。未對實際老師或學生檔案執行下載測試。建立／上傳／刪除／委派原資料夾仍未啟用；下方分享操作測試只管理獨立 metadata，不會改 NAS ACL。

### 更新 NAS 端與驗收

1. 下載部署後的 /nas-setup/nas_catalog_reader.py，覆蓋原 nas-test 中的同名程式；檔名必須是 .py。nas_catalog_start.py、requirements-catalog.txt 與 /config 具名儲存空間不變，不必重新輸入金鑰或 NAS 帳密。
2. 重啟現有 resource-nas-agent-auto（不是重新建立）。確認最新記錄出現 Read-only NAS catalogue connected.，再重新整理測試網站。
3. 新程式透過 X-Nas-Catalog-Protocol: 2 宣告支援導覽／下載。舊程式仍可列原清單，網站會提示更新並停用開啟按鈕；後端拒絕向舊程式派送新操作，避免斷線。
4. 點原有資料夾、返回麵包屑、翻頁，使用先前的合成測試檔驗證下載。確認下載大小與內容後，再進入建立與委派階段。
5. 連結在 NAS 程式記憶體中保留 15 分鐘，重啟／逾時後須回 NAS 首頁重新開啟。每目錄最多掃描 1,000 個項目，超過時顯示限制，不呈現假完整清單。
6. 回退可用 backup/nas-before-browse-download-20261230；恢復前一版 NAS reader 與網站測試分支。保留 /config 與既有檔案；不刪老師資料。正式入口 main 仍不變。

2026-12-30。這版把「Google 登入後的測試資料夾」與「NAS 原有資料夾」分開顯示。程式與假資料測試已完成；**尚未取得 NAS 本機連線及真人清單驗證結果**。

## 本次實機設定進度與診斷更新

- 使用者選擇沿用 resource-nas-agent-auto；後續說明中的另建容器是原提案，實機已改為重新建立現有測試容器，不同時跑舊合成檔主程序。
- QNAP 的「編輯」只提供一般／網路／資源；調整命令或儲存空間需用下拉「重新建立」，不是「直接重新建立」。原 /data 保留，新增 nas-catalog-private → /config。
- 已將下載時誤加的 .py.txt 改回 .py；套件安裝成功。公開下載現在帶 Content-Disposition，保留正確副檔名。
- 使用者實機輸出 CONFIG_MOUNT: True、SMB_PORT: OK，證明 /config 掛載及內網 445 TCP 可達；不代表帳號驗證、SMB3 加密、共享名稱或資料夾 ACL 已成功。
- 首次 enroll 顯示合併的 setup failed，未取得成功保存證據。新版新增 Step 1/3 設定格式、Step 2/3 加密 SMB 登入與列目錄、Step 3/3 保存本機設定；失敗只輸出固定錯誤碼、步驟、例外類型及數字狀態，不輸出原始例外文字、檔案路徑或憑證。
- 更新 nas_catalog_reader.py 後以既有「執行 → /bin/sh」互動 shell 重跑 enroll；直接「連接終端機」分頁因主程序未開 -i/-t 不可用。不要為此更改主程序或重新建立容器。
- 新增錯誤隔離與保密測試，Python 共 10 項通過；網站/API 共 32 項通過。仍需由本機隱藏輸入金鑰與密碼，尚未完成真實 NAS 目錄清單驗證。

## 已確認範圍

使用者提供的 QNAP 畫面顯示 NAS 本機帳號名稱大小寫為 F00931；共用資料夾「資源教室NAS底加」預覽為讀取／寫入，Container、Public 為禁止存取。這只證明畫面所示的共用資料夾層級，不能代替子資料夾有效權限驗證。

本版不掛載整個 NAS 檔案系統，也不使用容器 root 的檔案權限代表老師。唯讀 agent 以綁定 NAS 帳號透過原生 SMB3 加密與簽署連線，逐一以 FILE_LIST_DIRECTORY 開啟根目錄下的子資料夾。被拒絕的子資料夾不回傳，且跳過 reparse point／symlink／DFS。只回傳資料夾名稱與不透明 ID，不讀取檔案內容。

第一版只列「資源教室NAS底加」下一層，最多 100 個可讀資料夾；掃描超過 1000 個項目就停止，不假裝完整。網站不開放進入子層、下載、上傳、刪除或對原 NAS 資料夾設定分享。小家長不自動取得老師 NAS 的存取權；原資料夾的委派須後續接上明確授權與每次原生存取檢查。

## 為何還需 NAS 本機綁定

Google 登入不會自動變成 QNAP 本機帳號。管理者需在 NAS 本機把老師的 Google Email 與其 NAS 帳號綁定，先以該 NAS 帳號確認實際可讀範圍。本次不靠截圖硬編資料夾名，也不把分享權限放寬給所有入口使用者。

NAS 密碼只在本機 enroll 的隱藏輸入輸入，保存在新容器專用具名儲存空間內的 /config/.nas-catalog/config.json（目錄 0700、檔案 0600），不放入 nas-test 或老師共用資料夾。這是依作業系統存取控制保護的本機服務設定，**不是宣稱密碼已加密儲存**；NAS／容器管理者仍能存取。不可上傳此檔案到 GitHub、ChatGPT、Cloudflare 或交接文件。每次查詢建立獨立的該帳號 SMB session，完成後關閉，不共用不同帳號的 session。

CATALOG_TOKEN 是獨立的 NAS 清單 agent 連線金鑰；它不是 Google token、NAS 密碼，也不是原 PoC 的 AGENT_TOKEN／TEST_TOKEN。Google ID token 只送到 Worker；NAS 密碼只留在 NAS，均不傳到另一端。

## 1. 準備獨立連線金鑰

在 Windows PowerShell 用既有方式產生 32 個隨機位元組（64 個十六進位字元），只存剪貼簿：

```powershell
$b = New-Object byte[] 32; $r = [System.Security.Cryptography.RandomNumberGenerator]::Create(); $r.GetBytes($b); $r.Dispose(); (-join ($b | ForEach-Object { $_.ToString("x2") })) | Set-Clipboard
```

在 Cloudflare **must-nas-storage-access-test** → Settings → Runtime variables and secrets，新增類型 Secret、名稱 **CATALOG_TOKEN**，貼上產生的值並儲存／部署。保存在密碼管理器；同一個值稍後只在 NAS 本機隱藏輸入使用，不貼聊天。現有 Agent/Test token 不更動。

## 2. 下載程式至 NAS 的原 nas-test 資料夾

部署後的固定下載路徑（只有公開程式，沒有任何秘密設定）：

- https://must-nas-storage-access-test.f00931-must.workers.dev/nas-setup/nas_catalog_reader.py
- https://must-nas-storage-access-test.f00931-must.workers.dev/nas-setup/nas_catalog_start.py
- https://must-nas-storage-access-test.f00931-must.workers.dev/nas-setup/requirements-catalog.txt

放入既有「系統附件存放區/nas-test」。保留既有程式與所有老師資料；不要放到共用的老師檔案資料夾。

## 3. 建立獨立唯讀清單容器

保留 resource-nas-agent-auto，另建 **resource-nas-catalog-reader**，可以沿用已備份的 Python 映像檔。儲存空間設定兩項：

- 綁定原 nas-test → /data，選 **RO**，只讀取程式。
- 新增獨立具名儲存空間 **nas-catalog-private** → /config，選 **RW**，只存本機秘密設定；不要改成 File Station 共用資料夾。保留具名儲存空間才能在重建容器後繼續使用設定。

不增加 Container、Public 或其他 NAS 根目錄的掛載。實際 NAS 目錄查詢走 SMB，程式本身只讀。建立後先確認 /config 確實是獨立儲存空間，再執行 enroll。

主命令：

```text
python -u /data/nas_catalog_start.py serve
```

重啟策略除非停止；主程序不需要互動／TTY；不發布對外連接埠，不開特權模式。首次啟動只在這個新容器安裝固定 smbprotocol==1.18.0 與 websockets==15.0.1，之後版本吻合就跳過安裝。須能連上套件來源、NAS 內網 TCP 445，以及 Cloudflare WSS 443；不用對外開放 NAS TCP 445。

尚未 enroll 前會顯示「Catalogue connection unavailable; retrying.」，不是已完成 NAS 接線。不要為了讓訊息消失而停掉原 PoC。

## 4. 在新容器的連接終端機開 /bin/sh，執行本機綁定

```text
python /data/nas_catalog_reader.py enroll
```

初次依序輸入 CATALOG_TOKEN（隱藏）、NAS LAN IPv4（預設 10.0.14.34）、老師入口 Google Email、NAS username（依畫面 F00931）、該 NAS 帳號密碼（隱藏）。NAS 密碼不經聊天或 Worker；CATALOG_TOKEN 則僅保存在 Worker Secret 與本機設定。程式會拒絕沒有 TTY 或無法關閉密碼回顯的終端機，不退回可見密碼輸入。

工具會先嘗試加密 SMB 原生讀取，成功後才存本機設定。輸出 Binding saved locally 與資料夾數量才代表本機綁定成功；不顯示密碼或連線金鑰。多位老師可以重複 enroll；覆寫現有綁定要在本機明確輸入 REPLACE。不要把所有 Google 帳號都對應到 F00931，應逐一使用各人原有 NAS 帳號。

若 NAS 未啟用／不支援 SMB3 加密，此程式會失敗，不自動降成明文。需先確認 QNAP 現況再決定處理，不把 guest 或其他帳號權限放寬。

service 載入設定是在每次 WSS 連線時；enroll 完成或更新後，重新啟動**新容器**，勿重啟原 PoC。記錄 Read-only NAS catalogue connected. 後再到測試網站按「重新讀取 NAS」。這只代表橋接已連上，仍需確認網站列出的實際資料夾。

## 驗證與限制

- 本機：7 項 Python 測試通過，使用假 SMB adapter 驗證原生開目錄所需的唯讀權限、拒絕存取、reparse point、帳號分離、秘密檔案權限、未知操作不能觸發 NAS，以及拒絕不安全的密碼輸入。
- 網站／API：31 項測試通過，含真正 workerd WebSocket ↔ HTTP RPC、未連線回 503 而非空清單、入口驗證身分決定 subject、小家長拒絕，以及回覆只包含白名單欄位。
- 未實際連線本機 NAS；未確認 NAS SMB3 設定、真實目錄結果或各老師權限。不能把測試程式成功等同真實 NAS 已接通。
- SMB ACL 可能與 File Station 額外的應用程式限制不同；第一版以 Windows SMB 的原生讀取結果為準，並非完整匯入 QNAP 所有應用程式 ACL。
- 老師分享、更改 QNAP ACL、原有系統附件的讀寫尚未實作，不會因為本次 enroll 自動改變任何 NAS 權限。
- 回退：停止新 reader 容器／移除 CATALOG_TOKEN 即停用原有清單串接；本機秘密設定若要刪除，須由管理者另行決定。原 NAS 資料與測試檔案不刪除。

來源：https://github.com/jborean93/smbprotocol （SMB3 加密、簽署、skip_dfs 與帳號連線 API）。
