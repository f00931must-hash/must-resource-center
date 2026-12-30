import test from 'node:test';
import assert from 'node:assert/strict';
import { collectDownload, CHUNK_SIZE, MAX_DOWNLOAD } from '../../native-download.mjs';
const file = size => ({ id: 'a'.repeat(64), revision: 'b'.repeat(64), name: 'sample.bin', size, downloadable: true });
const reply = (f, offset) => ({ fileId: f.id, revision: f.revision, name: f.name, offset, size: f.size,
  data: Buffer.alloc(Math.min(CHUNK_SIZE, f.size - offset), 65).toString('base64'), eof: offset + CHUNK_SIZE >= f.size });
test('downloads assemble only complete checked chunks, including empty files', async () => {
  for (const size of [0, CHUNK_SIZE + 3]) {
    const f = file(size), offsets = [];
    const blob = await collectDownload(async (path, method, body, signal) => {
      assert.equal(path, '/v1/nas-file-chunk'); assert.equal(method, 'POST');
      assert.equal(body.fileId, f.id); assert.equal(body.revision, f.revision); offsets.push(body.offset); return reply(f, body.offset);
    }, f, new AbortController().signal);
    assert.equal(blob.size, size); assert.deepEqual(offsets, size ? [0, CHUNK_SIZE] : [0]);
  }
});
test('changed metadata or incomplete chunks never produce a download blob', async () => {
  const f = file(3);
  for (const change of [{ revision: 'c'.repeat(64) }, { name: 'other.bin' }, { size: 4 }, { data: btoa('x') }, { eof: false }])
    await assert.rejects(() => collectDownload(async () => ({ ...reply(f, 0), ...change }), f, new AbortController().signal));
  let called = false;
  await assert.rejects(() => collectDownload(async () => { called = true; }, file(MAX_DOWNLOAD + 1), new AbortController().signal));
  assert.equal(called, false);
});
test('cancelling a download stops subsequent chunk requests and produces no blob', async () => {
  const abort = new AbortController(), f = file(CHUNK_SIZE + 3); let calls = 0;
  await assert.rejects(() => collectDownload(async () => { calls++; return reply(f, 0); }, f, abort.signal,
    () => abort.abort()), { name: 'AbortError' });
  assert.equal(calls, 1);
});
