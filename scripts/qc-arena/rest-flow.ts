import { noteFailure, restNow } from '../../lib/accounts/health';
const until = noteFailure('browser:flow', { kind: 'quota', reason: 'Flow flagged unusual activity (resting 24 h)', resetAt: Date.now() + 24 * 3600e3, maxMs: 24 * 3600e3 });
console.log('rest until', new Date(until).toLocaleString(), 'restNow:', JSON.stringify(restNow('browser:flow')));
setTimeout(() => process.exit(0), 1500);
