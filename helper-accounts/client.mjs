import { signInWithEmailAndPassword, signOut, reauthenticateWithPopup, GoogleAuthProvider, setPersistence, browserLocalPersistence } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import { helperAccounts } from './config.mjs';

const messages = {
  helper_service_unavailable: 'NAS 帳號服務尚未連線，原本 Google 登入仍可使用。',
  helper_reader_update_required: 'NAS 連線程式尚未更新，尚不能設定帳號服務。',
  helper_credentials_not_configured: '請先完成 NAS 帳號服務的一次性憑證設定。',
  root_google_reauthentication_required: '請先重新驗證管理員 Google 帳號，再設定 NAS 憑證。',
  teacher_google_reauthentication_required: '請先重新驗證老師的 Google 帳號，再設定密碼。',
  not_your_helper: '只能管理自己名下、啟用中的小幫手。',
  account_unavailable: '帳號尚未啟用或歸屬已變更，請洽個管老師。',
  password_already_configured: '已設定過密碼，請改用重設密碼。',
  password_not_configured: '尚未設定密碼，請先啟用帳號密碼登入。',
  account_busy: '帳號正在處理中，請稍後再試。',
  password_policy: '密碼需為 6～128 個字元。',
  membership_changed: '歸屬或帳號狀態已變更，請重新確認。'
};
export function helperUi({ auth, toast }) {
  const transportReady = helperAccounts.apiBase === 'https://must-nas-storage-access-test.f00931-must.workers.dev/helper';
  const configured = helperAccounts.enabled && transportReady;
  async function api(path, data = {}) {
    if (!transportReady) throw new Error('小幫手帳號服務尚未設定，原本的 Google 登入仍可使用。');
    const token = await auth.currentUser?.getIdToken();
    if (!token) throw new Error('請先登入。');
    const response = await fetch(helperAccounts.apiBase + '/v1/' + path, {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(data), cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(15000)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.ok !== true) {
      const error = new Error(messages[result.error] || '帳號服務暫時無法使用，請稍後重試。');
      error.code = result.error; throw error;
    }
    return result;
  }
  function element(tag, text, className) {
    const node = document.createElement(tag); if (text) node.textContent = text; if (className) node.className = className; return node;
  }
  function field(form, label, type, autocomplete) {
    const wrap = element('label', label, 'helper-field'), input = document.createElement('input');
    input.type = type; input.required = true; input.autocomplete = autocomplete; wrap.append(input); form.append(wrap); return input;
  }
  function loginPanel() {
    const host = document.getElementById('loginPage');
    const section = element('section', '', 'helper-login-panel');
    section.append(element('h3', '小家長／幫手登入'));
    section.append(element('p', '使用老師已啟用的電子郵件帳號與平台密碼。既有 Google 帳號仍可使用上方按鈕。'));
    const form = element('form'), email = field(form, '登入帳號（電子郵件）', 'email', 'username');
    const password = field(form, '平台密碼', 'password', 'current-password');
    const button = element('button', '小家長／幫手登入', 'btn primary'); button.type = 'submit'; button.disabled = !configured;
    const status = element('p', configured ? '公共電腦使用完畢請登出；忘記密碼請洽自己的個管老師。' : '帳號密碼登入準備中，目前請繼續使用 Google 登入。');
    status.setAttribute('role', 'status');
    form.append(button, status); section.append(form); host.append(section);
    form.onsubmit = async event => {
      event.preventDefault(); if (!configured || button.disabled) return;
      button.disabled = true; status.textContent = '登入中…';
      try {
        await setPersistence(auth, browserLocalPersistence);
        await signInWithEmailAndPassword(auth, email.value.trim().toLowerCase(), password.value);
      } catch { status.textContent = '登入未完成。請確認帳號密碼及老師是否已啟用；忘記密碼請洽老師。'; }
      finally { password.value = ''; button.disabled = !configured; }
    };
  }
  function passwordDialog(email) {
    const dialog = document.createElement('dialog'); dialog.className = 'helper-password-dialog';
    const form = element('form'), title = element('h3', '設定小幫手登入密碼');
    form.append(title, element('p', '帳號：' + email), element('p', '只變更平台密碼，保留原 Google 帳號、資料及授權。'));
    const password = field(form, '臨時密碼（至少 6 個字元）', 'password', 'new-password'); password.minLength = 6; password.maxLength = 128;
    const show = element('button', '顯示／隱藏密碼', 'btn ghost'); show.type = 'button'; show.onclick = () => { password.type = password.type === 'password' ? 'text' : 'password'; };
    const status = element('p', configured ? '同學首次用密碼登入後，需自行更換密碼。老師之後可以重設，不能查看私人密碼。' : '後端尚未啟用，尚不能變更密碼。'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    const verify = element('button', '重新驗證我的 Google 帳號', 'btn ghost'); verify.type = 'button'; verify.disabled = !configured;
    verify.onclick = async () => { verify.disabled = true; try { await reauthenticateWithPopup(auth.currentUser, new GoogleAuthProvider()); status.textContent = '已驗證，請輸入至少 6 碼臨時密碼，再按「設定臨時密碼」。'; } catch { status.textContent = '驗證未完成，未變更密碼。'; } finally { verify.disabled = !configured; } };
    const save = element('button', '設定臨時密碼', 'btn primary'); save.type = 'submit'; save.disabled = !configured;
    const cancel = element('button', '關閉', 'btn ghost'); cancel.type = 'button';
    const close = () => { password.value = ''; dialog.close(); dialog.remove(); };
    cancel.onclick = close; dialog.addEventListener('cancel', close);
    form.append(show, status, verify, save, cancel); dialog.append(form); document.body.append(dialog); dialog.showModal();
    form.onsubmit = async event => {
      event.preventDefault(); if (save.disabled) return;
      save.disabled = true; cancel.disabled = true; verify.disabled = true; status.textContent = '正在設定臨時密碼，請稍候…';
      try {
        const current = await api('status', { email });
        await api(current.configured ? 'reset' : 'enable', { email, password: password.value });
        password.value = ''; password.disabled = true; status.textContent = '設定成功：臨時密碼已儲存。請關閉此視窗，再登出管理員，用這個小幫手帳號測試登入。'; toast('臨時密碼設定成功。'); save.hidden = true; show.hidden = true; verify.hidden = true;
      } catch (error) { status.textContent = error.message; toast('未完成密碼設定：' + error.message); save.disabled = false; }
      finally { cancel.disabled = false; verify.disabled = !configured; }
    };
  }
  async function validatePasswordLogin(user) {
    const token = await user.getIdTokenResult();
    if (!['password', 'custom'].includes(token.signInProvider)) return;
    try {
      const state = await api('session');
      if (state.resetRequired) {
        const dialog = document.createElement('dialog'); dialog.className = 'helper-password-dialog';
        const form = element('form'); form.append(element('h3', '請設定自己的新密碼'));
        const first = field(form, '新密碼（至少 6 個字元）', 'password', 'new-password'); first.minLength = 6; first.maxLength = 128;
        const second = field(form, '再次輸入新密碼', 'password', 'new-password');
        const status = element('p'); status.setAttribute('role', 'status');
        const save = element('button', '儲存新密碼', 'btn primary'); save.type = 'submit';
        const cancel = element('button', '登出', 'btn ghost'); cancel.type = 'button'; form.append(status, save, cancel);
        dialog.append(form); document.body.append(dialog); dialog.showModal();
        await new Promise((resolve, reject) => {
          const close = () => { first.value = second.value = ''; dialog.close(); dialog.remove(); };
          cancel.onclick = () => { close(); reject(new Error('已登出，未變更密碼。')); };
          dialog.addEventListener('cancel', event => { event.preventDefault(); cancel.click(); });
          form.onsubmit = async event => {
            event.preventDefault(); if (save.disabled) return;
            if (first.value !== second.value) { status.textContent = '兩次密碼不一致。'; return; }
            save.disabled = cancel.disabled = true;
            try { await api('change-password', { password: first.value }); close(); resolve(); }
            catch (error) { status.textContent = error.message; save.disabled = cancel.disabled = false; }
          };
        });
        await signOut(auth); return { signedOut: true, message: '密碼已更新，請用新密碼重新登入。' };
      }
    } catch (error) { await signOut(auth); return { signedOut: true, message: error.message || '登入未完成，請稍後再試。' }; }
  }
  async function configureBackend(file) {
    if (!file || file.size > 16384) throw new Error('請選擇服務帳戶 JSON 憑證檔（最多 16 KiB）。');
    const value = JSON.parse(await file.text());
    if (value.type !== 'service_account' || value.project_id !== 'must-resource-center-portal' || value.client_email !== 'must-helper-credentials@must-resource-center-portal.iam.gserviceaccount.com') throw new Error('這不是此功能專用的入口服務帳戶憑證。');
    const pending = await api('setup-key');
    if (pending.configured) throw new Error('NAS 已設定憑證，這次不會覆蓋。');
    const decode = text => Uint8Array.from(atob(text), value => value.charCodeAt(0));
    const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
    const rsa = await crypto.subtle.importKey('spki', decode(pending.publicKey), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['wrapKey']);
    const aes = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const email = auth.currentUser.email.toLowerCase();
    const aad = new TextEncoder().encode(JSON.stringify({ challenge: pending.challenge, email, purpose: 'helper-account-credentials' }));
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, aes, new TextEncoder().encode(JSON.stringify(value)));
    const wrappedKey = await crypto.subtle.wrapKey('raw', aes, rsa, 'RSA-OAEP');
    return api('setup-credentials', { challenge: pending.challenge, wrappedKey: encode(wrappedKey), iv: encode(iv), ciphertext: encode(ciphertext), replace: false });
  }
  return { loginPanel, passwordDialog, validatePasswordLogin, configureBackend, backendHealth: () => api('health') };
}
