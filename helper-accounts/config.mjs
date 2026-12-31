// Enable only after backend + authorization rules + every enabled child app
// have passed the deployment checks in README.md. This is a public URL, not a key.
// UI flag only: the NAS service and rules independently authorize every request.
let enabled = false;
try {
  const response = await fetch(new URL('./feature-flags.json', import.meta.url), { cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(2500) });
  const flag = response.ok ? await response.json() : null;
  enabled = flag?.helperPassword === true && flag?.release === 'nas-stage1';
} catch { /* Keep the existing Google path when optional configuration is offline. */ }
export const helperAccounts = Object.freeze({ enabled, apiBase: 'https://must-nas-storage-access-test.f00931-must.workers.dev/helper' });
