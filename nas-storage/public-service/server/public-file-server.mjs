import http from 'node:http';
import {open,realpath,readFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
export const CHUNK=128*1024;
const fail=(status,code)=>{throw Object.assign(Error(code),{status,code})};
const digest=(type,bytes)=>createHash(type).update(bytes).digest('hex');
const gitHash=bytes=>createHash('sha1').update(Buffer.from('blob '+bytes.length+'\0')).update(bytes).digest('hex');
function mime(bytes){if(bytes.subarray(0,5).toString()==='%PDF-')return 'application/pdf';if(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image/png';if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return 'image/jpeg';return 'application/octet-stream'}
export function destination(source){
 if(typeof source!=='string'||!/^uploads\/(announcement|activity)\/(images|attachments)\//.test(source)||source.split('/').some(p=>!p||['.','..'].includes(p)||/[\\:\x00-\x1f]/.test(p)))fail(400,'invalid_public_path');
 const parts=source.split('/');return {system:parts[1],relative:(parts[2]==='images'?'圖片':'附件')+'/'+parts.at(-1)};
}
export async function createPublicReader({manifest,roots}){
 const entries=new Map(),destinations=new Set(),cache=new Map();
 for(const item of manifest.files){const d=destination(item.path);if(!/^[a-f0-9]{40}$/.test(item.sha)||!Number.isSafeInteger(item.size)||item.size<1||item.size>25*1024*1024||entries.has(item.path)||destinations.has(d.system+'/'+d.relative))fail(503,'invalid_public_manifest');entries.set(item.path,{...item,...d});destinations.add(d.system+'/'+d.relative);}
 const resolved={};for(const [system,root] of Object.entries(roots))resolved[system]=await realpath(root);
 async function file(source){const entry=entries.get(source);if(!entry)fail(404,'public_file_not_found');const root=resolved[entry.system];if(!root)fail(503,'public_root_unavailable');const candidate=path.join(root,entry.relative);let handle;
 try{
  // Reject intermediate/final symlinks and check the opened descriptor stays inside its own public root.
  const actual=await realpath(candidate);if(actual!==candidate||!actual.startsWith(root+path.sep))fail(403,'public_path_denied');
  handle=await open(candidate,constants.O_RDONLY|constants.O_NOFOLLOW);const opened=await realpath('/proc/self/fd/'+handle.fd);if(opened!==candidate)fail(403,'public_path_denied');
  const stat=await handle.stat();if(!stat.isFile()||stat.size!==entry.size)fail(503,'public_file_changed');const key=[stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':');let value=cache.get(source);
  if(!value||value.key!==key){const bytes=await handle.readFile();if(bytes.length!==entry.size||gitHash(bytes)!==entry.sha)fail(503,'public_file_hash_mismatch');value={key,bytes,sha256:digest('sha256',bytes),type:mime(bytes)};cache.set(source,value);while(cache.size>2)cache.delete(cache.keys().next().value);}
  return {entry,...value};
 }catch(error){if(error.code&&error.status)throw error;fail(503,'public_file_unavailable')}finally{await handle?.close()}
 }
 return {async execute(op,body={}){
  if(!body||Array.isArray(body)||typeof body!=='object')fail(400,'invalid_request');
  if(op==='status'){if(Object.keys(body).length)fail(400,'invalid_request');for(const source of entries.keys())await file(source);return {ok:true,ready:true,count:entries.size,chunkSize:CHUNK,samplePaths:['announcement','activity'].map(system=>[...entries.values()].find(f=>f.system===system)?.path).filter(Boolean)};}
  if(op!=='read'||Object.keys(body).some(k=>!['sourcePath','offset'].includes(k)))fail(400,'invalid_request');
  const offset=body.offset??0;if(!Number.isSafeInteger(offset)||offset<0||offset%CHUNK!==0)fail(400,'invalid_offset');const f=await file(body.sourcePath);if(offset>=f.bytes.length)fail(400,'invalid_offset');const data=f.bytes.subarray(offset,offset+CHUNK);
  return {ok:true,name:path.basename(f.entry.relative),type:f.type,size:f.bytes.length,sha256:f.sha256,offset,data:data.toString('base64'),eof:offset+data.length===f.bytes.length};
 }};
}
export function createServer(reader){return http.createServer(async(req,res)=>{res.setHeader('Content-Type','application/json');res.setHeader('X-Content-Type-Options','nosniff');try{
 if(req.url==='/healthz'&&req.method==='GET'){res.end(JSON.stringify({ok:true,service:'must-public-files-nas',readOnly:true}));return;}
 const op=/^\/v1\/public-file-(status|read)$/.exec(req.url)?.[1];if(req.method!=='POST'||!op)fail(404,'not_found');
 let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>4096)fail(413,'request_too_large');chunks.push(chunk);}let body;try{body=JSON.parse(Buffer.concat(chunks).toString())}catch{fail(400,'invalid_request')}
 res.end(JSON.stringify(await reader.execute(op,body)));
 }catch(e){res.statusCode=e.status||503;res.end(JSON.stringify({ok:false,error:e.code&&e.status?e.code:'public_nas_unavailable'}));}})}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){const manifest=JSON.parse(await readFile(new URL('./public-manifest.json',import.meta.url)));const reader=await createPublicReader({manifest,roots:{announcement:'/announcement-attachments',activity:'/activity-attachments'}});createServer(reader).listen(18083,'127.0.0.1',()=>console.log('Public attachment reader listening on loopback 18083; read-only'));}
