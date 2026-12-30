export const CHUNK_SIZE = 128 * 1024, MAX_DOWNLOAD = 25 * 1024 * 1024;
export async function collectDownload(api, file, signal, progress = () => {}) {
  if (!file.downloadable || !Number.isSafeInteger(file.size) || file.size < 0 || file.size > MAX_DOWNLOAD)
    throw new Error('此測試版每個下載檔案最多 25 MiB。');
  const chunks = []; let offset = 0;
  try {
    do {
      signal.throwIfAborted();
      const result = await api('/v1/nas-file-chunk', 'POST', { fileId: file.id, offset, revision: file.revision }, signal);
      signal.throwIfAborted();
      if (result.fileId !== file.id || result.revision !== file.revision || result.name !== file.name || result.size !== file.size ||
          result.offset !== offset || typeof result.data !== 'string' || result.data.length > Math.ceil(CHUNK_SIZE / 3) * 4)
        throw new Error('下載回覆與原檔案不符，已停止下載。');
      let decoded; try { decoded = atob(result.data); } catch { throw new Error('下載資料格式有誤，已停止下載。'); }
      const expected = Math.min(CHUNK_SIZE, file.size - offset);
      if (decoded.length !== expected || result.eof !== (offset + expected === file.size)) throw new Error('下載資料不完整，已停止下載。');
      chunks.push(Uint8Array.from(decoded, char => char.charCodeAt(0))); offset += expected;
      progress(file.size ? Math.round(offset / file.size * 100) : 100);
      if (result.eof) break;
    } while (offset < file.size);
    signal.throwIfAborted();
    return new Blob(chunks, { type: 'application/octet-stream' });
  } finally { chunks.length = 0; }
}
