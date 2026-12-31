import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, validPassword } from '../policy.mjs';

const password = 'test-only-not-a-real-password';
const identity = { uid: 'teacher-uid', email: 'teacher@example.edu', provider: 'google.com', emailVerified: true, authTime: 100, now: 110 };
function fixture() {
  const members = new Map([
    [identity.email, { role: 'teacher', email: identity.email, enabled: true, incarnation: 'teacher-created' }],
    ['helper@example.edu', { role: 'assistant', email: 'helper@example.edu', ownerEmail: identity.email, enabled: true, incarnation: 'helper-original-created', displayName: '原姓名', permissions: { serviceRecord: true }, createdAt: 123 }]
  ]);
  const original = structuredClone(members), bindings = new Map(), effects = [], accounts = new Map([
    ['helper@example.edu', { uid: 'original-google-uid', providers: ['google.com'], emailVerified: true, displayName: 'Google 名稱' }]
  ]);
  const store = {
    member: async email => structuredClone(members.get(email)),
    binding: async email => structuredClone(bindings.get(email)),
    saveBinding: async (email, record) => { bindings.set(email, structuredClone(record)); },
    lock: async (email, action) => action()
  };
  const auth = {
    find: async email => structuredClone(accounts.get(email)),
    setPassword: async (uid, value) => { assert.equal(value, password); effects.push(['password', uid]); },
    create: async (email, value) => { assert.equal(value, password); const account = { uid: 'new-uid' }; accounts.set(email, account); effects.push(['create', email]); return account; },
    revoke: async uid => { effects.push(['revoke', uid]); }
  };
  return { service: commands({ store, auth }), store, members, original, bindings, effects, accounts };
}
const input = { email: 'helper@example.edu', password };
test('enable preserves existing Google UID, providers, email verification and every profile field', async () => {
  const f = fixture(), accountsBefore = structuredClone(f.accounts);
  const result = await f.service.enable(identity, input);
  assert.equal(result.googlePreserved, true);
  assert.deepEqual(f.effects, [['password', 'original-google-uid'], ['revoke', 'original-google-uid']]);
  assert.deepEqual(f.members, f.original); assert.deepEqual(f.accounts, accountsBefore);
  assert.equal(JSON.stringify([...f.bindings]).includes(password), false);
});
test('only explicit teacher command creates an Auth account for an existing approved helper', async () => {
  const f = fixture(); f.accounts.clear(); await f.service.enable(identity, input);
  assert.deepEqual(f.effects, [['create', input.email], ['revoke', 'new-uid']]); assert.deepEqual(f.members, f.original);
});
for (const [name, changed] of [
  ['another teacher', { email: 'other@example.edu' }], ['password teacher', { provider: 'password' }],
  ['unverified teacher', { emailVerified: false }], ['old teacher login', { authTime: 0, now: 1000 }],
  ['missing auth_time', { authTime: undefined }], ['future auth_time', { authTime: 120 }]
]) test('rejects ' + name + ' before any Auth change', async () => {
  const f = fixture(); await assert.rejects(f.service.enable({ ...identity, ...changed }, input)); assert.deepEqual(f.effects, []);
});
for (const [name, change] of [
  ['helper as caller', () => ({ role: 'assistant' })], ['disabled caller', () => ({ enabled: false })]
]) test('rejects ' + name, async () => {
  const f = fixture(); Object.assign(f.members.get(identity.email), change());
  await assert.rejects(f.service.enable(identity, input)); assert.deepEqual(f.effects, []);
});
for (const [name, change] of [
  ['teacher target', { role: 'teacher' }], ['disabled target', { enabled: false }],
  ['different owner', { ownerEmail: 'other@example.edu' }], ['wrong target email', { email: 'wrong@example.edu' }],
  ['missing creation identity', { incarnation: null }]
]) test('rejects ' + name, async () => {
  const f = fixture(); Object.assign(f.members.get(input.email), change);
  await assert.rejects(f.service.enable(identity, input)); assert.deepEqual(f.effects, []);
});
test('missing helper cannot self-register through the credential endpoint', async () => {
  const f = fixture(); f.members.delete(input.email); await assert.rejects(f.service.enable(identity, input)); assert.deepEqual(f.effects, []);
});
test('rejects password/privilege injection and short passwords', async () => {
  const f = fixture();
  for (const data of [{ ...input, role: 'admin' }, { ...input, ownerEmail: identity.email }, { ...input, password: 'short' }]) await assert.rejects(f.service.enable(identity, data));
  assert.deepEqual(f.effects, []);
});
test('enable never silently resets an existing password', async () => {
  const f = fixture(); await f.service.enable(identity, input); f.effects.length = 0;
  await assert.rejects(f.service.enable(identity, input), { code: 'password_already_configured' }); assert.deepEqual(f.effects, []);
});
test('reset changes password of same UID without changing profile or providers', async () => {
  const f = fixture(); await f.service.enable(identity, input); f.effects.length = 0;
  await f.service.reset(identity, input); assert.deepEqual(f.effects, [['password', 'original-google-uid'], ['revoke', 'original-google-uid']]);
  assert.deepEqual(f.members, f.original); assert.equal(f.bindings.get(input.email).resetRequired, true);
});
test('reset cannot attach a password to an unconfigured account', async () => {
  const f = fixture(); await assert.rejects(f.service.reset(identity, input), { code: 'password_not_configured' }); assert.deepEqual(f.effects, []);
});
test('helper session validates current owner and member incarnation', async () => {
  const f = fixture(); await f.service.enable(identity, input);
  const helper = { ...identity, uid: 'original-google-uid', email: input.email, provider: 'password' };
  assert.equal((await f.service.session(helper)).ownerEmail, identity.email);
  for (const mutation of [{ ownerEmail: 'other@example.edu' }, { incarnation: 'recreated' }, { enabled: false }, { role: 'teacher' }]) {
    f.members.set(input.email, { ...f.original.get(input.email), ...mutation }); await assert.rejects(f.service.session(helper));
  }
});
test('disabled or demoted owner blocks helper session', async () => {
  const f = fixture(); await f.service.enable(identity, input);
  const helper = { ...identity, uid: 'original-google-uid', email: input.email, provider: 'password' };
  f.members.get(identity.email).enabled = false; await assert.rejects(f.service.session(helper));
  Object.assign(f.members.get(identity.email), { enabled: true, role: 'assistant' }); await assert.rejects(f.service.session(helper));
});
test('same email with different UID cannot reuse the password binding', async () => {
  const f = fixture(); await f.service.enable(identity, input);
  await assert.rejects(f.service.session({ ...identity, uid: 'new-uid', email: input.email, provider: 'password' }));
});
test('helper changes own password and clears first-login requirement', async () => {
  const f = fixture(); await f.service.enable(identity, input);
  const helper = { ...identity, uid: 'original-google-uid', email: input.email, provider: 'password' };
  await f.service.changePassword(helper, { password });
  assert.equal(f.bindings.get(input.email).resetRequired, false); assert.deepEqual(f.members, f.original);
});
test('teacher cannot use helper change-password endpoint', async () => {
  const f = fixture(); await assert.rejects(f.service.changePassword(identity, { password })); assert.deepEqual(f.effects, []);
});
test('membership change during Auth update cannot become an active binding', async () => {
  const f = fixture(), member = f.store.member; let targetReads = 0;
  f.store.member = async email => { const value = await member(email); if (email === input.email && ++targetReads > 1) return { ...value, ownerEmail: 'new@example.edu' }; return value; };
  await assert.rejects(f.service.enable(identity, input), { code: 'membership_changed' }); assert.equal(f.bindings.size, 0);
});

test('six-character passwords need no symbol or mixed-case requirements', () => {
  for (const value of ['123456', 'abcdef', 'ABCDEF']) assert.equal(validPassword(value), value);
  for (const value of ['1234', '12345']) assert.throws(() => validPassword(value), { code: 'password_policy' });
});
