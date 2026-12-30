export const API_ORIGIN = 'https://must-nas-storage-access-test.f00931-must.workers.dev';
const messages = {
  sign_in_required: '請先用 Google 登入。', invalid_token: '登入已失效，請重新登入。',
  identity_service_unavailable: '後端暫時無法驗證 Google 登入，請稍後再試；不需要更改帳號或金鑰。',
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
    if (!['/v1/session', '/v1/folders', '/v1/shares'].includes(path)) throw new Error('Unsupported endpoint');
    const token = await tokenProvider();
    const response = await transport(API_ORIGIN + path, { method, signal, credentials: 'omit',
      redirect: 'error', cache: 'no-store', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: payload === undefined ? undefined : JSON.stringify(payload) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new ApiError(response.status, data.error);
    return data;
  };
}
