import { importX509, jwtVerify, errors } from 'jose';
import { fail } from './errors.mjs';
const CERTS = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
let certificates = null, expires = 0, fetched = 0, pending;
async function googleKey(header) {
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(header.kid)) fail(401, 'invalid_token');
  const now = Date.now();
  if (!certificates || now >= expires || (!Object.hasOwn(certificates, header.kid) && now - fetched > 30000)) {
    pending ||= (async () => {
      try {
        // This Worker's compatibility date predates redirect:error support.
        // manual never forwards headers; rejecting non-2xx also rejects redirects.
        const response = await fetch(CERTS, { signal: AbortSignal.timeout(8000), redirect: 'manual' });
        if (!response.ok) fail(503, 'identity_service_unavailable');
        const keys = await response.json();
        if (!keys || typeof keys !== 'object' || Array.isArray(keys) || Object.keys(keys).length > 30) fail(503, 'identity_service_unavailable');
        certificates = keys; fetched = Date.now();
        const maxAge = /(?:^|,)\s*max-age=(\d+)/i.exec(response.headers.get('cache-control') || '');
        expires = fetched + Math.min(Number(maxAge?.[1] || 60), 3600) * 1000;
      } catch { fail(503, 'identity_service_unavailable'); }
    })();
    try { await pending; } finally { pending = null; }
  }
  if (!Object.hasOwn(certificates, header.kid)) fail(401, 'invalid_token');
  try { return await importX509(certificates[header.kid], 'RS256'); }
  catch { fail(503, 'identity_service_unavailable'); }
}
// getKey is a code-only dependency for tests, never a request/env-controlled URL.
export function verifier(projectId, getKey = googleKey, clock = () => new Date()) {
  if (!/^[a-z][a-z0-9-]{4,60}$/.test(projectId || '')) throw new Error('Invalid configured project');
  return async token => {
    try {
      const now = clock();
      const { payload, protectedHeader } = await jwtVerify(token, getKey, {
        algorithms: ['RS256'], issuer: `https://securetoken.google.com/${projectId}`,
        audience: projectId, currentDate: now,
        requiredClaims: ['sub', 'exp', 'iat', 'auth_time', 'email', 'email_verified']
      });
      const seconds = now.getTime() / 1000;
      if (payload.aud !== projectId || typeof protectedHeader.kid !== 'string' || !protectedHeader.kid ||
          typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 128 ||
          !Number.isFinite(payload.iat) || payload.iat > seconds ||
          !Number.isFinite(payload.auth_time) || payload.auth_time > seconds ||
          payload.auth_time < 0 || typeof payload.email_verified !== 'boolean' ||
          typeof payload.email !== 'string' || !/^[^\s@/]+@[^\s@/]+$/.test(payload.email) ||
          !(['google.com', 'password'].includes(payload.firebase?.sign_in_provider) || payload.firebase?.sign_in_provider === 'custom' && payload.helperBridge === 1 && payload.helperProject === projectId) ||
          (payload.firebase.sign_in_provider === 'google.com' && payload.email_verified !== true)) fail(401, 'invalid_token');
      return { uid: payload.sub, email: payload.email.toLowerCase(), emailVerified: payload.email_verified,
        ...(['password', 'custom'].includes(payload.firebase.sign_in_provider) ? { provider: payload.firebase.sign_in_provider } : {}) };
    } catch (error) {
      if (error.status === 503) throw error;
      if (error.status === 401 || (error instanceof errors.JOSEError && !(error instanceof errors.JOSENotSupported)))
        fail(401, 'invalid_token');
      fail(503, 'identity_service_unavailable');
    }
  };
}
export function bearer(request) {
  const value = request.headers.get('authorization') || '';
  const match = /^Bearer ([A-Za-z0-9_.-]{1,8192})$/.exec(value);
  if (!match) fail(401, 'sign_in_required');
  return match[1];
}

