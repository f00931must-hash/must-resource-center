import { uploadInput } from './upload.mjs';
import { nativeInput } from './catalog.mjs';
import { fail, json } from './errors.mjs';
const managedId = value => typeof value === 'string' && /^f_[a-f0-9-]{36}$/.test(value);
const emailOK = value => typeof value === 'string' && value === value.toLowerCase() && /^[^\s@/]+@[^\s@/]+$/.test(value);
function fields(data, names) { if (Object.keys(data).some(key => !names.includes(key))) fail(400, 'unexpected_field'); }
export async function controlsService({ request, actor, token, portal, catalog, workspaces, body }) {
  const path = new URL(request.url).pathname;
  const command = (input, target) => workspaces(actor.ownerEmail, actor, input, target);
  let ownerVersion = actor.membershipVersion;
  if (actor.role === 'assistant' && (path.startsWith('/v1/nas-upload-') || path.startsWith('/v1/managed-') || ['/v1/nas-entries', '/v1/nas-file-chunk'].includes(path))) {
    const owner = await portal.user(actor.ownerEmail, token);
    if (!owner || owner.enabled !== true || !['teacher', 'admin'].includes(owner.role) || !Number.isFinite(owner.createdAt)) fail(403, 'access_denied');
    ownerVersion = owner.createdAt;
  }
  if (path.startsWith('/v1/nas-upload-')) {
    const data = await body(request), workspaceId = data.workspaceId; delete data.workspaceId;
    const op = 'upload_' + path.slice('/v1/nas-upload-'.length);
    const input = uploadInput(op, data);
    let access;
    if (workspaceId !== undefined) {
      if (!managedId(workspaceId)) fail(400, 'invalid_request');
      access = await command({ op:'managed_authorize', folderId:workspaceId, ownerVersion, action:'upload' });
    } else if (actor.role === 'assistant') fail(403, 'access_denied');
    const result = await catalog({ ...actor, email:access?.ownerEmail || actor.email }, { ...input,
      uploader:actor.email, permissionVersion:access?.version || 0, ...(access ? { scope:access.nativeId } : {}) });
    if (access) {
      const after = await command({ op:'managed_authorize', folderId:workspaceId, ownerVersion, action:'upload' });
      if (after.version !== access.version || after.nativeId !== access.nativeId) fail(409,'version_conflict');
    }
    return json(result);
  }
  if (['/v1/nas-enrollment-key', '/v1/nas-enroll'].includes(path)) {
    if (actor.role === 'assistant') fail(403, 'access_denied');
    const data = await body(request), op = path.endsWith('-key') ? 'enrollment_key' : 'enroll_web';
    return json(await catalog(actor, nativeInput(op, data)));
  }
  if (path === '/v1/managed-folders') {
    if (request.method === 'GET') return json(await command({ op: 'managed_list', ownerVersion }));
    if (actor.role === 'assistant') fail(403, 'access_denied');
    const data = await body(request); fields(data, ['requestId', 'folderId', 'name', 'mode']);
    if (typeof data.requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(data.requestId) || !['create_folder', 'bind_folder'].includes(data.mode)) fail(400, 'invalid_request');
    const args = nativeInput(data.mode, { folderId: data.folderId, name: data.name, nativeId: '0'.repeat(64) });
    const id = 'f_' + data.requestId;
    const prepared = await command({ op: 'managed_prepare', folderId: id, parentId: args.folderId, name: args.name, mode: data.mode });
    if (prepared.state === 'ready') return json({ folder: prepared.folder });
    const result = await catalog(actor, { ...args, nativeId: prepared.nativeId });
    return json(await command({ op: 'managed_finish', folderId: id, nativeId: result.nativeId, name: result.name }), 201);
  }
  if (path === '/v1/managed-shares') {
    if (actor.role === 'assistant') fail(403, 'access_denied');
    const data = await body(request); fields(data, ['folderId', 'version', 'email', 'rights']);
    if (!managedId(data.folderId) || !emailOK(data.email) || !Number.isSafeInteger(data.version)) fail(400, 'invalid_request');
    const target = request.method === 'PUT' ? await portal.user(data.email, token) : null;
    return json(await command({ ...data, op: request.method === 'PUT' ? 'managed_grant' : 'managed_revoke' }, target));
  }
  if (path === '/v1/managed-open' || (['/v1/nas-entries', '/v1/nas-file-chunk'].includes(path) && request.method === 'POST')) {
    const data = await body(request), workspaceId = data.workspaceId;
    if (Object.hasOwn(data, 'scope')) fail(400, 'unexpected_field');
    if (workspaceId === undefined && path !== '/v1/managed-open') {
      if (actor.role === 'assistant') fail(403, 'access_denied');
      return json(await catalog(actor, nativeInput(path === '/v1/nas-entries' ? 'list_entries' : 'read_chunk', data)));
    }
    if (!managedId(workspaceId)) fail(400, 'invalid_request');
    delete data.workspaceId;
    if (Object.hasOwn(data, 'scope')) fail(400, 'unexpected_field');
    if (path === '/v1/managed-open') fields(data, []);
    const access = await command({ op: 'managed_authorize', folderId: workspaceId, ownerVersion });
    const input = path === '/v1/managed-open' ? { op: 'open_shared', nativeId: access.nativeId } :
      { ...nativeInput(path === '/v1/nas-entries' ? 'list_entries' : 'read_chunk', data), scope: access.nativeId };
    // Helpers use the owner's native account only within this explicitly bound
    // subtree. The browser cannot choose the owner, native ref, or server path.
    const result = await catalog({ ...actor, email: access.ownerEmail }, input);
    const after = await command({ op: 'managed_authorize', folderId: workspaceId, ownerVersion });
    if (after.version !== access.version || after.nativeId !== access.nativeId) fail(409, 'version_conflict');
    return json(result);
  }
  return null;
}
