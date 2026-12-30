export const API_ORIGIN = 'https://must-nas-storage-access-test.f00931-must.workers.dev';
const messages = {
  sign_in_required: '請先用 Google 登入。', invalid_token: '登入已失效，請重新登入。',
  identity_service_unavailable: '後端暫時無法驗證 Google 登入，請稍後再試；不需要更改帳號或金鑰。',
  nas_not_configured: 'NAS 原有資料夾尚未完成連線設定；下方不會用空清單代替連線狀態。',
  nas_membership_incomplete: '此小家長帳號缺少授權識別，請先由入口管理者確認帳號設定。',
  nas_delete_not_enabled: '目前尚未開放刪除檔案權限。',
  nas_upload_busy: '目前上傳數量已滿，請稍後重試。',
  nas_upload_storage: 'NAS 私有暫存區無法寫入，請由管理者確認可用空間。',
  nas_upload_expired: '上傳工作已逾時或服務已重啟，請重新選檔上傳。',
  nas_upload_integrity: '上傳內容比對不符，未確認完成；請重新上傳。',
  nas_upload_incomplete: '檔案尚未傳送完整，未提供下載。',
  uploads_not_enabled: '上傳功能尚未開放，目前可授權查看與下載。',
  nas_enrollment_expired: '綁定操作已逾時，請重新送出。',
  nas_enrollment_invalid: 'NAS 綁定資料無法驗證，請確認帳號與密碼後重新送出。',
  nas_already_linked: '已有 NAS 綁定；若要更新，請勾選「更新已有的綁定」。',
  nas_shared_folder_unavailable: '分享的 NAS 資料夾已移動、重建或帳號已更新，請由老師重新加入分享管理。',
  nas_name_exists: 'NAS 已有相同名稱，請改用另一個名稱；既有資料夾不會被覆蓋。',
  nas_not_connected: 'NAS 唯讀清單服務尚未連線。',
  nas_account_not_linked: '此 Google 帳號尚未在 NAS 本機綁定 NAS 帳號。',
  nas_assistant_not_enabled: 'NAS 原有資料夾目前先供老師驗證；小家長分享尚未啟用。',
  nas_access_denied: 'NAS 帳號無權讀取指定的共用資料夾。',
  nas_unavailable: '無法讀取 NAS，請確認本機帳號與加密 SMB 連線。',
  nas_timeout: 'NAS 查詢逾時，請稍後重新整理。',
  nas_busy: 'NAS 清單查詢中，請稍後重新整理。',
  nas_folder_limit: 'NAS 資料夾數量超過本次測試上限，未顯示不完整的清單。',
  nas_invalid_reply: 'NAS 清單回覆格式有誤，已停止顯示。',
  nas_reader_update_required: 'NAS 清單已連線；請由管理者更新 nas_catalog_reader.py 並重啟容器一次，以啟用最新功能；不必為每個檔案或老師重複更新。',
  nas_handle_expired: '資料夾連結已過期或服務已重啟，請回到 NAS 首頁重新開啟。',
  nas_invalid_handle: '資料夾連結無法使用，請回到 NAS 首頁重新開啟。',
  nas_invalid_request: 'NAS 操作參數有誤，請重新開啟資料夾。',
  nas_entry_limit: '此資料夾超過 1,000 個項目，本測試版暫不開啟。',
  nas_directory_changed: '資料夾內容已變更，請重新整理後再翻頁。',
  nas_file_changed: '下載期間檔案已變更，已停止下載；請重新整理資料夾後再試。',
  nas_download_limit: '此測試版每個下載檔案最多 25 MiB。',
  portal_access_denied: '此帳號尚未啟用入口權限，或已停用。', version_conflict: '設定已被其他操作更新，請重新整理後再設定。',
  invalid_share_target_or_rights: '無法授權：請確認小家長仍屬於您、已啟用且帳號資料完整。',
  duplicate_folder_name: '已有相同名稱的資料夾。', folder_limit: '測試空間已達 100 個資料夾上限。',
  share_limit: '每個測試資料夾最多分享給 20 位小家長。', invalid_folder_name: '資料夾名稱不符合規定。',
  access_denied: '此帳號沒有這項操作權限。', folder_not_found: '找不到資料夾，或無權管理。'
};
export class ApiError extends Error {
  constructor(status, code) { super(messages[code] || '服務目前無法使用，請稍後再試。'); this.status = status; this.code = code; }
}
export function apiClient(tokenProvider, transport = fetch) {
  return async (path, method = 'GET', payload, signal) => {
    if (!['/v1/session', '/v1/folders', '/v1/shares', '/v1/nas-folders', '/v1/nas-entries', '/v1/nas-file-chunk', '/v1/nas-enrollment-key', '/v1/nas-enroll', '/v1/managed-folders', '/v1/managed-shares', '/v1/managed-open', '/v1/nas-upload-start', '/v1/nas-upload-chunk', '/v1/nas-upload-finish', '/v1/nas-upload-abort'].includes(path)) throw new Error('Unsupported endpoint');
    const token = await tokenProvider();
    const response = await transport(API_ORIGIN + path, { method, signal, credentials: 'omit',
      redirect: 'error', cache: 'no-store', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: payload === undefined ? undefined : JSON.stringify(payload) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new ApiError(response.status, data.error);
    return data;
  };
}
