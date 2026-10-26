// Motion of separate regions of a stretch of video — for a shot where the
// camera is still and only the product moves (a hanging jersey swinging):
// whole-frame numbers average the moving jersey with the still background.
//
//   node .claude/skills/social-qc/scripts/region.mjs <video> <fromS> <toS> name:x0:y0:x1:y1 [...]
//
// Regions are fractions of the frame (0..1). Prints, every 5 frames,
// t:x%/y%/roll° accumulated since fromS.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const FF = process.env.FFMPEG ?? createRequire(path.join(process.cwd(), 'package.json'))('ffmpeg-static');
const [file, a, b, ...regions] = process.argv.slice(2);
if (!regions.length) {
  console.error('usage: region.mjs <video> <fromS> <toS> name:x0:y0:x1:y1 [...]');
  process.exit(1);
}
const dir = mkdtempSync(path.join(os.tmpdir(), 'qc-region-'));
const med = (v) => {
  const s = [...v].sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};
const W = 540, H = 960;
try {
  for (const reg of regions) {
    const [name, ...f] = reg.split(':');
    const [x0, y0, x1, y1] = f.map(Number);
    const cw = Math.round((x1 - x0) * W), ch = Math.round((y1 - y0) * H);
    execFileSync(FF, ['-v', 'error', '-ss', a, '-t', String(b - a), '-i', path.resolve(file), '-vf',
      `scale=${W}:${H},crop=${cw}:${ch}:${Math.round(x0 * W)}:${Math.round(y0 * H)},vidstabdetect=result=reg.trf:fileformat=1:shakiness=10:accuracy=15:stepsize=3:mincontrast=0.03`, '-f', 'null', '-'], { cwd: dir });
    let x = 0, y = 0, k = 0, rot = 0;
    const out = [];
    for (const l of readFileSync(path.join(dir, 'reg.trf'), 'utf8').split('\n').filter((l) => l.startsWith('Frame'))) {
      const lm = [...l.matchAll(/\(LM (-?\d+) (-?\d+) (\d+) (\d+) \d+ [\d.]+ [\d.]+\)/g)].map((m) => ({ vx: +m[1], vy: +m[2], x: +m[3], y: +m[4] }));
      if (lm.length >= 4) {
        const tx = med(lm.map((v) => v.vx)), ty = med(lm.map((v) => v.vy));
        x += tx; y += ty;
        let rn = 0, d = 0;
        for (const v of lm) {
          const dx = v.x - cw / 2, dy = v.y - ch / 2;
          rn += dx * (v.vy - ty) - dy * (v.vx - tx);
          d += dx * dx + dy * dy;
        }
        rot += d ? rn / d : 0;
      }
      if (k % 5 === 0) out.push(`${(k / 30).toFixed(2)}:${((x / W) * 100).toFixed(1)}/${((y / H) * 100).toFixed(1)}/${((rot * 180) / Math.PI).toFixed(1)}°`);
      k++;
    }
    console.log(`${name.padEnd(9)} ` + out.join('  '));
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
