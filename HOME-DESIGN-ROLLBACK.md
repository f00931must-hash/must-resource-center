# 2026-12-09 行政平台首頁版型

改版前備份：backup/before-home-redesign-20261209
原始提交：c645a91a4e15929171ed2efe39586e4411f89149

改動範圍：首頁與入口外觀、卡片呈現；移除大型歡迎區。保留原 canUse 權限篩選、動態系統名稱／描述／網址與所有帳號操作。停止載入檔案交換模組，原程式和 Google Drive 檔案都保留，沒有刪除資料或取消既有 Google 授權。

還原方式：建立修復分支，將 index.html、app.js、portal-sensitive-access.js 回復到上述備份分支的版本，再透過 PR 發布 main，即可恢復原版型及檔案交換入口。新增的 portal-home-design.css、portal-home-cards.mjs 可保留未載入或一併移除。

若之後 main 又有其他更新，不要直接整個重設到備份；只回復這次版型改動，避免覆蓋後續修正。這次沒有改 Firestore 規則、Firebase 設定、系統資料、子系統或 Worker。
