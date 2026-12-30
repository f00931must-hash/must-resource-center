import { fail } from './errors.mjs';
import { CHUNK_SIZE, MAX_DOWNLOAD } from './catalog.mjs';
const idOK = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const fields = {
  upload_start: ['folderId', 'name', 'size', 'sha256', 'requestId'],
  upload_chunk: ['uploadId', 'offset', 'data'], upload_finish: ['uploadId'], upload_abort: ['uploadId']
};
export function uploadInput(op, data, internal = false) {
  if (!Object.hasOwn(fields, op) || !data || Object.keys(data).some(k => ![...fields[op], ...(internal ? ['scope', 'uploader', 'permissionVersion'] : [])].includes(k))) fail(400, 'invalid_request');
  if (op === 'upload_start') {
    if (!idOK(data.folderId) || !idOK(data.sha256) || !Number.isSafeInteger(data.size) || data.size < 0 || data.size > MAX_DOWNLOAD ||
        typeof data.name !== 'string' || data.name.length < 1 || data.name.length > 255 ||
        /[\\/:*?"<>|\u0000-\u001f\u007f]/.test(data.name) || /[. ]$/.test(data.name) || ['.','..'].includes(data.name) ||
        /^\.nas-upload-[a-f0-9]{64}\.part$/.test(data.name) || typeof data.requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(data.requestId)) fail(400, 'invalid_request');
  } else if (!idOK(data.uploadId)) fail(400, 'invalid_request');
  if (op === 'upload_chunk') {
    if (!Number.isSafeInteger(data.offset) || data.offset < 0 || data.offset >= MAX_DOWNLOAD || data.offset % CHUNK_SIZE ||
        typeof data.data !== 'string' || data.data.length < 4 || data.data.length > Math.ceil(CHUNK_SIZE/3)*4 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data.data)) fail(400, 'invalid_request');
  }
  if (internal && (typeof data.uploader !== 'string' || !/^[^\s@/]+@[^\s@/]+$/.test(data.uploader) ||
      !Number.isSafeInteger(data.permissionVersion) || data.permissionVersion < 0 || data.permissionVersion > 2147483647 ||
      (data.scope !== undefined && !idOK(data.scope)))) fail(400, 'invalid_request');
  return { op, ...data };
}
export function uploadResult(data, input) {
  if (!idOK(data.uploadId) || (input.uploadId && input.uploadId !== data.uploadId)) fail(503, 'nas_invalid_reply');
  if (input.op === 'upload_start') {
    if (!Number.isSafeInteger(data.received) || data.received < 0 || data.received > input.size || data.chunkSize !== CHUNK_SIZE ||
        typeof data.completed !== 'boolean' || (data.completed && data.received !== input.size)) fail(503, 'nas_invalid_reply');
    return { uploadId: data.uploadId, received: data.received, chunkSize: CHUNK_SIZE, completed: data.completed };
  }
  if (input.op === 'upload_chunk') {
    const expected = input.offset + atob(input.data).length;
    if (data.received !== expected) fail(503, 'nas_invalid_reply');
    return { uploadId: data.uploadId, received: data.received };
  }
  if (input.op === 'upload_abort') {
    if (typeof data.aborted !== 'boolean' || typeof data.completed !== 'boolean' || data.aborted === data.completed) fail(503, 'nas_invalid_reply');
    return { uploadId: data.uploadId, aborted: data.aborted, completed: data.completed };
  }
  if (data.completed !== true || !idOK(data.sha256) || !Number.isSafeInteger(data.size) || data.size < 0 || data.size > MAX_DOWNLOAD ||
      typeof data.name !== 'string' || !data.name || /[\\/\u0000-\u001f]/.test(data.name)) fail(503, 'nas_invalid_reply');
  return { uploadId: data.uploadId, completed: true, name: data.name, size: data.size, sha256: data.sha256 };
}
