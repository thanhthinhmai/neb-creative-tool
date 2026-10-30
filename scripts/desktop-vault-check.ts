/**
 * The secrets vault on this computer (lib/accounts/vault.ts), as the app uses
 * it: one process makes the key and seals a value, a second one opens it.
 * On macOS the key goes to the Keychain; the check removes it afterwards.
 * Run by GitHub Actions on the macOS build:  npx tsx scripts/desktop-vault-check.ts
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [, , mode, sealedFile] = process.argv;

async function main() {
  if (mode === 'seal' || mode === 'open') {
    const { seal, unseal } = await import('../lib/accounts/vault');
    if (mode === 'seal') writeFileSync(sealedFile, JSON.stringify(seal({ check: 'kept' })));
    else console.log(`opened: ${unseal<{ check: string }>(JSON.parse(readFileSync(sealedFile, 'utf8'))).check}`);
    return;
  }
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ct-vault-'));
  const env: NodeJS.ProcessEnv = { ...process.env, BROWSER_PROFILES_DIR: path.join(dir, 'browser') };
  delete env.VAULT_KEY;
  const file = path.join(dir, 'sealed.json');
  const run = (m: string) => execFileSync(process.execPath, [...process.execArgv, __filename, m, file], { env, encoding: 'utf8' });
  try {
    run('seal');
    const stored = readFileSync(path.join(dir, 'browser', 'vault.key'), 'utf8');
    const kind = stored.split(':')[0];
    console.log(`vault.key holds: ${kind}${kind === 'keychain' ? ` (${stored.split(':')[1]})` : ''}`);
    if (process.platform === 'darwin' && kind !== 'keychain') throw new Error('on macOS the key should be in the Keychain');
    const out = run('open').trim();
    if (out !== 'opened: kept') throw new Error(`a second process could not open it: ${out}`);
    console.log('✓ the vault works across processes');
    if (kind === 'keychain') {
      const { keychainDelete } = await import('../lib/accounts/keychain');
      keychainDelete('CreativeTool vault', stored.split(':')[1].trim());
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(`✕ ${e instanceof Error ? e.message : e}`);
  process.exit(1);
});
