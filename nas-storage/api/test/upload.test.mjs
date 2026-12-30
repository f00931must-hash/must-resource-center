import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto,createHash} from 'node:crypto';
import {sendUpload} from '../../native-upload.mjs';
import {uploadInput,uploadResult} from '../src/upload.mjs';
const uploadId='a'.repeat(64),folderId='b'.repeat(64),CHUNK=128*1024;
function source(data){const blob=new Blob([data]);return {size:blob.size,folderId,arrayBuffer:()=>blob.arrayBuffer(),slice:(a,b)=>blob.slice(a,b)};}
function harness(data,options={}){
  const calls=[],staged=[];let start;
  return {calls,staged,api:async(path,method,payload,signal)=>{
    calls.push({path,payload,signal});
    if(path.endsWith('-start')){start=payload;return{uploadId,received:0,chunkSize:CHUNK,completed:false};}
    if(path.endsWith('-chunk')){staged.push(Buffer.from(payload.data,'base64'));options.chunk?.();return{uploadId,received:payload.offset+staged.at(-1).length};}
    if(path.endsWith('-abort'))return{uploadId,aborted:true,completed:false};
    if(options.failCommit)throw new Error('test connection lost');
    return{uploadId,completed:true,name:start.name,size:start.size,sha256:options.badHash?'e'.repeat(64):start.sha256};
  }};
}
test('browser uploads bounded sequential chunks and validates complete NAS size/name/hash, including zero-byte files',async()=>{
  for(const data of [Buffer.alloc(0),Buffer.from('abc'),Buffer.alloc(CHUNK+11,3)]){
    const h=harness(data),result=await sendUpload(h.api,source(data),'test.bin',new AbortController().signal,()=>{},webcrypto);
    assert.equal(result.sha256,createHash('sha256').update(data).digest('hex'));assert.deepEqual(Buffer.concat(h.staged),data);
    assert.equal(h.calls.at(-1).path,'/v1/nas-upload-finish');assert.equal(h.calls.some(c=>c.path.endsWith('-abort')),false);
    assert.ok(h.staged.every(b=>b.length<=CHUNK));
  }
});
test('cancelled transfer aborts private staging and never requests publish',async()=>{
  const cancel=new AbortController(),h=harness(Buffer.alloc(CHUNK+1),{chunk:()=>cancel.abort()});
  await assert.rejects(()=>sendUpload(h.api,source(Buffer.alloc(CHUNK+1)),'test.bin',cancel.signal,()=>{},webcrypto),{name:'AbortError'});
  assert.equal(h.calls.at(-1).path,'/v1/nas-upload-abort');assert.equal(h.calls.some(c=>c.path.endsWith('-finish')),false);
});
test('unknown finalization outcome and mismatched confirmation never claim successful upload',async()=>{
  for(const options of [{badHash:true},{failCommit:true}]){
    const h=harness(Buffer.from('abc'),options);
    await assert.rejects(()=>sendUpload(h.api,source(Buffer.from('abc')),'test.bin',undefined,()=>{},webcrypto),/上傳結果尚未確認/);
    assert.equal(h.calls.some(c=>c.path.endsWith('-abort')),false,'do not pretend cancelling an already requested commit will undo a final file');
  }
});
test('oversized or path-like browser files fail before any API call',async()=>{
  const h=harness(Buffer.from('abc'));
  await assert.rejects(()=>sendUpload(h.api,{size:25*1024*1024+1},'x',undefined,()=>{},webcrypto));
  await assert.rejects(()=>sendUpload(h.api,source('abc'),'../x',undefined,()=>{},webcrypto));assert.equal(h.calls.length,0);
});
test('upload RPC schemas bound sizes, offsets, base64, authority fields and project only checked replies',()=>{
  const common={uploader:'teacher@example.invalid',permissionVersion:0};
  assert.throws(()=>uploadInput('upload_start',{folderId,name:'x',size:0,sha256:'c'.repeat(64),requestId:crypto.randomUUID(),...common}));
  assert.throws(()=>uploadInput('upload_chunk',{uploadId,offset:1,data:btoa('a')}));
  assert.throws(()=>uploadInput('upload_chunk',{uploadId,offset:0,data:'bad$$'}));
  const input=uploadInput('upload_chunk',{uploadId,offset:0,data:btoa('abc'),...common},true);
  assert.deepEqual(uploadResult({uploadId,received:3,privatePath:'secret'},input),{uploadId,received:3});
  assert.throws(()=>uploadResult({uploadId,received:2},input));
  assert.throws(()=>uploadResult({uploadId:'d'.repeat(64),received:3},input));
  const result=uploadResult({uploadId,completed:true,name:'x.bin',size:3,sha256:'c'.repeat(64),password:'never-forward'},{op:'upload_finish',uploadId});
  assert.equal('password' in result,false);
});

test('confirmed duplicate-name failure keeps its useful message and releases staging',async()=>{
  const h=harness(Buffer.from('abc'));
  const api=async(...args)=>{if(args[0].endsWith('-finish')){const error=new Error('已有相同名稱');error.code='nas_name_exists';throw error;}return h.api(...args);};
  await assert.rejects(()=>sendUpload(api,source('abc'),'test.bin',undefined,()=>{},webcrypto),/已有相同名稱/);
  assert.equal(h.calls.at(-1).path,'/v1/nas-upload-abort');
});
