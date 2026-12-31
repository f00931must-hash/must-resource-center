經費附件 NAS 接線更新包（目前網頁切換維持關閉）

本次不需要 Google Cloud Shell、不需要新的金鑰或憑證。
不刪除 GitHub 原檔、NAS uploads 或已分類附件，不修改核銷金額、紀錄或老師權限。
119 份檔案報告已核對：110 份對應經費紀錄；9 份保留在待確認歸屬。

一、放入獨立附件服務
將整個 budget-files-service 資料夾複製到 NAS：
資源教室NAS底加／系統附件存放區／budget-files-service
不要覆蓋 helper-login，也不要把這個程式資料夾放進「經費系統附件」。

二、更新原有 NAS 連線程式
先將 NAS「系統附件存放區／nas-test／nas_catalog_reader.py」複製留作備份。
用本包根目錄的 nas_catalog_reader.py 覆蓋該檔案。
此更新只加入經費附件轉送，原本帳號綁定、登入及檔案交換設定保留。

三、重新接上容器網路（順序重要）
1. Container Station 停止 resource-helper-auth。
2. 重新啟動 resource-nas-agent-auto。
3. 應用程式 resource-helper-login → 上方「編輯」下拉 →「重新建立」。
   沿用畫面內原有 YAML，不刪除應用程式、不刪除儲存空間或磁碟區。
   HELPER_PASSWORD_ENABLED 應維持原本的 true，憑證不用重設。
此步是讓登入容器跟上重新啟動後的 NAS 網路環境。

四、建立獨立附件容器
Container Station → 應用程式 → 建立，名稱填 resource-budget-files。
貼入本包 compose-budget-files.yaml 的完整內容。
若 NAS 實際分享路徑不同，請先確認路徑；create_host_path=false 會阻止誤建空資料夾。
此服務使用 node:24-bookworm-slim，不開放 NAS 主機對外連接埠。
它只掛載程式資料夾與經費附件資料夾，不掛載小幫手登入憑證磁碟區。
首次啟動需要安裝既有 Node 相依套件；完成後「記錄」會顯示 budget_files_ready。

五、檢查連線，先不切換
經費系統按 Ctrl+F5，以管理員 Google 登入。
「使用紀錄」→「檢查 NAS 附件連線」。
預期顯示：NAS 已連線：119 份舊附件，其中 110 份已對應，測試單據已讀取並核對。
將結果告知後，再啟用網頁端 NAS 儲存切換。

在切換啟用之前：
新附件仍使用原本附件庫；既有附件連結維持原樣。
即使容器已啟動，也不會自動把所有連結切過去。

啟用後的命名：日期_用途$金額.pdf；分次核銷使用明細金額。
例如 2026-11-25_雜支－卡牌及免洗餐具等$999.pdf。
既有 119 份檔案這次維持原名及已分類路徑，不再重複搬移或改名。
新檔同名時自動加序號，保留電腦原檔名稱於服務索引。

若失敗：先保留畫面和容器記錄，不刪除舊資料或重建憑證。
