// Builds the desktop app's JavaScript into desktop/dist (npm run desktop:build):
//   main.cjs     the Electron main process (desktop/main.ts)
//   worker.cjs   scripts/worker.ts      ┐ run by Electron's own Node
//   migrate.cjs  scripts/migrate.ts     │ (ELECTRON_RUN_AS_NODE), no tsx needed
//   import.cjs   scripts/desktop-import.ts │
//   qc-sheets.cjs .claude/skills/social-qc/scripts/qc.ts ┘ (the QC agent's look_shots)
//   preload.cjs  the setup and license windows' bridge (desktop/preload.ts)
// CT_LICENSE_SERVER (e.g. https://app.example.com): the build asks for a license key there.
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
  build({
    ...common,
    entryPoints: ['desktop/main.ts'],
    outfile: 'desktop/dist/main.cjs',
    external: ['electron'],
    // The license server this build checks keys with (desktop/license.ts); empty = no license needed.
    define: { __LICENSE_SERVER__: JSON.stringify(process.env.CT_LICENSE_SERVER?.trim() ?? '') },
  }),
  build({ ...common, entryPoints: ['scripts/worker.ts'], outfile: 'desktop/dist/worker.cjs' }),
  build({ ...common, entryPoints: ['scripts/migrate.ts'], outfile: 'desktop/dist/migrate.cjs' }),
  build({ ...common, entryPoints: ['scripts/desktop-import.ts'], outfile: 'desktop/dist/import.cjs' }),
  // The QC agent's look_shots sheets (lib/social/qcAgent.ts): the installed app has no tsx and no .claude folder.
  build({ ...common, entryPoints: ['.claude/skills/social-qc/scripts/qc.ts'], outfile: 'desktop/dist/qc-sheets.cjs' }),
  build({ ...common, entryPoints: ['desktop/preload.ts'], outfile: 'desktop/dist/preload.cjs', external: ['electron'] }),
]);
console.log('desktop: built desktop/dist');
