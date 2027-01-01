公告與活動：新附件上傳到 NAS（準備階段）

這次不需要更新 Python，也不用重新建立登入或經費容器。

1. 將 site-files-service 整個資料夾放到「系統附件存放區」。
2. 將 public-files-service 合併到現有同名資料夾，取代同名檔案；保留原有其他檔案。
3. 在 Container Station 只重新啟動 resource-public-files 容器（畫面上的應用程式可能叫 compose-public-files）。
4. 建立新的應用程式 resource-site-files，貼上 compose-site-files.yaml 的完整內容。
5. 初次會安裝依賴套件，需等日誌出現「Announcement/activity upload service ready on loopback 18084」。
6. 在公告或活動後台按 Ctrl+F5，於附件區按「檢查 NAS 上傳連線」。
   成功後回報畫面，再切換正式上傳。

不用重新設定 Google 登入、小幫手登入或任何憑證。不要刪除既有容器資料卷。
需要檢查容器時，可在 resource-public-files 的 /bin/sh 執行：
node -e "fetch('http://127.0.0.1:18084/healthz').then(r=>r.text()).then(console.log).catch(e=>console.error(e.message))"
這只證明程式存活；後台的登入權限檢查仍須通過才可啟用。

檔案位置：
系統附件存放區/公告系統附件/附件或圖片/日期_標題_原檔名_識別碼.副檔名
系統附件存放區/活動系統附件/附件或圖片/日期_標題_原檔名_識別碼.副檔名

採用與原公開 GitHub 附件庫相同的公開網址方式：完成上傳後即能透過獨立網址讀取。
此服務僅用於公告、活動公開附件，不接收經費或行政文書的私密附件。
上傳者須通過對應系統的 Firebase 身分與即時人員權限檢查；小幫手由既有登入授權控制。
私有索引與暫存放在獨立 NAS Docker 資料卷，不使用或掛載服務帳戶憑證。

支援單檔 20 MB，逐段上傳、核對雜湊，再發布檔案。不同檔案不覆蓋同名原檔。
表單與學生資料維持原有儲存方式。新上傳開關目前關閉；舊附件與既有上傳照常使用。
從表單移除新 NAS 附件時只移除連結，NAS 原檔保留，避免誤刪；日後再整理未使用檔案。
