import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Miniflare } from 'miniflare';
import { generateKeyPair, SignJWT } from 'jose';
// Bundles the actual production entry, then exercises the exported Durable Object
// on workerd with SQLite-backed storage. No Google or NAS network calls are made.
test('bundled Worker runtime persists folder grants and serializes concurrent updates', { timeout: 60000 }, async () => {
  execFileSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'deploy', '--dry-run', '--outdir=.wrangler/test-bundle'],
    { stdio: 'pipe', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
  const certificate = JSON.parse(readFileSync(new URL('./fixtures/google-public-certificate.json', import.meta.url), 'utf8'));
  const outbound = [];
  const mf = new Miniflare({ modules: true, scriptPath: '.wrangler/test-bundle/worker.js', compatibilityDate: '2026-12-01',
    durableObjects: { WORKSPACES: { className: 'NasWorkspace', useSQLite: true }, CATALOG: { className: 'NasCatalogBridge', useSQLite: true } },
    bindings: { FIREBASE_PROJECT_ID: 'demo-test-portal', ALLOWED_ORIGIN: 'https://portal.example.invalid' },
    outboundService: async request => {
      outbound.push({ url: request.url, authorization: request.headers.get('authorization') });
      return Response.json({ [certificate.kid]: certificate.certificate }, { headers: { 'Cache-Control': 'max-age=60' } });
    } });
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
    const catalogue = await mf.getDurableObjectNamespace('CATALOG'), reader = catalogue.get(catalogue.idFromName('reader'));
    const nativeRequest = () => reader.fetch('https://internal/list', { method: 'POST', body: JSON.stringify({ email: actor.email }) });
    assert.equal((await nativeRequest()).status, 503, 'offline reader must not appear as an empty folder list');
    const connection = await reader.fetch('https://internal/socket', { headers: { Upgrade: 'websocket' } });
    assert.equal(connection.status, 101); const socket = connection.webSocket; socket.accept();
    socket.addEventListener('message', event => {
      const request = JSON.parse(event.data); assert.equal(request.op, 'list_roots'); assert.equal(request.subject, actor.email);
      assert.equal('token' in request, false);
      socket.send(JSON.stringify({ id: request.id, share: 'Test share', folders: [{ id: 'a'.repeat(64), name: 'Photos' }] }));
    });
    const native = await nativeRequest(); assert.equal(native.status, 200);
    assert.equal((await native.json()).folders[0].permissions.upload, false);
    const oldBrowse = await reader.fetch('https://internal/list', { method: 'POST', body: JSON.stringify({ email: actor.email,
      op: 'list_entries', folderId: 'a'.repeat(64), offset: 0, version: null }) });
    assert.equal((await oldBrowse.json()).error, 'nas_reader_update_required');
    const closed = new Promise(resolve => socket.addEventListener('close', resolve)); socket.close(); await closed;
    const upgraded = await reader.fetch('https://internal/socket', { headers: { Upgrade: 'websocket', 'X-Nas-Catalog-Protocol': '2' } });
    const filesSocket = upgraded.webSocket; filesSocket.accept();
    filesSocket.addEventListener('message', event => {
      const request = JSON.parse(event.data); assert.equal(request.subject, actor.email); assert.equal('token' in request, false);
      if (request.op === 'list_entries') filesSocket.send(JSON.stringify({ id: request.id, folderId: request.folderId,
        name: 'Photos', share: 'Test share', entries: [], offset: 0, nextOffset: null, version: 'c'.repeat(64) }));
      else filesSocket.send(JSON.stringify({ id: request.id, fileId: request.fileId, name: 'sample.bin', revision: request.revision,
        offset: 0, size: 3, data: btoa('abc'), eof: true }));
    });
    const files = await reader.fetch('https://internal/list', { method: 'POST', body: JSON.stringify({ email: actor.email,
      op: 'list_entries', folderId: 'a'.repeat(64), offset: 0, version: null }) });
    assert.equal(files.status, 200); assert.equal((await files.json()).readOnly, true);
    const bytes = await reader.fetch('https://internal/read', { method: 'POST', body: JSON.stringify({ email: actor.email,
      op: 'read_chunk', fileId: 'b'.repeat(64), offset: 0, revision: 'd'.repeat(64) }) });
    assert.equal(bytes.status, 200); assert.equal(atob((await bytes.json()).data), 'abc');
    const filesClosed = new Promise(resolve => filesSocket.addEventListener('close', resolve)); filesSocket.close(); await filesClosed;
    const v3 = await reader.fetch('https://internal/socket', { headers: { Upgrade: 'websocket', 'X-Nas-Catalog-Protocol': '3' } });
    assert.equal(v3.status, 101); const controlsSocket = v3.webSocket; controlsSocket.accept();
    controlsSocket.addEventListener('message', event => {
      const request = JSON.parse(event.data);
      if (request.op === 'open_shared') controlsSocket.send(JSON.stringify({ id: request.id, folderId: 'a'.repeat(64), name: 'Scoped folder', privatePath: 'never-forward' }));
      else if (request.op === 'create_folder') controlsSocket.send(JSON.stringify({ id: request.id, nativeId: request.nativeId, name: request.name }));
      else if (request.op === 'list_entries') {
        assert.equal(request.scope, 'e'.repeat(64));
        controlsSocket.send(JSON.stringify({ id: request.id, folderId: request.folderId, name: 'Scoped folder', share: 'Test share', entries: [], offset: 0, version: 'c'.repeat(64), nextOffset: null }));
      }
    });
    const controlCall = async input => { const r = await reader.fetch('https://internal/command', { method:'POST', body:JSON.stringify({ email:actor.email, ...input }) }); return { status:r.status, data:await r.json() }; };
    const opened = await controlCall({ op:'open_shared', nativeId:'e'.repeat(64) }); assert.equal(opened.status,200); assert.equal('privatePath' in opened.data,false);
    assert.equal((await controlCall({ op:'create_folder', nativeId:'e'.repeat(64), folderId:'a'.repeat(64), name:'Created' })).data.name,'Created');
    assert.equal((await controlCall({ op:'list_entries', scope:'e'.repeat(64), folderId:'a'.repeat(64), offset:0, version:null })).status,200);
    const ownerActor = { ...actor, membershipVersion:1 };
    const managedCall = async input => { const r = await stub.fetch('https://internal/command',{ method:'POST', body:JSON.stringify({ actor:ownerActor, input }) }); return { status:r.status,data:await r.json() }; };
    const prepared = await managedCall({ op:'managed_prepare', folderId:'f_12345678-1234-1234-1234-123456789abc', parentId:'a'.repeat(64), name:'Native', mode:'create_folder' });
    assert.equal(prepared.status,200);
    const nativeFolder = await managedCall({ op:'managed_finish', folderId:prepared.data.folder.id, nativeId:prepared.data.nativeId, name:'Native' });
    assert.equal(nativeFolder.data.folder.source,'nas');
    assert.equal((await managedCall({ op:'managed_list' })).data.folders.length,1);
    controlsSocket.close();
    // Exercise the real production certificate-fetch path on the pinned runtime.
    // This locally signed fixture intentionally has no valid Google signature.
    const { privateKey } = await generateKeyPair('RS256'), now = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({ sub: 'test-user', iat: now, exp: now + 300, auth_time: now,
      aud: 'demo-test-portal', iss: 'https://securetoken.google.com/demo-test-portal',
      email: 'test@example.invalid', email_verified: true, firebase: { sign_in_provider: 'google.com' } })
      .setProtectedHeader({ alg: 'RS256', kid: certificate.kid }).sign(privateKey);
    const invalid = await mf.dispatchFetch('https://test.invalid/v1/session', { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(outbound.length, 1, 'certificate request must reach the transport instead of failing on an unsupported redirect mode');
    assert.equal(outbound[0].authorization, null, 'never send the user token to the public certificate endpoint');
    assert.equal(invalid.status, 401, 'incorrect signature must remain rejected after the transport fix');
    const redirectRequests = [];
    const redirects = new Miniflare({ modules: true, scriptPath: '.wrangler/test-bundle/worker.js', compatibilityDate: '2026-12-01',
      durableObjects: { WORKSPACES: { className: 'NasWorkspace', useSQLite: true } },
      bindings: { FIREBASE_PROJECT_ID: 'demo-test-portal', ALLOWED_ORIGIN: 'https://portal.example.invalid' },
      outboundService: async request => { redirectRequests.push(request.url); return new Response(null, { status: 302,
        headers: { Location: 'https://elsewhere.invalid/never-contact' } }); } });
    try {
      const response = await redirects.dispatchFetch('https://test.invalid/v1/session', { headers: { Authorization: `Bearer ${token}` } });
      assert.equal(response.status, 503, 'key service redirect must be rejected as a server problem');
      assert.equal(redirectRequests.length, 1, 'never follow the key service redirect');
      assert.equal(redirectRequests[0], 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com');
    } finally { await redirects.dispose(); }
  } finally { await mf.dispose(); }
});
