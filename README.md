# Creative Flow

Script → finished video ad. A deterministic six-stage pipeline, not an agent.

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

### Generating on your own Google Flow / ChatGPT plan

```bash
IMAGE_PROVIDER=flow VIDEO_PROVIDER=flow npm run worker      # or IMAGE_PROVIDER=chatgpt
```

No API key: the worker drives the tool's own Chrome for each service, where you
signed in by hand on **Accounts** (`/accounts`). A run can also pick Google Flow
or ChatGPT as its image model in the wizard. Code: `lib/browser/flow.ts`,
`lib/browser/chatgpt.ts`, wrapped as providers in `lib/providers/browser.ts`.

- One job at a time per service, as a person would work: a run's shots queue.
- Flow works in a project of its own, "Creative Tool", created on first use
  (its URL is kept next to the browser profiles; `FLOW_PROJECT_URL` overrides).
- `FLOW_IMAGE_MODEL` (default `Nano Banana Pro`) and `FLOW_VIDEO_MODEL`
  (default `Veo 3.1 - Fast`) are the names in Flow's model menu. Veo makes 8s
  clips only (trimmed at render); `Omni 1.1 Flash` takes 4/6/8/10s. Video spends
  your AI credits (Veo Fast ≈ 20 per clip, Lite ≈ 10); images showed 0 credits on Pro.
- ChatGPT draws each image in a new chat; `CHATGPT_TEMPORARY_CHAT=1` keeps them
  out of your history.
- These drive a live web page: when Flow or ChatGPT change their UI, the
  selectors in those two files are what needs updating.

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
lib/flo/        the agent: skills.ts, create.ts, tools.ts, agent.ts, models.ts
lib/providers/  TTS / image / video behind interfaces; mocks + fal.ts
lib/db/         Drizzle schema + append-only credit ledger
lib/queue/      orchestrator.ts (six-stage run) + editorOps.ts (single clips)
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

`/flo`. The **only** agentic surface in the product, and fenced on purpose.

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

## Deliberately not built yet

- **ffmpeg render + export.** Export MP4 is disabled, not faked. This is now the
  last thing between the pipeline and a deliverable — with a real audio master
  in place, a render is audio + clips at their fixed boundaries + burnt captions.
- **References.** The modal is a shell, the `references` table is unused, and
  `referenceNotes` is never passed to the planner — so product and character
  reference images do nothing.
- **`review_prompts` mode.** The orchestrator and the API support it; the wizard
  hardcodes `full_auto`, so the cost escape hatch is unreachable from the UI.
- **Auth and multi-tenancy.** The brand switcher is hard-coded to the seeded
  brand; `currentBrand()` in `app/api/runs/route.ts` becomes a session lookup.
- **References upload.** The modal is a shell; the `references` table is unused.
- **Style / voice previews.** Placeholder tiles and a silent play button.
- **Flo, Playground, UGC, Static Ads, Folders.** Nav items exist and render an
  explicit "not built" page rather than 404ing.

## Pricing note

A single re-roll costs ~3.4× what the same clip cost inside a batch run. At the
reference product's own 1-in-10 re-roll rate, a run's true cost lands ~38% above
its quote. Size subscription tiers with `expectedTrueCost()`, not
`estimateRun()`, or the heaviest users lose money.
