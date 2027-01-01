import { readFile, mkdir, writeFile, copyFile, rm } from 'node:fs/promises';
const root = new URL('./.wrangler/public/', import.meta.url);
await rm(root, { recursive: true, force: true });
await mkdir(new URL('nas-storage/', root), { recursive: true });
await mkdir(new URL('nas-setup/', root), { recursive: true });
for (const name of ['login-test.html', 'login-test.mjs', 'api-client.mjs', 'native-download.mjs', 'portal-controls.mjs', 'native-upload.mjs', 'storage.css', 'location.mjs', 'sharing-sync.mjs', 'index.html', 'interface-preview.html', 'interface-preview.mjs']) {
  await copyFile(new URL('../' + name, import.meta.url), new URL('nas-storage/' + name, root));
}
for (const name of ['nas_catalog_reader.py', 'nas_catalog_start.py', 'requirements-catalog.txt']) {
  await copyFile(new URL('../nas/' + name, import.meta.url), new URL('nas-setup/' + name, root));
}
// Copy only the public portal Firebase config, never other projects or server files.
const source = await readFile(new URL('../../firebase-config.js', import.meta.url), 'utf8');
const config = source.match(/^export const firebaseConfig = \{[\s\S]*?\n\};/m)?.[0];
if (!config || !config.includes('"must-resource-center-portal"')) throw new Error('Portal Firebase configuration mismatch');
await writeFile(new URL('firebase-config.js', root), config + '\n');

// Standalone public attachment probe; same-origin avoids file:// Origin null.
await copyFile(new URL('../public-service/public-nas-check.html', import.meta.url), new URL('nas-storage/public-nas-check.html', root));
