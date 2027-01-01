import {publicFiles} from './public-files.mjs';
import {legacyFiles} from './public-file-revisions.mjs';
const policy='public, max-age=86400, s-maxage=86400, immutable';
export async function cachedPublicFiles(request,env,ctx,cache=globalThis.caches?.default){
 const url=new URL(request.url),source=url.searchParams.get('path'),revision=legacyFiles.get(source);
 const eligible=url.pathname==='/public-files/file'&&['GET','HEAD'].includes(request.method)&&url.searchParams.getAll('path').length===1&&[...url.searchParams.keys()].every(k=>k==='path')&&!!revision;
 if(!eligible)return publicFiles(request,env);
 // Canonical, revision-specific key. Never key by a caller's cookies, JWT or arbitrary URL parameters.
 const cacheUrl=new URL('/public-files/file',url.origin);cacheUrl.searchParams.set('path',source);cacheUrl.searchParams.set('legacy',revision);
 const conditional={};for(const name of ['Range','If-None-Match'])if(request.headers.has(name))conditional[name]=request.headers.get(name);
 const key=new Request(cacheUrl,{headers:conditional});
 let hit;try{hit=await cache?.match(key)}catch{}
 if(hit){const headers=new Headers(hit.headers);headers.set('X-NAS-Cache','HIT');return new Response(request.method==='HEAD'?null:hit.body,{status:hit.status,headers});}
 const response=await publicFiles(request,env);if(response.status!==200)return response;
 const headers=new Headers(response.headers);headers.set('Cache-Control',policy);headers.set('ETag','"git-'+revision+'"');headers.set('X-NAS-Cache','MISS');
 const result=new Response(response.body,{status:response.status,headers});
 // Cache only a complete successful public file, never JSON status/read RPCs or private services.
 if(request.method==='GET'&&cache&&ctx?.waitUntil){const storeKey=new Request(cacheUrl);ctx.waitUntil(cache.put(storeKey,result.clone()).catch(()=>{}));}
 return result;
}
