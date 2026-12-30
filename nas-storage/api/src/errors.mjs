export class HttpError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
export const fail = (status, code) => { throw new HttpError(status, code); };
export function json(data, status = 200, headers = {}) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}
export function failure(error) {
  return json({ error: error instanceof HttpError ? error.code : 'service_unavailable' },
    error instanceof HttpError ? error.status : 503);
}
