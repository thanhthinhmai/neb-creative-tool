# UI test fb8 — voice None, Gemini API (Veo) / Google Flow API keys, Pacing (2026-12-05)

Copy: `launch.mjs fb8 --fresh` (Pacing, Accounts) then `--fresh --from-real` (wizard; backup creative-2026-12-05-030927-auto.dump).

| Feature | Result |
|---|---|
| Pacing › At the same time: any number, warning above the safe value, Save, reload keeps it, Reset, new row "Clips at once per API service" | OK (shots 002–005) |
| Accounts › New API key: Gemini API (Veo) form = OpenAI form (optional Base URL, key, name); fake key refused by Google (400) with the message | OK (009–010) |
| Accounts › Google Flow API: Base URL required (message), wrong key 401 refused, good key added, card shows host + "Key works" (local mock service) | OK (012–014) |
| New video ad (UGC, template) › Voice & words: None selected by default, captions disabled with the reason, summary "No voice" / "On-screen text" | OK (020–021) |
| Pick Zara → captions enabled, summary "New words · Zara"; captions; back to None → captions disabled, text back to on-screen, summary "No voice" | OK (023, 027) |
| Step 5 video model menu shows Gemini / Flow API models | **BUG — fixed, not re-tested in the UI** |

## Bug: Gemini / Flow API models could not be picked in the creator
- Seen: step 5 "Video model" lists only the default and Flow-account models.
- Cause: `components/ModelPicker.tsx` ModelDropdown drops every `source: 'api'` model (since the first commit).
- Fix: also show `gemini:*` / `flowapi:*` models when a key is there (`KEY_MODELS_SHOWN`). Other API models (fal, OpenAI, Grok) stay hidden as before.
- Re-test pending: `npm run build` crashed (out of memory) when the installed app was reopened at 17:11 during the build; .next has no BUILD_ID until the next build.

## Not tested in the UI
- Reference-video path with a project (sound switch to silent/music on None, PATCH): needs an analysis (Claude), not signed in in the copy; server logic reviewed only.
- Real generation on Gemini / a Flow API service (no real keys; mock-server scripts passed: see the session).
