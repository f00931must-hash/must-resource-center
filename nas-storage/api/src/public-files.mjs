import {helperInput} from './helper-rpc.mjs';
import {fail} from './errors.mjs';
const safePath=value=>typeof value==='string'&&value.length<=1024&&/^uploads\/(announcement|activity)\/(images|attachments)\//.test(value)&&value.split('/').every(p=>p&&!['.','..'].includes(p)&&!/[\\:\x00-\x1f]/.test(p));
export async function publicFiles(request,env){
 const url=new URL(request.url);
 const boundedText=async()=>{const reader=request.body?.getReader();if(!reader)return '';let size=0;const chunks=[];while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>4096){await reader.cancel();fail(413,'request_too_large');}chunks.push(value);}const bytes=new Uint8Array(size);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.length;}return new TextDecoder().decode(bytes);};
 const rpc=async(op,body)=>{const input=helperInput({path:'/v1/public-file-'+op,token:'public-read-v1',body});const r=await env.CATALOG.get(env.CATALOG.idFromName('reader')).fetch('https://catalog.internal/helper',{method:'POST',body:JSON.stringify({email:'public-reader@resource.invalid',...input})});const data=await r.json();if(!r.ok||data.ok!==true)fail(r.status||503,data.error||'public_nas_unavailable');return data;};
 if(url.pathname==='/public-files/v1/status'&&request.method==='POST'&&!url.search){const raw=await boundedText();if(raw.trim()!=='{}')fail(400,'invalid_request');return Response.json(await rpc('status',{}));}
 if(url.pathname==='/public-files/v1/read'&&request.method==='POST'&&!url.search){const raw=await boundedText();if(raw.length>4096)fail(413,'request_too_large');let body;try{body=JSON.parse(raw)}catch{fail(400,'invalid_request')}if(!body||Object.keys(body).some(k=>!['sourcePath','offset'].includes(k))||!safePath(body.sourcePath))fail(400,'invalid_request');return Response.json(await rpc('read',body));}
 if(url.pathname!=='/public-files/file'||!['GET','HEAD'].includes(request.method)||[...url.searchParams.keys()].some(k=>k!=='path')||url.searchParams.getAll('path').length!==1||!safePath(url.searchParams.get('path')))fail(400,'invalid_request');
 const sourcePath=url.searchParams.get('path'),first=await rpc('read',{sourcePath,offset:0});let cancelled=false,offset=0,nextOffset=128*1024;
 const pending=new Map();
 const fill=()=>{while(!cancelled&&pending.size<4&&nextOffset<first.size){const n=nextOffset;nextOffset+=128*1024;const task=rpc('read',{sourcePath,offset:n});task.catch(()=>{});pending.set(n,task);}};
 if(request.method==='GET')fill();
 const stream=new ReadableStream({async pull(controller){if(cancelled)return;try{const part=offset===0?first:await pending.get(offset);if(cancelled)return;if(!part||part.offset!==offset||part.size!==first.size||part.sha256!==first.sha256||part.name!==first.name||part.type!==first.type)fail(503,'public_file_changed');const bytes=Uint8Array.from(atob(part.data),c=>c.charCodeAt(0));pending.delete(offset);offset+=bytes.length;controller.enqueue(bytes);if(part.eof)controller.close();else fill();}catch(e){cancelled=true;controller.error(e)}},cancel(){cancelled=true;pending.clear();}});
 const headers={'Content-Type':first.type,'Content-Length':String(first.size),'X-Content-Type-Options':'nosniff','Cache-Control':'no-store','Content-Disposition':`${first.type==='application/octet-stream'?'attachment':'inline'}; filename*=UTF-8''${encodeURIComponent(first.name)}`};
 if(request.method==='HEAD'){cancelled=true;await stream.cancel();return new Response(null,{headers});}return new Response(stream,{headers});
}

