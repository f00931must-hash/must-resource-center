import { randomUUID } from 'node:crypto';
export class AccountError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
export function reject(status, code) { throw new AccountError(status, code); }
export function emailOf(value) {
  if (typeof value !== 'string' || value.length > 254 || !/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(value)) reject(400, 'invalid_account');
  return value.toLowerCase();
}
export function memberStamp(record) {
  // The Firestore document incarnation is stable across logins and permission edits.
  // A deleted/recreated member must never inherit the old password binding.
  if (!record || typeof record.incarnation !== 'string' || !record.incarnation) reject(403, 'account_unavailable');
  return record.incarnation;
}
export function teacherMayManage(identity, teacher, target, email) {
  if (identity.provider !== 'google.com' || identity.emailVerified !== true ||
      !Number.isFinite(identity.authTime) || identity.now - identity.authTime > 300 || identity.authTime > identity.now ||
      !teacher || teacher.enabled !== true || !['teacher', 'admin'].includes(teacher.role)) reject(403, 'teacher_google_reauthentication_required');
  if (!target || target.role !== 'assistant' || target.enabled !== true ||
      target.ownerEmail !== identity.email || target.email !== email || email === identity.email) reject(403, 'not_your_helper');
  memberStamp(target);
}
export function validPassword(value) {
  if (typeof value !== 'string' || value.length < 12 || value.length > 128 || /[\u0000-\u001f\u007f]/.test(value)) reject(400, 'password_policy');
  return value;
}
export function boundMember(binding, identity, member) {
  return Boolean(binding?.enabled === true && member?.enabled === true && member.role === 'assistant' &&
    member.email === identity.email && binding.uid === identity.uid && binding.email === identity.email &&
    binding.ownerEmail === member.ownerEmail && binding.incarnation === member.incarnation);
}
export function commands({ store, auth }) {
  async function managed(identity, input, operation) {
    if (!input || Object.keys(input).some(k => !['email', 'password'].includes(k))) reject(400, 'unexpected_field');
    const email = emailOf(input.email), password = validPassword(input.password);
    return store.lock(email, async () => {
      const teacher = await store.member(identity.email), target = await store.member(email);
      teacherMayManage(identity, teacher, target, email);
      const oldBinding = await store.binding(email);
      let account = await auth.find(email);
      if (operation === 'enable' && oldBinding) reject(409, 'password_already_configured');
      if (operation === 'reset' && (!account || !oldBinding || !boundMember(oldBinding, { uid: account.uid, email }, target))) reject(409, 'password_not_configured');
      if (account?.disabled) reject(403, 'account_unavailable');
      // Protect the original Google user: do not replace UID, email, providers,
      // emailVerified, displayName, or any profile/permission/business document.
      if (account) await auth.setPassword(account.uid, password);
      else account = await auth.create(email, password);
      await auth.revoke(account.uid);
      const latest = await store.member(email);
      if (!latest || latest.incarnation !== target.incarnation || latest.ownerEmail !== target.ownerEmail ||
          latest.enabled !== true || latest.role !== 'assistant') reject(409, 'membership_changed');
      await store.saveBinding(email, {
        schema: 1, enabled: true, uid: account.uid, email, ownerEmail: target.ownerEmail,
        incarnation: memberStamp(target), memberCreatedAt: target.createdAt ?? null,
        updatedBy: identity.email, resetRequired: true, credentialRevision: randomUUID()
      });
      return { ok: true, email, googlePreserved: Boolean(account.providers?.includes('google.com')), resetRequired: true };
    });
  }
  return {
    enable: (identity, input) => managed(identity, input, 'enable'),
    reset: (identity, input) => managed(identity, input, 'reset'),
    async status(identity, input) {
      if (!input || Object.keys(input).some(k => k !== 'email')) reject(400, 'unexpected_field');
      const email = emailOf(input.email), target = await store.member(email);
      teacherMayManage(identity, await store.member(identity.email), target, email);
      const binding = await store.binding(email), account = await auth.find(email);
      return { ok: true, email, configured: Boolean(account && boundMember(binding, { uid: account.uid, email }, target)) };
    },
    async session(identity) {
      const member = await store.member(identity.email);
      const owner = member?.ownerEmail ? await store.member(member.ownerEmail) : null;
      const binding = await store.binding(identity.email);
      const age = identity.now - (identity.originAuthTime ?? identity.authTime);
      if (!Number.isFinite(age) || age < 0 || age > 4 * 60 * 60 ||
          !(['password', 'google.com'].includes(identity.provider) || identity.provider === 'custom' && identity.helperBridge === true) ||
          !boundMember(binding, identity, member) || !owner || owner.enabled !== true || !['teacher', 'admin'].includes(owner.role)) reject(403, 'account_unavailable');
      return { ok: true, email: identity.email, ownerEmail: member.ownerEmail, resetRequired: binding.resetRequired === true };
    },
    async changePassword(identity, input) {
      if (identity.provider !== 'password' || !Number.isFinite(identity.authTime) ||
          identity.now - identity.authTime > 300 || identity.authTime > identity.now) reject(403, 'helper_reauthentication_required');
      if (!input || Object.keys(input).some(k => k !== 'password')) reject(400, 'unexpected_field');
      const password = validPassword(input.password);
      return store.lock(identity.email, async () => {
        await this.session(identity);
        await auth.setPassword(identity.uid, password);
        await auth.revoke(identity.uid);
        const binding = await store.binding(identity.email);
        await store.saveBinding(identity.email, { ...binding, resetRequired: false, updatedBy: identity.email, credentialRevision: randomUUID() });
        return { ok: true, signInAgain: true };
      });
    }
  };
}
