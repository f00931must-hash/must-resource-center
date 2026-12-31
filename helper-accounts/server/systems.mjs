import { reject } from './policy.mjs';
export const PORTAL_PROJECT = 'must-resource-center-portal';
export const SYSTEMS = Object.freeze({
  serviceRecord: { projectId: 'must-service-record-system', aliases: ['serviceRecord', 'folder_shared', 'service_record'], mode: 'service' },
  administrativeDocuments: { projectId: 'must-administrative-document', aliases: ['administrativeDocuments'], mode: 'documents' },
  creditChecker: { projectId: 'must-credit-checker', aliases: ['creditChecker'], mode: 'credit' },
  announcement: { projectId: 'must-resource-platform', aliases: ['announcement', 'campaign'], mode: 'announcement' },
  activity: { projectId: 'must-activity-form', aliases: ['activity', 'event'], mode: 'activity' },
  resourceInventory: { projectId: PORTAL_PROJECT, aliases: ['resourceInventory'], mode: 'portal' }
});
export const PERMITTED_PROJECTS = new Set([PORTAL_PROJECT, ...Object.values(SYSTEMS).map(value => value.projectId)]);
const lower = value => String(value || '').trim().toLowerCase();
export function permission(record, system) {
  return record?.enabled === true && (record.role === 'admin' || system.aliases.some(key => record.permissions?.[key] === true || record.allowedSystems?.includes(key)));
}
export function targetHelper(system, email, ownerEmail, documents) {
  const { access = null, member = null } = documents;
  let effective, memberIndex;
  if (system.mode === 'portal' || system.mode === 'credit') effective = member;
  if (system.mode === 'service') {
    const base = access?.users?.[email];
    // Reject ambiguous records which the legacy rules could resolve to teacher.
    if (base) { if (base.role !== 'assistant' || base.enabled !== true) reject(403, 'system_membership_conflict'); effective = base; }
    else if (member?.enabled === true) effective = { ...member, role: 'assistant' };
  }
  if (system.mode === 'documents') {
    const base = access?.users?.[email];
    if (base && base.enabled !== false) effective = base;
    else if (member?.enabled === true) effective = { ...member, role: 'assistant' };
    if (member?.enabled === true && effective && lower(member.ownerEmail) !== lower(effective.ownerEmail)) reject(403, 'system_membership_conflict');
  }
  if (['announcement', 'activity'].includes(system.mode)) {
    const rows = Array.isArray(access?.users) ? access.users.filter(row => lower(row.email) === email) : [];
    if (rows.length !== 1) reject(403, 'system_not_authorized'); effective = rows[0];
    memberIndex = access.users.findIndex(row => lower(row.email) === email);
    if (system.mode === 'announcement' && (!access.assistants?.includes(email) || access.teachers?.includes(email) || access.superAdmins?.includes(email))) reject(403, 'system_membership_conflict');
    if (system.mode === 'activity' && !access.emails?.includes(email)) reject(403, 'system_not_authorized');
  }
  if (!effective || effective.enabled === false || effective.role !== 'assistant' || lower(effective.ownerEmail) !== ownerEmail || (effective.email && lower(effective.email) !== email)) reject(403, 'system_not_authorized');
  return { email, role: 'assistant', ownerEmail, ...(memberIndex !== undefined ? { memberIndex } : {}) };
}
