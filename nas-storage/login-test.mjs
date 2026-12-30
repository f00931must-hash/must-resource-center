import { getApps, initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import { getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signOut } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import { firebaseConfig } from '../firebase-config.js';
import { apiClient } from './api-client.mjs';
const app = getApps().find(app => app.options.projectId === firebaseConfig.projectId) || initializeApp(firebaseConfig);
const auth = getAuth(app), $ = id => document.getElementById(id);
let session = null, folders = [], selected = null, epoch = 0, busy = false, cancel;
const status = message => { $('status').textContent = message; };
const api = apiClient(async () => {
  const user = auth.currentUser; if (!user) throw new Error('請先登入。');
  const token = await user.getIdToken();
  if (auth.currentUser?.uid !== user.uid) throw new Error('登入帳號已變更。');
  return token;
});
function clear() {
  session = null; folders = []; selected = null;
  $('workspace').hidden = true; $('workspace').disabled = true;
  $('folders').replaceChildren(); $('members').replaceChildren(); $('details').hidden = true;
  $('nasFolders').replaceChildren(); $('nasStatus').textContent = '尚未查詢 NAS。';
}
async function loadNas(signal, snapshot = epoch) {
  $('nasFolders').replaceChildren(); $('nasStatus').textContent = '正在確認 NAS 連線與資料夾權限…';
  try {
    const result = await api('/v1/nas-folders', 'GET', undefined, signal);
    if (snapshot !== epoch || signal.aborted) return;
    $('nasStatus').textContent = result.share + (result.folders.length ? '：已依 NAS 帳號讀取清單。' : '：目前沒有可讀的子資料夾。');
    for (const folder of result.folders) {
      const item = document.createElement('div'); item.className = 'folder'; item.textContent = '📁 ' + folder.name;
      const note = document.createElement('small'); note.textContent = '原有 NAS 資料夾 · 本階段僅列清單'; item.append(note); $('nasFolders').append(item);
    }
  } catch (error) {
    if (snapshot !== epoch || error.name === 'AbortError') return;
    $('nasStatus').textContent = error.message || 'NAS 清單無法讀取。';
    if (error.status === 401 || error.code === 'portal_access_denied') { clear(); status(error.message); }
  }
}
async function load(signal) { const result = await api('/v1/folders', 'GET', undefined, signal); return result.folders; }
async function run(action) {
  if (busy || !session) return;
  const snapshot = epoch; busy = true; $('workspace').disabled = true;
  try {
    await action(cancel.signal);
    if (epoch !== snapshot || !session) return;
    const result = await load(cancel.signal);
    if (epoch !== snapshot) return;
    folders = result; render();
  } catch (error) {
    if (epoch !== snapshot || error.name === 'AbortError') return;
    if (error.status === 401 || error.code === 'portal_access_denied') clear();
    status(error.message || '無法連線測試服務，請稍後再試。');
  } finally { if (epoch === snapshot) { busy = false; $('workspace').disabled = !session; } }
}
function render() {
  $('workspace').hidden = false; $('createPanel').hidden = !session.canCreate;
  if (!folders.some(folder => folder.id === selected)) selected = null;
  $('folders').replaceChildren();
  for (const folder of folders) {
    const button = document.createElement('button'); button.className = 'folder' + (folder.id === selected ? ' selected' : '');
    button.textContent = '📁 ' + folder.name;
    button.onclick = () => { selected = folder.id; render(); }; $('folders').append(button);
  }
  if (!folders.length) $('folders').textContent = session.canCreate ? '目前還沒有資料夾。' : '目前沒有老師授權給您的資料夾。';
  const folder = folders.find(folder => folder.id === selected); $('details').hidden = !folder;
  if (!folder) return;
  $('folderTitle').textContent = folder.name;
  $('capabilities').textContent = '你的權限：' + [['read', '查看／下載'], ['upload', '上傳'], ['delete', '刪除檔案']].filter(([key]) => folder.permissions[key]).map(([, text]) => text).join('、');
  $('sharing').hidden = !folder.canShare; $('members').replaceChildren();
  if (!folder.canShare) return;
  // Include stale grants so the teacher can revoke a removed helper as well.
  const members = new Map(session.assistants.map(member => [member.email, member]));
  for (const email of Object.keys(folder.grants)) if (!members.has(email)) members.set(email, { email, displayName: email, removed: true });
  if (!members.size) $('members').textContent = '請先在入口「我的小幫手」新增所屬的小家長。';
  for (const member of members.values()) {
    const grant = folder.grants[member.email] || {}, row = document.createElement('div'); row.className = 'row';
    const title = document.createElement('strong'); title.textContent = member.displayName + (member.removed ? '（已停用或不再隸屬）' : ''); row.append(title);
    const checks = {};
    for (const [key, text] of [['read', '查看'], ['upload', '上傳'], ['delete', '刪除檔案']]) {
      const label = document.createElement('label'), input = document.createElement('input'); input.type = 'checkbox';
      input.checked = grant[key] === true; input.disabled = member.removed === true;
      input.setAttribute('aria-label', member.displayName + ' ' + text); checks[key] = input; label.append(input, text); row.append(label);
    }
    checks.read.onchange = () => { if (!checks.read.checked) { checks.upload.checked = false; checks.delete.checked = false; } };
    for (const key of ['upload', 'delete']) checks[key].onchange = () => { if (checks[key].checked) checks.read.checked = true; };
    const payload = () => ({ folderId: folder.id, version: folder.version, email: member.email });
    const save = document.createElement('button'); save.textContent = '儲存權限'; save.disabled = member.removed === true;
    save.onclick = () => run(async signal => {
      await api('/v1/shares', checks.read.checked ? 'PUT' : 'DELETE', { ...payload(),
        ...(checks.read.checked ? { rights: Object.fromEntries(Object.entries(checks).map(([key, input]) => [key, input.checked])) } : {}) }, signal);
      status('分享設定已儲存。');
    });
    const revoke = document.createElement('button'); revoke.textContent = '取消分享'; revoke.disabled = !grant.read;
    revoke.onclick = () => run(async signal => { await api('/v1/shares', 'DELETE', payload(), signal); status('已取消分享。'); });
    row.append(save, revoke); $('members').append(row);
  }
}
const loginMessages = {
  'auth/unauthorized-domain': '此測試網址尚未加入 Firebase 授權網域。請由管理者在入口專案的 Authentication → Settings → Authorized domains 加入 must-nas-storage-access-test.f00931-must.workers.dev。',
  'auth/popup-blocked': '瀏覽器擋住 Google 登入視窗，請允許本站的彈出式視窗後再點登入。',
  'auth/popup-closed-by-user': '登入視窗已關閉，尚未完成登入。',
  'auth/cancelled-popup-request': '已有登入視窗開啟，請先完成該視窗的登入。',
  'auth/network-request-failed': '無法連上 Google 登入服務，請確認網路後再試。'
};
$('login').onclick = () => {
  if (auth.currentUser) return;
  // Start the popup within the click gesture. Initialization completes before
  // this button is enabled, so no readiness await can delay opening it.
  $('login').disabled = true;
  status('正在開啟 Google 登入視窗…');
  signInWithPopup(auth, new GoogleAuthProvider())
    .catch(error => status(loginMessages[error?.code] || 'Google 登入未完成，請重新整理後再試。'))
    .finally(() => { $('login').disabled = false; });
};
$('logout').onclick = () => signOut(auth);
$('refreshNas').onclick = () => run(signal => loadNas(signal));
$('refresh').onclick = () => run(async signal => { const next = await api('/v1/session', 'GET', undefined, signal); if (!signal.aborted) session = next; status('已更新。'); });
$('create').onsubmit = event => {
  event.preventDefault(); const input = event.currentTarget.elements.name, name = input.value;
  run(async signal => { const result = await api('/v1/folders', 'POST', { name }, signal);
    if (!signal.aborted) { selected = result.folder.id; input.value = ''; status('資料夾已建立，尚未分享給任何人。'); } });
};
onAuthStateChanged(auth, async user => {
  const snapshot = ++epoch; cancel?.abort(); cancel = new AbortController(); busy = false; clear();
  $('login').disabled = false;
  $('login').hidden = !!user; $('logout').hidden = !user; $('account').textContent = user?.email || '尚未登入';
  if (!user) { status('請用入口已開通的 Google 帳號登入。'); return; }
  status('正在確認入口權限…');
  try {
    const next = await api('/v1/session', 'GET', undefined, cancel.signal), items = await load(cancel.signal);
    if (epoch !== snapshot) return;
    session = next; folders = items; render(); $('workspace').disabled = false; status('已確認登入與資料夾權限。');
    await loadNas(cancel.signal, snapshot);
  } catch (error) { if (epoch === snapshot && error.name !== 'AbortError') status(error.message || '無法連線測試服務。'); }
});
