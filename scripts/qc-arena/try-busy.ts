import { notSent } from '../../lib/queue/editorOps';
for (const m of ['Every Google Flow account is busy (pace); the first is free again in 17 min (30 per hour reached).', 'Every Grok account is resting; the first is back in 3 min (x).', 'grok video 503: No eligible video accounts', 'Flow: generation failed — prominent people']) console.log(notSent(new Error(m)), m.slice(0, 50));
process.exit(0);
