import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { releasesDir } from '@/lib/paths';

/**
 * The desktop installers a server hands out (the releases folder): the Windows
 * installer with its latest.yml for the auto-updater, and the mac DMG.
 * The desktop Host fills the folder from GitHub Releases; anyone can also copy
 * the files of a release into it by hand. Names come from electron-builder's
 * artifactName (desktop/electron-builder.yml): CreativeTool-<version>-<os>-<arch>.<ext>.
 */

export interface DesktopRelease {
  name: string;
  version: string;
  os: 'win' | 'mac';
  arch: string;
  size: number;
}

const INSTALLER = /^CreativeTool-(\d+\.\d+\.\d+(?:-[\w.]+)?)-(win|mac)-(x64|arm64|universal)\.(exe|dmg)$/;

/** Files the updates route may serve: the installers, their block maps and the updater's yml. */
export const SERVABLE = /^(?:latest(?:-mac)?\.yml|CreativeTool-[\w.-]+\.(?:exe|dmg|zip|blockmap))$/;

/** -1, 0 or 1; pre-releases ("1.2.0-beta.1") sort before their release. */
export function compareVersions(a: string, b: string): number {
  const [ma, pa = ''] = a.split('-', 2);
  const [mb, pb = ''] = b.split('-', 2);
  const xa = ma.split('.').map(Number);
  const xb = mb.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((xa[i] ?? 0) !== (xb[i] ?? 0)) return (xa[i] ?? 0) > (xb[i] ?? 0) ? 1 : -1;
  if (pa === pb) return 0;
  if (!pa) return 1;
  if (!pb) return -1;
  return pa > pb ? 1 : -1;
}

/** Every installer in the folder, newest version first. */
export function listReleases(dir = releasesDir()): DesktopRelease[] {
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: DesktopRelease[] = [];
  for (const name of names) {
    const m = INSTALLER.exec(name);
    if (!m) continue;
    try {
      out.push({ name, version: m[1], os: m[2] as 'win' | 'mac', arch: m[3], size: statSync(path.join(dir, name)).size });
    } catch {
      /* removed meanwhile */
    }
  }
  return out.sort((a, b) => compareVersions(b.version, a.version));
}

/** The newest installer for each system and processor. */
export function latestReleases(dir = releasesDir()): DesktopRelease[] {
  const seen = new Set<string>();
  return listReleases(dir).filter((r) => {
    const key = `${r.os}-${r.arch}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
