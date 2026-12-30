import { fail } from './errors.mjs';
function value(field) {
  if (!field || typeof field !== 'object') return undefined;
  if ('stringValue' in field) return field.stringValue;
  if ('booleanValue' in field) return field.booleanValue;
  if ('timestampValue' in field) return Date.parse(field.timestampValue);
  return undefined;
}
function createdAt(document) {
  const field = document.fields.createdAt;
  let result = value(field);
  if (field && 'integerValue' in field) result = Number(field.integerValue);
  if (field && 'doubleValue' in field) result = field.doubleValue;
  if (typeof result === 'string') result = Date.parse(result);
  if (Number.isFinite(result) && result >= 0 && result <= 8640000000000000) return result;
  // Legacy portal accounts may predate the application-level createdAt field.
  // Firestore's server-owned document creation time is stable across edits and
  // changes on delete/recreate. Never invent a current time or bypass the check.
  const fallback = typeof document.createTime === 'string' ? Date.parse(document.createTime) : NaN;
  return Number.isFinite(fallback) ? fallback : undefined;
}
function profile(document, expectedEmail) {
  if (!document?.fields || typeof document.name !== 'string' ||
      decodeURIComponent(document.name.split('/').pop()) !== expectedEmail) fail(503, 'invalid_portal_record');
  const fields = document.fields;
  // Only a fixed, minimal set of portal fields reaches the storage service.
  return { email: value(fields.email), role: value(fields.role), enabled: value(fields.enabled),
    revision: typeof document.updateTime === 'string' ? document.updateTime : null,
    ownerEmail: value(fields.ownerEmail), createdAt: createdAt(document), displayName: value(fields.displayName) || '' };
}
export function portalReader(projectId, transport = fetch) {
  const root = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
  async function call(path, token, options = {}) {
    const response = await transport(root + path, { ...options,
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      redirect: 'manual', signal: AbortSignal.timeout(10000) });
    if (response.status === 404) return null;
    if (response.status === 401 || response.status === 403) fail(403, 'portal_access_denied');
    if (!response.ok) fail(503, 'portal_unavailable');
    return response.json();
  }
  return {
    async user(email, token) {
      const document = await call('/portalUsers/' + encodeURIComponent(email), token);
      return document ? profile(document, email) : null;
    },
    async assistants(ownerEmail, token) {
      const documents = await call(':runQuery', token, { method: 'POST', body: JSON.stringify({ structuredQuery: {
        from: [{ collectionId: 'portalUsers' }], where: { fieldFilter: {
          field: { fieldPath: 'ownerEmail' }, op: 'EQUAL', value: { stringValue: ownerEmail }
        } }, limit: 101
      } }) });
      if (!Array.isArray(documents)) fail(503, 'portal_unavailable');
      // Do not silently drop authorized people from an oversized result.
      if (documents.filter(row => row.document).length > 100) fail(409, 'too_many_assistants');
      return documents.filter(row => row.document).map(row => {
        const email = decodeURIComponent(row.document.name.split('/').pop());
        return profile(row.document, email);
      }).filter(record => record.role === 'assistant' && record.enabled === true && record.ownerEmail === ownerEmail);
    }
  };
}
