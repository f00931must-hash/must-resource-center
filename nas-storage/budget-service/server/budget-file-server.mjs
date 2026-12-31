import http from 'node:http';
import {initializeApp} from 'firebase-admin/app';
import {getAuth} from 'firebase-admin/auth';
import {budgetAttachmentService,BUDGET_PROJECT,budgetOperations} from './budget-attachments.mjs';
const app=initializeApp({projectId:BUDGET_PROJECT,credential:{getAccessToken:async()=>{throw Error('Public JWT verifier only')}}},'budget-file-verifier');
const files=budgetAttachmentService({enabled:process.env.BUDGET_ATTACHMENTS_ENABLED==='true',reportName:process.env.BUDGET_MIGRATION_REPORT,verify:token=>getAuth(app).verifyIdToken(token)});
const server=http.createServer(async(req,res)=>{
 const send=(status,body)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(body));};
 let operation='request';
 try{
  if(req.method==='GET'&&req.url==='/healthz')return send(200,{ok:true,service:'must-budget-nas',enabled:process.env.BUDGET_ATTACHMENTS_ENABLED==='true'});
  if(req.headers.origin!=='https://f00931must-hash.github.io')throw Object.assign(Error(),{status:403,code:'origin_denied'});
  operation=/^\/v1\/budget-file-([a-z]+)$/.exec(req.url||'')?.[1];
  if(req.method!=='POST'||!budgetOperations.has(operation))throw Object.assign(Error(),{status:404,code:'not_found'});
  const token=/^Bearer ([A-Za-z0-9_.-]{1,8192})$/.exec(req.headers.authorization||'')?.[1];
  if(!token)throw Object.assign(Error(),{status:401,code:'sign_in_required'});
  if(!String(req.headers['content-type']||'').startsWith('application/json'))throw Object.assign(Error(),{status:415,code:'json_required'});
  let size=0;const chunks=[];for await(const b of req){size+=b.length;if(size>(operation==='chunk'?196608:32768))throw Object.assign(Error(),{status:413,code:'request_too_large'});chunks.push(b);}
  let body;try{body=JSON.parse(Buffer.concat(chunks));if(!body||Array.isArray(body)||typeof body!=='object')throw Error();}catch{throw Object.assign(Error(),{status:400,code:'invalid_request'});}
  send(200,await files.invoke(operation,token,body));
 }catch(e){const code=e.status&&/^[a-z0-9_]{1,80}$/.test(e.code||'')?e.code:'budget_nas_unavailable';console.error(JSON.stringify({event:'budget_file_error',operation,code,systemCode:/^[A-Za-z0-9_/-]{1,80}$/.test(String(e.code||''))?e.code:'unknown'}));send(e.status||503,{ok:false,error:code});}
});
server.requestTimeout=30000;server.headersTimeout=10000;
server.listen(18082,'127.0.0.1',()=>console.log(JSON.stringify({event:'budget_files_ready',enabled:process.env.BUDGET_ATTACHMENTS_ENABLED==='true'})));
