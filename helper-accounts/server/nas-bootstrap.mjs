import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
const source = '/source', runtime = '/runtime';
const files = ['package.json', 'package-lock.json', 'policy.mjs', 'broker.mjs', 'systems.mjs', 'firebase-adapter.mjs', 'server-nas.mjs'];
await mkdir(runtime, { recursive: true });
const lock = await readFile(source + '/package-lock.json'), revision = createHash('sha256').update(lock).digest('hex');
for (const name of files) await copyFile(source + '/' + name, runtime + '/' + name);
let installed = ''; try {
  installed = await readFile(runtime + '/.dependencies-ready', 'utf8');
  await readFile(runtime + '/node_modules/firebase-admin/package.json');
} catch { installed = ''; }
if (installed !== revision) {
  const result = spawnSync('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--cache=/tmp/npm-cache'], { cwd: runtime, stdio: 'inherit' });
  if (result.status !== 0) process.exit(1);
  await writeFile(runtime + '/.dependencies-ready', revision, { mode: 0o600 });
}
const child = spawn(process.execPath, [runtime + '/server-nas.mjs'], { cwd: runtime, stdio: 'inherit' });
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
child.on('exit', code => process.exit(code ?? 1));
