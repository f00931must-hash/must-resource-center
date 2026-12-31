import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import { getAuth, signOut, onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import { firebaseConfig } from '../firebase-config.js';
import { helperAccounts } from './config.mjs';
const auth = getAuth(initializeApp(firebaseConfig));
const origin = location.origin;
const parents = new Map([
  ['/must-service-record-system/', 'serviceRecord'], ['/must-admin-document-system/', 'administrativeDocuments'],
  ['/must-credit-checker/', 'creditChecker'], ['/must-resource-platform/admin/', 'announcement'],
  ['/must-activity-system/admin/', 'activity'], ['/must-resource-inventory-system/', 'resourceInventory']
]);
let system = null;
try { const referrer = new URL(document.referrer); if (referrer.origin === origin) system = [...parents].find(([path]) => referrer.pathname.startsWith(path))?.[1] || null; } catch {}
const send = data => { if (system && parent !== window) parent.postMessage({ channel: 'must-helper-bridge-v1', ...data }, origin); };
async function api(operation, body) {
  if (!helperAccounts.enabled || !auth.currentUser) throw Object.assign(new Error('Unavailable'), { code: 'helper_not_enabled' });
  const response = await fetch(helperAccounts.apiBase + '/v1/' + operation, { method: 'POST', headers: {
    Authorization: 'Bearer ' + await auth.currentUser.getIdToken(), 'Content-Type': 'application/json'
  }, body: JSON.stringify(body), credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(18000) });
  const data = await response.json();
  if (!response.ok || data.ok !== true) throw Object.assign(new Error('Denied'), { code: data.error || 'helper_unavailable' });
  return data;
}
window.addEventListener('message', async event => {
  const message = event.data;
  if (!system || event.source !== parent || event.origin !== origin || message?.channel !== 'must-helper-parent-v1' || typeof message.requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(message.requestId)) return;
  const reply = data => send({ requestId: message.requestId, ...data });
  try {
    await auth.authStateReady();
    const user = auth.currentUser, token = user ? await user.getIdTokenResult() : null;
    const passwordHelper = token?.signInProvider === 'password' || token?.signInProvider === 'custom' && token.claims.helperBridge === 1 && token.claims.helperProject === 'must-resource-center-portal';
    if (message.operation === 'mode') { reply({ ok: true, mode: passwordHelper ? 'helper' : user ? 'google' : 'anonymous', ...(passwordHelper ? { uid: user.uid } : {}) }); return; }
    if (!passwordHelper) { reply({ ok: false, error: 'no_helper_session' }); return; }
    if (message.operation === 'logout') { await signOut(auth); reply({ ok: true }); return; }
    if (message.operation === 'exchange') { reply(await api('exchange', { system })); return; }
    if (['renew', 'end-session'].includes(message.operation) && /^[a-f0-9-]{36}$/.test(message.sessionId || '')) { reply(await api(message.operation, { system, sessionId: message.sessionId })); return; }
    reply({ ok: false, error: 'unsupported_bridge_request' });
  } catch (error) { reply({ ok: false, error: /^[a-z0-9_]{1,80}$/.test(error.code || '') ? error.code : 'helper_unavailable' }); }
});
onAuthStateChanged(auth, () => send({ changed: true }));
send({ ready: true });
