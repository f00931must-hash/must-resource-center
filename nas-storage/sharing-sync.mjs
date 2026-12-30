const globalErrors = new Set(['nas_not_connected','nas_not_configured','nas_reader_update_required','nas_busy','nas_timeout','identity_service_unavailable','portal_unavailable']);
const unavailableErrors = new Set(['nas_unavailable','nas_access_denied','nas_shared_folder_unavailable','nas_account_not_linked','nas_invalid_handle','nas_handle_expired','folder_not_found','access_denied']);
function checkAbort(signal) { if (signal?.aborted) throw new DOMException('已取消同步。','AbortError'); }
// Native open is read-only and reuses the deployed protocol. Never infer a
// permanent deletion from a generic NAS error, and never mutate stored grants.
export async function inspectShares(api, folders, signal) {
  if (!Array.isArray(folders) || folders.length > 100) throw new Error('分享清單格式有誤。');
  const deadline = Date.now() + 15000;
  const results = new Array(folders.length); let next = 0, offline = false, failed = false;
  async function worker() {
    while (!failed && next < folders.length) {
      checkAbort(signal); const index = next++, folder = folders[index];
      if (Date.now() > deadline) offline = true;
      if (offline) { results[index] = { ...folder, availability:'unconfirmed' }; continue; }
      try {
        await api('/v1/managed-open','POST',{workspaceId:folder.id},signal);
        checkAbort(signal); results[index] = { ...folder, availability:'available' };
      } catch(error) {
        checkAbort(signal);
        if (error.name === 'AbortError' || error.status === 401 || error.code === 'portal_access_denied') { failed = true; throw error; }
        if (unavailableErrors.has(error.code)) results[index] = { ...folder, availability:'unavailable' };
        else { results[index] = { ...folder, availability:'unconfirmed' }; if(globalErrors.has(error.code) || !error.code) offline = true; }
      }
    }
  }
  await Promise.all([worker(),worker()]); checkAbort(signal);
  return { folders:results.filter(f=>f.availability !== 'unavailable'),
    unavailable:results.filter(f=>f.availability === 'unavailable'),
    unconfirmed:results.filter(f=>f.availability === 'unconfirmed').length, offline };
}
