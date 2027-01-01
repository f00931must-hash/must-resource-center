import http from 'node:http';import {initializeApp} from 'firebase-admin/app';import {getAuth} from 'firebase-admin/auth';import {siteFileService,PROJECTS,OPERATIONS} from './site-files.mjs';
const apps=new Map(Object.entries(PROJECTS).map(([system,projectId])=>[system,initializeApp({projectId,credential:{getAccessToken:async()=>{throw Error('Public verifier only')}}},'site-files-'+system)]));
const files=siteFileService({verify:(system,token)=>getAuth(apps.get(system)).verifyIdToken(token)});
const server=http.createServer(async(req,res)=>{const send=(status,body)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(body));};let op='request';try{
 if(req.method==='GET'&&req.url==='/healthz')return send(200,{ok:true,service:'must-site-files-nas',enabled:true});
 if(req.headers.origin!=='https://f00931must-hash.github.io')throw Object.assign(Error(),{status:403,code:'origin_denied'});
 op=/^\/v1\/site-file-([a-z]+)$/.exec(req.url||'')?.[1];if(req.method!=='POST'||!OPERATIONS.has(op))throw Object.assign(Error(),{status:404,code:'not_found'});
 const token=/^Bearer ([A-Za-z0-9_.-]{1,8192})$/.exec(req.headers.authorization||'')?.[1];if(!token)throw Object.assign(Error(),{status:401,code:'site_sign_in_required'});
 let length=0;const chunks=[];for await(const c of req){length+=c.length;if(length>(op==='chunk'?196608:32768))throw Object.assign(Error(),{status:413,code:'request_too_large'});chunks.push(c);}let input;try{input=JSON.parse(Buffer.concat(chunks))}catch{throw Object.assign(Error(),{status:400,code:'site_invalid_request'})}
 send(200,await files.invoke(op,token,input));
 }catch(e){const code=e.status&&/^[a-z0-9_]{1,80}$/.test(e.code||'')?e.code:'site_nas_unavailable';console.error(JSON.stringify({event:'site_file_error',op,code}));send(e.status||503,{ok:false,error:code});}});
server.requestTimeout=30000;server.headersTimeout=10000;server.listen(18084,'127.0.0.1',()=>console.log('Announcement/activity upload service ready on loopback 18084'));
