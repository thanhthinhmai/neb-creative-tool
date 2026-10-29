// Builds the desktop app's JavaScript into desktop/dist (npm run desktop:build):
//   main.cjs     the Electron main process (desktop/main.ts)
//   worker.cjs   scripts/worker.ts      ┐ run by Electron's own Node
//   migrate.cjs  scripts/migrate.ts     ┘ (ELECTRON_RUN_AS_NODE), no tsx needed
// Packages stay in node_modules (external); only our code is bundled.
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  packages: 'external',
  sourcemap: 'linked',
  logLevel: 'warning',
  absWorkingDir: root,
  tsconfig: path.join(root, 'tsconfig.json'),
};

await Promise.all([
  build({ ...common, entryPoints: ['desktop/main.ts'], outfile: 'desktop/dist/main.cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['scripts/worker.ts'], outfile: 'desktop/dist/worker.cjs' }),
  build({ ...common, entryPoints: ['scripts/migrate.ts'], outfile: 'desktop/dist/migrate.cjs' }),
]);
console.log('desktop: built desktop/dist');
