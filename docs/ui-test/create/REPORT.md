# UI test report: `create` (agent 2, 2026-11-20)

Steps: docs/ui-test/create/steps · shots: docs/ui-test/create/shots · test media: %TEMP%\ct-media\.
The copy has no Claude (no Anthropic key, plan sign-ins not copied); to walk screens past Claude steps the copy's own data\.env.local briefly had PLANNER=mock / FLO=mock (removed).

## Tested
Copywriter without Claude (clear notice) and with mock (send, history, search, model picker, skills, menus, documents, brand brief) · /flo → /copywriter · Video Ads › Social from a reference: **one finished, exported video** · UGC from a reference (stopped before paid step) · VSL + saved template empty state · Script → /vsl run (image provider 502) · Stop + Retry · provider failure display · Static Ads (upload → 4 sizes; clone with mock design → 4 sizes) · Edit video (bad file refused, upload, analysis, Render final plays) · Edit video chat (no Claude: clear error) · Settings › General in an unpackaged copy.

## Bugs fixed (re-tested in the window)
1. Copywriter Create/Skills/Context menus ignored Escape (components/flo/FloChat.tsx).
2. Analysis failed with Claude Code's raw "Not logged in · Please run /login" and a false "sign-in expired" banner for a never-signed-in plan; now a clear "Claude · plan is not signed in…" and nothing marked expired (lib/claudeCode/structured.ts, lib/flo/plan.ts — the QC-agent path not re-run).
3. Settings › General ignored the page in unpackaged desktop runs (project .env.local looked like a run-time override): APP_ENV_BASE from desktop/main.ts, read in lib/settings/general.ts. Installed app unaffected.
4. Wizard summary counted skipped shots in the length (components/create/CreateWizard.tsx).
5. Exported MP4 downloaded as "ad 1x.mp4" (components/editor/Editor.tsx fileBase()).
6. UGC from a reference with no speech kept "Captions" with no voice → switches to the reference's on-screen text (lib/voice/project.ts).
7. A stopped run kept a spinner and "Working" (components/RunProgress.tsx).
8. Edit video chat said "The AI Copywriter has no Claude access" (lib/flo/agent.ts uses each agent's name).
9. Static Ads "Clone it" greyed out with no reason → says what is missing (components/static/StaticHome.tsx).

## Left in the copy (%TEMP%\ct-uitest\create)
Social clone "UI Test Water Bottle clone" run ef2a11c6-df82-4cdf-a03a-42ea7ec86251 (Ready, export data\generated\d73277d36323c16bcdec0227.mp4, $0.14) · Script→Ads "UI test script ad" ed9191a8 (failed, OpenAI 502), "UI test cancel" df618266, "UI test cancel 2" 762170e6 · UGC projects d0025d26, 25a2c4d3 · Static "frame" 5d3d5082, "UI Test Static Bottle" 463c9b9c · Edit video "UI test edit clip" d8a1baf9 (render 0a94b967724ee24c09eadf01.mp4) · 1 Copywriter chat + "[MOCK] hooks" document.

## Not fixed / needs a decision
1. Test copies have no Claude: an Anthropic API key in the real Account › API keys would make real answers testable.
2. The OpenAI key on api.nexusmmo.store answered 502 "Upstream access forbidden".
3. Script→Ads (/vsl) estimate prices frames at fal rates even when the run uses gpt-image (quoteRun / currentPriceSheet know only fal). Matters with BILLING=on. Pricing design change.
4. Autopilot still approves and pays for clips when the QC agent fails (app QC passed). Matches the design; flagged because it spends unattended.
5. Cosmetic: Edit video chips/placeholder in Vietnamese in an English UI; /vsl doesn't highlight "Video Ads"; UGC with no speech: "New words + AI voice" disabled with a thin reason; Next gives no reason for a non-URL link; "Voiceover" step listed for a clone using the reference's sound; Edit video player 0:05 vs header 6.0 s.
6. Harness: minimized window hangs screenshots (run.mts now restores it); Playwright takes over downloads while connected.
