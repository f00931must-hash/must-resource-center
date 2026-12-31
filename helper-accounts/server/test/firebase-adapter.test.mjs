import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { cert, deleteApp } from 'firebase-admin/app';
import { projectClients } from '../firebase-adapter.mjs';
import { PORTAL_PROJECT } from '../systems.mjs';
test('child Firestore uses certificate while Auth retains child IAM signer', async () => {
 const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
 const credential=cert({projectId:PORTAL_PROJECT,clientEmail:'test@'+PORTAL_PROJECT+'.iam.gserviceaccount.com',privateKey:privateKey.export({type:'pkcs8',format:'pem'})});
 const clients=projectClients({centralCredential:credential,namespace:'test-'+randomUUID()});
 const databases=[];
 try {
  for(const id of ['must-service-record-system','must-administrative-document','must-credit-checker','must-resource-platform','must-activity-form']){
   const authApp=clients.application(id);
   assert.notEqual(authApp.options.credential,credential);
   assert.equal(authApp.options.serviceAccountId,'must-helper-signer@'+id+'.iam.gserviceaccount.com');
   const db=clients.database(id);databases.push(db);
   assert.equal(db.projectId,id);
   assert.equal(clients.apps.get('database:'+id).options.credential,credential);
   assert.equal(clients.database(id),db);
  }
 } finally {
  await Promise.all(databases.map(db=>db.terminate()));
  await Promise.all([...clients.apps.values()].map(app=>deleteApp(app)));
 }
});
