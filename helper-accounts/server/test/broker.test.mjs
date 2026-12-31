import test from 'node:test';
import assert from 'node:assert/strict';
import { broker } from '../broker.mjs';
import { SYSTEMS, targetHelper } from '../systems.mjs';
const email = 'helper@example.edu', ownerEmail = 'teacher@example.edu';
const identity = { uid: 'original-portal-uid', email, authTime: 100, now: 110, provider: 'password' };
function fixture(key = 'serviceRecord') {
  const members = new Map([[email, { email, role: 'assistant', enabled: true, ownerEmail, permissions: { [key]: true }, incarnation: 'original-member' }],
    [ownerEmail, { email: ownerEmail, role: 'teacher', enabled: true, permissions: { [key]: true } }]]);
  let binding = { enabled: true, uid: identity.uid, email, ownerEmail, incarnation: 'original-member', credentialRevision: 'original-password' };
  let local = { access: { users: { [email]: { email, role: 'assistant', enabled: true, ownerEmail } } } };
  let account = { uid: 'original-child-google-uid', email, providers: ['google.com'] };
  const sessions = new Map(), effects = [], original = structuredClone(members);
  const context = {
    accounts: { session: async actor => { if (actor.uid !== identity.uid || members.get(email).enabled !== true) throw Error('denied'); return { ownerEmail, resetRequired: false }; } },
    store: { member: async key => members.get(key), binding: async () => binding },
    targets: { documents: async () => local, find: async () => account, create: async () => { effects.push('create'); return account = { uid: 'new-unused-system-uid', email }; },
      saveSession: async (system, id, row) => { sessions.set(id, structuredClone(row)); effects.push('session-only'); },
      session: async (system, id) => sessions.get(id), token: async (system, uid, claims) => { effects.push({ uid, claims, projectId: system.projectId }); return 'fake-custom-token'; } }, clock: () => 1000
  };
  return { service: broker(context), members, original, sessions, effects, setBinding: value => { binding = value; }, binding: () => binding,
    setLocal: value => { local = value; }, setAccount: value => { account = value; } };
}
test('same helper signs into existing child UID; no original profile, provider or permission is changed', async () => {
  const f = fixture(); const result = await f.service.exchange(identity, { system: 'serviceRecord' });
  assert.equal(result.uid, 'original-child-google-uid'); assert.equal(result.projectId, 'must-service-record-system');
  assert.equal(f.effects.includes('create'), false); assert.deepEqual(f.members, f.original);
  assert.equal(f.sessions.get(result.sessionId).portalUid, identity.uid);
  const token = f.effects.find(effect => effect.claims); assert.equal(token.claims.helperOwner, ownerEmail);
  assert.equal(token.claims.helperAuthTime, identity.authTime); assert.equal('password' in token.claims, false);
});
test('only a never-used system may create a new Auth user after all existing authorization checks pass', async () => {
  const f = fixture(); f.setAccount(null); await f.service.exchange(identity, { system: 'serviceRecord' }); assert.equal(f.effects.includes('create'), true); assert.deepEqual(f.members, f.original);
});
test('no forged system, owner or UID input is accepted', async () => {
  const f = fixture();
  for (const input of [{ system: '__proto__' }, { system: 'unknown' }, { system: 'serviceRecord', ownerEmail: 'other@example.edu' }, { system: 'serviceRecord', uid: 'teacher' }]) await assert.rejects(f.service.exchange(identity, input));
  assert.equal(f.effects.length, 0);
});
test('both helper and owner need the original system permission', async () => {
  for (const who of [email, ownerEmail]) {
    const f = fixture(); f.members.get(who).permissions = {}; await assert.rejects(f.service.exchange(identity, { system: 'serviceRecord' })); assert.equal(f.effects.length, 0);
  }
});
test('teacher/admin child records never become helper login tokens', async () => {
  for (const role of ['teacher', 'admin']) { const f = fixture(); f.setLocal({ access: { users: { [email]: { email, role, ownerEmail, enabled: true } } } }); await assert.rejects(f.service.exchange(identity, { system: 'serviceRecord' })); assert.equal(f.effects.length, 0); }
});
test('cross-teacher, disabled or missing child records are denied without modifying them', async () => {
  for (const row of [null, { email, role: 'assistant', ownerEmail: 'other@example.edu', enabled: true }, { email, role: 'assistant', ownerEmail, enabled: false }]) {
    const f = fixture(); f.setLocal({ access: { users: row ? { [email]: row } : {} } }); await assert.rejects(f.service.exchange(identity, { system: 'serviceRecord' })); assert.equal(f.effects.length, 0);
  }
});
test('reset password, re-created membership or reassignment blocks old child-session renewal', async () => {
  for (const mutate of [f => f.setBinding({ ...f.binding(), credentialRevision: 'reset' }), f => { f.members.get(email).incarnation = 'recreated'; }, f => { f.members.get(email).ownerEmail = 'other@example.edu'; }]) {
    const f = fixture(), result = await f.service.exchange(identity, { system: 'serviceRecord' }); mutate(f);
    await assert.rejects(f.service.renew(identity, { system: 'serviceRecord', sessionId: result.sessionId }));
  }
});
test('logout disables only the caller session; another user cannot revoke it', async () => {
  const f = fixture(), result = await f.service.exchange(identity, { system: 'serviceRecord' });
  await f.service.end({ ...identity, uid: 'other-uid', email: 'other@example.edu' }, { system: 'serviceRecord', sessionId: result.sessionId });
  assert.equal(f.sessions.get(result.sessionId).enabled, true);
  await f.service.end(identity, { system: 'serviceRecord', sessionId: result.sessionId }); assert.equal(f.sessions.get(result.sessionId).enabled, false);
});
test('all supported applications resolve only original assistant membership and owner', () => {
  const row = { email, role: 'assistant', ownerEmail, enabled: true };
  const docs = {
    serviceRecord: { member: row, access: { users: {} } }, administrativeDocuments: { member: row, access: { users: {} } },
    creditChecker: { member: row }, resourceInventory: { member: row },
    announcement: { access: { users: [row], assistants: [email], teachers: [], superAdmins: [] } },
    activity: { access: { users: [row], emails: [email] } }
  };
  for (const [key, system] of Object.entries(SYSTEMS)) assert.equal(targetHelper(system, email, ownerEmail, docs[key]).role, 'assistant');
  assert.throws(() => targetHelper(SYSTEMS.announcement, email, ownerEmail, { access: { users: [row], assistants: [email], teachers: [email] } }));
});
