import { principal, mayCreateFolder, isOwner, mayAccess, grantFor, folderName } from './folder-policy.mjs';
const $ = id => document.getElementById(id);
const records = {
  teacher: { email: 'teacher@example.invalid', role: 'teacher', enabled: true, createdAt: 1 },
  helper1: { email: 'helper1@example.invalid', role: 'assistant', enabled: true, ownerEmail: 'teacher@example.invalid', createdAt: 2 },
  helper2: { email: 'helper2@example.invalid', role: 'assistant', enabled: true, ownerEmail: 'teacher@example.invalid', createdAt: 3 }
};
const labels = { helper1: '小家長甲', helper2: '小家長乙' };
const folders = [
  { id: 'demo_photos', name: '活動照片', ownerEmail: records.teacher.email, scope: 'personal', grants: {} },
  { id: 'demo_private', name: '老師個人整理', ownerEmail: records.teacher.email, scope: 'personal', grants: {} }
];
let selected = null;
const actor = () => { const r = records[$('identity').value]; return principal({ uid: r.email, email: r.email, emailVerified: true }, r); };
const status = text => { $('status').textContent = text; };
function render() {
  const p = actor(); $('createPanel').hidden = !mayCreateFolder(p);
  const visible = folders.filter(f => mayAccess(p, f, 'read'));
  if (!visible.some(f => f.id === selected)) selected = null;
  $('folders').replaceChildren();
  for (const f of visible) {
    const button = document.createElement('button'); button.className = 'folder' + (f.id === selected ? ' selected' : '');
    button.textContent = '📁 ' + f.name;
    const hint = document.createElement('small');
    hint.textContent = isOwner(p, f) ? `已分享 ${Object.keys(f.grants).length} 位小家長` : '老師已授權';
    button.append(hint); button.onclick = () => { selected = f.id; render(); }; $('folders').append(button);
  }
  if (!visible.length) $('folders').textContent = '目前沒有老師授權的資料夾。';
  const f = visible.find(f => f.id === selected); $('details').hidden = !f;
  if (!f) return;
  $('folderTitle').textContent = f.name;
  $('capabilities').textContent = '你的權限：' + [['read', '查看／下載'], ['upload', '上傳'], ['delete', '刪除檔案']].filter(([a]) => mayAccess(p, f, a)).map(([, label]) => label).join('、');
  $('sharing').hidden = !isOwner(p, f); $('members').replaceChildren();
  if (!isOwner(p, f)) return;
  for (const key of ['helper1', 'helper2']) {
    const member = records[key], grant = f.grants[member.email] || {};
    const row = document.createElement('div'); row.className = 'row';
    const title = document.createElement('strong'); title.textContent = labels[key]; row.append(title);
    const checks = {};
    for (const [name, text] of [['read', '查看'], ['upload', '上傳'], ['delete', '刪除檔案']]) {
      const label = document.createElement('label'), input = document.createElement('input');
      input.type = 'checkbox'; input.checked = grant[name] === true; input.setAttribute('aria-label', `${labels[key]} ${text}`);
      checks[name] = input; label.append(input, text); row.append(label);
    }
    checks.read.onchange = () => { if (!checks.read.checked) { checks.upload.checked = false; checks.delete.checked = false; } };
    for (const key of ['upload', 'delete']) checks[key].onchange = () => { if (checks[key].checked) checks.read.checked = true; };
    const save = document.createElement('button'); save.textContent = '儲存權限'; save.onclick = () => {
      try {
        if (!isOwner(actor(), f)) throw new Error('只有老師可以設定分享。');
        if (!checks.read.checked) delete f.grants[member.email];
        else f.grants[member.email] = grantFor(actor(), f, member.email, member, Object.fromEntries(Object.entries(checks).map(([key, input]) => [key, input.checked])));
        status(`${f.name}：已更新${labels[key]}的分享權限（預覽）。`); render();
      } catch (e) { status(e.message); }
    };
    const revoke = document.createElement('button'); revoke.textContent = '取消分享'; revoke.disabled = !grant.read;
    revoke.onclick = () => { if (!isOwner(actor(), f)) return; delete f.grants[member.email]; status(`已取消與${labels[key]}分享（預覽）。`); render(); };
    row.append(save, revoke); $('members').append(row);
  }
}
$('identity').onchange = () => { selected = null; status('已切換預覽身分。'); render(); };
$('create').onsubmit = e => {
  e.preventDefault();
  try {
    const p = actor(); if (!mayCreateFolder(p)) throw new Error('只有老師可以建立資料夾。');
    const input = e.currentTarget.elements.name, name = folderName(input.value);
    if (folders.some(f => f.ownerEmail === p.email && f.name === name)) throw new Error('已有相同名稱的資料夾。');
    const id = 'folder_' + crypto.randomUUID(); folders.push({ id, name, ownerEmail: p.email, scope: 'personal', grants: {} });
    selected = id; input.value = ''; status('資料夾已建立，尚未分享給任何人（預覽）。'); render();
  } catch (e) { status(e.message); }
};
render();
