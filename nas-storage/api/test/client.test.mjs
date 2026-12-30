import test from 'node:test';
import assert from 'node:assert/strict';
import { apiClient, API_ORIGIN } from '../../api-client.mjs';
import worker from '../src/worker.mjs';
test('client uses fresh SDK token per call and sends no cookie, URL credential or role', async () => {
  let count = 0; const calls = [];
  const api = apiClient(async () => 'token-' + ++count, async (url, options) => { calls.push({ url, options }); return Response.json({ folders: [] }); });
  await api('/v1/folders'); await api('/v1/folders', 'POST', { name: '照片' });
  assert.equal(count, 2); assert.equal(calls[0].url, API_ORIGIN + '/v1/folders');
  assert.equal(calls[1].options.headers.Authorization, 'Bearer token-2');
  assert.equal(calls[1].options.credentials, 'omit'); assert.equal(calls[1].options.redirect, 'error');
  assert.deepEqual(JSON.parse(calls[1].options.body), { name: '照片' });
  await assert.rejects(() => api('https://other.invalid/'), /Unsupported/);
});
test('client reports version conflicts and respects caller abort signal', async () => {
  const abort = new AbortController(); let observed;
  const api = apiClient(async () => 'x', async (_, opts) => { observed = opts.signal; return Response.json({ error: 'version_conflict' }, { status: 409 }); });
  await assert.rejects(() => api('/v1/folders', 'GET', undefined, abort.signal), { status: 409, code: 'version_conflict' });
  assert.equal(observed, abort.signal);
});
test('worker CORS accepts configured portal and own origin, rejects other origins before authentication', async () => {
  const env = { ALLOWED_ORIGIN: 'https://portal.example.invalid', FIREBASE_PROJECT_ID: 'demo-test-portal' };
  for (const origin of [env.ALLOWED_ORIGIN, 'https://api.example.invalid']) {
    const response = await worker.fetch(new Request('https://api.example.invalid/v1/session', { method: 'OPTIONS', headers: { Origin: origin } }), env);
    assert.equal(response.status, 204); assert.equal(response.headers.get('access-control-allow-origin'), origin);
  }
  const denied = await worker.fetch(new Request('https://api.example.invalid/v1/session', { headers: { Origin: 'https://elsewhere.invalid' } }), env);
  assert.equal(denied.status, 403);
  const unauthenticated = await worker.fetch(new Request('https://api.example.invalid/v1/session'), env);
  assert.equal(unauthenticated.status, 401); assert.equal(unauthenticated.headers.get('cache-control'), 'no-store');
});
