import { inspectShares } from './sharing-sync.mjs';
import { folderIcon } from './location.mjs';
const $ = id => document.getElementById(id);
const bytes = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));
const b64 = value => btoa(String.fromCharCode(...new Uint8Array(value)));
export async function sealEnrollment(keyInfo, email, username, password, cryptoAPI = crypto) {
  const key = await cryptoAPI.subtle.importKey('spki', bytes(keyInfo.publicKey), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const aes = await cryptoAPI.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = cryptoAPI.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify({ email, challenge: keyInfo.challenge, username, password }));
  try {
    const ciphertext = await cryptoAPI.subtle.encrypt({ name: 'AES-GCM', iv,
      additionalData: new TextEncoder().encode(email + '\0' + keyInfo.challenge) }, aes, plain);
    const wrappedKey = await cryptoAPI.subtle.encrypt('RSA-OAEP', key, await cryptoAPI.subtle.exportKey('raw', aes));
    return { challenge: keyInfo.challenge, iv: b64(iv), wrappedKey: b64(wrappedKey), ciphertext: b64(ciphertext) };
  } finally { plain.fill(0); }
}
export function portalControls({ api, run, context, open, refreshNas, currentFolder, onFoldersChanged = async () => {} }) {
  let folders = [], unavailable = [], selected = null, retry = null, dirty = false;
  const message = value => { $('managedStatus').textContent = value; };
  function reset() {
    folders = []; unavailable = []; selected = null; retry = null; dirty = false;
    $('managedFolders').replaceChildren(); $('managedMembers').replaceChildren(); $('managedDetails').hidden = true;
    $('enrollForm').reset(); $('enrollPanel').hidden = true; $('nativeControls').hidden = true;
  }
  async function load(signal) {
    const { epoch } = context(); message('正在同步 NAS 資料夾狀態…');
    const result = await api('/v1/managed-folders', 'GET', undefined, signal);
    if (signal.aborted || context().epoch !== epoch) return;
    const checked = await inspectShares(api, result.folders, signal);
    if (signal.aborted || context().epoch !== epoch) return;
    folders = checked.folders; unavailable = checked.unavailable; dirty = false;
    if (!folders.some(folder => folder.id === selected)) selected = null;
    render();
    message(checked.unconfirmed ? 'NAS 暫時無法完整確認，保留原分享設定；稍後會再同步。' :
      unavailable.length ? '已同步；'+unavailable.length+' 個已刪除、移動或暫時無法存取的資料夾已收起。' : '已與 NAS 同步。');
    await onFoldersChanged(folders, signal);
  }
  function render() {
    const { session } = context(); if (!session) return;
    $('linkNas').hidden = session.role === 'assistant';
    $('managedFolders').replaceChildren();
    for (const folder of folders) {
      const card = document.createElement('div'); card.className = 'managed-folder' + (selected === folder.id ? ' active' : '');
      const button = document.createElement('button'); button.className = 'managed-open'; button.append(folderIcon());
      const title = document.createElement('strong'); title.textContent = folder.name; button.append(title);
      button.onclick = () => run(async signal => { selected = folder.id; render(); await open(folder, signal); }); card.append(button);
      const footer = document.createElement('div'); footer.className = 'managed-footer';
      const rights = document.createElement('span'); rights.className = 'rights-label';
      rights.textContent = folder.availability === 'unconfirmed' ? '尚待確認，點選可重試' : folder.canShare ? '我管理的資料夾' : folder.permissions.upload ? '可查看・下載・上傳' : '可查看・下載'; footer.append(rights);
      if (folder.canShare && folder.availability !== 'unconfirmed') {
        const share = document.createElement('button'); share.textContent = '設定權限';
        share.setAttribute('aria-label', '設定「' + folder.name + '」的小家長權限');
        share.onclick = () => { selected = folder.id; render(); $('managedDetails').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }; footer.append(share);
      }
      card.append(footer); $('managedFolders').append(card);
    }
    if (!folders.length) {
      const note = document.createElement('p'); note.className = 'managed-empty';
      note.textContent = unavailable.length ? '目前沒有可開啟的分享資料夾，可稍後更新清單重新確認。' : session.role === 'assistant' ? '目前沒有老師分享給你的資料夾。' : '開啟 NAS 資料夾後，按「新增與分享資料夾」即可開始設定。'; $('managedFolders').append(note);
    }
    if (unavailable.length) {
      const details = document.createElement('details'); details.className = 'managed-empty';
      const summary = document.createElement('summary'); summary.textContent = unavailable.length+' 個暫時無法開啟的資料夾';
      const note = document.createElement('p'); note.textContent = unavailable.map(folder=>folder.name).join('、')+'。目前未確認可存取，分享設定仍保留；按更新清單可重新確認。';
      details.append(summary,note); $('managedFolders').append(details);
    }
    const folder = folders.find(f => f.id === selected && f.canShare && f.availability !== 'unconfirmed');
    $('managedDetails').hidden = !folder; $('managedMembers').replaceChildren();
    if (!folder) return;
    $('managedTitle').textContent = folder.name;
    const members = new Map(session.assistants.map(m => [m.email, m]));
    for (const email of Object.keys(folder.grants)) if (!members.has(email)) members.set(email, { email, displayName: email, removed: true });
    if (!members.size) $('managedMembers').textContent = '請先在入口「我的小幫手」新增所屬的小家長。';
    for (const member of members.values()) {
      const row = document.createElement('div'); row.className = 'row';
      const title = document.createElement('strong'); title.textContent = member.displayName + (member.removed ? '（已停用或不再隸屬）' : '');
      const granted = folder.grants[member.email]?.read === true;
      const uploadLabel = document.createElement('label'), upload = document.createElement('input');
      upload.type = 'checkbox'; upload.checked = folder.grants[member.email]?.upload === true;
      upload.disabled = !!member.removed; upload.onchange = () => { dirty = true; }; upload.setAttribute('aria-label',member.displayName+' 允許上傳'); uploadLabel.append(upload,'允許上傳');
      const save = document.createElement('button'); save.textContent = granted ? '儲存權限' : '授權查看／下載'; save.disabled = !!member.removed;
      const payload = { folderId: folder.id, version: folder.version, email: member.email };
      save.onclick = () => run(async signal => { await api('/v1/managed-shares', 'PUT', { ...payload, rights: { read: true, upload: upload.checked, delete: false } }, signal);
        message('已授權「' + member.displayName + '」查看／下載' + (upload.checked ? '及上傳。' : '。')); await load(signal); });
      const revoke = document.createElement('button'); revoke.textContent = '取消授權'; revoke.disabled = !granted;
      revoke.onclick = () => run(async signal => { await api('/v1/managed-shares', 'DELETE', payload, signal); message('已取消授權。'); await load(signal); });
      row.append(title, uploadLabel, save, revoke); $('managedMembers').append(row);
    }
  }
  function navigation() {
    const { session } = context(), folder = currentFolder();
    $('nativeControls').hidden = !session || session.role === 'assistant' || !folder || !!folder.workspaceId;
  }
  async function manage(mode, name) {
    const folder = currentFolder(); if (!folder || folder.workspaceId) return;
    const key = JSON.stringify([mode, folder.id, name]);
    if (!retry || retry.key !== key) retry = { key, id: crypto.randomUUID() };
    await run(async signal => {
      const result = await api('/v1/managed-folders', 'POST', { requestId: retry.id, mode, folderId: folder.id, name }, signal);
      retry = null; selected = result.folder.id; message(mode === 'create_folder' ? '資料夾已在 NAS 建立，尚未分享給任何人。' : '已加入分享管理，尚未分享給任何人。');
      $('nativeCreate').reset(); await load(signal);
      if (mode === 'create_folder') await refreshNas(signal);
    });
  }
  $('nativeCreate').onsubmit = event => { event.preventDefault(); return manage('create_folder', event.currentTarget.elements.name.value.trim().normalize('NFC')); };
  $('bindFolder').onclick = () => { const folder = currentFolder(); if (folder) return manage('bind_folder', folder.name); };
  $('managedRefresh').onclick = () => run(load);
  $('linkNas').onclick = () => { $('enrollPanel').hidden = !$('enrollPanel').hidden; $('enrollForm').reset(); };
  $('enrollForm').onsubmit = event => {
    event.preventDefault(); const form = event.currentTarget;
    const username = form.elements.username.value.trim(), password = form.elements.password.value, replace = form.elements.replace.checked;
    form.elements.password.value = '';
    run(async signal => {
      const { session, epoch } = context();
      message('正在確認 NAS 帳號，請稍候…');
      const key = await api('/v1/nas-enrollment-key', 'POST', {}, signal);
      const envelope = await sealEnrollment(key, session.email, username, password);
      if (signal.aborted || epoch !== context().epoch) return;
      const result = await api('/v1/nas-enroll', 'POST', { ...envelope, replace }, signal);
      if (signal.aborted || epoch !== context().epoch) return;
      form.reset(); $('enrollPanel').hidden = true;
      message('綁定完成，可讀取 ' + result.readableFolders + ' 個 NAS 資料夾。之後直接用 Google 登入即可。'); await refreshNas(signal, true); await load(signal);
    });
  };
  return { load, reset, navigation, canAutoSync: () => !dirty };
}
