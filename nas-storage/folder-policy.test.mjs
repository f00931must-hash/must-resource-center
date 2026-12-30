import test from 'node:test';
import assert from 'node:assert/strict';
import { principal, mayCreateFolder, isOwner, mayAccess, grantFor, folderName } from './folder-policy.mjs';
const records = {
  'teacher@example.invalid': { email: 'teacher@example.invalid', enabled: true, role: 'teacher', createdAt: 10 },
  'helper@example.invalid': { email: 'helper@example.invalid', enabled: true, role: 'assistant', ownerEmail: 'teacher@example.invalid', createdAt: 20 },
  'other@example.invalid': { email: 'other@example.invalid', enabled: true, role: 'teacher', createdAt: 30 },
  'admin@example.invalid': { email: 'admin@example.invalid', enabled: true, role: 'admin', createdAt: 40 }
};
const actor = (email, override = {}) => principal({ uid: email, email, emailVerified: true }, { ...records[email], ...override });
const teacher = actor('teacher@example.invalid'), helper = actor('helper@example.invalid');
const folder = () => ({ id: 'f_123', name: '活動照片', scope: 'personal', ownerEmail: teacher.email, grants: {} });
const actions = ['read', 'upload', 'delete'];
test('new folder remains private even for an assigned helper', () => {
  const f = folder();
  for (const action of actions) { assert.equal(mayAccess(teacher, f, action), true); assert.equal(mayAccess(helper, f, action), false); }
});
test('teacher chooses each permission independently', () => {
  const f = folder(); f.grants[helper.email] = grantFor(teacher, f, helper.email, records[helper.email], { read: true, upload: true });
  assert.equal(mayAccess(helper, f, 'read'), true); assert.equal(mayAccess(helper, f, 'upload'), true);
  assert.equal(mayAccess(helper, f, 'delete'), false);
  f.grants[helper.email] = grantFor(teacher, f, helper.email, records[helper.email], { read: true, delete: true });
  assert.equal(mayAccess(helper, f, 'upload'), false); assert.equal(mayAccess(helper, f, 'delete'), true);
});
test('one grant never shares other folders', () => {
  const f = folder(); f.grants[helper.email] = grantFor(teacher, f, helper.email, records[helper.email], { read: true });
  assert.equal(mayAccess(helper, f, 'read'), true); assert.equal(mayAccess(helper, { ...folder(), id: 'private_2' }, 'read'), false);
});
test('revocation affects the next decision', () => {
  const f = folder(); f.grants[helper.email] = grantFor(teacher, f, helper.email, records[helper.email], { read: true });
  delete f.grants[helper.email]; assert.equal(mayAccess(helper, f, 'read'), false);
});
test('disabled, removed and reassigned helpers cannot use old grants', () => {
  const f = folder(); f.grants[helper.email] = grantFor(teacher, f, helper.email, records[helper.email], { read: true });
  for (const p of [actor(helper.email, { enabled: false }), principal({ uid: 'x', email: helper.email, emailVerified: true }, null), actor(helper.email, { ownerEmail: 'other@example.invalid' })])
    assert.equal(mayAccess(p, f, 'read'), false);
});
test('re-created membership with same email does not revive old grants', () => {
  const f = folder(); f.grants[helper.email] = grantFor(teacher, f, helper.email, records[helper.email], { read: true });
  assert.equal(mayAccess(actor(helper.email, { createdAt: 21 }), f, 'read'), false);
});
test('helpers cannot create folders or grant permissions even when delete is allowed', () => {
  const f = folder(); f.grants[helper.email] = { read: true, delete: true, membershipVersion: 20 };
  assert.equal(mayCreateFolder(helper), false); assert.equal(isOwner(helper, f), false);
  assert.throws(() => grantFor(helper, f, helper.email, records[helper.email], { read: true }));
});
test('cross-teacher grant changes are denied; admin has no implicit personal-folder access', () => {
  const f = folder();
  for (const p of [actor('other@example.invalid'), actor('admin@example.invalid')]) {
    assert.equal(isOwner(p, f), false);
    for (const action of actions) assert.equal(mayAccess(p, f, action), false);
    assert.throws(() => grantFor(p, f, helper.email, records[helper.email], { read: true }));
  }
});
test('cannot grant to inactive, unassigned or incomplete membership', () => {
  for (const changes of [{ enabled: false }, { role: 'teacher' }, { ownerEmail: 'other@example.invalid' }, { createdAt: undefined }])
    assert.throws(() => grantFor(teacher, folder(), helper.email, { ...records[helper.email], ...changes }, { read: true }));
});
test('invalid grant fields and malformed identity fail closed', () => {
  for (const grant of [{ upload: true }, { read: 'true' }, { read: true, share: true }])
    assert.throws(() => grantFor(teacher, folder(), helper.email, records[helper.email], grant));
  for (const changes of [{ enabled: undefined }, { role: 'unknown' }, { email: 'OTHER@example.invalid' }]) assert.equal(actor(teacher.email, changes), null);
  assert.equal(principal({ uid: 'x', email: teacher.email, emailVerified: false }, records[teacher.email]), null);
});
test('system attachments cannot inherit personal-folder grants', () => {
  const f = { ...folder(), scope: 'system' };
  for (const action of actions) assert.equal(mayAccess(teacher, f, action), false);
  assert.equal(mayAccess(teacher, folder(), 'share'), false);
});
test('folder labels cannot be filesystem paths', () => {
  assert.equal(folderName(' 活動照片 '), '活動照片');
  for (const name of ['', '..', '.', '../private', 'a/b', 'a\\b', 'a\0b', 'x'.repeat(81)]) assert.throws(() => folderName(name));
});
