import {readFile,writeFile,mkdir,rename,lstat,open,copyFile,unlink,readlink,realpath,chown,chmod} from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {voucherFileName} from './budget-voucher-name.mjs';
export const BUDGET_PROJECT='must-resource-budget-system';
export const BUDGET_CHUNK=128*1024, BUDGET_MAX=15*1024*1024;
const ORIGIN='https://f00931must-hash.github.io';
const BASE='https://must-nas-storage-access-test.f00931-must.workers.dev/budget-files/file?asset=';
const ROOT_MANAGER='master004400@gmail.com';
export const budgetOperations=new Set(['status','read','start','chunk','finish','abort','commit']);
function deny(status,code){throw Object.assign(Error(code),{status,code});}
const uuid=s=>typeof s==='string'&&/^[a-f0-9-]{36}$/.test(s);
const docId=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(s);
const digest=(b,alg='sha256')=>createHash(alg).update(b).digest('hex');
function gitHash(b){return createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex');}
function cleanPart(s,max=65){const v=String(s||'').normalize('NFC').replace(/[\\/:*?"<>|\x00-\x1f]/g,'＿').replace(/[. ]+$/,'').trim().slice(0,max);if(!v||['.','..'].includes(v))deny(400,'budget_invalid_name');return /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(v)?'_'+v:v;}
export function legacyPath(value){try{const raw=String(value||'');if(raw.includes('\\'))return null;const u=new URL(raw,ORIGIN);const p=raw.startsWith('uploads/budget/')?raw:u.searchParams.get('path')||decodeURIComponent(u.pathname).replace(/^\//,'');const i=p.indexOf('uploads/budget/');if(i<0)return null;const result=p.slice(i);return result.split('/').every(x=>x&&!['.','..'].includes(x)&&!/[\\:\x00-\x1f]/.test(x))?result:null;}catch{return null;}}
function recordVoucher(record,entryId){if(entryId){const e=record.installment?.entries?.[entryId];return e?.voucher||null;}return {url:record.voucherUrl||record.folderUrl||'',path:record.voucherPath||record.voucherStoragePath||''};}
function plain(v){if('stringValue'in v)return v.stringValue;if('integerValue'in v)return Number(v.integerValue);if('doubleValue'in v)return v.doubleValue;if('booleanValue'in v)return v.booleanValue;if('nullValue'in v)return null;if(v.mapValue)return Object.fromEntries(Object.entries(v.mapValue.fields||{}).map(([k,x])=>[k,plain(x)]));if(v.arrayValue)return(v.arrayValue.values||[]).map(plain);return null;}
export function firestoreReader(fetcher=fetch){return async(token,collection,id)=>{
 if(!['users','expenseRecords','budgetPlans'].includes(collection)||typeof id!=='string'||id.includes('/'))deny(400,'budget_invalid_request');
 const r=await fetcher(`https://firestore.googleapis.com/v1/projects/${BUDGET_PROJECT}/databases/(default)/documents/${collection}/${encodeURIComponent(id)}`,{headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(8000)});
 if(r.status===404)return null;if(!r.ok)deny(r.status===403?403:503,r.status===403?'budget_access_denied':'budget_database_unavailable');
 const d=await r.json();return Object.fromEntries(Object.entries(d.fields||{}).map(([k,v])=>[k,plain(v)]));
};}
export function budgetAttachmentService({root='/budget-attachments',privateRoot='/private',reportName,verify,document=firestoreReader(),enabled=false,clock=Date.now}){
 const legacy=new Map(),assets=new Map(),jobs=new Map(),fileCache=new Map();let loaded=false,loadError=null,queue=Promise.resolve();
 const indexFile=path.join(privateRoot,'budget-asset-index.json');
 async function safeFile(relative){
  if(typeof relative!=='string'||relative.startsWith('/')||relative.split('/').some(p=>!p||['.','..'].includes(p)||/[\\:\x00-\x1f]/.test(p)))deny(400,'budget_invalid_path');
  let current=root;const rootStat=await lstat(root);if(!rootStat.isDirectory()||rootStat.isSymbolicLink())deny(503,'budget_storage_unavailable');
  for(const p of relative.split('/')){current=path.join(current,p);const s=await lstat(current);if(s.isSymbolicLink())deny(403,'budget_access_denied');}
  return current;
 }
 async function folder(parts){let current=root;await safeFile('.pending').catch(async e=>{if(e.code!=='ENOENT')throw e;await mkdir(path.join(root,'.pending'),{mode:0o700});});for(const p of parts){current=path.join(current,cleanPart(p));let created=false;await mkdir(current,{mode:0o700}).then(()=>{created=true}).catch(e=>{if(e.code!=='EEXIST')throw e});if(created){const base=await lstat(root);await chmod(current,base.mode&0o777);await chown(current,base.uid,base.gid);}const s=await lstat(current);if(!s.isDirectory()||s.isSymbolicLink())deny(403,'budget_access_denied');}return current;}
 async function guardedOpen(file,flags){
  const h=await open(file,flags|constants.O_NOFOLLOW);try{const actual=await readlink('/proc/self/fd/'+h.fd),base=await realpath(root);if(!actual.startsWith(base+path.sep))deny(403,'budget_access_denied');return h;}catch(e){await h.close();throw e;}
 }
 async function load(){
  if(loaded)return;if(loadError)throw loadError;
  try{
   if(!/^[A-Za-z0-9_.-]+\.json$/.test(reportName||''))deny(503,'budget_report_not_configured');
   const report=JSON.parse(await readFile(await safeFile(reportName),'utf8'));
   if(report.format!=='must-budget-nas-organized-v1'||!Array.isArray(report.files)||report.files.length>10000)deny(503,'budget_invalid_report');
   for(const f of report.files){if(!legacyPath(f.sourcePath)||!Number.isSafeInteger(f.size)||f.size<0||!/^[a-f0-9]{40}$/.test(f.sha)||f.status!=='copied-verified'&&f.status!=='existing-verified'||legacy.has(f.sourcePath))deny(503,'budget_invalid_report');await safeFile(f.path);legacy.set(f.sourcePath,{...f});}
   try{const info=await lstat(indexFile);if(info.isSymbolicLink()||(info.mode&0o077))deny(503,'budget_invalid_index');const d=JSON.parse(await readFile(indexFile,'utf8'));for(const a of d.assets||[])assets.set(a.id,a);}catch(e){if(e.code!=='ENOENT')throw e;}
   loaded=true;
  }catch(e){loadError=e;throw e;}
 }
 async function persist(action){const run=queue.then(async()=>{const snapshot=structuredClone([...assets]);try{const value=await action();await mkdir(privateRoot,{recursive:true,mode:0o700});const temp=indexFile+'.'+randomUUID();await writeFile(temp,JSON.stringify({version:1,assets:[...assets.values()]}),{mode:0o600,flag:'wx'});await rename(temp,indexFile);return value;}catch(e){assets.clear();for(const [key,value] of snapshot)assets.set(key,value);throw e;}});queue=run.catch(()=>{});return run;}
 async function identity(token){const t=await verify(token);if(t.firebase?.sign_in_provider!=='google.com'||t.email_verified!==true||t.aud!==BUDGET_PROJECT)deny(403,'budget_google_required');return {uid:t.uid||t.sub,email:String(t.email||'').toLowerCase()};}
 async function actor(token){const who=await identity(token),user=await document(token,'users',who.email);if(user?.enabled!==true||user.role==='assistant')deny(403,'budget_access_denied');return {...who,manager:who.email===ROOT_MANAGER||user.role==='manager'};}
 async function expense(token,who,id){if(!docId(id))deny(400,'budget_invalid_request');const r=await document(token,'expenseRecords',id);if(!r||!who.manager&&r.ownerEmail!==who.email&&r.accountingOwnerEmail!==who.email)deny(403,'budget_access_denied');return r;}
 async function jobFor(who,id){const j=jobs.get(id);if(!j||j.uid!==who.uid||j.expires<clock())deny(403,'budget_upload_expired');return j;}
 async function resolve(token,who,input){
  if(input.assetId){if(!uuid(input.assetId))deny(400,'budget_invalid_request');const a=assets.get(input.assetId);if(!a)deny(404,'budget_file_not_found');if(a.recordId){const r=await expense(token,who,a.recordId),v=recordVoucher(r,a.entryId);if(v?.url!==BASE+a.id&&v?.path!=='nas-budget/'+a.id)deny(403,'budget_attachment_unlinked');}else if(!who.manager)deny(403,'budget_attachment_not_committed');return a;}
  const source=legacyPath(input.sourcePath),f=legacy.get(source);if(!f)deny(404,'budget_file_not_found');if(!f.recordId){if(!who.manager)deny(403,'budget_access_denied');}else{const r=await expense(token,who,f.recordId),v=recordVoucher(r,f.entryId);if(legacyPath(v?.path)!==source&&legacyPath(v?.url)!==source)deny(403,'budget_attachment_unlinked');}return {...f,name:path.basename(f.path),legacy:true};
 }
 return {async invoke(op,token,input){
  for(const [id,j] of jobs)if(j.expires<clock()){await unlink(j.temp).catch(()=>{});jobs.delete(id);}
  if(!enabled)deny(503,'budget_nas_not_enabled');if(!budgetOperations.has(op)||!input||Array.isArray(input))deny(400,'budget_invalid_request');await load();const who=await (['chunk','abort'].includes(op)?identity(token):actor(token));
  const fields={status:[],read:['sourcePath','assetId','offset'],start:['recordId','entryId','planId','semester','purpose','date','amount','ownerEmail','name','type','size','sha256','requestId'],chunk:['uploadId','offset','data'],finish:['uploadId'],abort:['uploadId'],commit:['assetId','recordId','entryId']};
  if(Object.keys(input).some(k=>!fields[op].includes(k)))deny(400,'budget_invalid_request');
  if(op==='status'){if(!who.manager)deny(403,'budget_access_denied');return {ok:true,ready:true,count:legacy.size,matched:[...legacy.values()].filter(x=>x.recordId).length,chunkSize:BUDGET_CHUNK,maxSize:BUDGET_MAX,samplePath:[...legacy.values()].find(x=>x.recordId)?.sourcePath||null};}
  if(op==='read'){
   const a=await resolve(token,who,input),offset=input.offset??0;if(!Number.isSafeInteger(offset)||offset<0||offset%BUDGET_CHUNK)deny(400,'budget_invalid_request');
   const file=await safeFile(a.path),s=await lstat(file);if(!s.isFile()||s.size!==a.size||s.size>25*1024*1024||offset>s.size)deny(409,'budget_file_changed');
   let cache=fileCache.get(file);if(!cache||cache.mtime!==s.mtimeMs||cache.ino!==s.ino||cache.size!==s.size||cache.until<clock()){
    const handle=await guardedOpen(file,constants.O_RDONLY);let data;try{data=await handle.readFile();}finally{await handle.close();}if(a.legacy?gitHash(data)!==a.sha:digest(data)!==a.sha256)deny(409,'budget_file_changed');
    cache={data,mtime:s.mtimeMs,ino:s.ino,size:s.size,until:clock()+60000,sha256:digest(data)};
    while(fileCache.size>=2)fileCache.delete(fileCache.keys().next().value);fileCache.set(file,cache);
   }const all=cache.data;
   const type=all.subarray(0,5).toString()==='%PDF-'?'application/pdf':all.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'image/png':all[0]===255&&all[1]===216?'image/jpeg':'application/octet-stream';
   return {ok:true,name:a.name||path.basename(a.path),type,size:all.length,sha256:cache.sha256,offset,data:all.subarray(offset,offset+BUDGET_CHUNK).toString('base64'),eof:offset+BUDGET_CHUNK>=all.length};
  }
  if(op==='start'){
   if(!/^\d{3}-[12]$/.test(input.semester||'')||!Number.isSafeInteger(input.size)||input.size<1||input.size>BUDGET_MAX||!/^[a-f0-9]{64}$/.test(input.sha256||'')||!uuid(input.requestId)||!docId(input.planId))deny(400,'budget_invalid_request');
   voucherFileName({date:input.date,purpose:input.purpose,amount:input.amount,originalName:input.name});
   for(const j of jobs.values())if(j.uid===who.uid&&j.requestId===input.requestId)return {ok:true,uploadId:j.id,received:j.received,chunkSize:BUDGET_CHUNK};
   if(jobs.size>=4||[...jobs.values()].filter(j=>j.uid===who.uid).length>=2)deny(429,'budget_upload_busy');let ownerEmail=who.email,recordId=null;
   if(input.entryId&&!docId(input.entryId))deny(400,'budget_invalid_request');
   if(input.recordId&&!String(input.recordId).startsWith('pending-')){const r=await expense(token,who,input.recordId);if(r.planId!==input.planId)deny(403,'budget_access_denied');if(r.deleted||r.locked||r.reviewed||r.reviewStatus==='approved'||r.installment?.closed)deny(403,'budget_record_locked');ownerEmail=r.ownerEmail;recordId=input.recordId;if(input.entryId&&r.installment?.entries?.[input.entryId]?.reviewed)deny(403,'budget_record_locked');}
   else if(input.ownerEmail&&input.ownerEmail!==who.email){if(!who.manager)deny(403,'budget_access_denied');const u=await document(token,'users',input.ownerEmail);if(u?.enabled!==true||u.role==='assistant')deny(403,'budget_access_denied');ownerEmail=input.ownerEmail;}
   const plan=await document(token,'budgetPlans',input.planId);if(!plan||plan.deleted||plan.active===false&&!recordId)deny(403,'budget_plan_unavailable');
   const id=randomUUID();await folder([]);const temp=path.join(root,'.pending',id+'.part');const handle=await open(temp,'wx',0o600);await handle.close();
   const j={...input,id,uid:who.uid,ownerEmail,recordId,entryId:input.entryId||null,received:0,temp,expires:clock()+30*60*1000,plan};jobs.set(id,j);return {ok:true,uploadId:id,received:0,chunkSize:BUDGET_CHUNK};
  }
  if(op==='commit'){if(!uuid(input.assetId))deny(400,'budget_invalid_request');const a=assets.get(input.assetId);if(!a||!who.manager&&a.uid!==who.uid)deny(403,'budget_access_denied');const r=await expense(token,who,input.recordId),v=recordVoucher(r,input.entryId);if(v?.url!==BASE+a.id&&v?.path!=='nas-budget/'+a.id)deny(403,'budget_attachment_unlinked');await persist(()=>{a.recordId=input.recordId;a.entryId=input.entryId||null;a.ownerEmail=r.ownerEmail;});return {ok:true,linked:true};}
  if(op==='finish'&&!jobs.has(input.uploadId)&&assets.has(input.uploadId)){const a=assets.get(input.uploadId);if(a.uid!==who.uid)deny(403,'budget_access_denied');return {ok:true,file:{url:BASE+a.id,path:'nas-budget/'+a.id,name:a.name,size:a.size,type:a.type,sha256:a.sha256}};}
  const j=await jobFor(who,input.uploadId);if(j.busy)deny(409,'budget_upload_busy');j.busy=true;try{
  if(op==='abort'){await unlink(j.temp).catch(()=>{});jobs.delete(j.id);return {ok:true,aborted:true};}
  if(op==='chunk'){
   if(input.offset!==j.received||typeof input.data!=='string'||input.data.length>Math.ceil(BUDGET_CHUNK/3)*4||! /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input.data))deny(400,'budget_invalid_chunk');
   const bytes=Buffer.from(input.data,'base64');if(!bytes.length||bytes.length!==Math.min(BUDGET_CHUNK,j.size-j.received))deny(400,'budget_invalid_chunk');const h=await guardedOpen(j.temp,constants.O_RDWR);try{let written=0;while(written<bytes.length){const result=await h.write(bytes,written,bytes.length-written,j.received+written);if(!result.bytesWritten)deny(503,'budget_storage_unavailable');written+=result.bytesWritten;}}finally{await h.close();}j.received+=bytes.length;return {ok:true,uploadId:j.id,received:j.received};
  }
  if(!j.recordId){const plan=await document(token,'budgetPlans',j.planId);if(!plan||plan.deleted||plan.active===false)deny(403,'budget_plan_unavailable');}
  if(j.recordId){const current=await expense(token,who,j.recordId);if(current.deleted||current.locked||current.reviewed||current.reviewStatus==='approved'||current.installment?.closed||j.entryId&&current.installment?.entries?.[j.entryId]?.reviewed)deny(403,'budget_record_locked');}
  if(j.received!==j.size)deny(409,'budget_upload_incomplete');const bytes=await readFile(j.temp);if(bytes.length!==j.size||digest(bytes)!==j.sha256)deny(409,'budget_upload_integrity');
  const planName=cleanPart([j.plan.year,j.plan.name].filter(Boolean).join(' '),55),term=cleanPart(j.semester,25);const dir=await folder([planName,term]);let name;
  for(let sequence=1;sequence<=999;sequence++){name=voucherFileName({date:j.date,purpose:j.purpose,amount:j.amount,originalName:j.name,sequence});try{await copyFile(j.temp,path.join(dir,name),constants.COPYFILE_EXCL);break;}catch(e){if(e.code!=='EEXIST'||sequence===999)throw e;}}
  const baseStat=await lstat(root);await chmod(path.join(dir,name),0o600|(baseStat.mode&0o066));await chown(path.join(dir,name),baseStat.uid,baseStat.gid);
  if(digest(await readFile(path.join(dir,name)))!==j.sha256)deny(409,'budget_upload_integrity');
  const relative=path.relative(root,path.join(dir,name));await persist(()=>assets.set(j.id,{id:j.id,uid:j.uid,ownerEmail:j.ownerEmail,recordId:j.recordId,entryId:j.entryId,path:relative,name,originalName:j.name,type:String(j.type||'').slice(0,120),size:j.size,sha256:j.sha256}));await unlink(j.temp);jobs.delete(j.id);
  return {ok:true,file:{url:BASE+j.id,path:'nas-budget/'+j.id,name,size:j.size,type:j.type||'',sha256:j.sha256}};
 }finally{j.busy=false;}
 }};
}
