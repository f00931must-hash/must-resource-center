import { helperAccounts } from './config.mjs';
const ORIGIN = 'https://f00931must-hash.github.io';
const BRIDGE = ORIGIN + '/must-resource-center/helper-accounts/session-bridge.html?v=20261231-nas1';
const RETURN = ORIGIN + '/must-resource-center/';
export async function prepareHelperSession({ auth, system, signInWithCustomToken, signOut, setPersistence, browserLocalPersistence }) {
  if (!helperAccounts.enabled) return { logout: () => signOut(auth), beforeGoogleLogin: async () => {}, system };
  const loginButton = document.getElementById('loginBtn');
  if (loginButton) {
    loginButton.textContent = '老師使用 Google 登入';
    const helperLink = document.createElement('a');
    helperLink.href = RETURN; helperLink.textContent = '小幫手：回入口使用帳號密碼登入';
    helperLink.style.cssText = 'display:block;margin:16px 0;text-align:center;';
    loginButton.after(helperLink);
  }
  const progress = document.createElement('div');
  progress.setAttribute('role', 'status'); progress.setAttribute('aria-live', 'polite');
  progress.textContent = '正在確認登入身分，請稍候…';
  progress.style.cssText = 'position:fixed;inset:0;z-index:9999;display:grid;place-items:center;background:#f6f8f9f5;color:#384d45;font:18px system-ui;';
  document.body.append(progress);
  const pending = new Map(), frame = document.createElement('iframe');
  frame.hidden = true; frame.title = '資源教室登入銜接'; frame.referrerPolicy = 'same-origin';
  let readyResolve, sessionId = null, ownUid = null, portalUid = null, mode = 'unknown', initializing = true, stopped = false, renewal;
  const ready = new Promise(resolve => { readyResolve = resolve; });
  let stage = 'bridge';
  const report = (error = {}) => {
    if (document.getElementById('mustHelperLoginNotice')) return;
    const box = document.createElement('div'); box.id = 'mustHelperLoginNotice'; box.setAttribute('role', 'status');
    box.style.cssText = 'position:fixed;bottom:16px;left:16px;right:16px;z-index:10000;padding:14px 18px;background:#fff7df;border:1px solid #d9c58c;border-radius:12px;color:#384d45;font:15px system-ui;';
    const code = error.code || error.message || 'session_changed';
    const safeCode = /^[a-zA-Z0-9_/-]{1,80}$/.test(code) ? code : 'helper_unavailable';
    box.append(document.createTextNode('小幫手登入未完成（' + stage + '：' + safeCode + '）。請將此代碼提供給管理員確認。 '));
    const link = document.createElement('a'); link.href = RETURN; link.textContent = '回入口網站'; box.append(link); document.body.append(box);
  };
  function request(operation, extra = {}) {
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(requestId); reject(new Error('bridge_timeout')); }, 20000);
      pending.set(requestId, { resolve, reject, timer });
      frame.contentWindow.postMessage({ channel: 'must-helper-parent-v1', requestId, operation, ...extra }, ORIGIN);
    });
  }
  const currentCustom = async () => auth.currentUser && (await auth.currentUser.getIdTokenResult()).signInProvider === 'custom';
  async function disconnect() {
    clearInterval(renewal); sessionId = null; ownUid = null;
    if (await currentCustom()) await signOut(auth);
  }
  const listener = event => {
    const message = event.data;
    if (event.origin !== ORIGIN || event.source !== frame.contentWindow || message?.channel !== 'must-helper-bridge-v1') return;
    if (message.ready) readyResolve();
    if (message.requestId && pending.has(message.requestId)) {
      const call = pending.get(message.requestId); clearTimeout(call.timer); pending.delete(message.requestId);
      if (message.ok === true) call.resolve(message); else call.reject(Object.assign(new Error('bridge_denied'), { code: message.error }));
    }
    if (message.changed && !initializing && !stopped) {
      void request('mode').then(async state => { mode = state.mode; if (mode !== 'helper' || state.uid !== portalUid) { await disconnect(); if (mode === 'helper') report(); } }).catch(() => {});
    }
  };
  window.addEventListener('message', listener); frame.src = BRIDGE; document.body.append(frame);
  try {
    await Promise.race([ready, new Promise((_, reject) => setTimeout(() => reject(new Error('bridge_timeout')), 8000))]);
    await auth.authStateReady(); const state = await request('mode'); mode = state.mode; portalUid = state.uid || null;
    if (mode === 'helper') {
      progress.textContent = '正在登入小幫手後台，請稍候…';
      const existing = auth.currentUser ? await auth.currentUser.getIdTokenResult() : null;
      const claims = existing?.claims;
      const reusable = existing?.signInProvider === 'custom' && claims?.helperBridge === 1 &&
        claims.helperPortalUid === portalUid && claims.helperProject === auth.app.options.projectId &&
        typeof claims.helperSessionId === 'string' && /^[a-f0-9-]{36}$/.test(claims.helperSessionId) &&
        Number(claims.exp) * 1000 > Date.now() + 60000;
      if (reusable) {
        // Revalidate live permissions before reusing the existing child Auth session.
        stage = 'renew';
        await request('renew', { sessionId: claims.helperSessionId });
        sessionId = claims.helperSessionId; ownUid = auth.currentUser.uid;
      } else {
        // Never let a teacher's old child-project session survive a helper login.
        if (auth.currentUser) await signOut(auth);
        stage = 'exchange';
        const response = await request('exchange');
        if (typeof response.customToken !== 'string' || !response.uid || !response.sessionId || response.projectId !== auth.app.options.projectId) throw new Error('invalid_bridge_reply');
        stage = 'sign-in';
        await setPersistence(auth, browserLocalPersistence);
        const result = await signInWithCustomToken(auth, response.customToken);
        if (result.user.uid !== response.uid) { await signOut(auth); throw new Error('identity_mismatch'); }
        sessionId = response.sessionId; ownUid = response.uid;
      }
      renewal = setInterval(() => {
        if (document.hidden || !sessionId || auth.currentUser?.uid !== ownUid) return;
        void request('renew', { sessionId }).catch(async error => { if (!['helper_unavailable', 'nas_not_connected', 'nas_timeout', 'bridge_timeout'].includes(error.code || error.message)) { await disconnect(); report(); } });
      }, 180000);
    } else if (await currentCustom()) await disconnect();
  } catch (error) {
    // Legacy Google users keep their original path if the optional bridge is offline.
    if (mode === 'helper' || await currentCustom()) { await disconnect(); report(error); }
  } finally { initializing = false; progress.remove(); }
  return {
    async logout() {
      if (mode === 'helper') {
        if (sessionId) try { await request('end-session', { sessionId }); } catch {}
        try { await request('logout'); } catch {}
      }
      stopped = true; mode = 'anonymous'; clearInterval(renewal); await signOut(auth);
    },
    async beforeGoogleLogin() { if (mode === 'helper' && !auth.currentUser) { report(); throw new Error('請回入口重新登入小幫手帳號。'); } },
    system
  };
}
