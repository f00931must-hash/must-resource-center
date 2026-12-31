import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { initializeApp as initializeAdmin, deleteApp as deleteAdmin } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, GoogleAuthProvider, signInWithCredential, signInWithEmailAndPassword, signOut } from 'firebase/auth';

const projectId = 'demo-must-helper-accounts', origin = 'https://f00931must-hash.github.io';
const teacherEmail = 'teacher@example.edu', helperEmail = 'helper@example.edu';
const temporaryPassword = 'Temporary-Test-Only-4711', personalPassword = 'Personal-Test-Only-9237';
let processHandle, admin, db, adminAuth, teacherApp, helperApp, teacherAuth, helperAuth, serverOutput = '';
function googleCredential(email, sub) {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub, email, email_verified: true, name: 'Emulator Test', iss: 'https://accounts.google.com', aud: 'emulator-only', iat: Math.floor(Date.now() / 1000) })).toString('base64url');
  return GoogleAuthProvider.credential(header + '.' + payload + '.');
}
async function call(path, user, body = {}, extraHeaders = {}) {
  const response = await fetch('http://127.0.0.1:18444' + path, { method: 'POST', headers: {
    Origin: origin, 'Content-Type': 'application/json', ...(user ? { Authorization: 'Bearer ' + await user.getIdToken() } : {}), ...extraHeaders
  }, body: JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
before(async () => {
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, '127.0.0.1:19099');
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:18080');
  admin = initializeAdmin({ projectId }, 'isolated-emulator-test'); db = getFirestore(admin); adminAuth = getAdminAuth(admin);
  teacherApp = initializeApp({ projectId, apiKey: 'fake-emulator-key', authDomain: projectId + '.firebaseapp.com' }, 'teacher-test');
  helperApp = initializeApp({ projectId, apiKey: 'fake-emulator-key', authDomain: projectId + '.firebaseapp.com' }, 'helper-test');
  teacherAuth = getAuth(teacherApp); helperAuth = getAuth(helperApp);
  connectAuthEmulator(teacherAuth, 'http://127.0.0.1:19099', { disableWarnings: true });
  connectAuthEmulator(helperAuth, 'http://127.0.0.1:19099', { disableWarnings: true });
  await signInWithCredential(teacherAuth, googleCredential(teacherEmail, 'teacher-google-id'));
  await signInWithCredential(helperAuth, googleCredential(helperEmail, 'helper-google-id'));
  await db.collection('portalUsers').doc(teacherEmail).set({ email: teacherEmail, role: 'teacher', enabled: true, displayName: '原老師姓名' });
  await db.collection('portalUsers').doc(helperEmail).set({ email: helperEmail, role: 'assistant', ownerEmail: teacherEmail, enabled: true, displayName: '原小幫手姓名', createdAt: Timestamp.fromMillis(1000), permissions: { serviceRecord: true } });
  await db.collection('students').doc('keep').set({ name: '假資料：不可變更', ownerEmail: teacherEmail });
  await db.collection('records').doc('keep').set({ summary: '假紀錄：不可變更' });
  processHandle = spawn(process.execPath, ['server.mjs'], { cwd: new URL('../../', import.meta.url), env: {
    ...process.env, NODE_ENV: 'test', HELPER_PASSWORD_ENABLED: 'true', PORT: '18444'
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  processHandle.stdout.on('data', value => { serverOutput += value.toString(); });
  processHandle.stderr.on('data', value => { serverOutput += value.toString(); });
  let ready = false;
  for (let n = 0; n < 80; n++) {
    try { const response = await fetch('http://127.0.0.1:18444/healthz'); if (response.ok) { ready = true; break; } } catch {}
    if (processHandle.exitCode !== null) break;
    await delay(100);
  }
  assert.equal(ready, true, 'isolated credential server must start');
});
after(async () => {
  processHandle?.kill('SIGTERM');
  if (teacherAuth) await signOut(teacherAuth); if (helperAuth) await signOut(helperAuth);
  if (teacherApp) await deleteApp(teacherApp); if (helperApp) await deleteApp(helperApp);
  if (db) await db.terminate(); if (admin) await deleteAdmin(admin);
  assert.equal(serverOutput.includes(temporaryPassword), false);
  assert.equal(serverOutput.includes(personalPassword), false);
});
test('real Admin/Client SDK emulator flow adds platform password and preserves Google identity and all business/profile data', async () => {
  const originalUid = helperAuth.currentUser.uid;
  const helperBefore = (await db.collection('portalUsers').doc(helperEmail).get()).data();
  const teacherBefore = (await db.collection('portalUsers').doc(teacherEmail).get()).data();
  const studentBefore = (await db.collection('students').doc('keep').get()).data();
  const recordBefore = (await db.collection('records').doc('keep').get()).data();
  assert.equal((await call('/v1/enable', teacherAuth.currentUser, { email: helperEmail, password: temporaryPassword })).status, 200);
  await signOut(helperAuth);
  const passwordUser = (await signInWithEmailAndPassword(helperAuth, helperEmail, temporaryPassword)).user;
  assert.equal(passwordUser.uid, originalUid);
  const first = await call('/v1/session', passwordUser);
  assert.equal(first.status, 200); assert.equal(first.data.resetRequired, true);
  const change = await call('/v1/change-password', passwordUser, { password: personalPassword });
  assert.equal(change.status, 200);
  await signOut(helperAuth);
  await assert.rejects(signInWithEmailAndPassword(helperAuth, helperEmail, temporaryPassword));
  const ownPasswordUser = (await signInWithEmailAndPassword(helperAuth, helperEmail, personalPassword)).user;
  assert.equal(ownPasswordUser.uid, originalUid);
  assert.equal((await call('/v1/session', ownPasswordUser)).data.resetRequired, false);
  await signOut(helperAuth);
  const googleAgain = (await signInWithCredential(helperAuth, googleCredential(helperEmail, 'helper-google-id'))).user;
  assert.equal(googleAgain.uid, originalUid);
  assert.ok((await adminAuth.getUser(originalUid)).providerData.some(provider => provider.providerId === 'google.com'));
  assert.deepEqual((await db.collection('portalUsers').doc(helperEmail).get()).data(), helperBefore);
  assert.deepEqual((await db.collection('portalUsers').doc(teacherEmail).get()).data(), teacherBefore);
  assert.deepEqual((await db.collection('students').doc('keep').get()).data(), studentBefore);
  assert.deepEqual((await db.collection('records').doc('keep').get()).data(), recordBefore);
  const binding = (await db.collection('helperPasswordBindings').doc(helperEmail).get()).data();
  assert.equal(JSON.stringify(binding).includes(temporaryPassword), false);
  assert.equal(JSON.stringify(binding).includes(personalPassword), false);
});
test('public HTTP endpoint rejects missing token, wrong origin, unsupported fields and malformed JSON', async () => {
  assert.equal((await call('/v1/status', null, { email: helperEmail })).status, 401);
  assert.equal((await call('/v1/status', teacherAuth.currentUser, { email: helperEmail }, { Origin: 'https://wrong.example' })).status, 403);
  assert.equal((await call('/v1/enable', teacherAuth.currentUser, { email: helperEmail, password: temporaryPassword, role: 'admin' })).status, 400);
  const response = await fetch('http://127.0.0.1:18444/v1/status', { method: 'POST', headers: { Origin: origin, Authorization: 'Bearer ' + await teacherAuth.currentUser.getIdToken(), 'Content-Type': 'application/json' }, body: '{' });
  assert.equal(response.status, 400);
});
