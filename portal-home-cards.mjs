// Presentation only: callers pass the existing, permission-filtered system list.
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[c]));
const styles={
 nasStorage:{color:"#54816d",soft:"#edf4ef",group:"檔案協作",path:"M3 7V5h7l2 2h9v14H3V7Zm0 3h18M7 14h5m-5 3h8"},
 announcement:{color:'#508477',soft:'#eaf3ef',group:'學生支持',path:'M4 10v5h4l9 4V6l-9 4H4Zm4 5 2 6h3l-2-5M20 9v7'},
 activity:{color:'#9d7d50',soft:'#f7f0e5',group:'學生支持',path:'M5 5h14a2 2 0 0 1 2 2v13H3V7a2 2 0 0 1 2-2Zm2-3v6M17 2v6M3 11h18M7 15h3m4 0h3'},
 serviceRecord:{color:'#5a8195',soft:'#eaf2f6',group:'學生支持',path:'M12 20S3 14 3 8.5a4.5 4.5 0 0 1 9-1 4.5 4.5 0 0 1 9 1C21 14 12 20 12 20Z'},
 administrativeDocuments:{color:'#5c7c88',soft:'#edf3f5',group:'行政管理',path:'M6 2h8l5 5v15H5V3a1 1 0 0 1 1-1Zm8 0v6h5M8 12h8M8 16h8'},
 creditChecker:{color:'#7a78a1',soft:'#f0eff7',group:'學生支持',path:'m2 9 10-5 10 5-10 5L2 9Zm4 3v6c4 3 8 3 12 0v-6M22 9v8'},
 resourceInventory:{color:'#9c8065',soft:'#f6f0ea',group:'行政管理',path:'m3 7 9-4 9 4v12l-9 4-9-4V7Zm0 0 9 4 9-4M12 11v12M7 5l9 4'},
 budgetSystem:{color:'#4f8792',soft:'#eaf4f5',group:'行政管理',path:'M4 6h15a2 2 0 0 1 2 2v12H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14v2M21 12h-6v4h6M17 14h1'}
};
export function renderHomeCards(systems){return systems.map(s=>{
 const look=styles[s.id]||{color:'#5b7d87',soft:'#edf3f5',group:'系統入口'};
 const icon=look.path?`<svg viewBox="0 0 24 26" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${look.path}"/></svg>`:esc(s.icon||'🔗');
 return `<a class="system-card${s.id==='administrativeDocuments'?' home-featured':''}" href="${esc(s.url)}" target="_blank" rel="noopener" style="--accent:${look.color};--accent-soft:${look.soft}"><div class="card-top"><div class="icon">${icon}</div><span class="home-category">${look.group}</span></div><h2>${esc(s.name||s.title||'未命名系統')}</h2><p>${esc(s.description||'')}</p><div class="enter">進入系統<span aria-hidden="true">▣</span></div></a>`;
}).join('')}

