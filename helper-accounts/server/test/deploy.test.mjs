import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const script = new URL('../../deploy-disabled.sh', import.meta.url).pathname;
function mock(existing = false) {
  const directory = mkdtempSync(join(tmpdir(), 'must-helper-deploy-test-'));
  const log = join(directory, 'calls'), marker = join(directory, 'deployed');
  writeFileSync(join(directory, 'gcloud'), `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$MOCK_GCLOUD_LOG"
case "$1 $2 $3" in
  'auth list '*) echo 'test-admin@example.edu' ;;
  'projects describe '*) echo 'must-resource-center-portal' ;;
  'run services describe')
    if [[ "$MOCK_EXISTING_SERVICE" == 1 || -f "$MOCK_GCLOUD_MARKER" ]]; then echo 'https://fake-emulator-service.run.app'; else exit 1; fi ;;
  'iam service-accounts describe'|'iam roles describe') exit 1 ;;
  'run deploy '*) touch "$MOCK_GCLOUD_MARKER" ;;
esac
`, { mode: 0o700 });
  const run = mode => spawnSync('bash', [script, mode], { encoding: 'utf8', env: { ...process.env, PATH: directory + ':' + process.env.PATH, MOCK_GCLOUD_LOG: log, MOCK_GCLOUD_MARKER: marker, MOCK_EXISTING_SERVICE: existing ? '1' : '0' } });
  const calls = () => { try { return readFileSync(log, 'utf8').trim().split('\n'); } catch { return []; } };
  return { run, calls, cleanup: () => rmSync(directory, { recursive: true, force: true }) };
}
test('default plan makes zero cloud calls', () => {
  const f = mock(); try { const r = f.run('--plan'); assert.equal(r.status, 0); assert.deepEqual(f.calls(), []); } finally { f.cleanup(); }
});
test('existing Cloud Run service aborts without changing IAM, APIs or service', () => {
  const f = mock(true); try {
    const r = f.run('--deploy-disabled'); assert.equal(r.status, 3);
    assert.equal(f.calls().some(line => /^(services enable|iam |projects add-iam-policy-binding|run deploy)/.test(line)), false);
  } finally { f.cleanup(); }
});
test('deployment pins project, separates build/runtime and keeps password APIs disabled without any data migration', () => {
  const f = mock(); try {
    const r = f.run('--deploy-disabled'); assert.equal(r.status, 0, r.stderr);
    const calls = f.calls(), deploy = calls.find(line => line.startsWith('run deploy'));
    assert.match(deploy, /--project=must-resource-center-portal/);
    assert.match(deploy, /HELPER_PASSWORD_ENABLED=false/);
    assert.match(deploy, /--service-account=must-helper-credentials@/);
    assert.match(deploy, /--build-service-account=projects\/must-resource-center-portal\/serviceAccounts\/must-helper-build@/);
    assert.match(deploy, /--max-instances=1/);
    assert.equal(calls.some(line => /roles\/(owner|editor|firebaseauth.admin|iam.serviceAccountTokenCreator)/.test(line)), false);
    assert.equal(calls.some(line => /^(firestore |identity |firebase |iam service-accounts keys|run services delete)/.test(line)), false);
    assert.match(r.stdout, /INACTIVE_BACKEND_URL=https:\/\/fake-emulator-service.run.app/);
  } finally { f.cleanup(); }
});
