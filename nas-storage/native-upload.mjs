const LIMIT = 25 * 1024 * 1024, CHUNK = 128 * 1024;
const idOK = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const stop = signal => { if (signal?.aborted) throw new DOMException('上傳已取消。', 'AbortError'); };
function encoded(buffer) {
  const bytes = new Uint8Array(buffer); let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}
export async function sendUpload(api, file, name, signal, progress = () => {}, cryptoAPI = crypto) {
  if (!file || !Number.isSafeInteger(file.size) || file.size < 0 || file.size > LIMIT) throw new Error('每個上傳檔案最多 25 MiB。');
  if (typeof name !== 'string' || !name || name.length > 255 || /[\\/:*?"<>|\u0000-\u001f\u007f]/.test(name) || /[. ]$/.test(name) || ['.','..'].includes(name)) throw new Error('檔名不符合規定，請修改後再試。');
  let uploadId, finishing = false, complete = false;
  try {
    stop(signal); progress({ phase:'hash', percent:0 });
    const content = new Uint8Array(await file.arrayBuffer());
    let digest;
    try { digest = await cryptoAPI.subtle.digest('SHA-256', content); } finally { content.fill(0); }
    const sha256 = [...new Uint8Array(digest)].map(v=>v.toString(16).padStart(2,'0')).join('');
    stop(signal);
    const started = await api('/v1/nas-upload-start','POST',{ folderId:file.folderId, name, size:file.size, sha256, requestId:cryptoAPI.randomUUID() },signal);
    if (!idOK(started.uploadId) || started.received !== 0 || started.completed !== false || started.chunkSize !== CHUNK) throw new Error('上傳初始化回覆有誤。');
    uploadId = started.uploadId;
    for (let offset = 0; offset < file.size; offset += CHUNK) {
      stop(signal);
      const chunk = await file.slice(offset,Math.min(offset+CHUNK,file.size)).arrayBuffer();
      const received = Math.min(offset+CHUNK,file.size);
      const result = await api('/v1/nas-upload-chunk','POST',{ uploadId,offset,data:encoded(chunk) },signal);
      if (result.uploadId !== uploadId || result.received !== received) throw new Error('上傳分段回覆有誤，未確認檔案完成。');
      progress({ phase:'transfer',percent:Math.floor(received*100/file.size) });
    }
    stop(signal); finishing = true; progress({ phase:'commit',percent:100 });
    const result = await api('/v1/nas-upload-finish','POST',{uploadId},signal);
    if (result.uploadId !== uploadId || result.completed !== true || result.name !== name || result.size !== file.size || result.sha256 !== sha256) throw new Error('NAS 完成回覆無法驗證，請重新整理確認。');
    complete = true; progress({phase:'complete',percent:100}); return result;
  } catch (error) {
    if (finishing && ['nas_name_exists','nas_upload_incomplete','nas_upload_integrity','nas_upload_expired','nas_invalid_request'].includes(error.code)) finishing = false;
    if (finishing && !complete) throw new Error('上傳結果尚未確認，請重新整理資料夾查看；NAS 可能已完成存檔。' + (error.name === 'AbortError' ? '' : ' ' + error.message));
    throw error;
  } finally {
    if (uploadId && !complete && !finishing) {
      try { await api('/v1/nas-upload-abort','POST',{uploadId}); } catch { /* Revoked/offline staging expires or closes on disconnect. */ }
    }
  }
}
