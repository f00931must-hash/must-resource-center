import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { Miniflare } from 'miniflare';
// Bundles the actual production entry, then exercises the exported Durable Object
// on workerd with SQLite-backed storage. No Google or NAS network calls are made.
test('bundled Worker runtime persists folder grants and serializes concurrent updates', { timeout: 60000 }, async () => {
  execFileSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'deploy', '--dry-run', '--outdir=.wrangler/test-bundle'],
    { stdio: 'pipe', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
  const mf = new Miniflare({ modules: true, scriptPath: '.wrangler/test-bundle/worker.js', compatibilityDate: '2026-12-01',
    durableObjects: { WORKSPACES: { className: 'NasWorkspace', useSQLite: true } },
    bindings: { FIREBASE_PROJECT_ID: 'demo-test-portal', ALLOWED_ORIGIN: 'https://portal.example.invalid' } });
  try {
    const namespace = await mf.getDurableObjectNamespace('WORKSPACES'), stub = namespace.get(namespace.idFromName('teacher@example.invalid'));
    const actor = { uid: 'teacher', email: 'teacher@example.invalid', role: 'teacher', ownerEmail: 'teacher@example.invalid' };
    const call = async (input, target) => { const response = await stub.fetch('https://internal/command', { method: 'POST', body: JSON.stringify({ actor, input, target }) }); return { status: response.status, data: await response.json() }; };
    const created = await call({ op: 'create', name: 'Runtime test folder' }); assert.equal(created.status, 200);
    const folder = created.data.folder;
    const target = { email: 'helper@example.invalid', role: 'assistant', enabled: true, ownerEmail: actor.email, createdAt: 10 };
    const updates = await Promise.all([true, false].map(upload => call({ op: 'grant', folderId: folder.id, version: 1, email: target.email, rights: { read: true, upload } }, target)));
    assert.deepEqual(updates.map(result => result.status).sort(), [200, 409]);
    const stored = (await call({ op: 'list' })).data.folders;
    assert.equal(stored.length, 1); assert.equal(stored[0].version, 2);
    const unauthenticated = await mf.dispatchFetch('https://test.invalid/v1/session'); assert.equal(unauthenticated.status, 401);
  } finally { await mf.dispose(); }
});
