import test from 'node:test';
import assert from 'node:assert/strict';
import { service } from '../src/worker.mjs';
import { principal } from '../../folder-policy.mjs';
const email = 'helper@example.invalid', ownerEmail = 'teacher@example.invalid';
function setup({ role = 'assistant', passwordSession, provider = 'password', emailVerified = false } = {}) {
  let calls = 0;
  const record = { role, email, ownerEmail, enabled: true, createdAt: 1 };
  const handler = service({
    verify: async () => ({ uid: 'helper-uid', email, provider, emailVerified }),
    portal: { user: async () => record, assistants: async () => [] },
    workspaces: async () => { calls++; return { folders: [] }; },
    ...(passwordSession ? { passwordSession } : {})
  });
  const request = () => handler(new Request('https://test.invalid/v1/folders', { headers: { Authorization: 'Bearer test' } }));
  return { request, calls: () => calls };
}
test('password access is denied by default without backend binding validation', async () => {
  const f = setup(); await assert.rejects(f.request(), { status: 403 }); assert.equal(f.calls(), 0);
});
test('validated helper password preserves existing scope without pretending email is Google-verified', async () => {
  const f = setup({ passwordSession: async () => ({ email, ownerEmail, resetRequired: false }) });
  assert.equal((await f.request()).status, 200); assert.equal(f.calls(), 1);
});
for (const state of [ { email, ownerEmail, resetRequired: true }, { email: 'other@example.invalid', ownerEmail, resetRequired: false }, { email, ownerEmail: 'other@example.invalid', resetRequired: false } ])
test('wrong binding or first-login password cannot read folders: ' + JSON.stringify(state), async () => {
  const f = setup({ passwordSession: async () => state }); await assert.rejects(f.request(), { status: 403 }); assert.equal(f.calls(), 0);
});
test('teacher password token is rejected even when email_verified is true', async () => {
  const f = setup({ role: 'teacher', emailVerified: true, passwordSession: async () => ({ email, ownerEmail, resetRequired: false }) });
  await assert.rejects(f.request(), { status: 403 }); assert.equal(f.calls(), 0);
});
test('backend failure cannot fall back to unvalidated password access', async () => {
  const f = setup({ passwordSession: async () => { throw new Error('offline'); } });
  await assert.rejects(f.request()); assert.equal(f.calls(), 0);
});
test('ordinary Google login keeps existing behavior without password service dependency', async () => {
  const f = setup({ role: 'teacher', provider: undefined, emailVerified: true });
  // The fixture default is password: explicitly use the existing Google verifier shape instead.
  const handler = service({ verify: async () => ({ uid: 'teacher-uid', email: ownerEmail, emailVerified: true }),
    portal: { user: async () => ({ email: ownerEmail, role: 'teacher', enabled: true }), assistants: async () => [] },
    workspaces: async () => ({ folders: [] }) });
  const response = await handler(new Request('https://test.invalid/v1/folders', { headers: { Authorization: 'Bearer test' } }));
  assert.equal(response.status, 200);
});
test('server authorization marker cannot grant a teacher unverified identity', () => {
  assert.equal(principal({ uid: 'x', email, emailVerified: false, passwordAuthorized: true }, { role: 'teacher', enabled: true, email }), null);
});
