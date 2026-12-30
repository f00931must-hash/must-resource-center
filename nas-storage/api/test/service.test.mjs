import test from 'node:test';
import assert from 'node:assert/strict';
import { principal } from '../../folder-policy.mjs';
import { service } from '../src/worker.mjs';
import { command } from '../src/workspace.mjs';
import { portalReader } from '../src/portal.mjs';
import { failure } from '../src/errors.mjs';
const teacherEmail = 'teacher@example.invalid', helperEmail = 'helper@example.invalid';
function memory() {
  const data = new Map(); let queue = Promise.resolve();
  const storage = { async get(k) { return structuredClone(data.get(k)); }, async put(k, v) { data.set(k, structuredClone(v)); },
    transaction(fn) { const pending = queue.then(() => fn(storage)); queue = pending.catch(() => {}); return pending; } };
  return storage;
}
function setup() {
  const records = new Map([
    [teacherEmail, { email: teacherEmail, role: 'teacher', enabled: true, createdAt: 1 }],
    [helperEmail, { email: helperEmail, role: 'assistant', ownerEmail: teacherEmail, enabled: true, createdAt: 2 }],
    ['other@example.invalid', { email: 'other@example.invalid', role: 'teacher', enabled: true, createdAt: 3 }]
  ]), stores = new Map();
  const handle = service({ verify: async token => ({ uid: token, email: Buffer.from(token, 'base64url').toString(), emailVerified: true }),
    portal: { async user(email) { return records.get(email) || null; }, async assistants(email) { return [...records.values()].filter(r => r.ownerEmail === email && r.enabled); } },
    workspaces: (owner, actor, input, target) => {
      if (!stores.has(owner)) stores.set(owner, memory());
      return command(stores.get(owner), actor, input, target);
    }
  });
  const api = async (who, path, method = 'GET', body) => {
    // Stub identity selection is test code only. Production service verifies JWTs.
    const request = new Request('https://test.invalid' + path, { method,
      headers: { Authorization: `Bearer ${Buffer.from(who).toString('base64url')}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) });
    let response; try { response = await handle(request); } catch (e) { response = failure(e); }
    return { status: response.status, data: await response.json() };
  };
  return { records, stores, api };
}
test('teacher creates, grants and revokes; helper sees only explicit shares without ACL data', async () => {
  const { api } = setup();
  const f = (await api(teacherEmail, '/v1/folders', 'POST', { name: '活動照片' })).data.folder;
  await api(teacherEmail, '/v1/folders', 'POST', { name: '私人整理' });
  assert.equal((await api(helperEmail, '/v1/folders')).data.folders.length, 0);
  const grant = await api(teacherEmail, '/v1/shares', 'PUT', { folderId: f.id, version: f.version, email: helperEmail, rights: { read: true, upload: true } });
  assert.equal(grant.status, 200);
  const shared = (await api(helperEmail, '/v1/folders')).data.folders;
  assert.equal(shared.length, 1); assert.equal(shared[0].permissions.upload, true);
  assert.equal('grants' in shared[0], false); assert.equal(shared[0].canShare, false);
  const revoke = await api(teacherEmail, '/v1/shares', 'DELETE', { folderId: f.id, version: grant.data.folder.version, email: helperEmail });
  assert.equal(revoke.status, 200); assert.equal((await api(helperEmail, '/v1/folders')).data.folders.length, 0);
});
test('forged owner, helper creation, cross-teacher shares and file operations are denied', async () => {
  const { api } = setup();
  assert.equal((await api(teacherEmail, '/v1/folders', 'POST', { name: 'x', ownerEmail: 'other@example.invalid' })).status, 400);
  assert.equal((await api(helperEmail, '/v1/folders', 'POST', { name: 'x' })).status, 403);
  const f = (await api(teacherEmail, '/v1/folders', 'POST', { name: 'x' })).data.folder;
  const grant = { folderId: f.id, version: 1, email: helperEmail, rights: { read: true } };
  assert.equal((await api('other@example.invalid', '/v1/shares', 'PUT', grant)).status, 404);
  assert.equal((await api(helperEmail, '/v1/shares', 'PUT', grant)).status, 403);
  assert.equal((await api(teacherEmail, '/v1/files', 'POST', {})).status, 404);
  assert.equal((await api(teacherEmail, '/v1/session?token=secret')).status, 400);
});
test('every call uses current portal role and enabled state', async () => {
  const { api, records } = setup();
  const f = (await api(teacherEmail, '/v1/folders', 'POST', { name: 'x' })).data.folder;
  await api(teacherEmail, '/v1/shares', 'PUT', { folderId: f.id, version: 1, email: helperEmail, rights: { read: true } });
  records.get(helperEmail).enabled = false;
  assert.equal((await api(helperEmail, '/v1/folders')).status, 403);
  records.get(helperEmail).enabled = true; records.get(helperEmail).ownerEmail = 'other@example.invalid';
  assert.equal((await api(helperEmail, '/v1/folders')).data.folders.length, 0);
  records.get(helperEmail).ownerEmail = teacherEmail; records.get(helperEmail).createdAt = 100;
  assert.equal((await api(helperEmail, '/v1/folders')).data.folders.length, 0);
});
test('concurrent stale updates cannot overwrite each other', async () => {
  const { api } = setup();
  const f = (await api(teacherEmail, '/v1/folders', 'POST', { name: 'x' })).data.folder;
  const changes = await Promise.all([true, false].map(upload => api(teacherEmail, '/v1/shares', 'PUT', {
    folderId: f.id, version: 1, email: helperEmail, rights: { read: true, upload }
  })));
  assert.deepEqual(changes.map(r => r.status).sort(), [200, 409]);
});
test('folder limits and duplicate names are enforced', async () => {
  const storage = memory(), actor = principal({ uid: 't', email: teacherEmail, emailVerified: true }, { email: teacherEmail, role: 'teacher', enabled: true });
  await command(storage, actor, { op: 'create', name: 'x' });
  await assert.rejects(() => command(storage, actor, { op: 'create', name: 'x' }), { status: 409 });
  await storage.put('folders', Array.from({ length: 100 }, (_, i) => ({ name: String(i) })));
  await assert.rejects(() => command(storage, actor, { op: 'create', name: 'new' }), { status: 409 });
});
test('Firestore reader sends only GET / runQuery under caller token, preserves errors and minimizes fields', async () => {
  const calls = [];
  const doc = { name: `projects/demo/databases/(default)/documents/portalUsers/${teacherEmail}`,
    fields: { email: { stringValue: teacherEmail }, role: { stringValue: 'teacher' }, enabled: { booleanValue: true },
      createdAt: { timestampValue: '2026-12-01T00:00:00Z' }, specialAccess: { mapValue: {} } } };
  const reader = portalReader('demo-test', async (url, opts) => { calls.push({ url, opts }); return Response.json(doc); });
  const record = await reader.user(teacherEmail, 'test-only-token');
  assert.equal(record.email, teacherEmail); assert.equal('specialAccess' in record, false);
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer test-only-token'); assert.equal(calls[0].opts.method, undefined);
  assert.equal(calls[0].opts.redirect, 'manual');
  const denied = portalReader('demo-test', async () => new Response('', { status: 403 }));
  await assert.rejects(() => denied.user(teacherEmail, 'x'), { status: 403 });
  const unavailable = portalReader('demo-test', async () => new Response('', { status: 500 }));
  await assert.rejects(() => unavailable.user(teacherEmail, 'x'), { status: 503 });
  const redirect = portalReader('demo-test', async () => new Response(null, { status: 302, headers: { Location: 'https://elsewhere.invalid' } }));
  await assert.rejects(() => redirect.user(teacherEmail, 'x'), { status: 503 });
});

test('legacy portal creation timestamps use stable server creation time without changing source records', async () => {
  const original = { name: `projects/demo/databases/(default)/documents/portalUsers/${teacherEmail}`,
    createTime:'2020-01-02T03:04:05.000Z', updateTime:'2026-12-30T01:02:03.000Z',
    fields:{ email:{stringValue:teacherEmail}, role:{stringValue:'teacher'}, enabled:{booleanValue:true} } };
  for (const field of [undefined, {timestampValue:'2021-01-01T00:00:00Z'}, {integerValue:'1609459200000'},
    {doubleValue:1609459200000}, {stringValue:'2021-01-01T00:00:00Z'}, {stringValue:'invalid'}]) {
    const doc = structuredClone(original); if(field) doc.fields.createdAt=field;
    const before = structuredClone(doc);
    const reader = portalReader('demo-test',async()=>Response.json(doc));
    const record = await reader.user(teacherEmail,'test-token');
    assert.equal(record.createdAt, !field || field.stringValue === 'invalid' ? Date.parse(original.createTime) : 1609459200000);
    assert.deepEqual(doc,before);
    const actor = principal({uid:'legacy-teacher',email:teacherEmail,emailVerified:true},record);
    assert.ok(Number.isFinite(actor.membershipVersion));
  }
  const noTime = structuredClone(original); delete noTime.createTime;
  const record = await portalReader('demo-test',async()=>Response.json(noTime)).user(teacherEmail,'test-token');
  assert.equal(record.createdAt,undefined,'absence of any trustworthy timestamp must not invent a membership version');
  const recreated = structuredClone(original); recreated.createTime='2026-12-31T00:00:00Z';
  assert.notEqual((await portalReader('demo-test',async()=>Response.json(recreated)).user(teacherEmail,'test-token')).createdAt, Date.parse(original.createTime));
});
