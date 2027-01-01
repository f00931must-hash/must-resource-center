公告與活動 NAS 唯讀附件服務（階段一）

本包只提供已從公開 GitHub 附件庫複製的 62 份檔案，尚未修改正式網站連結，也沒有啟用新附件上傳。
不包含經費、學生資料、憑證或登入金鑰。公告與活動附件掛載為唯讀；不掛載系統附件存放區整個目錄。

一、放置檔案
將本包 public-files-service 整個資料夾複製到 NAS：
/share/資源教室NAS底加/系統附件存放區/public-files-service
裡面應有 public-file-server.mjs 與 public-manifest.json。
將 nas_catalog_reader.py 複製到既有 nas-test 資料夾，取代同名程式檔。先備份原程式檔。
不要更動 nas-test 裡其他設定、helper-login、budget-files-service 或現有 Docker volumes。

二、更新容器（共用網路的容器需重新建立）
1. 在 Container Station 停止 resource-helper-auth、resource-budget-files。
2. 重新啟動 resource-nas-agent-auto，使新版 Python 程式生效。
3. 使用既有的 YAML 與原有 volumes 重新建立 resource-helper-login、resource-budget-files 應用程式。
   必須保留原本 volumes；不是刪除資料，也不用重新設定登入憑證。
4. 使用本包 compose-public-files.yaml 建立新應用程式 resource-public-files。
   若原應用程式提供「重新建立」功能，使用它保留設定。不要把重新啟動當作重新建立。

三、檢查
1. 在原 Python 容器 /bin/sh 執行：
python -c "from pathlib import Path; s=Path('/data/nas_catalog_reader.py').read_text(); print('public_reader_updated:', '/v1/public-file-' in s and '18083' in s)"
應顯示 public_reader_updated: True。
2. 在電腦使用 Chrome/Edge 開啟本包 public-nas-check.html，按開始檢查。
3. 成功後點公告與活動實際連結，確認預覽/下載；將結果告訴我。
4. 確認原登入與經費附件仍能使用。

目前只供舊公開附件讀取。網站切換、新上傳與早期網站附件會接著處理。
舊 GitHub 附件與儲存庫繼續保留，不要刪除。
