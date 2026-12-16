# Creative Flow

A script, or a reference ad, → a finished ad. Video pipelines are deterministic
state machines, not agents; the only agentic surfaces write documents or drive
the editor's own operations.

## What it makes

| Area | Page | What it does | Code |
|---|---|---|---|
| Script → Ads (VSL) | `/create`, `/vsl`, `/editor/[runId]` | The six-stage pipeline below: voiceover first, a timeline cut from its word timings, frames, clips, editor, MP4 export | `lib/queue/orchestrator.ts`, `lib/domain/`, `lib/render/` |
| Social clone | `/social`, `/social/[id]` | Rebuilds a reference video (Instagram / TikTok / Shorts link) shot for shot with our product, with frame and clip QC, auto-fix and lessons for the next run | `lib/social/` |
| UGC | in the creator (`/create`) | A Social kind with reference music + a UGC voice | `lib/voice/` |
| Templates, batch, import | `/templates`, `/create/batch`, `/create/import` | A finished clone kept as a recipe; one template × many products; many videos from a CSV / Excel file | `lib/social/template.ts`, `batch.ts`, `importFile.ts` |
| Static ads | `/static` | A reference image ad's concept rebuilt from our product's real photos, composed as HTML and rendered by Chrome, every size | `lib/static/` |
| Edit video | `/edit-video` | Upload a video and edit it by chat; erase logos / stamps / objects with LaMa on this machine | `lib/videoEdit/`, `lib/render/inpaint.ts` |
| AI Copywriter (Flo) | `/copywriter` (old `/flo`) | The agent that writes ads in the brand's voice | `lib/flo/` |
| Library | `/videos`, `/folders` | Finished videos and folders; share links for videos and static ads | `lib/library/`, `lib/shareLink.ts` |
| Accounts | `/accounts` | API keys, browser accounts (Flow, ChatGPT, Grok), ChatGPT · direct, Claude · plan; health, pacing, proxies | `lib/accounts/`, `lib/browser/`, `lib/proxy/` |
| Settings | `/settings` | General (models), QC & auto-fix, pacing, notifications (Telegram / webhooks), usage, members, API tokens, backups | `lib/settings/` |
| API | `/docs` | Swagger from `lib/openapi/parts`, Bearer `ct_` tokens, an MCP server, a ChatGPT Actions schema | `lib/api/`, `lib/openapi/`, `lib/mcp/` |
| Desktop app | — | Electron shell with an embedded Postgres, Windows + macOS installers, updates, per-person license keys | `desktop/`, `lib/desktop/`, `lib/license/` |

Not built: `/playground` renders an explicit "not built" page.

## Script → Ads: the six stages

```
Voiceover → Planning → Images → Videos → Building Editor → Opening Editor
```

## The one idea everything else follows from

**The voiceover is the A-roll. Every visual is B-roll laid over it.**

The audio master is generated *first* and its word timestamps are the single
source of truth for timing. The segmenter cuts the timeline from those
timestamps; nothing downstream may change it. That is why the finished ad
lines up with the narration without anyone nudging clips by hand, why captions
come free from the same data, and why any single clip can be re-rolled without
disturbing the rest.

## Running it

```bash
docker compose up -d      # Postgres on :5433
npm run db:migrate        # create / update the tables (numbered files in drizzle/)
npm run seed              # create a brand with 500 credits

npm run dev               # web app on :3000
npm run worker            # run worker — separate process, in a second terminal
```

Changing the tables: edit `lib/db/schema.ts`, then
`npx drizzle-kit generate --name <what-changed>` writes the next numbered file
in `drizzle/`. Commit it with the code; `npm run db:migrate` (and the desktop
app on start) applies it, dumping the database first. Never ALTER by hand: a
change that is not in `drizzle/` never reaches the VPS or the desktop app.
`npm run db:push` is only for trying a change on a throwaway database.

Defaults in `.env.local` use mock providers and a mock planner, so the whole
pipeline runs end to end with no API keys and no spend.

| Variable | Default | Notes |
|---|---|---|
| `DATABASE_URL` | `postgres://creative:creative@localhost:5433/creative` | |
| `MEDIA_PROVIDERS` | `mock` | Default for all three services |
| `TTS_PROVIDER` | inherit | `mock` or `elevenlabs` |
| `IMAGE_PROVIDER` / `VIDEO_PROVIDER` | inherit | `mock`, `fal`, `flow` (image/video), `chatgpt` (image), `openai` (image), `grok` (video) |
| `ELEVENLABS_API_KEY` | — | Required when `TTS_PROVIDER=elevenlabs` |
| `ANTHROPIC_API_KEY` | — | Required. Without it the planner and Flo fail loudly |
| `PLANNER` | *real* | `mock` opts the Script→Ads scene planner into a stand-in |
| `FLO` | *real* | `mock` opts Flo into a stand-in; every reply is labelled MOCK |
| `FAL_KEY` | — | Required when any provider is `fal` |
| `WORKER_ROLE` | `all` | `jobs` / `runs` to split the worker pools |
| `NEXT_PUBLIC_MIN_GEN_LENGTH` | `3` | Shortest clip the video vendor delivers. **Set to 4 for fal/Seedance** |
| `MOCK_MEDIA` | — | `real` makes the mock providers write actual PNG/MP4 files |
| `MOCK_FAST` | `1` | `0` adds latency so progress UI is observable |

### Going live on ElevenLabs — do this first

```bash
# .env.local
TTS_PROVIDER=elevenlabs
ELEVENLABS_API_KEY=...

npm run voices:sync    # pull real voice ids into lib/domain/voices.generated.json
npm run smoke:tts      # synthesise a line and measure the prediction error
```

This is the provider that matters most. The audio master is the single source of
truth for every clip boundary and every caption, and with the mock it came from
`predictWordTimings()` — a model of how a script *would* be spoken. Everything
downstream was aligned to a guess.

`POST /v1/text-to-speech/{voice_id}/with-timestamps` returns per-**character**
timings; `charactersToWords` in `lib/providers/elevenlabs.ts` turns them into
words, and that function is the highest-consequence code in the change —
punctuation has to stay attached to its word because the segmenter finds
sentence ends by testing the last character. `npm run verify:tts` covers it
without touching the network.

Two things worth knowing:

- **`speed` is not supported on `eleven_v3`**, so the default model is
  `eleven_multilingual_v2`. The wizard's 0.9-1.3 changes the audio length, hence
  the segment count, hence the price — dropping it silently makes every quote
  wrong.
- **Voice ids are never hardcoded.** They differ per account, so `voices:sync`
  writes them and an unsynced voice fails loudly instead of substituting a
  different one.

Generated audio lands in `public/generated/`, content-addressed, gitignored.
Swap `save()` in `lib/storage.ts` for an S3/R2 put before running more than one
box.

### Generating on your own plans (no API key)

```bash
IMAGE_PROVIDER=flow VIDEO_PROVIDER=flow npm run worker      # or IMAGE_PROVIDER=chatgpt, VIDEO_PROVIDER=grok
```

Each account is signed in by hand on **Accounts** (`/accounts`); a run can also
pick its image / video model in the wizard (Settings › General sets defaults).
Wrapped as providers in `lib/providers/browser.ts` and `lib/providers/codex.ts`.

| Source | How it is reached | Code |
|---|---|---|
| Google Flow (image + video) | A real Chrome per account (own profile, started as a normal browser with a debug port — Google refuses sign-in in an automation-launched browser). Jobs go through Flow's **own `batchexecute` RPCs**, sent by `fetch()` inside the account's Flow tab with its cookies, XSRF token and a fresh reCAPTCHA token per paid call — not by clicking. Up to 5 jobs at once per account (2 by default, Settings › Pacing). "Unusual activity" rests the account 5 → 10 → 30 min and restarts Chrome. `FLOW_MODE=ui` clicks the page instead (scripts only; no fallback between the two). | `lib/browser/flowApi.ts`, `flow.ts`, `chrome.ts`, `docs/flow-api.md` |
| ChatGPT · browser | A new chat per image in the account's Chrome | `lib/browser/chatgpt.ts` |
| ChatGPT · direct | The Codex endpoint signed in as the user, `store: false` (nothing kept on the account), calls run side by side | `lib/codex/` |
| Grok · browser | grok.com/imagine in the account's Chrome; the clip is fetched with the browser's cookies | `lib/browser/grok.ts` |
| Claude · plan | Through the Claude Agent SDK (Claude Code with the app's own sign-in), one turn, held to a JSON schema. `CLAUDE_BACKEND=api` keeps the API key | `lib/claudeCode/` |

- Flow works in a project of its own, "Creative Tool", created on first use
  (its URL is kept next to the browser profiles; `FLOW_PROJECT_URL` overrides).
- `FLOW_IMAGE_MODEL` (default `Nano Banana 3`; a saved `Nano Banana Pro`, which Flow took away, draws with it) and `FLOW_VIDEO_MODEL` are the
  names in Flow's model menu; Omni 1.2 Flash is the default video model. Veo
  makes 8s clips only (trimmed at render); Omni takes 4/6/8/10s. Video spends
  the plan's AI credits; a per-run Flow credit cap is set in Settings.
- **Flow's marks are taken out exactly** (`lib/render/veoWatermark.ts`): each
  mark is a fixed semi-transparent overlay, `observed = (1 − a)·bg + a·c`, so with
  its alpha map and colour measured once (`lib/render/marks/*.json`) the
  background is recovered as `(observed − a·c) / (1 − a)` — no smear. A mark is
  looked for before it is removed. `FLOW_KEEP_WATERMARK=1` keeps them.
- Flow refuses a video prompt naming a real person (a player's name on a
  jersey): `lib/providers/promptSafety.ts` points at it ("the name on the back")
  instead — the frame still shows it.
- When Flow, ChatGPT or Grok change their pages, `lib/browser/` is what needs
  updating; for Flow's RPCs, `scripts/qc-arena/dry-flow.ts` re-learns them.

### Accounts: health, pacing, proxies, secrets

Shared by the app and the worker through small JSON stores next to the browser
profiles (`lib/accounts/`).

- **Health** (`health.ts`): an account is `resting` after a refusal (the
  provider's reset time when given, else a growing wait; 30 min for quota),
  `needs sign-in`, `off`, or `paced`. Three rate-limit refusals in a minute rest
  it 15 minutes. Jobs move to the next healthy account; events go to
  `account-events.jsonl` and to notifications.
- **Pacing** (`pacing.ts`): least time between jobs and most per hour / day per
  account kind — providers ban accounts for how they are used more than for
  their IP. API keys are not paced.
- **Order** (`priority.ts`): Flow tries the account with most credits left,
  ChatGPT · direct and Claude the least used; or the user's manual order.
- **Proxies** (`lib/proxy/`): one per account, through a local forwarder
  (`scripts/proxy-forwarder.mjs`). Never around it — a dead proxy fails the job.
  Two accounts of one kind may not share a proxy. IP changes are recorded.
- **Secrets** (`vault.ts`): AES-256-GCM; the master key is DPAPI-protected on
  Windows, in the login Keychain on macOS, `VAULT_KEY` elsewhere. Stores are
  re-read on failure and saved with a `.bak` — a failed read never counts as an
  empty list (that is how the proxy list was once lost).
- **Backups**: accounts + settings (`lib/accounts/backup.ts`) and the database
  (`npm run backup:db`, `lib/backup/`), on a schedule from Settings.

### Going live on fal

```bash
IMAGE_PROVIDER=fal VIDEO_PROVIDER=fal FAL_KEY=... npm run worker
```

`IMAGE_PROVIDER` must be real whenever `VIDEO_PROVIDER` is — image-to-video
cannot animate a `mock://` URL, and `providers()` refuses to start rather than
let a run burn credits failing on every clip.

Models are env-swappable (`FAL_VIDEO_MODEL`, `FAL_IMAGE_MODEL`) because the
right vendor changes every few weeks and that should be a string, not a rewrite.

Two things about Seedance that cost money if you miss them, both handled in
`lib/providers/fal.ts`:

- `generate_audio` defaults to **true**. These clips are B-roll over a fixed
  voiceover, so vendor audio would both cost more and fight the narration. It
  is forced off.
- The model accepts **4–15s**. Set `NEXT_PUBLIC_MIN_GEN_LENGTH=4` before turning
  fal on, or the segmenter keeps asking for 3s clips that come back as 4s of
  billable video. `npm run verify:tts` prints a NOTE when the two disagree.
- Billing reads `segments.generatedSeconds` — what the vendor produced — not the
  requested length. Recalibrate `pricing.ts` against a real fal invoice; its
  constants were fitted to a different vendor.

### Checks

```bash
npm run verify:domain   # credit model + segmenter invariants
npm run e2e             # quote → hold → six stages → settle
npm run e2e:editor      # enqueue → worker → settle, incl. the refund rule
npm run e2e:flo         # skills, grounding tools, artifacts, credit accounting
npm run verify:tts      # character->word timings, chunking, provider guards
npm run smoke:tts       # live ElevenLabs call — costs credits, needs a key
npm run smoke:fal       # live fal calls — costs real money, needs FAL_KEY
npm run check:key       # is ANTHROPIC_API_KEY working? auth, streaming, tool use
npm run clean           # show test data to remove;  -- --apply to remove it
```

**Tests own their own brand.** Everything in `scripts/` runs against a brand with
slug `e2e-harness`, created on demand and invisible to the app; `npm run clean`
drops it.

They did not always. `e2e-flo` deletes the brand_brief to exercise the
"nothing is grounded, do not invent" path, and it used to grab whichever brand
was first in the database — the real one. So every run of the test suite wiped
the real Brand Brief, the document every skill reads, and replaced it with 84
characters of fixture. Nothing failed; the product just quietly got worse.

If you add a script, take the brand from `scripts/_harness.ts`, never from a
`select … limit 1`.

`verify:domain` is a calibration harness, not decoration: the credit constants
are *fitted* to figures observed in the reference product's UI, and it fails if
the fit drifts.

**The fal adapter has not been run against the live API.** Request and response
shapes come from fal's published schemas, not from an executed call — there was
no key available. `npm run smoke:fal` is the check; run it before trusting it.
The one field to watch is `duration`, which fal documents as an enum (`auto`,
`4-15`) and which the adapter therefore sends as a string.

## Architecture

```
lib/domain/     pure, no I/O — the valuable part
  types.ts        vocabulary; GEN_LENGTHS is the hard model constraint
  styles.ts       18 style presets on two axes (character / explainer)
  captions.ts     caption presets + closed treatment enum
  voices.ts       voice catalogue; speed is locked before the quote
  prosody.ts      predicts how a script will be spoken
  segmenter.ts    word timings → timeline (dynamic programming)
  pricing.ts      credit model, fitted to observed figures
  quote.ts        the server-authoritative estimate + settlement policy

  compose.ts      the single place a vendor-ready prompt is assembled

lib/planner/    plan.ts (scene plan) + rewrite.ts (Fix with AI)
lib/flo/        the agent: skills.ts, create.ts, tools.ts, agent.ts, models.ts; kit.ts for other agents on its engine
lib/providers/  TTS / image / video behind interfaces; mocks, fal, openai, grok, codex, browser
lib/browser/    Chrome per account; Flow (RPC), ChatGPT, Grok
lib/accounts/   health, pacing, priority, usage, vault, backups
lib/proxy/      per-account proxies
lib/db/         Drizzle schema + append-only credit ledger (migrations in drizzle/)
lib/queue/      orchestrator.ts (six-stage run), editorOps.ts (single clips),
                autoFix.ts + qcRounds.ts (QC-driven remakes), claim.ts (SKIP LOCKED)
lib/social/     Social clone: analyze, plan, build, QC, auto window, templates, lessons
lib/static/     static ads: clone → CompositeSpec → HTML → Chrome screenshot, QC
lib/voice/      reference lines rewritten for our product and voiced on their marks
lib/videoEdit/  Edit video agent and its operations
lib/render/     ffmpeg render, captions, Ken Burns, music, upscale, watermark removal, LaMa inpaint
lib/notify/     Telegram (with video) and webhooks
lib/openapi/ lib/api/ lib/mcp/   public API, tokens, MCP server
lib/auth/       sign-in (owner / member), enforced in proxy.ts
lib/desktop/ lib/license/ desktop/   Electron app, embedded Postgres, license keys
scripts/worker.ts   claims jobs then runs, both with SKIP LOCKED
```

### How work reaches a vendor

Nothing that costs money runs inside an HTTP request.

```
POST /api/segments/:id/generate
  → validate → charge → INSERT job → 202 { jobId }
                                       ↓
                              worker claims (SKIP LOCKED)
                                       ↓
                    image → video → segment state advances
                                       ↓
                        editor polls /api/editor/:runId
```

The segment's own states are the progress signal — `queued` →
`frame_working` → `video_working` → `video_ready` — so no separate job-status
endpoint is needed, and a deploy mid-generation loses nothing.

`jobs.vendorCalls` is incremented immediately *before* every vendor call, which
is what makes the refund rule decidable: a job that died before reaching a
vendor cost nothing and is refunded; once a vendor has run, we were billed and
it stands. `npm run e2e:editor` asserts both directions.

### Three decisions worth knowing about

**Segmentation is a shortest-path problem.** Video models generate only at
3/5/8 seconds, so a 5.5s segment is billed as an 8s clip. A greedy segmenter
generated 37s of video for 30s of audio — 23% pure waste. The DP in
`segmenter.ts` minimises paid-for seconds while preferring to cut where the
narration breathes, and adds a penalty for over-long shots so it does not
"optimise" into four static 8-second holds.

**The quote is necessarily a prediction.** The user must confirm a price before
generation starts, but the clip count comes from audio that does not exist yet.
So `prosody.ts` predicts word timings and runs the *same* segmenter the real
pipeline will run. We hold slightly more than we quote, settle at actuals, and
never charge above the quoted figure.

**Money lives only in the ledger.** There is no balance column. `settle` and
`release` read the held amount from the ledger rather than taking it as an
argument — an earlier version passed the quote while the hold was quote × 1.15,
which silently over-charged every run and leaked the buffer on every failure.

### Other decisions in the Script → Ads run

- **One identity portrait per character** (`lib/queue/identity.ts`), drawn once
  on a plain background and given to every shot. Handing a shot the previous
  frame made the image model carry the whole previous scene along.
- **The planner's style library is byte-identical** at the top of the system
  prompt so it sits in front of the prompt-cache breakpoint.
- **Render is one ffmpeg invocation** (`lib/render/render.ts`): trim each clip to
  its segment, concatenate, lay the audio under, burn captions. The video is cut
  to the audio, never the reverse; a missing clip becomes a flat card so the
  rest still exports.
- **`review_prompts`** ("Review frames first" in the wizard) halts after Planning
  so the plan can be edited before image and video credits are spent.

## Social clone

A reference video becomes the same video for our product. Timing comes from the
reference's cuts, not a voiceover; after `build.ts` the plan is an ordinary run,
so the editor, speed and export work on it unchanged.

```
link ─► yt-dlp ─► analyzeReference ─► planClone ─► build run ─► Images
     ─► frame review (frame QC, veoRisks, motionRisk) ─► Approve ─► Videos
     ─► clip QC (picture + measured) ─► auto-fix ─► whole-run rounds
     ─► export ─► export QC ─► lessons
```

- **Cuts and transitions** (`video.ts`, `transitions.ts`): two frame-to-frame
  detectors find the cuts; then a 30 fps pass drops "cuts" that are only a
  flash inside one shot, adds cuts hidden in a ramp (a flash or whip spreads the
  change over a few frames — accepted only with a flash or a one-frame spike,
  so pans and push-ins are not cuts), and reads each cut's flash / whip into the
  shot's clip edit (`flashInS`/`flashOutS`, `whipInS`/`whipOutS`). Cuts hidden
  in a fade, dissolve or wipe are found when every frame between two still
  pictures is a mix of them (`mixCuts`; the whole picture must change and keep
  no coarse structure, so re-lighting, focus pulls and a person moving in a
  still room are not cuts). A fade is reported, not applied.
  `SOCIAL_TRANSITIONS=off` cuts as before. After rea-video's `transitions.py`
  (Apache-2.0). `scripts/bench-transitions.ts` measures it on known answers:
  stretches of the references joined by ~45 xfade transitions plus flash and
  blur cuts, and vendor clips (single takes) as negatives — 31% → 60% of 384
  samples found, false cuts on 150 vendor clips 2 → 2 (2026-11-23).
- **Still shots** (`stillShot.ts`, `stillClip.ts`, Settings › QC & auto-fix › Still shots, off by default):
  a reference shot that is a still picture — frozen, or one picture zoomed and
  panned at an even rate (every frame the one before scaled and shifted the same,
  nothing moving on its own) — is made from our frame with the measured zoom and
  pan (`post.still`, `makeMeasuredStillClip`), no video model. Filmed shots never
  pass (hand-held shake, a rush-in, fabric or hands moving). Regenerate in the
  editor makes a real clip; the auto-fix keeps the still. After rea-video's
  still_motion / static_hold (Apache-2.0).
- **On-screen text** (`lib/render/ocr.ts`, `onScreenText.ts`): PaddleOCR PP-OCRv5 (det +
  Latin rec, ONNX, ~13 MB downloaded once, no Python) reads each shot's first and
  last frame. A line is the overlay only when it is the text the analysis read as
  the overlay (accent- and slip-tolerant match, caption-sized, short lines only
  next to a long one) — text printed on the product is never taken. The overlay's
  line and capital height are measured (`textY`, `textHeight`), and the frames a
  copied shot is drawn from get the overlay erased with LaMa (`cleanFrames`:
  plate, glow and emoji included), so the image model does not redraw the
  caption. Its look is measured too — fill, outline, or the plate behind it
  (`textLook`) — and when it shows: in/out, and where text written "A → B"
  changes (`textTimes`, 4 fps then pinned at 15 fps). The export and the editor
  draw our text in that look at those times (`overlayParts`); the arrow is never
  shown. `SOCIAL_OCR=off`, `SOCIAL_ERASE_TEXT=off`. Adds ~5 s a shot to the
  analysis, ~8 s more for a shot whose text changes.
- **Reference** (`download.ts`, `analyze.ts`): yt-dlp fetches it (structure
  only, never its footage). Claude reads the first and last frame of every shot
  (`analyzeReference`), then maps it onto our product photos (`planClone`): what
  becomes what, which photos each shot gets, which photos are still missing.
- **Frames** (`pipeline.ts`): `prompt` — Claude writes the picture prompt, the
  image model draws it with our photos attached; `copy` — the reference frame
  itself is redrawn with our product. The talent is read from the reference
  (`talent.ts`). Templates always copy, which keeps a garment's real size and
  drape.
- **Before any clip is paid for**: `veoRisks.ts` names shots the video model is
  known to get wrong, with the recipe that worked; `motionRisk.ts` rewrites the
  motion of short shots whose movement came from the reference's product (a
  swinging dress) into body movement of the same size and rhythm.
- **Clip QC** (`clipQc.ts`, `clipMeasure.ts`): Claude compares 12 moments of the
  clip with the approved frame, the photos and the reference shot; and frame
  differences — no AI — measure *timing*, *amount*, *tail*, *jump* and *camera*
  against the same stretch of the reference, with thresholds calibrated on
  accepted and rejected takes (`scripts/check-clip-measure.ts`). A camera
  finding of the picture check that the measurements contradict is marked
  **disputed** (`disputeIssues`): shown with the numbers, not remade by the
  auto-fix (`holdDisputed`), left for the QC agent or the user. The checks'
  prompts ask for the place a defect shows and one look at what speaks against
  it, without softening what can be pointed to.
- **Auto-fix** (`lib/queue/autoFix.ts`, Settings › QC & auto-fix, off by default):
  1. free first — `window.ts` / `autoWindow.ts` slide a window over the vendor's
     clip and pick the stretch whose motion curve best follows the reference
     (Veo starts still and wanders at the end); with `warp`, good stretches are
     also re-timed by dynamic time warping (faster where the clip dawdles, never
     slower, after rea-video's `warp_map`; kept as `post.warp`). Each pick is cut
     and measured for real first, then given the full check; used only if both
     pass;
  2. else regenerate, change the approach after the same fault repeats, switch
     to the fallback video model after refusals;
  3. stop at the try limit, the spend budget or the run's Flow credit cap.
- **Whole-run rounds** (`lib/queue/qcRounds.ts`): all frames side by side, all
  clips in order (Claude), and every clip's speed (measured) — faults that only
  show next to the other shots. A round reruns only after what it saw changed.
- **Export QC** (`exportQc.ts`, ffmpeg only): length, a cut at every shot boundary
  and nowhere else, no black or frozen stretch the reference lacks, sound when
  the reference has it.
- **Lessons** (`lessons.ts`): after delivery Claude turns what went wrong and what
  fixed it into `avoid` / `check` notes on the template's shots (read by the next
  adaptation and its checks) and `general` notes on the models
  (`qc-lessons.jsonl`). Never product specifics.
- **QC agent** (`qcAgent.ts`): a headless agent on Flo's engine that finishes a run
  by itself using the editor's own operations; `scripts/qc-arena.ts` compares it
  with the app QC and the `social-qc` skill on one product.
- **Sound**: Social keeps the reference's sound; UGC keeps the reference music and
  adds a UGC voice (`lib/voice/`: lines rewritten within each reference line's
  time, placed on its mark, sped up to at most 1.15×).

## Static ads

`lib/static/`. Claude reads the reference ad and our photos and returns the
design as data (`CompositeSpec`); it is composed as HTML, previewed in an iframe
and exported by screenshotting the same HTML in Chrome. No image model draws the
product — the photos are real and the words are set as type, so they are always
spelled right; `FIT_SCRIPT` shrinks lines that would overflow. A QC pass checks
every rendered size against the reference and the product facts; it reports
only.

## Edit video

`lib/videoEdit/`. A chat agent (on Flo's engine) edits the edit's state, never the
source file, and every change can be undone. Free edits are ffmpeg on this
machine; the one paid edit is Kling O1 on fal, refunded when it fails. Erasing
areas uses LaMa (ONNX, CPU, `lib/render/inpaint.ts`): only a 512×512 crop around
each area goes through the model, and a patch is reused while its surroundings
do not change — faster, and no shimmer.

## The editor

`/editor/[runId]` — three panes over a fixed time axis.

- **Assets**: clips, the audio master, spare generated clips.
- **Canvas**: aspect-correct preview with the caption for the word under the
  playhead, rendered live from the current caption style.
- **Inspector**: caption presets, then font / treatment / animation / case and
  fill / outline / background, with *Reset colours to treatment*. Autosaved.
- **Timeline**: a word track straight from the audio master's timestamps, and a
  clip track at the segmenter's boundaries. Neither is draggable — the timeline
  is derived from the voiceover, not authored.

**Generate** has three tabs, and the split is the point:

| Tab | What it does | Cost |
|---|---|---|
| Regenerate | Re-roll the selected slot, four rungs cheapest-first | 2.02 – 2.25 |
| Replace | Point the slot at an already-generated clip | free |
| New clip | Generate a spare clip; optionally seed it from a frame grabbed off the timeline (*Keep characters from this clip*) | 2.84 |

The Regenerate ladder starts at **video only — same starter frame** because most
bad clips are bad *animation* over a perfectly good frame. That rung is both the
cheapest and the likeliest to work.

`Fix with AI` sends the complaint to Claude, which rewrites only the prompt
*subject* — `frameSubject` / `animationSubject` are stored apart from the
composed prompt so neither a human edit nor an AI rewrite can corrupt the style
fragment. Composition happens in exactly one place, `lib/domain/compose.ts`.

## Flo — the agent

`/copywriter` (the old `/flo` redirects). The writing agent, and fenced on
purpose. Its engine (`lib/flo/kit.ts`) also runs the Edit video agent and the
Social QC agent, each with its own tools — those act only through the editor's
own charged operations.

Everything else here is a state machine, because a video pipeline has to be
reproducible and priceable. Writing genuinely is open-ended, so Flo gets a real
tool loop — but what it produces is an **editable document**, never shipped
copy. That boundary is the whole reason this part works; the reference
product's author was explicit that automating the script itself "doesn't work
that well".

- **18 skills** (`lib/flo/skills.ts`), invoked with a slash command or the
  Skills menu. Same bet as the style library: the value is accumulated
  instruction about what good direct-response output looks like, not the model.
- **4 create modes** — Image, Video, Document, Research. A skill says *how* to
  write; a create mode says *what artifact to leave behind*. They compose.
- **7 tools** (`lib/flo/tools.ts`), all about grounding: read the brand brief,
  scan and read saved documents, and scan the **project files** — the scripts
  that actually shipped, which are the best evidence of how a brand really
  sounds. Plus `save_document`, `generate_image`, `generate_video`.

Two constraints are enforced in code rather than trusted to the prompt:

- **Flo cannot touch a run.** There is no tool to start, edit or re-roll one,
  and `e2e:flo` asserts that no such tool exists.
- **Missing grounding is reported, not filled.** With no brand brief saved,
  `read_brand_voice` returns an instruction *not* to invent the brand — an
  invented mechanism or study for a supplement brand is a legal problem, not a
  stylistic one.

The agent loop is a manual streaming loop, not the SDK tool runner, because the
UI shows a chip per tool call ("Reading Primal Queen's brand voice…", "Scanning
Project files…") and those have to be emitted the moment each call starts,
interleaved with the text. Replies stream over SSE.

**Mock is opt-in, never a fallback.** `FLO=mock` runs the real tools against the
real database and fakes only the model's turn, so the SSE plumbing, the chips,
persistence and credit accounting are exercised without a key.

This was originally the other way round — mock shipped as the default in
`.env.local`, and the mock *imitated the model*, writing lines like "Good,
that is a full brief — mechanism and proof are both there". That is a
fabricated editorial judgement that reads exactly like real output.

Mock media is safe to default to because a `mock://` URL is unmistakably fake.
Mock **copy** is indistinguishable from real copy, which is why text models now
default to real and a missing key produces an error with zero generated text
rather than something plausible. A mock turn is marked three ways: an amber
banner while it streams, a `MOCK` chip stored on the message so it stays marked
after a reload, and body text that says so.

> **Client/server boundary:** anything a client component imports from
> `lib/flo/` must come from `models.ts`, `skills.ts` or `create.ts` — all pure
> data. Importing the model list from `agent.ts` drags `agent → tools → db →
> pg → node:dns` into the browser bundle. TypeScript is happy with it; the
> bundler is not.

## Desktop app and deployment

- **Desktop** (`desktop/`, `npm run desktop`): an Electron shell that starts an
  embedded Postgres (`pg_ctl`), applies `drizzle/` migrations on start, then the
  web app and the worker. Setup window, data import, Windows and macOS
  installers (`npm run desktop:pack`), updates from GitHub releases, per-person
  revocable license keys (`npm run license:server`). Test with `CT_DATA_DIR`
  pointing at a copy; the UI test harness is `scripts/ui-test`.
- **VPS** (`deploy/`): Windows, PM2 in the user session, Caddy in front;
  `/api/health` for checks and a `/generated` file route.

## Not built yet

- **Playground.** The nav item renders an explicit "not built" page.

Everything this section used to list — render and export, references,
`review_prompts` in the wizard, sign-in, voice previews, Flo, UGC, Static Ads,
Folders — has since been built.

## Pricing note

A single re-roll costs ~3.4× what the same clip cost inside a batch run. At the
reference product's own 1-in-10 re-roll rate, a run's true cost lands ~38% above
its quote. Size subscription tiers with `expectedTrueCost()`, not
`estimateRun()`, or the heaviest users lose money.
