export function locationModel(share, trail, role) {
  const shared = !!trail[0]?.workspaceId || role === 'assistant';
  const root = shared ? '分享空間' : share || '我的 NAS';
  const names = [root, ...trail.map(folder => folder.name)];
  return { shared, names, path:names.join(' / '), title:trail.at(-1)?.name || (shared ? '老師分享的資料夾' : '我的 NAS'),
    scope:shared ? '分享資料夾' : 'NAS 原有資料夾', parentLabel:trail.length === 1 && shared ? '返回分享空間' : '上一層' };
}
export function folderIcon(kind = 'folder') {
  const span=document.createElement('span');span.className='item-icon'+(kind==='file'?' file-icon':'');span.setAttribute('aria-hidden','true');
  // Only fixed local SVG markup is used; filenames are always text nodes.
  span.innerHTML=kind==='file'?'<svg viewBox="0 0 24 24"><path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5M8 12h8M8 16h6"/></svg>':'<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M3 10h18"/></svg>';
  return span;
}
export function renderCrumbs(container, model, select) {
  container.replaceChildren();
  model.names.forEach((name,index)=>{
    if(index){const separator=document.createElement('span');separator.className='crumb-separator';separator.textContent='›';separator.setAttribute('aria-hidden','true');container.append(separator);}
    const button=document.createElement('button');button.type='button';button.textContent=name;
    if(index===model.names.length-1){button.setAttribute('aria-current','page');button.disabled=true;}
    else button.onclick=()=>select(index-1);
    container.append(button);
  });
}
export function visibleSize(bytes) {
  if(bytes<1024)return bytes+' B';if(bytes<1024*1024)return(bytes/1024).toLocaleString('zh-TW',{maximumFractionDigits:1})+' KB';
  return(bytes/(1024*1024)).toLocaleString('zh-TW',{maximumFractionDigits:1})+' MB';
}
