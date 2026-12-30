import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogResult, nativeInput, entriesResult, chunkResult, CHUNK_SIZE } from '../src/catalog.mjs';
import worker, { service } from '../src/worker.mjs';
test('public reader downloads preserve Python filenames without changing other assets', async () => {
  const env = { ASSETS: { fetch: async () => new Response('public source') } };
  const download = await worker.fetch(new Request('https://test.invalid/nas-setup/nas_catalog_reader.py'), env);
  assert.equal(download.headers.get('Content-Disposition'), 'attachment; filename="nas_catalog_reader.py"');
  assert.equal(download.headers.get('X-Content-Type-Options'), 'nosniff');
  const page = await worker.fetch(new Request('https://test.invalid/nas-storage/login-test'), env);
  assert.equal(page.headers.get('Content-Disposition'), null);
});
test('native catalogue returns only names and opaque IDs with no write permissions', () => {
  const result = catalogResult({ share: 'Test share', folders: [{ id: 'a'.repeat(64), name: 'Photos', password: 'never-return', path: 'never-return' }] });
  assert.equal(result.readOnly, true); assert.equal(result.folders[0].permissions.upload, false);
  assert.equal('path' in result.folders[0], false); assert.equal('password' in result.folders[0], false);
});
test('malformed and ambiguous catalogue entries are rejected', () => {
  for (const folders of [[{ id: 'a'.repeat(64), name: '../private' }],
    [{ id: 'x', name: 'Photos' }], [{ id: 'a'.repeat(64), name: 'x' }, { id: 'a'.repeat(64), name: 'y' }],
    Array.from({ length: 101 }, () => ({ id: 'a'.repeat(64), name: 'x' }))])
    assert.throws(() => catalogResult({ share: 'Test share', folders }), { status: 503 });
});
test('NAS subject comes only from verified portal identity and assistants cannot inherit NAS access', async () => {
  let role = 'teacher', observed;
  const handler = service({ verify: async () => ({ uid: 't', email: 'teacher@example.invalid', emailVerified: true }),
    portal: { user: async () => ({ role, enabled: true, email: 'teacher@example.invalid', ownerEmail: 'owner@example.invalid' }) },
    catalog: async actor => { observed = actor.email; return { folders: [] }; } });
  const request = () => new Request('https://test.invalid/v1/nas-folders', { headers: { Authorization: 'Bearer test' } });
  assert.equal((await handler(request())).status, 200); assert.equal(observed, 'teacher@example.invalid');
  role = 'assistant'; await assert.rejects(() => handler(request()), { status: 403, code: 'nas_assistant_not_enabled' });
});
test('catalogue WebSocket requires a separate configured NAS key', async () => {
  const response = await worker.fetch(new Request('https://test.invalid/bridge/catalog', {
    headers: { Upgrade: 'websocket', Authorization: 'Bearer wrong' } }), { CATALOG_TOKEN: 'a'.repeat(64) });
  assert.equal(response.status, 403);
});
test('native requests reject paths, forged identities and invalid pagination or chunk offsets', () => {
  for (const data of [{ folderId: '../Photos' }, { folderId: 'a'.repeat(64), path: '/private' },
    { folderId: 'a'.repeat(64), email: 'other@example.invalid' }, { folderId: 'a'.repeat(64), offset: 100 },
    { folderId: 'a'.repeat(64), offset: 1 }, { folderId: 'a'.repeat(64), offset: 1000 }])
    assert.throws(() => nativeInput('list_entries', data), { status: 400 });
  assert.throws(() => nativeInput('read_chunk', { fileId: 'b'.repeat(64), offset: 1, revision: 'c'.repeat(64) }), { status: 400 });
  assert.throws(() => nativeInput('upload', {}), { status: 400 });
});
test('file metadata and chunks are tied to the requested handle and revision and omit private fields', () => {
  const input = nativeInput('list_entries', { folderId: 'a'.repeat(64) });
  const reply = { folderId: input.folderId, name: 'Photos', share: 'Share', entries: [{ id: 'b'.repeat(64), name: 'sample.bin',
    kind: 'file', size: 3, modified: 0, revision: 'c'.repeat(64), downloadable: true, path: 'private-path', password: 'never' }],
    version: 'd'.repeat(64), offset: 0, nextOffset: null };
  assert.equal('path' in entriesResult(reply, input).entries[0], false);
  assert.throws(() => entriesResult({ ...reply, folderId: 'b'.repeat(64) }, input), { status: 503 });
  assert.throws(() => entriesResult({ ...reply, nextOffset: 100 }, input), { status: 503 });
  const read = nativeInput('read_chunk', { fileId: 'b'.repeat(64), revision: 'c'.repeat(64) });
  const chunk = { fileId: read.fileId, revision: read.revision, name: 'sample.bin', offset: 0, size: 3, data: btoa('abc'), eof: true, token: 'never' };
  assert.equal('token' in chunkResult(chunk, read), false);
  for (const change of [{ fileId: 'e'.repeat(64) }, { revision: 'd'.repeat(64) }, { offset: CHUNK_SIZE },
    { data: btoa('a') }, { data: '!!!!' }, { eof: false }, { size: 26 * 1024 * 1024 }])
    assert.throws(() => chunkResult({ ...chunk, ...change }, read), { status: 503 });
});
test('every browse and download segment rechecks portal enabled state; helpers remain denied', async () => {
  let enabled = true, role = 'teacher', calls = 0;
  const handler = service({ verify: async () => ({ uid: 't', email: 'teacher@example.invalid', emailVerified: true }),
    portal: { user: async () => ({ role, enabled, email: 'teacher@example.invalid', ownerEmail: 'owner@example.invalid' }) },
    catalog: async (actor, input) => { calls++; assert.equal(actor.email, 'teacher@example.invalid'); return { op: input.op }; } });
  const req = (path, body) => new Request('https://test.invalid' + path, { method: 'POST',
    headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const browse = () => req('/v1/nas-entries', { folderId: 'a'.repeat(64) });
  const download = () => req('/v1/nas-file-chunk', { fileId: 'b'.repeat(64), offset: 0, revision: 'c'.repeat(64) });
  assert.equal((await handler(browse())).status, 200); assert.equal((await handler(download())).status, 200);
  enabled = false; await assert.rejects(() => handler(download()), { code: 'portal_access_denied' });
  enabled = true; role = 'assistant'; await assert.rejects(() => handler(browse()), { code: 'nas_assistant_not_enabled' });
  assert.equal(calls, 2);
});
