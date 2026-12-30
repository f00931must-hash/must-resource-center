import {locationModel,renderCrumbs,folderIcon,visibleSize} from './location.mjs';
const $=id=>document.getElementById(id);
let trail=[{name:'共用資料夾'},{name:'活動準備'}];
$('workspace').hidden=false;$('workspace').disabled=false;$('signedOut').hidden=true;
$('login').hidden=true;$('logout').hidden=true;$('accountName').textContent='老師工作空間';$('account').textContent='介面預覽 · 示意資料';
$('status').textContent='此頁僅呈現介面示意，沒有連線 NAS，也不會上傳或下載檔案。';
$('releaseLabel').textContent='介面預覽';
$('uploadPanel').hidden=false;$('nativeControls').hidden=false;$('openUpload').hidden=false;$('openCreate').hidden=false;
function render(){
  const model=locationModel('資源教室NAS底加',trail,'teacher');
  $('currentFolderTitle').textContent=model.title;$('nasPath').textContent=model.path;$('locationState').textContent='目前開啟的位置';
  renderCrumbs($('nasCrumbs'),model,index=>{trail=index<0?[]:trail.slice(0,index+1);render();});
  for(const id of ['uploadTarget','createTarget'])$(id).textContent=model.path;
  $('shareTarget').textContent='分享範圍：'+model.title;$('upFolder').disabled=!trail.length;
  $('nasFolders').replaceChildren();$('nasStatus').textContent='3 個項目 · 示意資料';$('listColumns').hidden=false;
  for(const entry of [{name:'會議紀錄',kind:'folder',size:0},{name:'活動流程.pdf',kind:'file',size:134218},{name:'場地配置.png',kind:'file',size:2488912}]){
    const row=document.createElement('div');row.className='file-row';row.setAttribute('role','listitem');
    const cell=document.createElement('div');cell.className='file-name';cell.append(folderIcon(entry.kind));
    const text=document.createElement('div'),button=document.createElement('button');button.className='name-button';button.textContent=entry.name;
    button.onclick=()=>{if(entry.kind==='folder'){trail.push({name:entry.name});render();}else $('nasStatus').textContent='介面示意：不會下載真實檔案。';};
    const note=document.createElement('div');note.className='entry-description';note.textContent=entry.kind==='folder'?'資料夾':visibleSize(entry.size)+' · 檔案';text.append(button,note);cell.append(text);
    const modified=document.createElement('span');modified.className='file-meta';modified.textContent='2026/12/30';const size=document.createElement('span');size.className='file-size';size.textContent=entry.kind==='folder'?'—':visibleSize(entry.size);
    const action=document.createElement('button');action.className='download-button';action.textContent=entry.kind==='folder'?'開啟':'下載';action.onclick=()=>button.click();row.append(cell,modified,size,action);$('nasFolders').append(row);
  }
}
$('upFolder').onclick=()=>{trail=trail.slice(0,-1);render();};$('refreshNas').onclick=render;
$('openUpload').onclick=()=>{$('uploadPanel').open=!$('uploadPanel').open;};$('openCreate').onclick=()=>{$('nativeControls').open=!$('nativeControls').open;};
for(const form of document.querySelectorAll('form'))form.onsubmit=event=>{event.preventDefault();$('status').textContent='此頁為介面預覽，沒有執行儲存操作。';};
$('bindFolder').onclick=()=>{$('managedDetails').hidden=false;};$('linkNas').disabled=true;
$('managedFolders').innerHTML='<div class="managed-folder active"><button class="managed-open" type="button"><strong>活動準備</strong></button><div class="managed-footer"><span class="rights-label">我管理的資料夾</span><button type="button" id="previewPermission">設定權限</button></div></div><div class="managed-folder"><button class="managed-open" type="button"><strong>工作交接</strong></button><div class="managed-footer"><span class="rights-label">我管理的資料夾</span></div></div>';
$('managedDetails').hidden=false;$('managedTitle').textContent='活動準備';
$('managedMembers').innerHTML='<div class="row"><strong>協作小家長</strong><label><input type="checkbox" checked>允許上傳</label><button type="button">儲存權限</button><button type="button">取消授權</button></div>';
$('previewPermission').onclick=()=>{$('managedDetails').hidden=!$('managedDetails').hidden;};
render();
