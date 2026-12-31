import { initializeApp, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { randomUUID } from 'node:crypto';
import { commands, reject, emailOf } from './policy.mjs';
import { broker } from './broker.mjs';
import { PORTAL_PROJECT } from './systems.mjs';

export function firebaseRuntime({ credential, projectOverrides = {}, namespace = 'helper-nas' }) {
  const apps = new Map(), project = id => projectOverrides[id] || id;
  const centralCredential = credential?.getAccessToken ? credential : cert(credential);
  function application(id) {
    if (!apps.has(id)) {
      // The public Credential interface deliberately selects the SDK's IAM
      // signer for child projects. Only the central private key is on the NAS.
      const authCredential = id === PORTAL_PROJECT ? centralCredential : { getAccessToken: () => centralCredential.getAccessToken() };
      apps.set(id, initializeApp({ credential: authCredential, projectId: project(id),
        ...(id !== PORTAL_PROJECT ? { serviceAccountId: `must-helper-signer@${id}.iam.gserviceaccount.com` } : {}) }, `${namespace}:${id}`));
    }
    return apps.get(id);
  }
  const central = application(PORTAL_PROJECT), firebase = getAuth(central), db = getFirestore(central);
  const member = async email => {
    const snap = await db.collection('portalUsers').doc(emailOf(email)).get();
    return snap.exists ? { ...snap.data(), incarnation: `${snap.createTime.seconds}:${snap.createTime.nanoseconds}` } : null;
  };
  const store = {
    member,
    async binding(email) { return (await db.collection('helperPasswordBindings').doc(emailOf(email)).get()).data() || null; },
    async saveBinding(email, data) { await db.collection('helperPasswordBindings').doc(emailOf(email)).set({ ...data, updatedAt: FieldValue.serverTimestamp() }); },
    async lock(email, action) {
      const ref = db.collection('helperPasswordLocks').doc(emailOf(email)), id = randomUUID();
      await db.runTransaction(async tx => { const snap = await tx.get(ref); if (snap.exists && snap.data().expiresAt.toMillis() > Date.now()) reject(409, 'account_busy'); tx.set(ref, { id, expiresAt: Timestamp.fromMillis(Date.now() + 120000) }); });
      try { return await action(); } finally { await db.runTransaction(async tx => { const snap = await tx.get(ref); if (snap.data()?.id === id) tx.delete(ref); }); }
    }
  };
  const find = async (firebaseAuth, email) => {
    try { const user = await firebaseAuth.getUserByEmail(email); return { uid: user.uid, email: user.email, disabled: user.disabled, providers: user.providerData.map(p => p.providerId) }; }
    catch (error) { if (error.code === 'auth/user-not-found') return null; throw error; }
  };
  const accounts = commands({ store, auth: { find: email => find(firebase, email),
    create: (email, password) => firebase.createUser({ email, password }), setPassword: (uid, password) => firebase.updateUser(uid, { password }), revoke: uid => firebase.revokeRefreshTokens(uid) } });
  const targets = {
    async documents(system, email) {
      if (system.mode === 'portal') return { member: await member(email) };
      const childDb = getFirestore(application(system.projectId));
      const get = async path => (await childDb.doc(path).get()).data() || null;
      if (system.mode === 'credit') return { member: await get('authorizedUsers/' + email) };
      if (system.mode === 'service') return { access: await get('settings/serviceAccess'), member: await get('serviceAssistants/' + email) };
      if (system.mode === 'documents') return { access: await get('settings/adminAccess'), member: await get('administrativeAssistants/' + email) };
      return { access: await get('settings/admins') };
    },
    find: (system, email) => find(getAuth(application(system.projectId)), email),
    async create(system, email) {
      const child = getAuth(application(system.projectId));
      try { const user = await child.createUser({ email }); return { uid: user.uid, email: user.email }; }
      catch (error) { if (error.code === 'auth/email-already-exists') return find(child, email); throw error; }
    },
    session: async (system, sessionId) => (await getFirestore(application(system.projectId)).collection('helperLoginSessions').doc(sessionId).get()).data() || null,
    saveSession: (system, sessionId, data) => getFirestore(application(system.projectId)).collection('helperLoginSessions').doc(sessionId).set(data),
    token: (system, uid, claims) => getAuth(application(system.projectId)).createCustomToken(uid, claims)
  };
  const bridge = broker({ accounts, store, targets });
  return { firebase, store, accounts, bridge, applications: apps,
    async centralSession(id) { if (!/^[a-f0-9-]{36}$/.test(id || '')) reject(403, 'account_unavailable'); return (await db.collection('helperLoginSessions').doc(id).get()).data(); },
    invoke(operation, identity, body) {
      if (Object.hasOwn(accounts, operation)) return accounts[operation](identity, body);
      if (operation === 'exchange') return bridge.exchange(identity, body);
      if (operation === 'renew') return bridge.renew(identity, body);
      if (operation === 'end-session') return bridge.end(identity, body);
      reject(404, 'not_found');
    }
  };
}
