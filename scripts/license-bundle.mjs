// npm run license:bundle — scripts/license-server.ts as one file with everything
// in it (drizzle, pg): deploy/license/dist/license-server.cjs. The license VPS
// runs only that file (deploy/license/docker-compose.yml), no npm install there.
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
await build({
  entryPoints: ['scripts/license-server.ts'],
  outfile: 'deploy/license/dist/license-server.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  // pg looks for its optional native binding; the plain JS client is used.
  external: ['pg-native'],
  minify: false,
  legalComments: 'none',
  logLevel: 'warning',
  absWorkingDir: root,
  tsconfig: path.join(root, 'tsconfig.json'),
});
console.log('license: bundled deploy/license/dist/license-server.cjs');
