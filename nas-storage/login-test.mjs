import { sendUpload } from './native-upload.mjs';
import { portalControls } from './portal-controls.mjs?v=20261230-sync1';
import { locationModel, renderCrumbs, folderIcon, visibleSize } from './location.mjs';
import { getApps, initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import { getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signOut } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import { firebaseConfig } from '../firebase-config.js';
import { apiClient } from './api-client.mjs';
import { collectDownload } from './native-download.mjs';
const app = getApps().find(app => app.options.projectId === firebaseConfig.projectId) || initializeApp(firebaseConfig);
const auth = getAuth(app), $ = id => document.getElementById(id);
let session = null, epoch = 0, busy = false, initializing = true, cancel;
let nasTrail = [], nasShare = '', folderReady = false, transfer, uploadTransfer;
const status = (message, error = false) => { $('status').textContent = message; $('status').dataset.error = String(error); };
const api = apiClient(async () => {
  const user = auth.currentUser; if (!user) throw new Error('請先登入。');
  const token = await user.getIdToken();
  if (auth.currentUser?.uid !== user.uid) throw new Error('登入帳號已變更。');
  return token;
});
const managed = portalControls({ api, run: action => nativeRun(action), context: () => ({ session, epoch }),
  currentFolder: () => folderReady ? nasTrail.at(-1) : null,
  onFoldersChanged: async (folders, signal) => {
    const active = nasTrail.at(-1)?.workspaceId;
    if (active && !folders.some(folder => folder.id === active)) {
      $('uploadForm').reset(); $('uploadPanel').open = false;
      await loadNas(signal);
    }
  },
  refreshNas: (signal, home = false) => home ? loadNas(signal) : nasTrail.length ? loadEntries(signal) : loadNas(signal),
  open: async (folder, signal) => {
    const snapshot = epoch;
    const result = await api('/v1/managed-open', 'POST', { workspaceId: folder.id }, signal);
    if (signal.aborted || snapshot !== epoch) return;
    nasTrail = [{ id: result.folderId, name: result.name, workspaceId: folder.id, canUpload: folder.permissions.upload }];
    await loadEntries(signal);
  }
});
function clear() {
  managed.reset(); session = null; nasTrail = []; nasShare = ''; folderReady = false;
  transfer?.abort(); uploadTransfer?.abort(); $('cancelDownload').hidden = true; $('cancelUpload').hidden = true;
  $('workspace').hidden = true; $('workspace').disabled = true; $('signedOut').hidden = false;
  $('nasFolders').replaceChildren(); $('nasPages').replaceChildren(); $('nasCrumbs').replaceChildren();
  $('uploadForm').reset(); $('uploadStatus').textContent = ''; $('uploadPanel').hidden = true;
  $('uploadPanel').open = false; $('nativeControls').open = false;
  $('nasPath').textContent = ''; $('currentFolderTitle').textContent = '我的 NAS';
  for (const id of ['uploadTarget','createTarget','shareTarget']) $(id).textContent = '';
}
function nativeNavigation(state = folderReady ? 'ready' : 'loading') {
  const model = locationModel(nasShare, nasTrail, session?.role), current = nasTrail.at(-1);
  managed.navigation();
  const canUpload = folderReady && current && (current.workspaceId ? current.canUpload === true : session?.role !== 'assistant');
  const canManage = folderReady && current && !current.workspaceId && session?.role !== 'assistant';
  $('uploadPanel').hidden = !canUpload; $('openUpload').hidden = !canUpload;
  $('nativeControls').hidden = !canManage; $('openCreate').hidden = !canManage;
  $('currentFolderTitle').textContent = model.title; $('nasPath').textContent = model.path;
  $('locationScope').textContent = model.scope; $('locationNote').hidden = !model.shared || !nasTrail.length;
  $('locationState').textContent = state === 'ready' ? '目前開啟的位置' : state === 'error' ? '此位置尚未載入成功' : '正在開啟…';
  $('upFolder').textContent = model.parentLabel === '上一層' ? '↑ 上一層' : '← '+model.parentLabel;
  $('upFolder').disabled = !nasTrail.length;
  for (const id of ['uploadTarget','createTarget']) $(id).textContent = model.path;
  $('shareTarget').textContent = '分享範圍：'+(current?.name || model.title);
  renderCrumbs($('nasCrumbs'), model, index => nativeRun(signal => {
    if (index < 0) return loadNas(signal);
    nasTrail = nasTrail.slice(0,index+1); return loadEntries(signal);
  }));
}
async function nativeRun(action) {
  if (busy || !session) return;
  const snapshot = epoch; busy = true; $('workspace').disabled = true; status('');
  try { await action(cancel.signal,snapshot); }
  catch(error) {
    if(snapshot !== epoch) return;
    const message = error.name === 'AbortError' ? '操作已取消。' : error.message || 'NAS 操作失敗。';
    $('nasStatus').textContent = message; status(message,true);
    if(error.status === 401 || error.code === 'portal_access_denied') { clear(); status(message,true); }
  } finally { if(snapshot === epoch) { busy = false; $('workspace').disabled = !session; } }
}
function empty(title, note) {
  const item=document.createElement('div');item.className='empty-state';item.setAttribute('role','listitem');
  const icon=document.createElement('div');icon.className='empty-icon';icon.textContent='▱';icon.setAttribute('aria-hidden','true');
  const heading=document.createElement('strong');heading.textContent=title;
  const text=document.createElement('p');text.textContent=note;item.append(icon,heading,text);$('nasFolders').append(item);
}
function entryRow(entry, folder) {
  const item=document.createElement('div');item.className='file-row';item.setAttribute('role','listitem');
  const name=document.createElement('div');name.className='file-name';name.append(folderIcon(entry.kind));
  const text=document.createElement('div');text.style.minWidth='0';
  const button=document.createElement('button');button.className='name-button';button.textContent=entry.name;
  const description=document.createElement('div');description.className='entry-description';
  description.textContent=entry.kind==='folder'?'資料夾':visibleSize(entry.size)+' · 檔案';
  const open = () => nativeRun(signal=>{nasTrail.push({id:entry.id,name:entry.name,...(folder.workspaceId?{workspaceId:folder.workspaceId,canUpload:folder.canUpload}:{})});return loadEntries(signal);});
  const download = () => nativeRun((signal,snapshot)=>downloadNative(entry,signal,snapshot));
  button.onclick=entry.kind==='folder'?open:download;button.disabled=entry.kind==='file'&&!entry.downloadable;
  text.append(button,description);name.append(text);
  const modified=document.createElement('span');modified.className='file-meta';modified.textContent=new Date(entry.modified).toLocaleDateString('zh-TW');
  const size=document.createElement('span');size.className='file-size';size.textContent=entry.kind==='folder'?'—':visibleSize(entry.size);
  const action=document.createElement('button');action.className='download-button';action.textContent=entry.kind==='folder'?'開啟':'下載';
  action.onclick=entry.kind==='folder'?open:download;action.disabled=entry.kind==='file'&&!entry.downloadable;
  if(action.disabled){action.textContent='超過上限';action.title='單檔下載最多 25 MiB';}
  item.append(name,modified,size,action);return item;
}
async function loadEntries(signal,offset=0,version=null,snapshot=epoch) {
  const folder=nasTrail.at(-1);if(!folder)return loadNas(signal,snapshot);
  folderReady=false;$('nasFolders').replaceChildren();$('nasPages').replaceChildren();$('listColumns').hidden=true;
  $('nasFolders').className='file-list';nativeNavigation('loading');$('nasStatus').textContent='正在讀取資料夾…';
  try {
    const result=await api('/v1/nas-entries','POST',{folderId:folder.id,offset,version,...(folder.workspaceId?{workspaceId:folder.workspaceId}:{})},signal);
    if(snapshot!==epoch||signal.aborted)return;
    nasShare=result.share;folderReady=true;nativeNavigation('ready');$('listColumns').hidden=!result.entries.length;
    $('nasStatus').textContent=result.entries.length?'顯示第 '+(offset+1)+'–'+(offset+result.entries.length)+' 項':'此資料夾目前是空的。';
    if(!result.entries.length)empty('這個資料夾還沒有檔案',folder.workspaceId&&!folder.canUpload?'老師加入檔案後，就會顯示在這裡。':'可使用上方「上傳檔案」加入工作檔案。');
    result.entries.forEach(entry=>$('nasFolders').append(entryRow(entry,folder)));
    for(const[label,next]of [['上一頁',offset?offset-100:null],['下一頁',result.nextOffset]]){
      if(next===null)continue;const button=document.createElement('button');button.textContent=label;
      button.onclick=()=>nativeRun(signal=>loadEntries(signal,next,next?result.version:null));$('nasPages').append(button);
    }
  } catch(error){if(snapshot===epoch&&!signal.aborted){folderReady=false;nativeNavigation('error');}throw error;}
}
async function loadNas(signal,snapshot=epoch) {
  nasTrail=[];folderReady=false;$('nativeSection').hidden=false;$('nasPages').replaceChildren();$('nasFolders').replaceChildren();$('listColumns').hidden=true;
  $('uploadPanel').open=false;$('nativeControls').open=false;
  nativeNavigation('loading');
  if(session?.role==='assistant'){
    $('nasFolders').className='file-list';nativeNavigation('ready');$('nasStatus').textContent='從分享空間選擇老師授權的資料夾。';
    empty('從分享空間開始','點選「資料夾分享空間」中的資料夾，即可查看檔案。');return;
  }
  $('nasStatus').textContent='正在連線 NAS…';$('nasFolders').className='folder-grid';
  try {
    const result=await api('/v1/nas-folders','GET',undefined,signal);if(snapshot!==epoch||signal.aborted)return;
    nasShare=result.share;nativeNavigation('ready');$('nasStatus').textContent='選擇要開啟的資料夾 · '+result.folders.length+' 個可讀取資料夾';
    for(const folder of result.folders){
      const item=document.createElement('button');item.className='root-folder';item.setAttribute('role','listitem');item.append(folderIcon());
      const text=document.createElement('span'),title=document.createElement('strong'),note=document.createElement('small');title.textContent=folder.name;
      note.textContent=result.browseEnabled?'開啟資料夾':'請由管理者更新 NAS 程式';text.append(title,note);item.append(text);item.disabled=!result.browseEnabled;
      item.onclick=()=>nativeRun(signal=>{nasTrail=[{id:folder.id,name:folder.name}];return loadEntries(signal);});$('nasFolders').append(item);
    }
    if(!result.folders.length){$('nasFolders').className='file-list';empty('目前沒有可讀取的資料夾','可先確認 NAS 帳號設定及存取權限。');}
  } catch(error){if(snapshot===epoch&&!signal.aborted){nativeNavigation('error');$('nasStatus').textContent=error.message;status(error.message,true);} }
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
  $('login').disabled = true; $('loginLarge').disabled = true;
  status('正在開啟 Google 登入視窗…');
  signInWithPopup(auth, new GoogleAuthProvider())
    .catch(error => status(loginMessages[error?.code] || 'Google 登入未完成，請重新整理後再試。'))
    .finally(() => { $('login').disabled = false; $('loginLarge').disabled = false; });
};
$('logout').onclick = () => signOut(auth);
$('refreshNas').onclick = () => nativeRun(signal => nasTrail.length ? loadEntries(signal) : loadNas(signal));
$('cancelDownload').onclick = () => transfer?.abort();

$('loginLarge').onclick=()=>$('login').click();
$('openUpload').onclick=()=>{$('uploadPanel').open=true;$('uploadPanel').scrollIntoView({behavior:'smooth',block:'nearest'});$('uploadFile').focus();};
$('openCreate').onclick=()=>{$('nativeControls').open=true;$('nativeControls').scrollIntoView({behavior:'smooth',block:'nearest'});$('nativeCreate').elements.name.focus();};
$('upFolder').onclick=()=>nativeRun(signal=>{if(nasTrail.length>1){nasTrail=nasTrail.slice(0,-1);return loadEntries(signal);}return loadNas(signal);});
if(location.hostname.endsWith('github.io')){
  document.querySelectorAll('[data-portal-link]').forEach(link=>{link.href='../';});
  $('releaseLabel').textContent='檔案與協作';
}
onAuthStateChanged(auth,async user=>{
  const snapshot=++epoch;initializing=true;cancel?.abort();cancel=new AbortController();busy=false;clear();
  $('login').disabled=false;$('loginLarge').disabled=false;$('login').hidden=!!user;$('logout').hidden=!user;
  $('account').textContent=user?.email||'尚未登入';$('accountName').textContent=user?.displayName||'歡迎使用';$('avatar').textContent=(user?.displayName||'師').slice(0,1);
  if(!user){initializing=false;status('');return;}
  status('正在確認入口權限…');
  try{
    const next=await api('/v1/session','GET',undefined,cancel.signal);if(snapshot!==epoch)return;
    session=next;$('workspace').hidden=false;$('signedOut').hidden=true;$('accountName').textContent=next.displayName||user.displayName||'老師';
    $('accountSettings').hidden=next.role==='assistant';await managed.load(cancel.signal);if(snapshot!==epoch)return;
    $('workspace').disabled=false;status('');await loadNas(cancel.signal,snapshot);
  }catch(error){if(snapshot===epoch&&error.name!=='AbortError')status(error.message||'目前無法讀取儲存空間。',true);}
  finally { if (snapshot === epoch) initializing = false; }
});

let lastAutomaticSync = 0;
function refreshSharesAutomatically() {
  if (!session || busy || initializing || document.visibilityState !== 'visible' || !managed.canAutoSync() ||
      document.activeElement?.closest('form') || Date.now() - lastAutomaticSync < 5000) return;
  lastAutomaticSync = Date.now();
  nativeRun(signal => managed.load(signal));
}
window.addEventListener('focus', refreshSharesAutomatically);
document.addEventListener('visibilitychange', refreshSharesAutomatically);
setInterval(refreshSharesAutomatically, 60000);
