import { fail, json, failure } from './errors.mjs';
const nameOK = name => typeof name === 'string' && name.length > 0 && name.length <= 255 &&
  !/[\\/:*?"<>|\u0000-\u001f\u007f]/.test(name) && !/[. ]$/.test(name) && name !== '.' && name !== '..';
const idOK = id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
export const CHUNK_SIZE = 128 * 1024, MAX_DOWNLOAD = 25 * 1024 * 1024;
export function nativeInput(op, data = {}) {
  const fields = op === 'list_entries' ? ['folderId', 'offset', 'version'] : op === 'read_chunk' ? ['fileId', 'offset', 'revision'] : [];
  if (!['list_roots', 'list_entries', 'read_chunk'].includes(op) || Object.keys(data).some(k => !fields.includes(k))) fail(400, 'invalid_request');
  if (op === 'list_roots') return { op };
  const offset = data.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0 || !idOK(op === 'list_entries' ? data.folderId : data.fileId)) fail(400, 'invalid_request');
  if (op === 'list_entries') {
    if (offset >= 1000 || offset % 100 || (data.version != null && !idOK(data.version)) || (offset && !idOK(data.version))) fail(400, 'invalid_request');
    return { op, folderId: data.folderId, offset, version: data.version ?? null };
  }
  if (!idOK(data.revision) || offset > MAX_DOWNLOAD || offset % CHUNK_SIZE) fail(400, 'invalid_request');
  return { op, fileId: data.fileId, offset, revision: data.revision };
}
export function catalogResult(data) {
  if (!nameOK(data?.share) || !Array.isArray(data.folders) || data.folders.length > 100) fail(503, 'nas_invalid_reply');
  const ids = new Set();
  const folders = data.folders.map(folder => {
    if (!nameOK(folder.name) || !/^[a-f0-9]{64}$/.test(folder.id || '') || ids.has(folder.id)) fail(503, 'nas_invalid_reply');
    ids.add(folder.id);
    return { id: folder.id, name: folder.name, source: 'nas', permissions: { read: true, upload: false, delete: false } };
  });
  return { share: data.share, folders, readOnly: true, browseEnabled: data.protocol === 2 };
}
export function entriesResult(data, input) {
  if (data?.folderId !== input.folderId || !nameOK(data?.name) || !nameOK(data?.share) || !idOK(data.version) ||
      data.offset !== input.offset || !Array.isArray(data.entries) || data.entries.length > 100 ||
      (data.nextOffset !== null && (data.nextOffset !== input.offset + 100 || data.nextOffset >= 1000 || data.entries.length !== 100))) fail(503, 'nas_invalid_reply');
  const seen = new Set();
  const entries = data.entries.map(entry => {
    if (!idOK(entry.id) || seen.has(entry.id) || !nameOK(entry.name) || !['folder', 'file'].includes(entry.kind) ||
        !Number.isSafeInteger(entry.size) || entry.size < 0 || !Number.isSafeInteger(entry.modified) || Math.abs(entry.modified) > 8640000000000000 ||
        (entry.kind === 'file' && (!idOK(entry.revision) || typeof entry.downloadable !== 'boolean')) ||
        (entry.kind === 'folder' && entry.size !== 0)) fail(503, 'nas_invalid_reply');
    seen.add(entry.id);
    return { id: entry.id, name: entry.name, kind: entry.kind, size: entry.size, modified: entry.modified,
      ...(entry.kind === 'file' ? { revision: entry.revision, downloadable: entry.downloadable && entry.size <= MAX_DOWNLOAD } : {}) };
  });
  return { share: data.share, folderId: data.folderId, name: data.name, entries, offset: data.offset,
    version: data.version, nextOffset: data.nextOffset, readOnly: true };
}
export function chunkResult(data, input) {
  if (data?.fileId !== input.fileId || data?.revision !== input.revision || data?.offset !== input.offset || !nameOK(data?.name) ||
      !Number.isSafeInteger(data.size) || data.size < 0 || data.size > MAX_DOWNLOAD || input.offset > data.size ||
      typeof data.data !== 'string' || data.data.length > Math.ceil(CHUNK_SIZE / 3) * 4 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data.data)) fail(503, 'nas_invalid_reply');
  let decoded; try { decoded = atob(data.data); } catch { fail(503, 'nas_invalid_reply'); }
  if (decoded.length !== Math.min(CHUNK_SIZE, data.size - input.offset) ||
      data.eof !== (input.offset + decoded.length === data.size)) fail(503, 'nas_invalid_reply');
  return { fileId: data.fileId, name: data.name, revision: data.revision, offset: data.offset, size: data.size, data: data.data, eof: data.eof };
}
export class NasCatalogBridge {
  constructor(ctx) { this.ctx = ctx; this.pending = new Map(); }
  async fetch(request) {
    try {
      const sockets = this.ctx.getWebSockets('catalog-agent').filter(socket => socket.readyState === 1);
      if (request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
        if (sockets.length) return json({ error: 'nas_already_connected' }, 409);
        const pair = new WebSocketPair(), client = pair[0], server = pair[1];
        this.ctx.acceptWebSocket(server, ['catalog-agent', request.headers.get('X-Nas-Catalog-Protocol') === '2' ? 'catalog-v2' : 'catalog-v1']);
        return new Response(null, { status: 101, webSocket: client });
      }
      if (request.method !== 'POST') fail(405, 'method_not_allowed');
      const data = await request.json();
      if (typeof data.email !== 'string' || !/^[^\s@/]+@[^\s@/]+$/.test(data.email)) fail(400, 'invalid_request');
      const { email, op = 'list_roots', ...args } = data, input = nativeInput(op, args);
      if (!sockets.length) fail(503, 'nas_not_connected');
      if (op !== 'list_roots' && !this.ctx.getWebSockets('catalog-v2').includes(sockets[0])) fail(503, 'nas_reader_update_required');
      if (this.pending.size >= 4) fail(429, 'nas_busy');
      const id = crypto.randomUUID();
      return await new Promise(resolve => {
        const timer = setTimeout(() => this.settle(id, json({ error: 'nas_timeout' }, 503)), 20000);
        this.pending.set(id, { resolve, timer, input });
        try { sockets[0].send(JSON.stringify({ ...input, id, subject: email })); }
        catch { this.settle(id, json({ error: 'nas_not_connected' }, 503)); }
      });
    } catch (error) { return failure(error); }
  }
  settle(id, response) {
    const pending = this.pending.get(id); if (!pending) return;
    clearTimeout(pending.timer); this.pending.delete(id); pending.resolve(response);
  }
  webSocketMessage(socket, raw) {
    let id;
    try {
      if (typeof raw !== 'string' || new TextEncoder().encode(raw).length > 262144) throw new Error('invalid');
      const message = JSON.parse(raw); id = message.id;
      if (!this.pending.has(id)) return;
      if (message.error) {
        const errors = new Set(['nas_account_not_linked', 'nas_access_denied', 'nas_unavailable', 'nas_folder_limit', 'nas_invalid_handle',
          'nas_handle_expired', 'nas_invalid_request', 'nas_entry_limit', 'nas_directory_changed', 'nas_file_changed', 'nas_download_limit']);
        if (!errors.has(message.error)) throw new Error('invalid');
        const status = message.error === 'nas_access_denied' ? 403 : ['nas_handle_expired', 'nas_directory_changed', 'nas_file_changed'].includes(message.error) ? 409 : message.error === 'nas_download_limit' ? 413 : 503;
        this.settle(id, json({ error: message.error }, status)); return;
      }
      const input = this.pending.get(id).input;
      const result = input.op === 'list_roots' ? catalogResult(message) : input.op === 'list_entries' ? entriesResult(message, input) : chunkResult(message, input);
      this.settle(id, json(result));
    } catch {
      socket.close(1008, 'Invalid catalog reply');
      for (const key of this.pending.keys()) this.settle(key, json({ error: 'nas_invalid_reply' }, 503));
    }
  }
  webSocketClose() { for (const id of this.pending.keys()) this.settle(id, json({ error: 'nas_not_connected' }, 503)); }
  webSocketError() { this.webSocketClose(); }
}
