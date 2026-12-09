import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = resolve(root, 'dist/pages');

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await Promise.all([
  cp(resolve(root, 'demo/index.html'), resolve(output, 'index.html')),
  cp(resolve(root, 'demo/demo.css'), resolve(output, 'demo.css')),
  cp(resolve(root, 'src'), resolve(output, 'src'), { recursive: true }),
  cp(resolve(root, 'geometry'), resolve(output, 'geometry'), { recursive: true }),
  cp(resolve(root, 'fixtures/network-map.example.json'), resolve(output, 'network-map.json')),
  cp(resolve(root, 'LICENSE'), resolve(output, 'LICENSE.txt')),
  cp(resolve(root, 'THIRD_PARTY_NOTICES.md'), resolve(output, 'THIRD_PARTY_NOTICES.md')),
]);

const snapshotBytes = await readFile(resolve(output, 'network-map.json'));
const snapshot = JSON.parse(snapshotBytes.toString('utf8'));
const provenance = JSON.parse(await readFile(
  resolve(root, 'fixtures/network-map.example.provenance.json'), 'utf8'));
const checksum = createHash('sha256').update(snapshotBytes).digest('hex');
if (snapshot.format !== 1 || provenance.not_live_data !== true ||
    provenance.sha256 !== checksum) {
  throw new Error('Refusing to publish an unverified demo snapshot');
}
await writeFile(resolve(output, '.nojekyll'), '');
console.log(`Built GitHub Pages demo in ${output}`);
