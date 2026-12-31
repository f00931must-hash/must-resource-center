import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { commands, reject, emailOf } from './policy.mjs';

const localTest = process.env.NODE_ENV === 'test' &&
  /^127\.0\.0\.1:\d+$/.test(process.env.FIREBASE_AUTH_EMULATOR_HOST || '') &&
  /^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '');
if (!localTest && (process.env.FIREBASE_AUTH_EMULATOR_HOST || process.env.FIRESTORE_EMULATOR_HOST)) throw new Error('Emulators require isolated local test mode');
const PROJECT = localTest ? 'demo-must-helper-accounts' : 'must-resource-center-portal';
const app = initializeApp({ credential: applicationDefault(), projectId: PROJECT });
const firebase = getAuth(app), db = getFirestore(app);
const ORIGIN = 'https://f00931must-hash.github.io';
const ENABLED = process.env.HELPER_PASSWORD_ENABLED === 'true';
const store = {
  async member(email) {
    const snap = await db.collection('portalUsers').doc(emailOf(email)).get();
    return snap.exists ? { ...snap.data(), incarnation: `${snap.createTime.seconds}:${snap.createTime.nanoseconds}` } : null;
  },
  async binding(email) {
    return (await db.collection('helperPasswordBindings').doc(emailOf(email)).get()).data() || null;
  },
  async saveBinding(email, data) {
    await db.collection('helperPasswordBindings').doc(emailOf(email)).set({ ...data, updatedAt: FieldValue.serverTimestamp() });
  },
  async lock(email, action) {
    const ref = db.collection('helperPasswordLocks').doc(emailOf(email)), id = randomUUID();
    await db.runTransaction(async tx => {
      const current = await tx.get(ref);
      if (current.exists && current.data().expiresAt.toMillis() > Date.now()) reject(409, 'account_busy');
      tx.set(ref, { id, expiresAt: Timestamp.fromMillis(Date.now() + 120000) });
    });
    try { return await action(); }
    finally {
      await db.runTransaction(async tx => { const snap = await tx.get(ref); if (snap.data()?.id === id) tx.delete(ref); });
    }
  }
};
const auth = {
  async find(email) {
    try { const user = await firebase.getUserByEmail(email); return { uid: user.uid, disabled: user.disabled, providers: user.providerData.map(p => p.providerId) }; }
    catch (error) { if (error.code === 'auth/user-not-found') return null; throw error; }
  },
  setPassword: (uid, password) => firebase.updateUser(uid, { password }),
  create: (email, password) => firebase.createUser({ email, password }),
  revoke: uid => firebase.revokeRefreshTokens(uid)
};
const service = commands({ store, auth });
const routes = { '/v1/enable': 'enable', '/v1/reset': 'reset', '/v1/status': 'status', '/v1/session': 'session', '/v1/change-password': 'changePassword' };
async function body(req) {
  if (!(req.headers['content-type'] || '').startsWith('application/json')) reject(415, 'json_required');
  let bytes = 0; const chunks = [];
  for await (const chunk of req) { bytes += chunk.length; if (bytes > 4096) reject(413, 'request_too_large'); chunks.push(chunk); }
  try { const data = JSON.parse(Buffer.concat(chunks).toString('utf8')); if (!data || Array.isArray(data) || typeof data !== 'object') reject(400, 'invalid_request'); return data; }
  catch { reject(400, 'invalid_request'); }
}
const server = http.createServer(async (req, res) => {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Vary': 'Origin' };
  const send = (status, data) => { res.writeHead(status, headers); res.end(JSON.stringify(data)); };
  try {
    if (req.url === '/healthz' && req.method === 'GET') return send(200, { ok: true, service: 'must-helper-accounts', enabled: ENABLED });
    if (req.headers.origin !== ORIGIN) reject(403, 'origin_denied');
    headers['Access-Control-Allow-Origin'] = ORIGIN;
    if (req.method === 'OPTIONS') { Object.assign(headers, { 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '600' }); return send(204, null); }
    if (!ENABLED) reject(503, 'helper_password_not_enabled');
    const path = req.url, operation = routes[path];
    if (!operation) reject(404, 'not_found');
    if (req.method !== 'POST') reject(405, 'method_not_allowed');
    const match = /^Bearer ([A-Za-z0-9_.-]{1,8192})$/.exec(req.headers.authorization || '');
    if (!match) reject(401, 'sign_in_required');
    let token;
    try { token = await firebase.verifyIdToken(match[1], true); } catch { reject(401, 'sign_in_required'); }
    const identity = { uid: token.uid, email: emailOf(token.email), emailVerified: token.email_verified === true,
      provider: token.firebase?.sign_in_provider, authTime: token.auth_time, now: Date.now() / 1000 };
    const result = await service[operation](identity, await body(req));
    send(200, result);
  } catch (error) {
    // No token, email, password, SDK exception, or request body is logged/returned.
    send(error.status || 503, { ok: false, error: error.code && error.status ? error.code : 'account_service_unavailable' });
  }
});
server.requestTimeout = 15000;
server.headersTimeout = 10000;
server.keepAliveTimeout = 5000;
server.listen(Number(process.env.PORT || 8080), localTest ? '127.0.0.1' : '0.0.0.0');
