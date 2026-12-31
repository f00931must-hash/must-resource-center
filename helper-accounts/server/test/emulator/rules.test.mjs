import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, collection, setDoc, updateDoc, Timestamp } from 'firebase/firestore';

const projectId = 'demo-must-helper-accounts';
const teacher = 'teacher@example.edu', other = 'other@example.edu', helper = 'helper@example.edu';
const createdAt = Timestamp.fromMillis(123000);
let env;
before(async () => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  env = await initializeTestEnvironment({ projectId, firestore: { host: '127.0.0.1', port: 18080, rules: readFileSync(new URL('../../../../firestore.rules', import.meta.url), 'utf8') } });
});
after(async () => { await env?.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, 'portalUsers', teacher), { email: teacher, role: 'teacher', enabled: true });
    await setDoc(doc(db, 'portalUsers', other), { email: other, role: 'teacher', enabled: true });
    await setDoc(doc(db, 'portalUsers', helper), { email: helper, role: 'assistant', enabled: true, ownerEmail: teacher, createdAt });
    await setDoc(doc(db, 'systems', 'test'), { name: 'test-only' });
    await setDoc(doc(db, 'helperPasswordBindings', helper), { enabled: true, resetRequired: false, email: helper, uid: 'helper-uid', ownerEmail: teacher, memberCreatedAt: createdAt });
  });
});
function context(email, uid, provider) {
  return env.authenticatedContext(uid, { email, auth_time: Math.floor(Date.now()/1000), email_verified: provider === 'google.com', firebase: { sign_in_provider: provider, identities: {} } }).firestore();
}
async function alter(collectionName, id, fields) {
  await env.withSecurityRulesDisabled(context => updateDoc(doc(context.firestore(), collectionName, id), fields));
}
test('teacher Google login and original helper Google login retain read access', async () => {
  for (const [email, uid] of [[teacher, 'teacher-uid'], [helper, 'helper-uid']]) await assertSucceeds(getDoc(doc(context(email, uid, 'google.com'), 'systems', 'test')));
});
test('teacher password login cannot read even with matching teacher email', async () => {
  await assertFails(getDoc(doc(context(teacher, 'teacher-uid', 'password'), 'systems', 'test')));
});
test('password helper needs a binding to the exact UID, owner and creation time', async () => {
  const db = context(helper, 'helper-uid', 'password');
  await assertSucceeds(getDoc(doc(db, 'systems', 'test')));
  await assertFails(getDoc(doc(context(helper, 'wrong-uid', 'password'), 'systems', 'test')));
  await alter('helperPasswordBindings', helper, { ownerEmail: other });
  await assertFails(getDoc(doc(db, 'systems', 'test')));
});
test('password helper cannot read until first-login password change is complete', async () => {
  await alter('helperPasswordBindings', helper, { resetRequired: true });
  await assertFails(getDoc(doc(context(helper, 'helper-uid', 'password'), 'systems', 'test')));
  await assertSucceeds(getDoc(doc(context(helper, 'helper-uid', 'google.com'), 'systems', 'test')));
});
test('disabled helper binding, changed member creation time and disabled owner each block access', async () => {
  const db = context(helper, 'helper-uid', 'password');
  await alter('helperPasswordBindings', helper, { enabled: false });
  await assertFails(getDoc(doc(db, 'systems', 'test')));
  await alter('helperPasswordBindings', helper, { enabled: true });
  await alter('portalUsers', helper, { createdAt: Timestamp.fromMillis(456000) });
  await assertFails(getDoc(doc(db, 'systems', 'test')));
  await alter('portalUsers', helper, { createdAt });
  await alter('portalUsers', teacher, { enabled: false });
  await assertFails(getDoc(doc(db, 'systems', 'test')));
});
test('helper cannot create a helper or modify their own role/permissions', async () => {
  const db = context(helper, 'helper-uid', 'password');
  await assertFails(setDoc(doc(db, 'portalUsers', 'new@example.edu'), { email: 'new@example.edu', role: 'assistant', enabled: true, ownerEmail: helper }));
  await assertFails(updateDoc(doc(db, 'portalUsers', helper), { role: 'admin' }));
  await assertFails(updateDoc(doc(db, 'portalUsers', helper), { permissions: { administrativeDocuments: true } }));
});
test('teacher can edit own helper but cannot modify another teacher or take another helper', async () => {
  const db = context(teacher, 'teacher-uid', 'google.com');
  await assertSucceeds(updateDoc(doc(db, 'portalUsers', helper), { displayName: 'test-only' }));
  await assertFails(updateDoc(doc(context(other, 'other-uid', 'google.com'), 'portalUsers', helper), { ownerEmail: other }));
  await assertFails(updateDoc(doc(db, 'portalUsers', other), { role: 'assistant', ownerEmail: teacher }));
});
test('credential metadata and locks have no direct client read/write access', async () => {
  for (const db of [context(teacher, 'teacher-uid', 'google.com'), context(helper, 'helper-uid', 'password')]) {
    await assertFails(getDoc(doc(db, 'helperPasswordBindings', helper)));
    await assertFails(getDocs(collection(db, 'helperPasswordBindings')));
    await assertFails(setDoc(doc(db, 'helperPasswordBindings', helper), { uid: 'forged' }));
    await assertFails(setDoc(doc(db, 'helperPasswordLocks', helper), { id: 'forged' }));
  }
});
test('unlisted Auth account cannot read portal data', async () => {
  await assertFails(getDoc(doc(context('unlisted@example.edu', 'unlisted-uid', 'password'), 'systems', 'test')));
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'systems', 'test')));
});
test('valid helper keeps existing group-scoped metadata writes but cannot write another teacher group', async () => {
  const db = context(helper, 'helper-uid', 'password');
  const payload = { senderEmail: helper, recipientEmail: teacher, groupOwnerEmail: teacher, name: 'emulator-only' };
  await assertSucceeds(setDoc(doc(db, 'fileExchange', 'own-group-test'), payload));
  await assertFails(setDoc(doc(db, 'fileExchange', 'other-group-test'), { ...payload, groupOwnerEmail: other, recipientEmail: other }));
});
test('portal delegated inventory session remains helper-only and expires', async () => {
  const sessionId = '22222222-2222-4222-8222-222222222222';
  await env.withSecurityRulesDisabled(context => setDoc(doc(context.firestore(), 'helperLoginSessions', sessionId), { enabled: true, uid: 'helper-uid', ownerEmail: teacher, expiresAtMs: Date.now() + 600000 }));
  const db = env.authenticatedContext('helper-uid', { email: helper, email_verified: false,
    firebase: { sign_in_provider: 'custom', identities: {} }, helperBridge: 1, helperProject: 'must-resource-center-portal', helperSessionId: sessionId, helperAuthTime: Math.floor(Date.now()/1000) }).firestore();
  await assertSucceeds(getDoc(doc(db, 'systems', 'test')));
  await alter('helperLoginSessions', sessionId, { expiresAtMs: 0 });
  await assertFails(getDoc(doc(db, 'systems', 'test')));
});
test('password helper must reauthenticate after four hours even when the stored binding is enabled', async () => {
  const db = env.authenticatedContext('helper-uid', { email: helper, auth_time: Math.floor(Date.now()/1000)-18000, email_verified: false,
    firebase: { sign_in_provider: 'password', identities: {} } }).firestore();
  await assertFails(getDoc(doc(db, 'systems', 'test')));
});
