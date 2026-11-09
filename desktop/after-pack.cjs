/* eslint-disable @typescript-eslint/no-require-imports -- electron-builder loads hooks as CommonJS */
// electron-builder afterPack (desktop/electron-builder.yml).
//
// `next build` (Turbopack) loads server packages it leaves outside the bundle
// (pg, sharp, the Agent SDK…) under hashed names, e.g. `pg-587764f78a6c7a9c`,
// and makes .next/node_modules/<hashed name> a link to the real package. Those
// links are absolute paths into this checkout: copied into the app they would
// point at nothing (and Windows refuses to copy them without admin rights).
// So the links are left out of the app, and here each hashed name becomes a
// tiny package that loads the real one from the app's own node_modules.
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

/** Every entry of .next/node_modules, scoped ones as "@scope/name". */
function links(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).flatMap((n) => (n.startsWith('@') ? fs.readdirSync(path.join(dir, n)).map((m) => `${n}/${m}`) : [n]));
}

exports.default = async function afterPack(ctx) {
  const app =
    ctx.electronPlatformName === 'darwin'
      ? path.join(ctx.appOutDir, `${ctx.packager.appInfo.productFilename}.app`, 'Contents', 'Resources', 'app')
      : path.join(ctx.appOutDir, 'resources', 'app');
  // onnxruntime-node ships every OS's binaries (~300 MB): keep this build's only.
  const ort = path.join(app, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6');
  if (fs.existsSync(ort)) {
    const arch = { 0: 'ia32', 1: 'x64', 2: 'armv7l', 3: 'arm64', 4: 'universal' }[ctx.arch] ?? 'x64';
    for (const os of fs.readdirSync(ort)) {
      if (os !== ctx.electronPlatformName) {
        fs.rmSync(path.join(ort, os), { recursive: true, force: true });
        continue;
      }
      for (const a of fs.readdirSync(path.join(ort, os))) if (a !== arch && arch !== 'universal') fs.rmSync(path.join(ort, os, a), { recursive: true, force: true });
    }
    console.log(`  • after-pack: onnxruntime-node kept ${ctx.electronPlatformName}/${arch} only`);
  }

  const src = path.join(root, '.next', 'node_modules');
  const out = path.join(app, '.next', 'node_modules');
  fs.rmSync(out, { recursive: true, force: true });
  for (const hashed of links(src)) {
    const pkg = path.relative(path.join(root, 'node_modules'), fs.realpathSync(path.join(src, hashed))).split(path.sep).join('/');
    if (pkg.startsWith('..') || !fs.existsSync(path.join(app, 'node_modules', pkg, 'package.json'))) {
      throw new Error(`after-pack: ${hashed} points at ${pkg}, which is not in the app's node_modules`);
    }
    const dir = path.join(out, hashed);
    fs.mkdirSync(dir, { recursive: true });
    // A CommonJS package: one re-export serves require() and import() (Node reads its names through it).
    // Both ways in, like the real package: require() gets its CommonJS side,
    // import() its ES side (its names, and its default when it has one).
    const ns = await import(pkg);
    const lines = [`export * from '${pkg}';`];
    if ('default' in ns) lines.push(`export { default } from '${pkg}';`);
    fs.writeFileSync(path.join(dir, 'index.mjs'), lines.join('\n') + '\n');
    fs.writeFileSync(path.join(dir, 'index.cjs'), `module.exports = require('${pkg}');\n`);
    const exportsMap = { '.': { import: './index.mjs', require: './index.cjs', default: './index.cjs' } };
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: hashed, private: true, main: './index.cjs', exports: exportsMap }, null, 2));
    console.log(`  • after-pack: ${hashed} → ${pkg}`);
  }
};
