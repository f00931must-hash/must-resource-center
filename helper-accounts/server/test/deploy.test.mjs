import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const script = new URL('../../prepare-nas-credentials.sh', import.meta.url).pathname;
function mock() {
  const directory = mkdtempSync(join(tmpdir(), 'must-helper-nas-iam-'));
  const log = join(directory, 'calls');
  writeFileSync(join(directory, 'gcloud'), `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$MOCK_GCLOUD_LOG"
case "$1 $2 $3" in
  'auth list '*) echo 'test-admin@example.edu' ;;
  'iam roles describe'|'iam service-accounts describe') exit 1 ;;
  'iam service-accounts keys') printf '{"type":"test-only"}' > "$5" ;;
esac
`, { mode: 0o700 });
  const run = mode => spawnSync('bash', [script, mode], { encoding: 'utf8', env: { ...process.env, PATH: directory + ':' + process.env.PATH, MOCK_GCLOUD_LOG: log, MUST_HELPER_CREDENTIAL_DIR: join(directory, 'private') } });
  const calls = () => { try { return readFileSync(log, 'utf8').trim().split('\n'); } catch { return []; } };
  return { directory, run, calls, cleanup: () => rmSync(directory, { recursive: true, force: true }) };
}
test('NAS plan performs no cloud call', () => { const f = mock(); try { assert.equal(f.run('--plan').status, 0); assert.deepEqual(f.calls(), []); } finally { f.cleanup(); } });
test('retired Cloud Run script cannot create or enable anything', () => {
  const r = spawnSync('bash', [new URL('../../deploy-disabled.sh', import.meta.url).pathname, '--deploy-disabled'], { encoding: 'utf8' });
  assert.equal(r.status, 2); assert.match(r.stderr, /retired/);
});
test('NAS provisioning only configures dedicated IAM, never billing, compute, rules, passwords or existing users', () => {
  const f = mock(); try {
    const r = f.run('--prepare'); assert.equal(r.status, 0, r.stderr);
    const calls = f.calls();
    assert.equal(calls.some(line => /^(billing |run |builds |artifacts |firestore |identity |firebase )/.test(line)), false);
    assert.equal(calls.some(line => /roles\/(owner|editor|firebaseauth.admin|iam.serviceAccountTokenCreator)/.test(line)), false);
    assert.equal(calls.filter(line => line.startsWith('iam service-accounts keys create')).length, 1);
    for (const line of calls.filter(line => line.startsWith('services enable'))) assert.match(line, /^services enable iam.googleapis.com iamcredentials.googleapis.com --project=/);
    assert.match(r.stdout, /PRIVATE_CREDENTIAL_FILE=/); assert.equal(r.stdout.includes('"type"'), false);
    const again = f.run('--prepare'); assert.equal(again.status, 3);
  } finally { f.cleanup(); }
});
