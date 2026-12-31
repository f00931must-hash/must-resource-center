import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';
const root = new URL('../../../../children/', import.meta.url);
const email = 'helper@example.edu', ownerEmail = 'teacher@example.edu', other = 'other@example.edu';
const sessionId = '11111111-1111-4111-8111-111111111111', uid = 'original-child-google-uid';
const cases = [
  ['must-service-record-system', 'must-service-record-system', 'firestore.rules', 'service'],
  ['must-admin-document-system', 'must-administrative-document', 'firestore.rules', 'documents'],
  ['must-credit-checker', 'must-credit-checker', 'firestore.rules', 'credit'],
  ['must-resource-platform', 'must-resource-platform', 'firebase/firestore.rules', 'announcement'],
  ['must-activity-system', 'must-activity-form', 'firebase/firestore.rules', 'activity']
];
for (const [repo, project, file, kind] of cases) test(repo + ': delegated login preserves original helper access and cannot become teacher', async () => {
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:18080');
  const env = await initializeTestEnvironment({ projectId: 'demo-must-helper-accounts', firestore: { host: '127.0.0.1', port: 18080, rules: readFileSync(new URL(repo + '/' + file, root), 'utf8') } });
  const helper = { email, ownerEmail, role: 'assistant', enabled: true }, teacher = { email: ownerEmail, ownerEmail, role: 'teacher', enabled: true };
  const baseUsers = { [email]: helper, [ownerEmail]: teacher };
  let privatePath, foreignPath;
  async function admin(change) { await env.withSecurityRulesDisabled(context => change(context.firestore())); }
  try {
    await env.clearFirestore();
    await admin(async db => {
      await setDoc(doc(db, 'helperLoginSessions', sessionId), { enabled: true, uid, email, ownerEmail, portalUid: 'portal-helper-uid', expiresAtMs: Date.now() + 600000, memberIndex: 0 });
      if (kind === 'service') {
        await setDoc(doc(db, 'settings', 'serviceAccess'), { users: baseUsers });
        await setDoc(doc(db, 'students', 'own'), { ownerEmail, createdBy: email, deleted: false });
        await setDoc(doc(db, 'records', 'own'), { ownerEmail, createdBy: email, studentId: 'own', deleted: false });
        await setDoc(doc(db, 'records', 'foreign'), { ownerEmail: other, createdBy: other, studentId: 'foreign', deleted: false });
        privatePath = 'records/own'; foreignPath = 'records/foreign';
      } else if (kind === 'documents') {
        await setDoc(doc(db, 'settings', 'adminAccess'), { users: baseUsers });
        await setDoc(doc(db, 'adminDocuments', 'own'), { ownerEmail, ownerUid: uid });
        await setDoc(doc(db, 'adminDocuments', 'foreign'), { ownerEmail: other, ownerUid: 'other-uid' });
        privatePath = 'adminDocuments/own'; foreignPath = 'adminDocuments/foreign';
      } else if (kind === 'credit') {
        await setDoc(doc(db, 'authorizedUsers', email), helper); await setDoc(doc(db, 'authorizedUsers', ownerEmail), teacher);
        await setDoc(doc(db, 'students', 'own'), { ownerEmail, creditHolding: false });
        await setDoc(doc(db, 'students', 'foreign'), { ownerEmail: other, creditHolding: false });
        privatePath = 'students/own'; foreignPath = 'students/foreign';
      } else {
        await setDoc(doc(db, 'settings', 'admins'), { users: [helper, teacher], emails: [email, ownerEmail], assistants: [email], teachers: [ownerEmail], superAdmins: [] });
        if (kind === 'announcement') { await setDoc(doc(db, 'announcements', 'draft'), { published: false }); privatePath = 'settings/admins'; }
        else { await setDoc(doc(db, 'activities', 'own'), { title: 'fake test activity' }); await setDoc(doc(db, 'activities', 'own', 'insurance', 'test'), { name: 'fake test data' }); privatePath = 'activities/own/insurance/test'; }
      }
    });
    const context = (provider, actorEmail = email, actorUid = uid) => env.authenticatedContext(actorUid, { email: actorEmail, email_verified: true,
      firebase: { sign_in_provider: provider, identities: {} }, helperBridge: 1, helperSessionId: sessionId, helperOwner: ownerEmail, helperPortalUid: 'portal-helper-uid', helperProject: project }).firestore();
    const google = context('google.com'), custom = context('custom'), teacherGoogle = context('google.com', ownerEmail, 'teacher-uid');
    await assertSucceeds(getDoc(doc(google, privatePath))); await assertSucceeds(getDoc(doc(custom, privatePath)));
    if (foreignPath) { await assertFails(getDoc(doc(google, foreignPath))); await assertFails(getDoc(doc(custom, foreignPath))); }
    if (kind === 'announcement') {
      await assertSucceeds(updateDoc(doc(custom, 'announcements', 'draft'), { published: false, content: 'fake' }));
      await assertFails(updateDoc(doc(custom, 'announcements', 'draft'), { published: true }));
      await assertSucceeds(updateDoc(doc(teacherGoogle, 'announcements', 'draft'), { published: true }));
    }
    await admin(db => updateDoc(doc(db, 'helperLoginSessions', sessionId), { enabled: false }));
    await assertFails(getDoc(doc(custom, privatePath)));
    await assertSucceeds(getDoc(doc(google, privatePath)));
    await admin(db => updateDoc(doc(db, 'helperLoginSessions', sessionId), { enabled: true, expiresAtMs: 0 }));
    await assertFails(getDoc(doc(custom, privatePath)));
    await admin(db => updateDoc(doc(db, 'helperLoginSessions', sessionId), { expiresAtMs: Date.now() + 600000 }));
    // Promote only the simulated child record, then confirm the old helper token
    // cannot inherit teacher/admin powers. Production documents are never used.
    await admin(async db => {
      if (kind === 'credit') await updateDoc(doc(db, 'authorizedUsers', email), { role: 'admin' });
      else if (kind === 'service' || kind === 'documents') await setDoc(doc(db, 'settings', kind === 'service' ? 'serviceAccess' : 'adminAccess'), { users: { [ownerEmail]: teacher, [email]: { ...helper, role: 'admin' } } });
      else await setDoc(doc(db, 'settings', 'admins'), { users: [{ ...helper, role: 'teacher' }, teacher], emails: [email, ownerEmail], assistants: [], teachers: [email, ownerEmail], superAdmins: [] });
    });
    await assertFails(getDoc(doc(custom, privatePath)));
    await assertFails(getDoc(doc(context('custom', ownerEmail, 'teacher-uid'), privatePath)));
    await assertFails(setDoc(doc(custom, 'helperLoginSessions', sessionId), { enabled: true, uid }));
  } finally { await env.cleanup(); }
});
