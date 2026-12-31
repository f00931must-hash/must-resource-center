import http from 'node:http';
import { mkdir, readFile, writeFile, rename, chmod, lstat } from 'node:fs/promises';
import { randomBytes, generateKeyPairSync, privateDecrypt, createDecipheriv, constants } from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { firebaseRuntime } from './firebase-adapter.mjs';
import { PORTAL_PROJECT } from './systems.mjs';
import { reject, emailOf } from './policy.mjs';

const ROOT = 'master004400@gmail.com', ORIGIN = 'https://f00931must-hash.github.io';
const PRIVATE = '/private', FILE = PRIVATE + '/helper-credential.json';
const BUILD = '20261231-diagnostic2';
const enabled = process.env.HELPER_PASSWORD_ENABLED === 'true';
if (process.env.FIREBASE_AUTH_EMULATOR_HOST || process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Production NAS service cannot use emulators');
const publicApp = initializeApp({ projectId: PORTAL_PROJECT,
  credential: { getAccessToken: async () => { throw new Error('No privileged credentials for bootstrap verifier'); } } }, 'helper-public-verifier');
let runtime = null;
const challenges = new Map();
function credentialDocument(value) {
  if (!value || value.type !== 'service_account' || value.project_id !== PORTAL_PROJECT ||
      value.client_email !== `must-helper-credentials@${PORTAL_PROJECT}.iam.gserviceaccount.com` ||
      value.token_uri !== 'https://oauth2.googleapis.com/token' || value.universe_domain && value.universe_domain !== 'googleapis.com' ||
      typeof value.private_key !== 'string' || value.private_key.length > 12000) reject(400, 'invalid_credential_file');
  return value;
}
try {
  const info = await lstat(FILE);
  if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o077)) throw new Error('Unsafe private file');
  runtime = firebaseRuntime({ credential: credentialDocument(JSON.parse(await readFile(FILE, 'utf8'))) });
} catch { /* Remain inactive until the root teacher completes sealed setup. */ }

async function readBody(request) {
  if (!(request.headers['content-type'] || '').startsWith('application/json')) reject(415, 'json_required');
  const chunks = []; let length = 0;
  for await (const chunk of request) { length += chunk.length; if (length > 32768) reject(413, 'request_too_large'); chunks.push(chunk); }
  try { const body = JSON.parse(Buffer.concat(chunks).toString('utf8')); if (!body || Array.isArray(body) || typeof body !== 'object') reject(400, 'invalid_request'); return body; }
  catch { reject(400, 'invalid_request'); }
}
async function identityFor(request, setup) {
  const match = /^Bearer ([A-Za-z0-9_.-]{1,8192})$/.exec(request.headers.authorization || '');
  if (!match) reject(401, 'sign_in_required');
  if (!setup && !runtime) reject(503, 'helper_credentials_not_configured');
  let token;
  try { token = await (setup ? getAuth(publicApp) : runtime.firebase).verifyIdToken(match[1], !setup); }
  catch { reject(401, 'sign_in_required'); }
  const identity = { uid: token.uid, email: emailOf(token.email), emailVerified: token.email_verified === true,
    provider: token.firebase?.sign_in_provider, authTime: token.auth_time, now: Date.now() / 1000,
    helperBridge: token.helperBridge === 1 && token.helperProject === PORTAL_PROJECT,
    ...(token.firebase?.sign_in_provider === 'custom' ? { originAuthTime: token.helperAuthTime } : {}) };
  if (!setup && identity.provider === 'custom') {
    const session = await runtime.centralSession(token.helperSessionId);
    if (!identity.helperBridge || session?.enabled !== true || session.uid !== identity.uid || session.email !== identity.email || session.ownerEmail !== token.helperOwner || session.portalUid !== token.helperPortalUid || session.expiresAtMs <= Date.now()) reject(403, 'account_unavailable');
  }
  if (setup) {
    if (identity.email !== ROOT || !identity.emailVerified || identity.provider !== 'google.com' || !Number.isFinite(identity.authTime) || identity.now - identity.authTime > 300 || identity.authTime > identity.now) reject(403, 'root_google_reauthentication_required');
    const response = await fetch(`https://firestore.googleapis.com/v1/projects/${PORTAL_PROJECT}/databases/(default)/documents/portalUsers/${encodeURIComponent(ROOT)}`, {
      headers: { Authorization: 'Bearer ' + match[1] }, signal: AbortSignal.timeout(8000), redirect: 'error'
    });
    if (!response.ok) reject(403, 'root_not_authorized');
    const record = (await response.json()).fields;
    if (record?.enabled?.booleanValue !== true || record?.role?.stringValue !== 'admin') reject(403, 'root_not_authorized');
  }
  return identity;
}
async function setup(operation, identity, body) {
  if (operation === 'setup-key') {
    if (Object.keys(body).length) reject(400, 'unexpected_field');
    for (const [key, value] of challenges) if (value.expiry < Date.now()) challenges.delete(key);
    if (challenges.size >= 4) reject(429, 'helper_busy');
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 3072 });
    const challenge = randomBytes(32).toString('hex');
    challenges.set(challenge, { privateKey, email: identity.email, expiry: Date.now() + 120000 });
    return { ok: true, challenge, publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), configured: Boolean(runtime) };
  }
  if (Object.keys(body).some(key => !['challenge', 'wrappedKey', 'iv', 'ciphertext', 'replace'].includes(key)) || typeof body.replace !== 'boolean') reject(400, 'invalid_request');
  const pending = challenges.get(body.challenge); challenges.delete(body.challenge);
  if (!pending || pending.email !== identity.email || pending.expiry < Date.now()) reject(409, 'setup_expired');
  if (runtime && !body.replace) reject(409, 'credentials_already_configured');
  if (![body.wrappedKey, body.iv, body.ciphertext].every(value => typeof value === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(value)) || body.wrappedKey.length !== 512 || body.iv.length !== 16 || body.ciphertext.length > 24000) reject(400, 'invalid_envelope');
  let credential;
  try {
    const key = privateDecrypt({ key: pending.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(body.wrappedKey, 'base64'));
    const cipher = Buffer.from(body.ciphertext, 'base64'), decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(body.iv, 'base64'));
    decipher.setAAD(Buffer.from(JSON.stringify({ challenge: body.challenge, email: identity.email, purpose: 'helper-account-credentials' })));
    decipher.setAuthTag(cipher.subarray(-16));
    credential = credentialDocument(JSON.parse(Buffer.concat([decipher.update(cipher.subarray(0, -16)), decipher.final()]).toString('utf8')));
    key.fill(0);
  } catch { reject(400, 'invalid_envelope'); }
  const next = firebaseRuntime({ credential, namespace: 'helper-nas-' + randomBytes(6).toString('hex') });
  try { await next.firebase.getUser(identity.uid); if ((await next.store.member(ROOT))?.role !== 'admin') reject(403, 'root_not_authorized'); }
  catch { reject(503, 'credential_permission_check_failed'); }
  await mkdir(PRIVATE, { recursive: true, mode: 0o700 }); await chmod(PRIVATE, 0o700);
  const temporary = FILE + '.new';
  await writeFile(temporary, JSON.stringify(credential), { mode: 0o600 }); await chmod(temporary, 0o600); await rename(temporary, FILE);
  runtime = next;
  return { ok: true, configured: true, enabled };
}
const routes = new Map([['enable', 'enable'], ['reset', 'reset'], ['status', 'status'], ['session', 'session'], ['change-password', 'changePassword'], ['exchange', 'exchange'], ['renew', 'renew'], ['end-session', 'end-session']]);
const server = http.createServer(async (request, response) => {
  const send = (status, body) => { response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); response.end(JSON.stringify(body)); };
  let stage = 'request';
  try {
    if (request.method === 'GET' && request.url === '/healthz') return send(200, { ok: true, configured: Boolean(runtime), enabled, service: 'must-helper-nas', build: BUILD });
    if (request.headers.origin !== ORIGIN) reject(403, 'origin_denied');
    if (request.method !== 'POST') reject(405, 'method_not_allowed');
    const operation = /^\/v1\/([a-z-]+)$/.exec(request.url || '')?.[1], isSetup = ['setup-key', 'setup-credentials'].includes(operation);
    if (!isSetup && !routes.has(operation)) reject(404, 'not_found');
    if (!isSetup && !enabled) reject(503, 'helper_password_not_enabled');
    stage = 'identity';
    const identity = await identityFor(request, isSetup), body = await readBody(request);
    stage = operation;
    const result = isSetup ? await setup(operation, identity, body) : await runtime.invoke(routes.get(operation), identity, body);
    send(200, result);
  } catch (error) {
    const rawCode = String(error.code ?? error.errorInfo?.code ?? 'unknown');
    const code = /^[A-Za-z0-9_/-]{1,80}$/.test(rawCode) ? rawCode : 'unknown';
    // Never record request bodies, passwords, tokens, credential contents or error messages.
    const frames = String(error.stack || '').split('\n').slice(1, 5).filter(line => /^\s+at [A-Za-z0-9_.$ /():-]+$/.test(line));
    console.error(JSON.stringify({ event: 'helper_request_failed', build: BUILD, stage, code, frames }));
    send(error.status || 503, { ok: false, error: error.status && error.code ? error.code : 'helper_service_unavailable' });
  }
});
server.requestTimeout = 15000; server.headersTimeout = 10000;
server.listen(18081, '127.0.0.1', () => console.log(JSON.stringify({ event: 'helper_ready', build: BUILD, configured: Boolean(runtime), enabled })));
