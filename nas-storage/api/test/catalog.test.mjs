import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogResult } from '../src/catalog.mjs';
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
