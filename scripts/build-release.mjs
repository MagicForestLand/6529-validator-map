import { cp, mkdir, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = resolve(root, 'dist/release/6529-validator-map');

await rm(resolve(root, 'dist/release'), { recursive: true, force: true });
await mkdir(output, { recursive: true });
for (const path of [
  'src', 'geometry', 'schema', 'exporter', 'deploy', 'examples', 'fixtures',
  'docs', 'demo', 'scripts', 'tests', 'LICENSE', 'README.md', 'SECURITY.md',
  'CONTRIBUTING.md', 'THIRD_PARTY_NOTICES.md', 'package.json',
  'package-lock.json', 'playwright.config.js'
]) {
  await cp(resolve(root, path), resolve(output, path), { recursive: true });
}
console.log(`Built release bundle in ${output}`);
