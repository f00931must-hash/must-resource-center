import { mayCreateFolder, isOwner, mayAccess, grantFor, folderName } from '../../folder-policy.mjs';
import { fail } from './errors.mjs';
export async function command(storage, actor, input, target = null) {
  if (!actor) fail(403, 'access_denied');
  if (input.op === 'list') {
    const folders = await storage.get('folders') || [];
    return { folders: folders.filter(f => mayAccess(actor, f, 'read')).map(f => view(actor, f)) };
  }
  // Storage transaction serializes concurrent changes and enforces a version
  // precondition. Portal metadata is freshly loaded before entering this method.
  return storage.transaction(async tx => {
    const folders = await tx.get('folders') || [];
    if (input.op === 'create') {
      if (!mayCreateFolder(actor)) fail(403, 'access_denied');
      if (folders.length >= 100) fail(409, 'folder_limit');
      let name; try { name = folderName(input.name); } catch { fail(400, 'invalid_folder_name'); }
      if (folders.some(f => f.name === name)) fail(409, 'duplicate_folder_name');
      const folder = { id: 'f_' + crypto.randomUUID(), ownerEmail: actor.email, scope: 'personal',
        name, version: 1, createdAt: new Date().toISOString(), grants: {} };
      folders.push(folder); await tx.put('folders', folders);
      return { folder: view(actor, folder) };
    }
    if (!['grant', 'revoke'].includes(input.op)) fail(400, 'invalid_operation');
    const folder = folders.find(f => f.id === input.folderId);
    if (!folder || !isOwner(actor, folder)) fail(404, 'folder_not_found');
    if (!Number.isSafeInteger(input.version) || input.version !== folder.version) fail(409, 'version_conflict');
    if (input.op === 'grant') {
      if (Object.keys(folder.grants).length >= 20 && !Object.hasOwn(folder.grants, input.email)) fail(409, 'share_limit');
      try { folder.grants[input.email] = grantFor(actor, folder, input.email, target, input.rights); }
      catch { fail(403, 'invalid_share_target_or_rights'); }
    } else {
      if (typeof input.email !== 'string') fail(400, 'invalid_share_target');
      delete folder.grants[input.email];
    }
    folder.version++; await tx.put('folders', folders);
    return { folder: view(actor, folder) };
  });
}
function view(actor, folder) {
  const response = { id: folder.id, name: folder.name, version: folder.version,
    permissions: Object.fromEntries(['read', 'upload', 'delete'].map(action => [action, mayAccess(actor, folder, action)])),
    canShare: isOwner(actor, folder) };
  if (response.canShare) response.grants = folder.grants;
  return response;
}
