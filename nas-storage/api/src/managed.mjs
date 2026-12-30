import { mayAccess, grantFor } from '../../folder-policy.mjs';
import { fail } from './errors.mjs';
const idOK = value => typeof value === 'string' && /^f_[a-f0-9-]{36}$/.test(value);
const nativeOK = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function owned(actor, folder) {
  return actor.role !== 'assistant' && folder.ownerEmail === actor.email && folder.ownerUid === actor.uid &&
    Number.isFinite(actor.membershipVersion) && folder.ownerMembershipVersion === actor.membershipVersion;
}
function accessible(actor, folder, ownerVersion) {
  return folder.state === 'ready' && (owned(actor, folder) || (actor.role === 'assistant' &&
    folder.ownerMembershipVersion === ownerVersion && typeof actor.membershipRevision === 'string' &&
    folder.grants?.[actor.email]?.membershipRevision === actor.membershipRevision && mayAccess(actor, folder, 'read')));
}
function view(actor, folder) {
  return { id: folder.id, name: folder.name, version: folder.version, source: 'nas', state: folder.state,
    canShare: owned(actor, folder), permissions: { read: true, upload: owned(actor, folder) || (accessible(actor, folder, folder.ownerMembershipVersion) && mayAccess(actor, folder, 'upload')), delete: false },
    ...(owned(actor, folder) ? { grants: folder.grants } : {}) };
}
export async function managedCommand(storage, actor, input, target) {
  if (!actor) fail(403, 'access_denied');
  return storage.transaction(async tx => {
    const folders = await tx.get('managedFolders') || [];
    if (input.op === 'managed_list') return { folders: folders.filter(f => accessible(actor, f, input.ownerVersion)).map(f => view(actor, f)) };
    if (input.op === 'managed_prepare') {
      if (actor.role === 'assistant' || !Number.isFinite(actor.membershipVersion)) fail(403, 'access_denied');
      if (!idOK(input.folderId) || !nativeOK(input.parentId) || !['create_folder', 'bind_folder'].includes(input.mode)) fail(400, 'invalid_request');
      let folder = folders.find(f => f.id === input.folderId);
      if (folder) {
        if (!owned(actor, folder) || folder.parentId !== input.parentId || folder.name !== input.name || folder.mode !== input.mode) fail(409, 'version_conflict');
      } else {
        if (folders.length >= 100) fail(409, 'folder_limit');
        folder = { id: input.folderId, ownerEmail: actor.email, ownerUid: actor.uid, ownerMembershipVersion: actor.membershipVersion,
          scope: 'personal', nativeId: [...crypto.getRandomValues(new Uint8Array(32))].map(v => v.toString(16).padStart(2, '0')).join(''),
          parentId: input.parentId, mode: input.mode, name: input.name, state: 'pending', version: 1, grants: {} };
        folders.push(folder); await tx.put('managedFolders', folders);
      }
      return { nativeId: folder.nativeId, state: folder.state, folder: view(actor, folder) };
    }
    const folder = folders.find(f => f.id === input.folderId);
    if (!folder) fail(404, 'folder_not_found');
    if (input.op === 'managed_finish') {
      if (!owned(actor, folder) || folder.nativeId !== input.nativeId) fail(403, 'access_denied');
      folder.name = input.name; folder.state = 'ready'; await tx.put('managedFolders', folders);
      return { folder: view(actor, folder) };
    }
    if (input.op === 'managed_authorize') {
      if (!accessible(actor, folder, input.ownerVersion) || (input.action === 'upload' && !owned(actor, folder) && !mayAccess(actor, folder, 'upload'))) fail(403, 'access_denied');
      return { nativeId: folder.nativeId, ownerEmail: folder.ownerEmail, version: folder.version };
    }
    if (!['managed_grant', 'managed_revoke'].includes(input.op) || !owned(actor, folder) || folder.state !== 'ready') fail(403, 'access_denied');
    if (input.version !== folder.version) fail(409, 'version_conflict');
    if (input.op === 'managed_grant') {
      if (input.rights?.delete === true) fail(400, 'nas_delete_not_enabled');
      if (!Object.hasOwn(folder.grants, input.email) && Object.keys(folder.grants).length >= 20) fail(409, 'share_limit');
      if (typeof target?.revision !== 'string') fail(403, 'nas_membership_incomplete');
      try { folder.grants[input.email] = { ...grantFor(actor, folder, input.email, target, input.rights), membershipRevision: target.revision }; }
      catch { fail(403, 'invalid_share_target_or_rights'); }
    } else delete folder.grants[input.email];
    folder.version++; await tx.put('managedFolders', folders);
    return { folder: view(actor, folder) };
  });
}
