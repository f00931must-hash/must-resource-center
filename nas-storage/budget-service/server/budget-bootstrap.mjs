import {mkdir,readFile,writeFile,copyFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
const source='/source',runtime='/runtime';await mkdir(runtime,{recursive:true});
const files=['package.json','package-lock.json','budget-file-server.mjs','budget-attachments.mjs','budget-voucher-name.mjs'];
for(const file of files)await copyFile(source+'/'+file,runtime+'/'+file);
const revision=createHash('sha256').update(await readFile(source+'/package-lock.json')).digest('hex');
let installed='';try{installed=await readFile(runtime+'/.dependencies-ready','utf8');await readFile(runtime+'/node_modules/firebase-admin/package.json')}catch{}
if(installed!==revision){const r=spawnSync('npm',['ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund','--cache=/tmp/npm-cache'],{cwd:runtime,stdio:'inherit'});if(r.status!==0)process.exit(1);await writeFile(runtime+'/.dependencies-ready',revision,{mode:0o600});}
const child=spawn(process.execPath,[runtime+'/budget-file-server.mjs'],{cwd:runtime,stdio:'inherit'});
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>child.kill(signal));child.on('exit',code=>process.exit(code??1));
