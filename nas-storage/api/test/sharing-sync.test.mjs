import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectShares} from '../../sharing-sync.mjs';
const folder=id=>({id:'f_'+id,name:'Folder '+id,canShare:true,permissions:{read:true,upload:true},grants:{}});
const error=(code,status=503)=>Object.assign(new Error(code),{code,status});
test('deleted or inaccessible NAS folders leave active cards without modifying saved shares',async()=>{
  const records=[folder('alive'),folder('deleted')],before=structuredClone(records),calls=[];
  const result=await inspectShares(async(path,method,payload)=>{calls.push({path,method,payload});if(payload.workspaceId===records[1].id)throw error('nas_unavailable');return{folderId:'a'.repeat(64),name:'Folder alive'};},records,new AbortController().signal);
  assert.deepEqual(result.folders.map(f=>f.id),[records[0].id]);assert.deepEqual(result.unavailable.map(f=>f.id),[records[1].id]);
  assert.deepEqual(records,before);assert.ok(calls.every(c=>c.method==='POST'&&c.path==='/v1/managed-open'));
  assert.ok(calls.every(c=>Object.keys(c.payload).join(',')==='workspaceId'),'no user-chosen NAS path, owner or credentials');
});
test('global bridge outage preserves configured folders as unconfirmed, never as deleted',async()=>{
  const records=Array.from({length:8},(_,i)=>folder(i));let calls=0;
  const result=await inspectShares(async()=>{calls++;throw error('nas_not_connected');},records,new AbortController().signal);
  assert.equal(result.folders.length,8);assert.equal(result.unavailable.length,0);assert.equal(result.unconfirmed,8);assert.equal(result.offline,true);assert.ok(calls<=2);
});
test('a temporarily unavailable folder returns after native access recovers',async()=>{
  const records=[folder('recover')];let down=true;
  const api=async()=>{if(down)throw error('nas_unavailable');return{};};
  assert.equal((await inspectShares(api,records)).folders.length,0);down=false;
  assert.equal((await inspectShares(api,records)).folders[0].availability,'available');assert.equal(records[0].id,'f_recover');
});
test('revocation while checking hides the card; authentication failures propagate',async()=>{
  const revoked=await inspectShares(async()=>{throw error('access_denied',403);},[folder('revoked')]);assert.equal(revoked.folders.length,0);
  for(const e of [error('invalid_token',401),error('portal_access_denied',403)])await assert.rejects(()=>inspectShares(async()=>{throw e;},[folder('private')]),e);
});
test('account cancellation interrupts checks instead of returning stale folders',async()=>{
  const cancel=new AbortController();let calls=0;
  await assert.rejects(()=>inspectShares(async()=>{calls++;cancel.abort();return{};},Array.from({length:5},(_,i)=>folder(i)),cancel.signal),{name:'AbortError'});assert.ok(calls<=2);
});
test('native verification concurrency is bounded and unknown errors retain settings',async()=>{
  let active=0,max=0;const records=Array.from({length:7},(_,i)=>folder(i));
  const result=await inspectShares(async()=>{active++;max=Math.max(active,max);await new Promise(resolve=>setTimeout(resolve,2));active--;return{};},records);
  assert.equal(result.folders.length,7);assert.ok(max<=2);
  const unknown=await inspectShares(async()=>{throw new Error('transport failure');},records);assert.equal(unknown.folders.length,7);assert.equal(unknown.unavailable.length,0);
});
