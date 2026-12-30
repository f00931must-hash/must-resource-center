import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { service } from '../src/worker.mjs';
import { command } from '../src/workspace.mjs';
import { managedCommand } from '../src/managed.mjs';
import { nativeInput, controlsResult } from '../src/catalog.mjs';
import { sealEnrollment } from '../../portal-controls.mjs';
import { failure } from '../src/errors.mjs';
const teacher = 'teacher@example.invalid', helper = 'helper@example.invalid', other = 'other@example.invalid';
const parent = 'a'.repeat(64), fileId = 'b'.repeat(64), revision = 'c'.repeat(64);
function memory() {
  const data = new Map(); let queue = Promise.resolve();
  const s = { get: async k => structuredClone(data.get(k)), put: async (k,v) => data.set(k, structuredClone(v)),
    transaction: fn => { const next = queue.then(() => fn(s)); queue = next.catch(() => {}); return next; } }; return s;
}
function setup() {
  const records = new Map([[teacher, { email: teacher, role: 'teacher', enabled: true, createdAt: 1 }],
    [other, { email: other, role: 'teacher', enabled: true, createdAt: 3 }],
    [helper, { email: helper, role: 'assistant', enabled: true, ownerEmail: teacher, createdAt: 2, revision: 'revision-2' }]]);
  const stores = new Map(), calls = []; let during = null;
  const handle = service({ verify: async token => ({ uid: token, email: Buffer.from(token, 'base64url').toString(), emailVerified: true }),
    portal: { user: async email => records.get(email), assistants: async email => [...records.values()].filter(r => r.ownerEmail === email) },
    workspaces: (owner, actor, input, target) => { if (!stores.has(owner)) stores.set(owner, memory());
      return (input.op.startsWith('managed_') ? managedCommand : command)(stores.get(owner), actor, input, target); },
    catalog: async (actor, input) => {
      calls.push({ actor, input }); if (during) await during();
      if (['bind_folder', 'create_folder'].includes(input.op)) return { nativeId: input.nativeId, name: input.name };
      if (input.op === 'open_shared') return { folderId: parent, name: 'Shared' };
      return { entries: [], eof: true };
    } });
  async function api(who, path, method = 'GET', data) {
    try { const r = await handle(new Request('https://test.invalid' + path, { method,
      headers: { Authorization: 'Bearer ' + Buffer.from(who).toString('base64url'), 'Content-Type': 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) }));
      return { status: r.status, data: await r.json() }; } catch (error) { const r = failure(error); return { status: r.status, data: await r.json() }; }
  }
  const create = async () => (await api(teacher, '/v1/managed-folders', 'POST', { requestId: crypto.randomUUID(), folderId: parent, name: 'New', mode: 'create_folder' })).data.folder;
  const grant = (folder, rights = { read: true }) => api(teacher, '/v1/managed-shares', 'PUT', { folderId: folder.id, version: folder.version, email: helper, rights });
  return { api, create, grant, calls, records, stores, setDuring: fn => { during = fn; } };
}
test('native folder is private until granted, helper uses owner only inside server-selected scope, revocation stops next chunk', async () => {
  const { api, create, grant, calls } = setup(), folder = await create();
  assert.equal(folder.source, 'nas'); assert.equal('nativeId' in folder, false);
  assert.equal((await api(helper, '/v1/managed-folders')).data.folders.length, 0);
  assert.equal((await api(helper, '/v1/managed-open', 'POST', { workspaceId: folder.id })).status, 403);
  const shared = await grant(folder); assert.equal(shared.status, 200);
  const list = (await api(helper, '/v1/managed-folders')).data.folders; assert.equal(list.length, 1); assert.equal('grants' in list[0], false);
  assert.equal((await api(helper, '/v1/managed-open', 'POST', { workspaceId: folder.id })).status, 200);
  const opened = calls.at(-1); assert.equal(opened.actor.email, teacher); assert.equal(opened.input.op, 'open_shared');
  assert.match(opened.input.nativeId, /^[a-f0-9]{64}$/);
  const payload = { workspaceId: folder.id, fileId, offset: 0, revision };
  assert.equal((await api(helper, '/v1/nas-file-chunk', 'POST', payload)).status, 200);
  assert.equal(calls.at(-1).input.scope, opened.input.nativeId);
  await api(teacher, '/v1/managed-shares', 'DELETE', { folderId: folder.id, version: shared.data.folder.version, email: helper });
  const count = calls.length; assert.equal((await api(helper, '/v1/nas-file-chunk', 'POST', payload)).status, 403); assert.equal(calls.length, count);
});
test('disabled/reassigned/recreated helper or owner cannot use old shares', async () => {
  for (const change of [r => r.get(helper).enabled = false, r => r.get(helper).ownerEmail = other,
    r => r.get(helper).createdAt = 9, r => { r.get(helper).ownerEmail = other; r.get(helper).ownerEmail = teacher; r.get(helper).revision = 'revision-3'; }, r => r.get(teacher).enabled = false, r => r.get(teacher).createdAt = 10]) {
    const { api, create, grant, records, calls } = setup(), folder = await create(); await grant(folder); change(records);
    const count = calls.length; const response = await api(helper, '/v1/managed-open', 'POST', { workspaceId: folder.id });
    assert.ok([403, 404].includes(response.status)); assert.equal(calls.length, count);
  }
});
test('revocation while NAS is reading withholds the completed response', async () => {
  const { api, create, grant, setDuring } = setup(), folder = await create(), share = await grant(folder);
  setDuring(async () => { setDuring(null); await api(teacher, '/v1/managed-shares', 'DELETE', { folderId: folder.id, version: share.data.folder.version, email: helper }); });
  assert.equal((await api(helper, '/v1/nas-file-chunk', 'POST', { workspaceId: folder.id, fileId, offset: 0, revision })).status, 403);
});
test('no forged scope, native ref, owner, raw path, helper creation/enrollment, cross-owner management or unsupported delete permission', async () => {
  const { api, create, grant } = setup(), folder = await create();
  assert.equal((await api(helper, '/v1/managed-folders', 'POST', { requestId: crypto.randomUUID(), folderId: parent, name: 'x', mode: 'create_folder' })).status, 403);
  assert.equal((await api(helper, '/v1/nas-enrollment-key', 'POST', {})).status, 403);
  assert.equal((await api(other, '/v1/managed-open', 'POST', { workspaceId: folder.id })).status, 404);
  assert.equal((await grant(folder, { read: true, delete: true })).status, 400);
  assert.equal((await api(teacher, '/v1/nas-entries', 'POST', { folderId: parent, scope: 'd'.repeat(64) })).status, 400);
  assert.equal((await api(teacher, '/v1/managed-folders', 'POST', { requestId: crypto.randomUUID(), folderId: parent, name: '../x', mode: 'create_folder' })).status, 400);
  assert.equal((await api(teacher, '/v1/nas-enroll', 'POST', { username: 'native', password: 'plaintext' })).status, 400);
});
test('creation retries use the same prepared reference; concurrent stale share changes are serialized', async () => {
  const { api, calls, grant } = setup(), input = { requestId: crypto.randomUUID(), folderId: parent, name: 'x', mode: 'create_folder' };
  const first = await api(teacher, '/v1/managed-folders', 'POST', input), count = calls.length;
  const second = await api(teacher, '/v1/managed-folders', 'POST', input); assert.deepEqual(second.data, first.data); assert.equal(calls.length, count);
  assert.deepEqual((await Promise.all([grant(first.data.folder), grant(first.data.folder)])).map(r => r.status).sort(), [200,409]);
});
test('browser sealed enrollment interoperates with standard RSA-OAEP and AES-GCM and binds subject/challenge', async () => {
  const key = await webcrypto.subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 3072, publicExponent: new Uint8Array([1,0,1]), hash: 'SHA-256' }, true, ['encrypt','decrypt']);
  const info = { challenge: 'f'.repeat(64), publicKey: Buffer.from(await webcrypto.subtle.exportKey('spki', key.publicKey)).toString('base64') };
  const envelope = await sealEnrollment(info, teacher, 'NativeCase', 'fake-test-password', webcrypto);
  assert.equal(JSON.stringify(envelope).includes('fake-test-password'), false); nativeInput('enroll_web', { ...envelope, replace: false });
  const raw = await webcrypto.subtle.decrypt('RSA-OAEP', key.privateKey, Buffer.from(envelope.wrappedKey, 'base64'));
  const aes = await webcrypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
  const plain = await webcrypto.subtle.decrypt({ name:'AES-GCM', iv:Buffer.from(envelope.iv,'base64'), additionalData:Buffer.from(teacher+'\0'+info.challenge) }, aes, Buffer.from(envelope.ciphertext,'base64'));
  assert.equal(JSON.parse(new TextDecoder().decode(plain)).username, 'NativeCase');
  await assert.rejects(() => webcrypto.subtle.decrypt({ name:'AES-GCM', iv:Buffer.from(envelope.iv,'base64'), additionalData:Buffer.from(other+'\0'+info.challenge) }, aes, Buffer.from(envelope.ciphertext,'base64')));
  assert.throws(() => controlsResult({ ...info, linked: false, publicKey: 'private-invalid!' }, { op:'enrollment_key' }));
});

test('upload requires explicit helper permission and fresh scope; removing upload still leaves read access', async () => {
  const {api,create,grant,calls}=setup(),folder=await create();
  const first=await grant(folder);
  const start={workspaceId:folder.id,folderId:parent,name:'sample.bin',size:3,sha256:'d'.repeat(64),requestId:crypto.randomUUID()};
  assert.equal((await api(helper,'/v1/nas-upload-start','POST',start)).status,403);
  const enabled=await grant(first.data.folder,{read:true,upload:true});assert.equal(enabled.status,200);
  assert.equal((await api(helper,'/v1/managed-folders')).data.folders[0].permissions.upload,true);
  assert.equal((await api(helper,'/v1/nas-upload-start','POST',start)).status,200);
  const sent=calls.at(-1);assert.equal(sent.actor.email,teacher);assert.equal(sent.input.uploader,helper);
  assert.equal(sent.input.permissionVersion,enabled.data.folder.version);assert.match(sent.input.scope,/^[a-f0-9]{64}$/);
  const count=calls.length;
  await grant(enabled.data.folder,{read:true,upload:false});
  assert.equal((await api(helper,'/v1/nas-upload-chunk','POST',{workspaceId:folder.id,uploadId:'f'.repeat(64),offset:0,data:btoa('abc')})).status,403);
  assert.equal(calls.length,count);assert.equal((await api(helper,'/v1/managed-open','POST',{workspaceId:folder.id})).status,200);
});
test('upload actor, permission version and native scope cannot be forged; assistants cannot upload outside a share', async () => {
  const {api,calls}=setup();
  const input={folderId:parent,name:'sample.bin',size:3,sha256:'d'.repeat(64),requestId:crypto.randomUUID()};
  for(const field of [{uploader:other},{permissionVersion:99},{scope:'f'.repeat(64)},{path:'../secret'}])
    assert.equal((await api(teacher,'/v1/nas-upload-start','POST',{...input,...field})).status,400);
  assert.equal((await api(helper,'/v1/nas-upload-start','POST',input)).status,403);
  assert.equal((await api(teacher,'/v1/nas-upload-start','POST',{...input,size:25*1024*1024+1})).status,400);
  assert.equal(calls.length,0);
  assert.equal((await api(teacher,'/v1/nas-upload-start','POST',input)).status,200);
  assert.equal(calls.at(-1).input.uploader,teacher);assert.equal(calls.at(-1).input.permissionVersion,0);
  assert.equal('scope' in calls.at(-1).input,false);
});
