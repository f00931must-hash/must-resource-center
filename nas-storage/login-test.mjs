import { sendUpload } from './native-upload.mjs';
import { portalControls } from './portal-controls.mjs';
import { getApps, initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import { getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signOut } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import { firebaseConfig } from '../firebase-config.js';
import { apiClient } from './api-client.mjs';
import { collectDownload } from './native-download.mjs';
const app = getApps().find(app => app.options.projectId === firebaseConfig.projectId) || initializeApp(firebaseConfig);
const auth = getAuth(app), $ = id => document.getElementById(id);
let session = null, folders = [], selected = null, epoch = 0, busy = false, cancel;
let nasTrail = [], transfer, uploadTransfer;
const status = message => { $('status').textContent = message; };
const api = apiClient(async () => {
  const user = auth.currentUser; if (!user) throw new Error('請先登入。');
  const token = await user.getIdToken();
  if (auth.currentUser?.uid !== user.uid) throw new Error('登入帳號已變更。');
  return token;
});
const managed = portalControls({ api, run: action => nativeRun(action), context: () => ({ session, epoch }),
  currentFolder: () => nasTrail.at(-1),
  refreshNas: (signal, home = false) => home ? loadNas(signal) : nasTrail.length ? loadEntries(signal) : loadNas(signal),
  open: async (folder, signal) => {
    const result = await api('/v1/managed-open', 'POST', { workspaceId: folder.id }, signal);
    if (signal.aborted) return;
    $('nativeSection').hidden = false;
    nasTrail = [{ id: result.folderId, name: result.name, workspaceId: folder.id, canUpload: folder.permissions.upload }]; await loadEntries(signal);
  }
});
function clear() {
  managed.reset(); session = null; folders = []; selected = null;
  $('workspace').hidden = true; $('workspace').disabled = true;
  $('folders').replaceChildren(); $('members').replaceChildren(); $('details').hidden = true;
  $('nasFolders').replaceChildren(); $('nasStatus').textContent = '尚未查詢 NAS。';
  nasTrail = []; transfer?.abort(); uploadTransfer?.abort(); $('cancelDownload').hidden = true; $('cancelUpload').hidden = true; $('uploadPanel').hidden = true; $('uploadForm').reset(); $('uploadStatus').textContent = '';
  $('nasCrumbs').replaceChildren(); $('nasPages').replaceChildren();
}
function nativeNavigation() {
  managed.navigation();
  const current = nasTrail.at(-1); $('uploadPanel').hidden = !current || (current.workspaceId ? current.canUpload !== true : session?.role === 'assistant');
  $('nasCrumbs').replaceChildren();
  const home = document.createElement('button'); home.textContent = 'NAS 首頁';
  home.onclick = () => nativeRun(signal => loadNas(signal)); $('nasCrumbs').append(home);
  nasTrail.forEach((folder, index) => {
    const button = document.createElement('button'); button.textContent = folder.name;
    button.onclick = () => nativeRun(signal => { nasTrail = nasTrail.slice(0, index + 1); return loadEntries(signal); });
    $('nasCrumbs').append(button);
  });
}
async function nativeRun(action) {
  if (busy || !session) return;
  const snapshot = epoch; busy = true; $('workspace').disabled = true;
  try { await action(cancel.signal, snapshot); }
  catch (error) {
    if (snapshot !== epoch) return;
    $('nasStatus').textContent = error.name === 'AbortError' ? '操作已取消。' : error.message || 'NAS 操作失敗。';
    status($('nasStatus').textContent);
    if (error.status === 401 || error.code === 'portal_access_denied') { clear(); status(error.message); }
  } finally { if (snapshot === epoch) { busy = false; $('workspace').disabled = !session; } }
}
async function downloadNative(file, signal, snapshot) {
  transfer = new AbortController(); const current = transfer;
  const abort = () => current.abort(); signal.addEventListener('abort', abort, { once: true });
  $('cancelDownload').hidden = false;
  try {
    const workspaceId = nasTrail.at(-1)?.workspaceId;
    const scopedApi = workspaceId ? (path, method, payload, signal) => api(path, method, { ...payload, workspaceId }, signal) : api;
    const blob = await collectDownload(scopedApi, file, current.signal, percent => {
      if (epoch === snapshot) $('nasStatus').textContent = '正在下載「' + file.name + '」：' + percent + '%';
    });
    if (epoch !== snapshot || signal.aborted || current.signal.aborted) return;
    const url = URL.createObjectURL(blob), link = document.createElement('a');
    link.href = url; link.download = file.name; document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    $('nasStatus').textContent = '已送出「' + file.name + '」下載，請查看瀏覽器的下載項目。';
  } finally {
    signal.removeEventListener('abort', abort);
    if (transfer === current) { transfer = null; $('cancelDownload').hidden = true; }
  }
}
async function loadEntries(signal, offset = 0, version = null, snapshot = epoch) {
  const folder = nasTrail.at(-1); if (!folder) return loadNas(signal, snapshot);
  $('nasFolders').replaceChildren(); $('nasPages').replaceChildren(); nativeNavigation();
  $('nasStatus').textContent = '正在確認資料夾權限並讀取內容…';
  const result = await api('/v1/nas-entries', 'POST', { folderId: folder.id, offset, version, ...(folder.workspaceId ? { workspaceId: folder.workspaceId } : {}) }, signal);
  if (snapshot !== epoch || signal.aborted) return;
  $('nasStatus').textContent = result.entries.length ? '第 ' + (offset + 1) + '–' + (offset + result.entries.length) + ' 項' : '目前沒有可讀取的項目。';
  for (const entry of result.entries) {
    const item = document.createElement('div'); item.className = 'folder';
    const button = document.createElement('button'); button.textContent = (entry.kind === 'folder' ? '📁 ' : '下載：') + entry.name;
    if (entry.kind === 'folder') button.onclick = () => nativeRun(signal => { nasTrail.push({ id: entry.id, name: entry.name, ...(folder.workspaceId ? { workspaceId: folder.workspaceId, canUpload: folder.canUpload } : {}) }); return loadEntries(signal); });
    else {
      button.disabled = !entry.downloadable;
      button.onclick = () => nativeRun((signal, snapshot) => downloadNative(entry, signal, snapshot));
    }
    const note = document.createElement('small');
    note.textContent = (entry.kind === 'file' ? (entry.size / 1024).toLocaleString('zh-TW', { maximumFractionDigits: 1 }) + ' KiB · ' : '') +
      new Date(entry.modified).toLocaleString('zh-TW') + (entry.kind === 'file' && !entry.downloadable ? ' · 超過本次下載上限' : '');
    item.append(button, note); $('nasFolders').append(item);
  }
  for (const [label, next] of [['上一頁', offset ? offset - 100 : null], ['下一頁', result.nextOffset]]) {
    if (next === null) continue;
    const button = document.createElement('button'); button.textContent = label;
    button.onclick = () => nativeRun(signal => loadEntries(signal, next, next ? result.version : null)); $('nasPages').append(button);
  }
}
async function loadNas(signal, snapshot = epoch) {
  if (session?.role === 'assistant') { nasTrail = []; $('nativeSection').hidden = true; $('nasFolders').replaceChildren(); nativeNavigation(); return; }
  nasTrail = []; $('nasPages').replaceChildren(); nativeNavigation();
  $('nasFolders').replaceChildren(); $('nasStatus').textContent = '正在確認 NAS 連線與資料夾權限…';
  try {
    const result = await api('/v1/nas-folders', 'GET', undefined, signal);
    if (snapshot !== epoch || signal.aborted) return;
    $('nasStatus').textContent = result.share + (result.folders.length ? '：已依 NAS 帳號讀取清單。' : '：目前沒有可讀的子資料夾。') +
      (result.browseEnabled ? '' : ' 請更新 nas_catalog_reader.py 並重啟容器，才能開啟資料夾與下載。');
    for (const folder of result.folders) {
      const item = document.createElement('button'); item.className = 'folder'; item.textContent = '📁 ' + folder.name;
      item.disabled = !result.browseEnabled;
      item.onclick = () => nativeRun(signal => { nasTrail = [{ id: folder.id, name: folder.name }]; return loadEntries(signal); });
      const note = document.createElement('small'); note.textContent = result.browseEnabled ? '開啟資料夾' : '原有 NAS 資料夾 · 等待更新 NAS 程式'; item.append(note); $('nasFolders').append(item);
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
async function uploadNative(signal, snapshot) {
  const file = $('uploadFile').files[0], name = $('uploadName').value.trim().normalize('NFC'), folder = nasTrail.at(-1);
  if (!file || !folder) return;
  uploadTransfer = new AbortController(); const current = uploadTransfer;
  const abort = () => current.abort(); signal.addEventListener('abort',abort,{once:true});
  $('cancelUpload').hidden = false; $('cancelUpload').disabled = false;
  const scopedApi = (path,method,payload,abortSignal) => api(path,method,{ ...payload, ...(folder.workspaceId ? {workspaceId:folder.workspaceId} : {}) },abortSignal);
  try {
    const source = { size:file.size, folderId:folder.id, arrayBuffer:()=>file.arrayBuffer(), slice:(a,b)=>file.slice(a,b) };
    await sendUpload(scopedApi,source,name,current.signal,step=>{
      if (epoch !== snapshot) return;
      const message = step.phase === 'hash' ? '正在準備檔案…' : step.phase === 'commit' ? '正在存入 NAS 並讀回比對，請稍候…' : step.phase === 'complete' ? '上傳完成。' : '上傳中：'+step.percent+'%';
      $('uploadStatus').textContent = message; $('cancelUpload').disabled = step.phase === 'commit' || step.phase === 'complete';
    });
    if (epoch !== snapshot || signal.aborted) return;
    $('uploadForm').reset(); $('uploadStatus').textContent = '「'+name+'」已完成上傳及讀回比對。';
    await loadEntries(signal);
  } catch(error) {
    if (epoch === snapshot) $('uploadStatus').textContent = error.name === 'AbortError' ? '上傳已取消，暫存資料將釋放。' : error.message;
    throw error;
  } finally {
    signal.removeEventListener('abort',abort); if(uploadTransfer === current) { uploadTransfer = null; $('cancelUpload').hidden = true; }
  }
}
$('uploadFile').onchange = () => { $('uploadName').value = $('uploadFile').files[0]?.name || ''; };
$('uploadForm').onsubmit = event => { event.preventDefault(); nativeRun(uploadNative); };
$('cancelUpload').onclick = () => uploadTransfer?.abort();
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
$('refreshNas').onclick = () => nativeRun(signal => nasTrail.length ? loadEntries(signal) : loadNas(signal));
$('cancelDownload').onclick = () => transfer?.abort();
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
    session = next; folders = items; render(); $('nativeSection').hidden = session.role === 'assistant'; await managed.load(cancel.signal); if (snapshot !== epoch) return; $('workspace').disabled = false; status('已確認登入與資料夾權限。');
    await loadNas(cancel.signal, snapshot);
  } catch (error) { if (epoch === snapshot && error.name !== 'AbortError') status(error.message || '無法連線測試服務。'); }
});
