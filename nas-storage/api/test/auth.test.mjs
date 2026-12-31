import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { verifier, bearer } from '../src/auth.mjs';
const projectId = 'demo-resource-portal';
const now = new Date('2026-12-30T02:00:00Z'), seconds = now.getTime() / 1000;
const keys = await generateKeyPair('RS256');
const verify = verifier(projectId, async () => keys.publicKey, () => now);
const defaults = { sub: 'teacher-uid', iat: seconds - 30, exp: seconds + 300,
  auth_time: seconds - 60, aud: projectId, iss: `https://securetoken.google.com/${projectId}`,
  email: 'Teacher@example.invalid', email_verified: true, firebase: { sign_in_provider: 'google.com' } };
async function token(change = {}, key = keys.privateKey, header = {}) {
  return new SignJWT({ ...defaults, ...change }).setProtectedHeader({ alg: 'RS256', kid: 'test-key', ...header }).sign(key);
}
test('accepts a valid Google Firebase ID token and returns only verified identity', async () => {
  assert.deepEqual(await verify(await token()), { uid: 'teacher-uid', email: 'teacher@example.invalid', emailVerified: true });
});
test('rejects wrong project, issuer, expired token, future times and missing claims', async () => {
  for (const change of [{ aud: 'other-project' }, { aud: [projectId] }, { iss: 'https://example.invalid' },
    { exp: seconds - 1 }, { iat: seconds + 1 }, { auth_time: seconds + 1 }, { sub: '' },
    { email_verified: false }, { email: 'path/@example.invalid' }, { auth_time: undefined },
    { firebase: { sign_in_provider: 'anonymous' } }]) {
    await assert.rejects(() => token(change).then(verify), { status: 401 });
  }
});
test('signature and algorithm verification stays in the established JWT library', async () => {
  const other = await generateKeyPair('RS256');
  await assert.rejects(() => token({}, other.privateKey).then(verify), { status: 401 });
  const hs = await new SignJWT(defaults).setProtectedHeader({ alg: 'HS256', kid: 'test-key' }).sign(new Uint8Array(32).fill(1));
  await assert.rejects(() => verify(hs), { status: 401 });
  await assert.rejects(() => verify('not.a.token'), { status: 401 });
});
test('credentials must be in bearer header, never a URL parameter', () => {
  assert.throws(() => bearer(new Request('https://test.invalid/?token=abc')), { status: 401 });
  assert.equal(bearer(new Request('https://test.invalid', { headers: { Authorization: 'Bearer aaa.bbb.ccc' } })), 'aaa.bbb.ccc');
});
test('key-service and runtime failures are not reported as expired user credentials', async () => {
  const unavailable = verifier(projectId, async () => { throw new TypeError('transport unavailable'); }, () => now);
  await assert.rejects(() => token().then(unavailable), { status: 503, code: 'identity_service_unavailable' });
});

test('password token identifies provider but does not grant NAS authorization by itself', async () => {
  assert.deepEqual(await verify(await token({ email_verified: false, firebase: { sign_in_provider: 'password' } })), { uid: 'teacher-uid', email: 'teacher@example.invalid', emailVerified: false, provider: 'password' });
});
