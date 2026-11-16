/** Flow pace for a test: npx tsx --env-file=.env.local scripts/qc-arena/flow-pace.ts <gapS> <perHour> <perDay> | --default */
import { paceSettings, readSettings, writeSettings } from '../../lib/accounts/pacing';
const s = readSettings();
console.log('before', JSON.stringify(paceSettings()['browser:flow']), 'saved', JSON.stringify(s.pacing?.['browser:flow'] ?? null));
if (process.argv[2] === '--default') { if (s.pacing) delete s.pacing['browser:flow']; }
else s.pacing = { ...(s.pacing ?? {}), 'browser:flow': { gapS: +process.argv[2], perHour: +process.argv[3], perDay: +process.argv[4] } };
writeSettings(s);
console.log('after', JSON.stringify(paceSettings()['browser:flow']));
