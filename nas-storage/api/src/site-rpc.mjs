import {fail} from './errors.mjs';
export const siteOps=new Set(['status','start','chunk','finish','abort','read']);
export function siteEnvelope(body){if(!body||Object.keys(body).some(k=>!['siteOperation','payload'].includes(k))||!siteOps.has(body.siteOperation)||!body.payload||Array.isArray(body.payload)||typeof body.payload!=='object'||!['announcement','activity'].includes(body.payload.system))fail(400,'invalid_site_request');}
export function siteReply(message,input){siteEnvelope(input.body);const status=message.helperStatus,b=message.helperBody,op=input.body.siteOperation,p=input.body.payload;
 if(![200,400,401,403,404,405,409,413,415,429,503].includes(status)||!b||Array.isArray(b)||typeof b!=='object'||JSON.stringify(b).length>196608)fail(503,'invalid_helper_reply');
 if(status!==200){if(b.ok!==false||!/^[a-z0-9_]{1,80}$/.test(b.error||''))fail(503,'invalid_helper_reply');return {status,body:{ok:false,error:b.error}};}
 const keys={status:['ready','count','chunkSize','maxSize'],start:['uploadId','received','chunkSize'],chunk:['uploadId','received'],finish:['file'],abort:['aborted'],read:['name','type','size','sha256','offset','data','eof']};
 if(b.ok!==true||Object.keys(b).some(k=>k!=='ok'&&!keys[op].includes(k)))fail(503,'invalid_helper_reply');
 const uuid=s=>typeof s==='string'&&/^[a-f0-9-]{36}$/.test(s),name=s=>typeof s==='string'&&s.length>0&&s.length<=255&&!/[\\/\x00-\x1f]/.test(s),size=n=>Number.isSafeInteger(n)&&n>=0&&n<=20*1024*1024;
 if(op==='status'&&(b.ready!==true||b.chunkSize!==128*1024||b.maxSize!==20*1024*1024||!Number.isSafeInteger(b.count)||b.count<0))fail(503,'invalid_helper_reply');
 if(['start','chunk'].includes(op)&&(!uuid(b.uploadId)||p.uploadId&&b.uploadId!==p.uploadId||!size(b.received)||op==='start'&&b.chunkSize!==128*1024))fail(503,'invalid_helper_reply');
 if(op==='abort'&&b.aborted!==true)fail(503,'invalid_helper_reply');
 if(op==='finish'){const f=b.file,id=p.uploadId;if(!f||Object.keys(f).some(k=>!['name','url','path','sha','sha256','size','mimeType','type','uploadedBy','uploadedAt'].includes(k))||!uuid(id)||!name(f.name)||!size(f.size)||f.size<1||!/^[a-f0-9]{64}$/.test(f.sha256||'')||f.sha!==f.sha256||f.path!=='nas-public/'+p.system+'/'+id||f.url!=='https://must-nas-storage-access-test.f00931-must.workers.dev/site-files/file?system='+p.system+'&asset='+id)fail(503,'invalid_helper_reply');}
 if(op==='read'){let bytes;try{bytes=atob(b.data)}catch{fail(503,'invalid_helper_reply')}if(!name(b.name)||!['application/pdf','image/png','image/jpeg','image/webp','image/gif','application/octet-stream'].includes(b.type)||!size(b.size)||b.size<1||!/^[a-f0-9]{64}$/.test(b.sha256||'')||b.offset!==(p.offset??0)||b.offset<0||b.offset>=b.size||bytes.length!==Math.min(128*1024,b.size-b.offset)||b.eof!==(b.offset+bytes.length===b.size))fail(503,'invalid_helper_reply');}
 return {status,body:b};
}
