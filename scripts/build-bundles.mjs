// Builds the browser bundles (bundles.mjs) into a directory: `node scripts/build-bundles.mjs <directory>`.
// hosting/cloudflare/package-release.sh writes them to the release's public/.bundles.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildBundle, bundles } from '../bundles.mjs';

const [directory] = process.argv.slice(2);
if (!directory) {
  console.error('Usage: node scripts/build-bundles.mjs <directory>');
  process.exit(1);
}
await mkdir(directory, { recursive: true });
for (const name of /** @type {(keyof typeof bundles)[]} */ (Object.keys(bundles))) {
  await writeFile(join(directory, name), await buildBundle(name));
}
