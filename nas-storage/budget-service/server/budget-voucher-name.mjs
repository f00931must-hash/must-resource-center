export function voucherFileName({date,purpose,amount,originalName,sequence=1}) {
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date||''))throw Error('附件命名需要日期');
 if(!Number.isSafeInteger(amount)||amount<0)throw Error('附件命名需要有效金額');
 if(!Number.isSafeInteger(sequence)||sequence<1)throw Error('附件序號不正確');
 let title=String(purpose||'').normalize('NFC').replace(/[：:]\s*/g,'－').replace(/[\\/*?"<>|\u0000-\u001f\u007f]/g,'＿').trim().replace(/[. ]+$/g,'');
 if(!title)throw Error('附件命名需要用途');
 title=[...title].slice(0,100).join('');
 const extension=/\.[a-zA-Z0-9]{1,12}$/.exec(String(originalName||''))?.[0]||'';
 return date+'_'+title+'$'+amount+(sequence>1?'_'+sequence:'')+extension;
}
