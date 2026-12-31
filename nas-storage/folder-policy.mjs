// Server-side policy core. Caller must supply verified identity and current,
// authoritative portalUsers / folder records. This module does not verify tokens.
const roles = new Set(['teacher', 'admin', 'assistant']);
const rights = new Set(['read', 'upload', 'delete']);
const validEmail = value => typeof value === 'string' && /^[^\s@]+@[^\s@]+$/.test(value) && value === value.toLowerCase();
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
const timestamp = value => typeof value?.toMillis === 'function' ? value.toMillis() : value;
export function principal(identity, record) {
  if (!identity?.uid || !validEmail(identity.email) ||
      !(identity.emailVerified === true || (identity.passwordAuthorized === true && record?.role === 'assistant')) ||
      record?.email !== identity.email || record.enabled !== true || !roles.has(record.role)) return null;
  if (record.role === 'assistant' && !validEmail(record.ownerEmail)) return null;
  return Object.freeze({ uid: identity.uid, email: identity.email, role: record.role,
    ownerEmail: record.role === 'assistant' ? record.ownerEmail : identity.email,
    membershipRevision: typeof record.revision === 'string' ? record.revision : null,
    membershipVersion: timestamp(record.createdAt) });
}
export function isOwner(actor, folder) {
  return !!actor && actor.role !== 'assistant' && validId(folder?.id) &&
    folder.ownerEmail === actor.email && folder.scope === 'personal';
}
export function mayCreateFolder(actor) {
  return !!actor && (actor.role === 'teacher' || actor.role === 'admin');
}
export function mayAccess(actor, folder, action) {
  if (!actor || !validId(folder?.id) || folder.scope !== 'personal' || !rights.has(action)) return false;
  if (isOwner(actor, folder)) return true;
  if (actor.role !== 'assistant' || actor.ownerEmail !== folder.ownerEmail) return false;
  const grant = Object.hasOwn(folder.grants || {}, actor.email) ? folder.grants[actor.email] : null;
  // Bind grants to the current membership incarnation, so re-creating the same
  // email account cannot silently revive a deleted membership's old grants.
  if (!Number.isFinite(actor.membershipVersion) || !grant ||
      grant.membershipVersion !== actor.membershipVersion || grant.read !== true) return false;
  return grant[action] === true;
}
export function grantFor(actor, folder, targetEmail, targetRecord, requested) {
  if (!isOwner(actor, folder)) throw new Error('只有資料夾擁有老師可以設定分享。');
  if (!validEmail(targetEmail) || targetRecord?.email !== targetEmail ||
      targetRecord.enabled !== true || targetRecord.role !== 'assistant' ||
      targetRecord.ownerEmail !== actor.email) throw new Error('只能授權目前所屬且啟用的小家長。');
  const version = timestamp(targetRecord.createdAt);
  if (!Number.isFinite(version)) throw new Error('此帳號缺少建立時間，需先由管理者補齊授權識別。');
  if (!requested || Object.keys(requested).some(key => !rights.has(key)) ||
      [...rights].some(key => requested[key] !== undefined && typeof requested[key] !== 'boolean') ||
      requested.read !== true) throw new Error('分享必須允許查看；上傳與刪除可另行設定。');
  return Object.freeze({ read: true, upload: requested.upload === true,
    delete: requested.delete === true, membershipVersion: version });
}
export function folderName(value) {
  if (typeof value !== 'string') throw new Error('請輸入資料夾名稱。');
  const name = value.trim().normalize('NFC');
  if (!name || name.length > 80 || /[\\/\u0000-\u001f\u007f]/.test(name) || name === '.' || name === '..')
    throw new Error('資料夾名稱限 1–80 字，不可包含斜線或控制字元。');
  return name;
}

