import { query } from '@anthropic-ai/claude-agent-sdk';
import { claudeEnv, claudeExe } from '../../lib/claudeCode/auth';
import { claudeOrder } from '../../lib/claudeCode/usage';
(async () => {
  const slot = (await claudeOrder())[0] ?? 1;
  const env = { ...(await claudeEnv(slot)), CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' };
  for await (const m of query({
    prompt: 'Without using any tools, answer: (1) Is there any auto-memory / MEMORY.md index or persistent memory content in your context? Quote any memory index lines you can see, verbatim, or say NONE. (2) Do you see anything about a "Social clone checklist", "Houston", or "qc-approval-only"? (3) List the skills available to you (Skill tool) by name.',
    options: { model: 'claude-opus-5-5', cwd: process.cwd(), systemPrompt: { type: 'preset', preset: 'claude_code' }, settingSources: ['project'], permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true, maxTurns: 2, env, pathToClaudeCodeExecutable: claudeExe() },
  })) {
    if (m.type === 'result') console.log(m.subtype, 'result' in m ? m.result : '');
  }
})();
