import {siteEnvelope,siteReply} from './site-rpc.mjs';
import { fail } from './errors.mjs';
const publicOps=['status','read'];
const publicPath=path=>typeof path==='string'&&publicOps.some(op=>path==='/v1/public-file-'+op);
const largePath=path=>publicPath(path)||budgetPath(path);
const budgetOps=['status','read','start','chunk','finish','abort','commit'];
const budgetPath=path=>typeof path==='string'&&budgetOps.some(op=>path==='/v1/budget-file-'+op);
const paths = new Set([...publicOps.map(op=>'/v1/public-file-'+op),...budgetOps.map(op=>'/v1/budget-file-'+op),'/healthz', '/v1/setup-key', '/v1/setup-credentials', '/v1/enable', '/v1/reset', '/v1/status', '/v1/session', '/v1/change-password', '/v1/exchange', '/v1/renew', '/v1/end-session']);
export function helperInput(data) {
  if (!data || Object.keys(data).some(key => !['path', 'token', 'body'].includes(key)) || !paths.has(data.path) ||
      typeof data.token !== 'string' || !/^[A-Za-z0-9_.-]{1,8192}$/.test(data.token) ||
      !data.body || Array.isArray(data.body) || typeof data.body !== 'object' || JSON.stringify(data.body).length > (largePath(data.path)?196608:32768)) fail(400, 'invalid_helper_request');
  if(data.body.siteOperation){if(data.path!=='/v1/public-file-read')fail(400,'invalid_site_request');siteEnvelope(data.body);}
  return { op: 'helper_request', path: data.path, token: data.token, body: data.body };
}
const fields = {
  '/v1/public-file-status':['ready','count','chunkSize','samplePaths'],
  '/v1/public-file-read':['name','type','size','sha256','offset','data','eof'],
  '/v1/budget-file-status':['ready','count','matched','chunkSize','maxSize','samplePath'],
  '/v1/budget-file-read':['name','type','size','sha256','offset','data','eof'],
  '/v1/budget-file-start':['uploadId','received','chunkSize'],
  '/v1/budget-file-chunk':['uploadId','received'],
  '/v1/budget-file-finish':['file'],
  '/v1/budget-file-abort':['aborted'],
  '/v1/budget-file-commit':['linked'],
  '/healthz': ['configured', 'enabled', 'service'], '/v1/setup-key': ['challenge', 'publicKey', 'configured'],
  '/v1/setup-credentials': ['configured', 'enabled'], '/v1/enable': ['email', 'googlePreserved', 'resetRequired'],
  '/v1/reset': ['email', 'googlePreserved', 'resetRequired'], '/v1/status': ['email', 'configured'],
  '/v1/session': ['email', 'ownerEmail', 'resetRequired'], '/v1/change-password': ['signInAgain'],
  '/v1/exchange': ['customToken', 'sessionId', 'uid', 'projectId', 'expiresAtMs'], '/v1/renew': ['expiresAtMs'], '/v1/end-session': []
};
export function helperResult(message, input) {
  if(input.path==='/v1/public-file-read'&&input.body?.siteOperation)return siteReply(message,input);
  const { helperStatus: status, helperBody: body } = message;
  if (![200, 400, 401, 403, 404, 405, 409, 413, 415, 429, 503].includes(status) || !body || typeof body !== 'object' || Array.isArray(body) || JSON.stringify(body).length > (largePath(input.path)?196608:32768)) fail(503, 'invalid_helper_reply');
  if (status !== 200) {
    if (body.ok !== false || typeof body.error !== 'string' || !/^[a-z0-9_]{1,80}$/.test(body.error)) fail(503, 'invalid_helper_reply');
    return { status, body: { ok: false, error: body.error } };
  }
  if (body.ok !== true || Object.keys(body).some(key => key !== 'ok' && !fields[input.path].includes(key))) fail(503, 'invalid_helper_reply');
  if(publicPath(input.path)){
    if(input.path.endsWith('status')){
      if(body.ready!==true||body.count!==62||body.chunkSize!==128*1024||!Array.isArray(body.samplePaths)||body.samplePaths.length!==2||body.samplePaths.some(p=>typeof p!=='string'||p.length>1024||!/^uploads\/(announcement|activity)\//.test(p)))fail(503,'invalid_helper_reply');
    }else{
      let bytes;try{bytes=atob(body.data)}catch{fail(503,'invalid_helper_reply')}
      if(typeof body.name!=='string'||body.name.length<1||body.name.length>255||/[\\/\x00-\x1f]/.test(body.name)||!['application/pdf','image/png','image/jpeg','application/octet-stream'].includes(body.type)||!Number.isSafeInteger(body.size)||body.size<1||body.size>25*1024*1024||!/^[a-f0-9]{64}$/.test(body.sha256||'')||body.offset!==(input.body?.offset??0)||body.offset<0||body.offset>=body.size||bytes.length!==Math.min(128*1024,body.size-body.offset)||body.eof!==(body.offset+bytes.length===body.size))fail(503,'invalid_helper_reply');
    }
  }
  if(budgetPath(input.path)){
    const id=value=>typeof value==='string'&&/^[a-f0-9-]{36}$/.test(value);
    const name=value=>typeof value==='string'&&value.length>0&&value.length<=255&&!/[\\/\x00-\x1f]/.test(value);
    const op=input.path.slice('/v1/budget-file-'.length);
    if(op==='read'){
      let bytes;try{bytes=atob(body.data)}catch{fail(503,'invalid_helper_reply')}
      if(!name(body.name)||!['application/pdf','image/png','image/jpeg','application/octet-stream'].includes(body.type)||!Number.isSafeInteger(body.size)||body.size<0||body.size>25*1024*1024||!/^[a-f0-9]{64}$/.test(body.sha256||'')||body.offset!==(input.body?.offset??0)||bytes.length!==Math.min(128*1024,body.size-body.offset)||body.eof!==(body.offset+bytes.length===body.size))fail(503,'invalid_helper_reply');
    }else if(op==='status'){
      if(body.ready!==true||!Number.isSafeInteger(body.count)||body.count<0||body.count>10000||!Number.isSafeInteger(body.matched)||body.matched<0||body.matched>body.count||body.chunkSize!==128*1024||body.maxSize!==15*1024*1024)fail(503,'invalid_helper_reply');
    }else if(op==='finish'){
      const f=body.file,asset=input.body?.uploadId;
      if(!f||!id(asset)||f.path!=='nas-budget/'+asset||f.url!=='https://must-nas-storage-access-test.f00931-must.workers.dev/budget-files/file?asset='+asset||!name(f.name)||!Number.isSafeInteger(f.size)||f.size<1||f.size>15*1024*1024||!/^[a-f0-9]{64}$/.test(f.sha256||''))fail(503,'invalid_helper_reply');
    }else if(op==='start'||op==='chunk'){
      if(!id(body.uploadId)||input.body?.uploadId&&body.uploadId!==input.body.uploadId||!Number.isSafeInteger(body.received)||body.received<0||body.received>15*1024*1024||op==='start'&&body.chunkSize!==128*1024)fail(503,'invalid_helper_reply');
    }else if(op==='commit'&&body.linked!==true||op==='abort'&&body.aborted!==true)fail(503,'invalid_helper_reply');
  }
  return { status, body };
}


