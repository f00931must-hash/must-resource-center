import { fail, json, failure } from './errors.mjs';
const nameOK = name => typeof name === 'string' && name.length > 0 && name.length <= 255 &&
  !/[\\/\u0000-\u001f\u007f]/.test(name) && name !== '.' && name !== '..';
export function catalogResult(data) {
  if (!nameOK(data?.share) || !Array.isArray(data.folders) || data.folders.length > 100) fail(503, 'nas_invalid_reply');
  const ids = new Set();
  const folders = data.folders.map(folder => {
    if (!nameOK(folder.name) || !/^[a-f0-9]{64}$/.test(folder.id || '') || ids.has(folder.id)) fail(503, 'nas_invalid_reply');
    ids.add(folder.id);
    return { id: folder.id, name: folder.name, source: 'nas', permissions: { read: true, upload: false, delete: false } };
  });
  return { share: data.share, folders, readOnly: true };
}
export class NasCatalogBridge {
  constructor(ctx) { this.ctx = ctx; this.pending = new Map(); }
  async fetch(request) {
    try {
      const sockets = this.ctx.getWebSockets('catalog-agent').filter(socket => socket.readyState === 1);
      if (request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
        if (sockets.length) return json({ error: 'nas_already_connected' }, 409);
        const pair = new WebSocketPair(), client = pair[0], server = pair[1];
        this.ctx.acceptWebSocket(server, ['catalog-agent']);
        return new Response(null, { status: 101, webSocket: client });
      }
      if (request.method !== 'POST') fail(405, 'method_not_allowed');
      const data = await request.json();
      if (typeof data.email !== 'string' || !/^[^\s@/]+@[^\s@/]+$/.test(data.email)) fail(400, 'invalid_request');
      if (!sockets.length) fail(503, 'nas_not_connected');
      if (this.pending.size >= 4) fail(429, 'nas_busy');
      const id = crypto.randomUUID();
      return await new Promise(resolve => {
        const timer = setTimeout(() => this.settle(id, json({ error: 'nas_timeout' }, 503)), 20000);
        this.pending.set(id, { resolve, timer });
        try { sockets[0].send(JSON.stringify({ op: 'list_roots', id, subject: data.email })); }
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
      if (typeof raw !== 'string' || new TextEncoder().encode(raw).length > 65536) throw new Error('invalid');
      const message = JSON.parse(raw); id = message.id;
      if (!this.pending.has(id)) return;
      if (message.error) {
        const errors = new Set(['nas_account_not_linked', 'nas_access_denied', 'nas_unavailable', 'nas_folder_limit']);
        if (!errors.has(message.error)) throw new Error('invalid');
        this.settle(id, json({ error: message.error }, 503)); return;
      }
      this.settle(id, json(catalogResult(message)));
    } catch {
      socket.close(1008, 'Invalid catalog reply');
      for (const key of this.pending.keys()) this.settle(key, json({ error: 'nas_invalid_reply' }, 503));
    }
  }
  webSocketClose() { for (const id of this.pending.keys()) this.settle(id, json({ error: 'nas_not_connected' }, 503)); }
  webSocketError() { this.webSocketClose(); }
}
