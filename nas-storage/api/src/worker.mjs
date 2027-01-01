import {siteFiles} from './site-files.mjs';
import {cachedPublicFiles} from './public-file-cache.mjs';
import { managedCommand } from './managed.mjs';
import { controlsService } from './controls-service.mjs';
import { principal } from '../../folder-policy.mjs';
import { verifier, bearer } from './auth.mjs';
import { portalReader } from './portal.mjs';
import { command } from './workspace.mjs';
import { fail, json, failure } from './errors.mjs';
import { nativeInput } from './catalog.mjs';
import { helperInput } from './helper-rpc.mjs';
export { NasCatalogBridge } from './catalog.mjs';
const allowed = new Set(['/v1/session', '/v1/folders', '/v1/shares', '/v1/nas-folders', '/v1/nas-entries', '/v1/nas-file-chunk', '/v1/nas-enrollment-key', '/v1/nas-enroll', '/v1/managed-folders', '/v1/managed-shares', '/v1/managed-open', '/v1/nas-upload-start', '/v1/nas-upload-chunk', '/v1/nas-upload-finish', '/v1/nas-upload-abort']);
async function body(request) {
  if (!(request.headers.get('content-type') || '').startsWith('application/json')) fail(415, 'json_required');
  const reader = request.body?.getReader(); if (!reader) fail(400, 'invalid_request');
  let length = 0; const chunks = [];
  while (true) { const { done, value } = await reader.read(); if (done) break;
    length += value.length; if (length > (new URL(request.url).pathname.startsWith('/budget-files/') ? 196608 : new URL(request.url).pathname.startsWith('/helper/') ? 32768 : new URL(request.url).pathname === '/v1/nas-upload-chunk' ? 196608 : new URL(request.url).pathname === '/v1/nas-enroll' ? 16384 : 4096)) { await reader.cancel(); fail(413, 'request_too_large'); } chunks.push(value); }
  const bytes = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  try { const data = JSON.parse(new TextDecoder().decode(bytes));
    if (!data || Array.isArray(data) || typeof data !== 'object') fail(400, 'invalid_request'); return data;
  } catch { fail(400, 'invalid_request'); }
}
export function service({ verify, portal, workspaces, passwordSession = async () => fail(403, 'portal_access_denied'), catalog = async () => fail(503, 'nas_not_configured') }) {
  return async request => {
    const url = new URL(request.url);
    if (url.search) fail(400, 'query_not_supported');
    if (!allowed.has(url.pathname)) fail(404, 'not_found');
    const methods = ['/v1/session', '/v1/nas-folders'].includes(url.pathname) ? ['GET'] : ['/v1/nas-entries', '/v1/nas-file-chunk', '/v1/nas-enrollment-key', '/v1/nas-enroll', '/v1/managed-open', '/v1/nas-upload-start', '/v1/nas-upload-chunk', '/v1/nas-upload-finish', '/v1/nas-upload-abort'].includes(url.pathname) ? ['POST'] : ['/v1/folders', '/v1/managed-folders'].includes(url.pathname) ? ['GET', 'POST'] : ['PUT', 'DELETE'];
    if (!methods.includes(request.method)) fail(405, 'method_not_allowed');
    const token = bearer(request), identity = await verify(token);
    const record = await portal.user(identity.email, token);
    if (['password', 'custom'].includes(identity.provider)) {
      if (record?.role !== 'assistant') fail(403, 'portal_access_denied');
      const state = await passwordSession(token, identity);
      if (state.email !== identity.email || state.ownerEmail !== record.ownerEmail || state.resetRequired !== false) fail(403, 'portal_access_denied');
      identity.passwordAuthorized = true;
    }
    const actor = principal(identity, record);
    if (!actor) fail(403, 'portal_access_denied');
    const controlled = await controlsService({ request, actor, token, portal, catalog, workspaces, body });
    if (controlled) return controlled;
    if (url.pathname.startsWith('/v1/nas-')) {
      if (actor.role === 'assistant') fail(403, 'nas_assistant_not_enabled');
      const op = url.pathname === '/v1/nas-folders' ? 'list_roots' : url.pathname === '/v1/nas-entries' ? 'list_entries' : 'read_chunk';
      const input = nativeInput(op, op === 'list_roots' ? {} : await body(request));
      return json(await catalog(actor, input));
    }
    if (url.pathname === '/v1/session') {
      const assistants = actor.role === 'assistant' ? [] : await portal.assistants(actor.email, token);
      return json({ email: actor.email, displayName: record.displayName || actor.email, role: actor.role,
        canCreate: actor.role !== 'assistant', transfersEnabled: false,
        assistants: assistants.map(member => ({ email: member.email, displayName: member.displayName || member.email })) });
    }
    let input = { op: 'list' }, target = null;
    if (request.method !== 'GET') {
      const data = await body(request);
      if (url.pathname === '/v1/folders') {
        if (Object.keys(data).some(k => k !== 'name')) fail(400, 'unexpected_field');
        input = { op: 'create', name: data.name };
      } else {
        if (Object.keys(data).some(k => !['folderId', 'version', 'email', 'rights'].includes(k))) fail(400, 'unexpected_field');
        if (actor.role === 'assistant') fail(403, 'access_denied');
        if (typeof data.folderId !== 'string' || !/^f_[a-f0-9-]{36}$/.test(data.folderId) ||
            typeof data.email !== 'string' || !/^[^\s@/]+@[^\s@/]+$/.test(data.email) || data.email !== data.email.toLowerCase()) fail(400, 'invalid_share_request');
        input = { ...data, op: request.method === 'PUT' ? 'grant' : 'revoke' };
        if (input.op === 'grant') target = await portal.user(data.email, token);
      }
    }
    const result = await workspaces(actor.ownerEmail, actor, input, target);
    return json(result, input.op === 'create' ? 201 : 200);
  };
}
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/bridge/catalog') {
      if (url.search || request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return json({ error: 'not_found' }, 404);
      if (!/^[a-f0-9]{64}$/.test(env.CATALOG_TOKEN || '') || request.headers.get('authorization') !== `Bearer ${env.CATALOG_TOKEN}`)
        return json({ error: 'access_denied' }, 403);
      return env.CATALOG.get(env.CATALOG.idFromName('reader')).fetch(request);
    }
    const helperPath = url.pathname.startsWith('/helper/v1/');
    const budgetPath = url.pathname.startsWith('/budget-files/');
    const publicPath = url.pathname.startsWith('/public-files/');
    const sitePath=url.pathname.startsWith('/site-files/');
    if (!url.pathname.startsWith('/v1/') && !helperPath && !budgetPath && !publicPath && !sitePath) {
      if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'method_not_allowed' }, 405);
      if (url.pathname === '/') return Response.redirect(url.origin + '/nas-storage/login-test.html', 302);
      if (!env.ASSETS) return json({ error: 'not_found' }, 404);
      const asset = await env.ASSETS.fetch(request);
      const downloads = new Set(['nas_catalog_reader.py', 'nas_catalog_start.py', 'requirements-catalog.txt']);
      const filename = url.pathname.startsWith('/nas-setup/') ? url.pathname.slice('/nas-setup/'.length) : '';
      if (!asset.ok || !downloads.has(filename)) return asset;
      const headers = new Headers(asset.headers);
      headers.set('Content-Disposition', `attachment; filename="${filename}"`);
      headers.set('X-Content-Type-Options', 'nosniff');
      return new Response(asset.body, { status: asset.status, headers });
    }
    const origin = request.headers.get('origin'), cors = {};
    if (origin && origin !== env.ALLOWED_ORIGIN && origin !== url.origin) return json({ error: 'origin_denied' }, 403);
    if (origin) Object.assign(cors, { 'Access-Control-Allow-Origin': origin, 'Vary': 'Origin' });
    let response;
    try {
      if (request.method === 'OPTIONS') {
        response = new Response(null, { status: 204, headers: {
          'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '600' } });
      } else if (sitePath) {
        response=await siteFiles(request,env,ctx);
      } else if (publicPath) {
        response=await cachedPublicFiles(request,env,ctx);
      } else if (budgetPath) {
        const token=bearer(request),identity=await verifier('must-resource-budget-system')(token);
        const rpc=async(op,payload)=>{
          const input=helperInput({path:'/v1/budget-file-'+op,token,body:payload});
          const result=await env.CATALOG.get(env.CATALOG.idFromName('reader')).fetch('https://catalog.internal/helper',{method:'POST',body:JSON.stringify({email:identity.email,...input})});
          const data=await result.json();if(!result.ok||data.ok!==true)fail(result.status||503,data.error||'budget_nas_unavailable');return data;
        };
        if(url.pathname==='/budget-files/file'&&request.method==='GET'){
          const assetId=url.searchParams.get('asset');if([...url.searchParams.keys()].some(k=>k!=='asset')||!(/^[a-f0-9-]{36}$/).test(assetId||''))fail(400,'invalid_request');
          const first=await rpc('read',{assetId,offset:0});
          const stream=new ReadableStream({async start(controller){try{let current=first;while(true){const bytes=Uint8Array.from(atob(current.data),c=>c.charCodeAt(0));controller.enqueue(bytes);if(current.eof)break;current=await rpc('read',{assetId,offset:current.offset+bytes.length});}controller.close();}catch(e){controller.error(e);}}});
          response=new Response(stream,{headers:{'Content-Type':first.type,'Content-Length':String(first.size),'Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(first.name)}`}});
        }else{
          if(request.method!=='POST'||url.search)fail(400,'invalid_request');
          const op=/^\/budget-files\/v1\/([a-z]+)$/.exec(url.pathname)?.[1];
          if(!['status','read','start','chunk','finish','abort','commit'].includes(op))fail(404,'not_found');
          response=json(await rpc(op,await body(request)));
        }
      } else if (helperPath) {
        if (request.method !== 'POST' || url.search) fail(400, 'invalid_helper_request');
        const token = bearer(request), identity = await verifier(env.FIREBASE_PROJECT_ID)(token);
        const path = url.pathname.replace('/helper', '');
        const input = helperInput({ path: path === '/v1/health' ? '/healthz' : path, token, body: await body(request) });
        response = await env.CATALOG.get(env.CATALOG.idFromName('reader')).fetch('https://catalog.internal/helper', {
          method: 'POST', body: JSON.stringify({ email: identity.email, ...input }) });
      } else response = await service({ verify: verifier(env.FIREBASE_PROJECT_ID), portal: portalReader(env.FIREBASE_PROJECT_ID),
        passwordSession: async (token, identity) => {
          const result = await env.CATALOG.get(env.CATALOG.idFromName('reader')).fetch('https://catalog.internal/helper', {
            method: 'POST', body: JSON.stringify({ email: identity.email, op: 'helper_request', path: '/v1/session', token, body: {} }) });
          if (!result.ok) fail(403, 'portal_access_denied');
          const state = await result.json(); if (state.ok !== true) fail(403, 'portal_access_denied'); return state;
        },
        catalog: async (actor, input) => {
          if (!/^[a-f0-9]{64}$/.test(env.CATALOG_TOKEN || '')) fail(503, 'nas_not_configured');
          const result = await env.CATALOG.get(env.CATALOG.idFromName('reader')).fetch('https://catalog.internal/list', {
            method: 'POST', body: JSON.stringify({ email: actor.email, ...input }) });
          const data = await result.json(); if (!result.ok) fail(result.status, data.error); return data;
        },
        workspaces: async (ownerEmail, actor, input, target) => {
          const stub = env.WORKSPACES.get(env.WORKSPACES.idFromName(ownerEmail));
          const result = await stub.fetch('https://workspace.internal/command', { method: 'POST',
            body: JSON.stringify({ actor, input, target }) });
          const data = await result.json(); if (!result.ok) fail(result.status, data.error); return data;
        }
      })(request);
    } catch (error) { response = failure(error); }
    const headers = new Headers(response.headers); for (const [key, value] of Object.entries(cors)) headers.set(key, value);
    headers.set('X-Content-Type-Options', 'nosniff');
    if(!((publicPath&&url.pathname==='/public-files/file'||sitePath&&url.pathname==='/site-files/file')&&(response.ok||response.status===304)))headers.set('Cache-Control', 'no-store');
    return new Response(response.body, { status: response.status, headers });
  }
};
export class NasWorkspace {
  constructor(ctx) { this.ctx = ctx; }
  async fetch(request) {
    try { const { actor, input, target } = await request.json(); return json(await (input.op?.startsWith('managed_') ? managedCommand : command)(this.ctx.storage, actor, input, target)); }
    catch (error) { return failure(error); }
  }
}




