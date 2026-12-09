import {test} from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import {execFileSync} from 'node:child_process';import vm from 'node:vm';
import {renderHomeCards} from '../portal-home-cards.mjs';
const app=await readFile(new URL('../app.js',import.meta.url),'utf8');
test('all non-presentation application logic is byte-for-byte unchanged',()=>{
 const old=execFileSync('git',['show','c645a91a4e15929171ed2efe39586e4411f89149:app.js'],{encoding:'utf8'});
 const strip=s=>s.replace('import {renderHomeCards} from "./portal-home-cards.mjs?v=1";\n','').replace(/function renderSystems\(\)\{[^\n]*\}/,'');
 assert.equal(strip(app),strip(old));
});
test('home render uses original permission gate and retains permitted real links only',()=>{
 const systems=[{id:'announcement',name:'公告',url:'https://example.test/a',enabled:true,type:'shared'},{id:'creditChecker',name:'學分',url:'https://example.test/c',enabled:true},{id:'budgetSystem',name:'經費管理',url:'https://example.test/b',enabled:true},{id:'disabled',enabled:false,url:'secret'}];
 for(const role of ['admin','teacher','assistant']){
  const nodes={systemCount:{},systemGrid:{},emptySystems:{classList:{toggle(){}}}};
  const start=app.indexOf('function canUse('),end=app.indexOf('\nfunction renderAdmin(',start);
  vm.runInNewContext(app.slice(start,end)+';renderSystems();',{systems,profile:{role,allShared:true},hasPermission:(_u,id)=>id==='creditChecker',isBudgetSystem:s=>s.id==='budgetSystem',renderHomeCards,$:id=>nodes[id]});
  const html=nodes.systemGrid.innerHTML;assert.match(html,/example.test\/a/);assert.match(html,/example.test\/c/);assert.doesNotMatch(html,/href="secret"/);assert.equal(html.includes('example.test/b'),role==='admin');
 }
});
test('cards escape dynamic content and do not mutate system configuration',()=>{
 const systems=[{id:'custom',name:'<script>bad</script>',description:'" & <',url:'https://example.test/?x="bad',icon:'<img src=x>'}],before=JSON.stringify(systems);
 const html=renderHomeCards(systems);assert.doesNotMatch(html,/<script>|<img/);assert.match(html,/&lt;script&gt;/);assert.match(html,/target="_blank" rel="noopener"/);assert.equal(JSON.stringify(systems),before);
});
test('removed exchange is not imported; sensitive access logic remains intact',async()=>{
 const file=await readFile(new URL('../portal-sensitive-access.js',import.meta.url),'utf8');assert.doesNotMatch(file,/import\("\.\/file-exchange-/);
 const old=execFileSync('git',['show','c645a91a4e15929171ed2efe39586e4411f89149:portal-sensitive-access.js'],{encoding:'utf8'}).split('\n').filter(line=>!line.startsWith('import("./file-exchange-')).join('\n');assert.equal(file,old);
});
test('homepage retains dynamic IDs, omits welcome banner and loads styling after original CSS',async()=>{
 const html=await readFile(new URL('../index.html',import.meta.url),'utf8');for(const id of ['welcomeTitle','systemGrid','systemCount','emptySystems','mainNav','loginBtn','userChip','logoutBtn'])assert.ok(html.includes(`id="${id}"`));
 assert.doesNotMatch(html,/class="welcome-card"|統一控制中心/);assert.match(html,/<h1>資源教室行政平台首頁<\/h1>/);assert.ok(html.indexOf('portal-home-design.css')>html.indexOf('style.css'));assert.doesNotMatch(html,/file-exchange/);
});
