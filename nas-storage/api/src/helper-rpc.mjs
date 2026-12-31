import { fail } from './errors.mjs';
const paths = new Set(['/healthz', '/v1/setup-key', '/v1/setup-credentials', '/v1/enable', '/v1/reset', '/v1/status', '/v1/session', '/v1/change-password', '/v1/exchange', '/v1/renew', '/v1/end-session']);
export function helperInput(data) {
  if (!data || Object.keys(data).some(key => !['path', 'token', 'body'].includes(key)) || !paths.has(data.path) ||
      typeof data.token !== 'string' || !/^[A-Za-z0-9_.-]{1,8192}$/.test(data.token) ||
      !data.body || Array.isArray(data.body) || typeof data.body !== 'object' || JSON.stringify(data.body).length > 32768) fail(400, 'invalid_helper_request');
  return { op: 'helper_request', path: data.path, token: data.token, body: data.body };
}
const fields = {
  '/healthz': ['configured', 'enabled', 'service'], '/v1/setup-key': ['challenge', 'publicKey', 'configured'],
  '/v1/setup-credentials': ['configured', 'enabled'], '/v1/enable': ['email', 'googlePreserved', 'resetRequired'],
  '/v1/reset': ['email', 'googlePreserved', 'resetRequired'], '/v1/status': ['email', 'configured'],
  '/v1/session': ['email', 'ownerEmail', 'resetRequired'], '/v1/change-password': ['signInAgain'],
  '/v1/exchange': ['customToken', 'sessionId', 'uid', 'projectId', 'expiresAtMs'], '/v1/renew': ['expiresAtMs'], '/v1/end-session': []
};
export function helperResult(message, input) {
  const { helperStatus: status, helperBody: body } = message;
  if (![200, 400, 401, 403, 404, 405, 409, 413, 415, 429, 503].includes(status) || !body || typeof body !== 'object' || Array.isArray(body) || JSON.stringify(body).length > 32768) fail(503, 'invalid_helper_reply');
  if (status !== 200) {
    if (body.ok !== false || typeof body.error !== 'string' || !/^[a-z0-9_]{1,80}$/.test(body.error)) fail(503, 'invalid_helper_reply');
    return { status, body: { ok: false, error: body.error } };
  }
  if (body.ok !== true || Object.keys(body).some(key => key !== 'ok' && !fields[input.path].includes(key))) fail(503, 'invalid_helper_reply');
  return { status, body };
}
