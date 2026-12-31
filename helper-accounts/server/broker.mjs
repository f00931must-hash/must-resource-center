import { randomUUID } from 'node:crypto';
import { reject, boundMember } from './policy.mjs';
import { SYSTEMS, permission, targetHelper } from './systems.mjs';
export const SESSION_MS = 10 * 60 * 1000;
const idOK = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
export function broker({ accounts, store, targets, clock = Date.now }) {
  async function authorize(identity, key) {
    const state = await accounts.session(identity), system = Object.hasOwn(SYSTEMS, key || '') ? SYSTEMS[key] : null;
    if (!system || state.resetRequired) reject(403, 'system_not_authorized');
    const [member, owner, binding] = await Promise.all([store.member(identity.email), store.member(state.ownerEmail), store.binding(identity.email)]);
    if (!boundMember(binding, identity, member) || !permission(member, system) || !permission(owner, system)) reject(403, 'system_not_authorized');
    const documents = await targets.documents(system, identity.email);
    const local = targetHelper(system, identity.email, state.ownerEmail, documents);
    return { system, member, binding, ownerEmail: state.ownerEmail, local };
  }
  return {
    async exchange(identity, input) {
      if (!input || Object.keys(input).some(key => key !== 'system')) reject(400, 'unexpected_field');
      const { system, binding, ownerEmail, local } = await authorize(identity, input.system);
      let user = await targets.find(system, identity.email);
      if (user?.disabled) reject(403, 'account_unavailable');
      if (!user) user = await targets.create(system, identity.email);
      // Existing user is never replaced, linked, updated, promoted or re-keyed.
      if (user.email?.toLowerCase() !== identity.email) reject(403, 'system_not_authorized');
      const sessionId = randomUUID(), expiresAtMs = clock() + SESSION_MS;
      const record = { enabled: true, uid: user.uid, email: identity.email, ownerEmail, portalUid: identity.uid,
        memberIncarnation: binding.incarnation, credentialRevision: binding.credentialRevision || null,
        expiresAtMs, system: input.system, ...(local.memberIndex !== undefined ? { memberIndex: local.memberIndex } : {}) };
      await targets.saveSession(system, sessionId, record);
      const latest = await authorize(identity, input.system);
      if (latest.binding.incarnation !== binding.incarnation || latest.binding.credentialRevision !== binding.credentialRevision) reject(403, 'account_unavailable');
      const customToken = await targets.token(system, user.uid, { helperBridge: 1, helperSessionId: sessionId,
        helperPortalUid: identity.uid, helperOwner: ownerEmail, helperProject: system.projectId,
        helperAuthTime: identity.originAuthTime ?? identity.authTime });
      return { ok: true, customToken, sessionId, uid: user.uid, projectId: system.projectId, expiresAtMs };
    },
    async renew(identity, input) {
      if (!input || Object.keys(input).some(key => !['system', 'sessionId'].includes(key)) || !idOK(input.sessionId)) reject(400, 'invalid_request');
      const { system, binding, ownerEmail, local } = await authorize(identity, input.system);
      const [record, user] = await Promise.all([targets.session(system, input.sessionId), targets.find(system, identity.email)]);
      if (!user || user.disabled || !record?.enabled || record.uid !== user.uid || record.portalUid !== identity.uid || record.email !== identity.email || record.ownerEmail !== ownerEmail || record.memberIncarnation !== binding.incarnation || record.credentialRevision !== (binding.credentialRevision || null)) reject(403, 'account_unavailable');
      const expiresAtMs = clock() + SESSION_MS;
      await targets.saveSession(system, input.sessionId, { ...record, expiresAtMs, ...(local.memberIndex !== undefined ? { memberIndex: local.memberIndex } : {}) });
      return { ok: true, expiresAtMs };
    },
    async end(identity, input) {
      if (!input || Object.keys(input).some(key => !['system', 'sessionId'].includes(key)) || !Object.hasOwn(SYSTEMS, input.system || '') || !idOK(input.sessionId)) reject(400, 'invalid_request');
      const system = SYSTEMS[input.system], record = await targets.session(system, input.sessionId);
      if (record?.portalUid === identity.uid && record.email === identity.email) await targets.saveSession(system, input.sessionId, { ...record, enabled: false, expiresAtMs: clock() });
      return { ok: true };
    }
  };
}
