# Google Flow: what the page calls (sniffed 2026-11-17)

Recorded with `scripts/qc-arena/sniff-flow.ts` on account `flow` while the old click-through job ran. Raw logs: `docs/flow-api/sniff-*.json` (tokens and cookies cut short).

## Transport
- Flow lives at **https://flow.google.com** (labs.google/fx redirects there). Every call is Google's **batchexecute** RPC:
  `POST https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=<rpc>&source-path=<path>&bl=<build>&f.sid=<sid>&hl=en&_reqid=<n>&rt=c`
  - body `application/x-www-form-urlencoded`: `f.req=[[["<rpc>","<args as JSON string>",null,"generic"]]]&at=<xsrf>`
  - headers: `x-same-domain: 1`, cookies of the signed-in account. Chrome adds the `x-browser-*` / `x-client-data` headers itself.
  - `at`, `bl`, `f.sid` come from the page (`window.WIZ_global_data`: `SNlM0e` = at, `cfb2h` = bl, `FdrFJe` = f.sid).
  - response: `)]}'` then length-prefixed JSON lines. The answer is `["wrb.fr","<rpc>","<data as JSON string>",…]`. An error has data `null` and a status array in slot 5, e.g. `["wrb.fr","as29s",null,null,null,[5],"generic"]` (5 = NOT_FOUND).
- No bearer token and no aisandbox-pa.googleapis.com calls: auth is the page's cookies + `at`. So the calls are made **inside the Flow tab** (`page.evaluate(fetch)`).

## reCAPTCHA Enterprise
- site key `6LdsFiUsAAAAAIjVDZcuLhaHiDn5nnHVXVRQGeMV`, invisible, `grecaptcha.enterprise.execute(key, {action})`.
- actions seen: `IMAGE_GENERATION`, `VIDEO_GENERATION`, `UPLOAD_IMAGE`. One fresh token per generate/upload call.
- The token goes in the "client context" array that every paid call carries:
  `[null, 22, null, null, null, "<projectId>", null, null, null, null, ["<recaptcha token>", 1]]`

## RPCs
| rpc | what | args (shape) | answer |
|---|---|---|---|
| `nzlxg` | **credits** + plan, on load | `[]` | `data[0]` = credits left (flow: 38 → 18 after a 20-credit clip; flow-2: 1040). Rest not worked out. |
| `UpteDb` | list projects | `["projects/*",21,null,null,null,null,[1]]` | project ids + names |
| `ngNC2` | one project | `["tools/PINHOLE/projects/<projectId>"]` | |
| `as29s` | get one media (image/video) by id | `["<mediaId>"]`, video: `["<mediaId>",null,[1]]` | `[5]` error when not there; else the media with its signed URL |
| `maseQ` | **upload image** (captcha `UPLOAD_IMAGE`) | `[clientCtx, "<base64 jpeg>", "image/jpeg", 1, null,null,null,null, "<file name>", null, "<uuid>", "<uuid>"]` | `[["<mediaId>","<projectId>","<tileId>",…,[w,h]]]` |
| `ogiZ0b` | **generate image** (captcha `IMAGE_GENERATION`), synchronous, ~22 s | `[null,[[null,null,null,<seed>,<aspect>,"GEM_PIX_2",null,clientCtx,[[["<prompt>"]]],null,null,null,"<uuid>","<uuid>"]],1,clientCtx,["<uuid>"]]` | media id + `https://flow-content.google/image/<id>?Expires=…&Signature=…` (valid ~6 h), size `[768,1376]` |
| `Z9cAtf` | **generate image, Nano Banana 3** (captcha `IMAGE_GENERATION`), answers in ~4 s, then polled with `jwpduf` / `as29s` like a clip (~25 s) | `[[[null,null,<refs>,<seed>,<aspect>,"BELUGA_THINKING_MED",null,clientCtx,[[["<prompt>"]]],null,null,null,"<uuid>","<uuid>",<quality>,null,null,<size>]],null,clientCtx,["<uuid>"]]` — quality Low 2 / Medium 3 / High 4, size 1k 1 / 2k 2 (2026-12-16) | `[[["<mediaId>",…,[…status [6]…]]]]`; done: `as29s` gives an `lh3…/asb/` link, Medium 1k = `[756,1344]` |
| `eb1hJf` | **start video** (captcha `VIDEO_GENERATION`) | `[[[[null,null,[[["<prompt>"]]]],"<videoModelKey>",1,null,[null,"<startMediaId>",null,null,null,[x0,null,x1,1]],[null,null,null,null,"<uuid>","<uuid>"]]],clientCtx,["<uuid>",1]]` | operation: video media id, status `[6]` |
| `nprQif` | **start video, start + end frame** (captcha `VIDEO_GENERATION`) | as `eb1hJf` with a second frame after the first: `…,[null,"<startMediaId>",null,null,null,[crop]],[null,"<endMediaId>",null,null,null,[crop]],[null,null,null,null,"<uuid>","<uuid>"]…`, model key ends `_fl` | `[null, <credits left>, …]` |
| `jwpduf` | **video status** (the page polls every 5 s) | `[null,null,[["<videoMediaId>"]]]` | status slot `[2]` while running, `[3]` done |
| `as29s` | video result | `["<videoMediaId>",null,[1]]` | `https://lh3.googleusercontent.com/asb/…` video URL + size in bytes |
| `WuwhI` | analytics event (MEDIA_GENERATION settings JSON) | | `[]` — not needed |
| `QLXvEd` | ? (`[[],null,null,null,1]`) | | `[]` |

Notes
- The client picks the media id (a UUID) before the upload: `as29s(id)` → `[5]`, then `maseQ`, then `as29s(id)` returns it. An upload can be reused by id.
- Image settings from the analytics event: `{"imageModelKey":"GEM_PIX_2","aspectRatio":2,"seed":…,"count":1}`. Aspect 2 = 9:16 here.
- Video model keys seen: `veo_3_1_i2v_s_fast_portrait` (Veo 3.1 Fast, start frame, 9:16) and `veo_3_1_i2v_s_fast_portrait_fl` (start + end frame). The crop box `[0.0039,null,0.9961,1]` is each image's crop.
- Both start calls answer `data[1]` = credits left after the charge (18, 1020). Veo 3.1 Fast 8 s = 20 credits.
- When the credits left are fewer than the job costs, the page swaps its Start button for `button[aria-label="Insufficient credits warning"]` (handled in flow.ts as `FLOW_LOW_CREDITS`).
- 8 s Veo 3.1 Fast clip: start → done in ~55 s.

## Models, aspects, plans (caught free with scripts/qc-arena/dry-flow.ts)
The click-through job runs and its generate call is aborted before it leaves Chrome: no credits.
- **2026-12-16:** Nano Banana Pro left Flow's menu and `GEM_PIX_2` answers `MODEL_ACCESS_DENIED` on every account; the menu has Nano Banana 3 (`BELUGA_THINKING_MED` by `Z9cAtf`, one key for every quality and size), 2.1 and 2 Lite. The app maps a saved "Nano Banana Pro" to Nano Banana 3. Image answers (`ogiZ0b` and `as29s`) now hold an `lh3.googleusercontent.com/asb/<token>` link instead of `flow-content.google`: bare it serves a 286×512 preview, `=s0` the full size, only with the browser's cookies (403 without). A reference is named in the answer by its id only. The settings popover now shows the aspect as a dropdown and Nano Banana 3's Low/Medium/High and 1k/2k as radios, so the click-through path (`FLOW_MODE=ui`) and dry-flow.ts no longer pick an aspect.
- Image keys: Nano Banana 3 `BELUGA_THINKING_MED` (by `Z9cAtf`), Nano Banana 2.1 `BELUGA`, Nano Banana 2 Lite `HARBOR_SEAL`; until December 2026 Nano Banana Pro `GEM_PIX_2`. Aspect: 1:1 = 1, 9:16 = 2, 16:9 = 3, 3:4 = 4, 4:3 = 5. Reference images: slot 2 of the request, `[[mediaId,null,null,null,1], …]`.
- Video orientation in the call: 1 portrait, 2 landscape. Keys (code: `videoKey` in lib/browser/flowApi.ts):
  - Veo 3.1 Fast 8 s: `veo_3_1_i2v_s_fast[_portrait][_ultra][_fl]` — Ultra has its own key
  - Veo 3.1 Fast / Lite 4–6 s (Ultra only): `veo_3_1_i2v_s_{fast|lite}_{4|6}s[_fl]`
  - Veo 3.1 Lite 8 s: `veo_3_1_i2v_lite`, end frame `veo_3_1_interpolation_lite`
  - Veo 3.1 Quality: `veo_3_1_i2v_s[_portrait][_fl]`
  - Omni 1.1 Flash: `abra_i2v_{N}s`, end frame `omni_flash_i2v_{N}s_first_last`
- Plan: `nzlxg` data[1] = 1 on Pro (flow, flow-2), 2 on Ultra (flow-3). Credits per clip: Fast 20 (Ultra 10), Lite 10 (Ultra 5), Quality 100, Omni 12 per 8 s (Ultra 10).
- Crop box is `[top, left, bottom, right]`, null for 0 (16:9 from a 768×1376 frame: `[0.343, null, 0.657, 1]`).

## Errors
Flow's public error codes are in its page script (copied into flowApi.ts `PUBLIC_ERRORS`): 49 `UNUSUAL_ACTIVITY`, 50 `UNUSUAL_ACTIVITY_TOO_MUCH_TRAFFIC`, 51 `CONCURRENT_LIMIT_REACHED`, 2 `USER_QUOTA_REACHED`, 32 `PER_MODEL_DAILY_QUOTA_REACHED`, 12/19/24 prominent people, … An insufficient-credits case has no code: the page checks credits itself, so the tool does too (`videoCost`).
- Seen on the API path 2026-11-17: flow-3 answered `UNUSUAL_ACTIVITY` on its first API clip (after ~20 aborted dry-run captchas and 2 flags the day before).

## Clip file
The finished clip's answer only carries `https://lh3.googleusercontent.com/asb/<token>` (the poster frame). The page plays `/asb/<token>=mm,22,15` → itag 22 on googlevideo.com; `lh3…/asb/<token>=m22` with the browser's cookies gives the same 720p mp4 (h264 + aac).

## Seen 2026-11-18
- **5 clips at once** on one Pro account (flow-2, Veo 3.1 Lite): all five started at +0 s and finished in 69–116 s, no `CONCURRENT_LIMIT_REACHED`, no flag.
- **Prominent people**: a Nano Banana 2 Lite image of a named singer was made; an Omni 1.2 clip from it was **accepted at start (12 credits taken) and failed in `jwpduf`** with item[5] slice `[[4,[3,"PUBLIC_ERROR_PROMINENT_PEOPLE_FILTER_FAILED"],["PROMINENT_PERSON"]],4]`. The credits came back. So a refusal can arrive in the status poll too; `videoState` gives it the same message as a refused start.
- Omni 1.2 6 s (18 credits) and 10 s (30 credits) start + end frame, by the API.

## Not seen yet
- A content-policy refusal (non-person) and `CONCURRENT_LIMIT_REACHED` on the wire.
- Anything on an Ultra plan by the API: flow-3 was flagged on both tries. Its proxy answered `401 Proxy-Message: Invalid credentials` to CONNECT on 2026-11-18, so its Chrome went out through a broken/expired proxy.

## Omni 1.2 Flash (added 2026-11-17)
- Keys `macaron_cookie_i2v_{N}s`, end frame `macaron_cookie_i2v_fl_{N}s`. Real clips made with N = 4 (end frame) and 8 (both); the page itself only sent N = 10 (its length picker did not take in the click-through path).
- 3 credits per second on Pro (12 / 24 / 30 for 4 / 8 / 10 s). Ultra not seen.
- The app's default Flow video model since 2026-11-17 (Veo 3.1 Fast, Quality and Omni 1.1 leave on Dec 5). Compared on three real shots against Veo 3.1 Lite (and Fast on one): Omni 1.2 followed "in the first second" timing and reached the end frame; Lite lagged 1–2 s; Fast cut to a close-up and back mid-clip on the jersey shot.

## Editing a video (sniffed and tried 2026-12-24, not used by the app)
- **No "video as a reference"**: any video in the prompt box means "edit this video" (at least 3 s long, output as long as the input); a second one is marked unsupported.
- Upload: resumable `POST /upload/v1/flow/upload/video/<projectId>`, then the bytes to the same address with `?upload_id=`. The new media id is read with `as29s`.
- `jIps6` (captcha `VIDEO_GENERATION`): `[[[[null,"<videoId>",0,<lastFrame>,null,[],[<s>,<nanos>]],[null,null,[[["<prompt>"]]]],"macaron_cookie_edit",1,[null,null,null,null,"<uuid>","<uuid>"],null,null,null,[[null,"<imageId>"]]]],<clientContext>,["<uuid>",1]]`; last frame counted at 30 fps. Answer: credits `d[1]`, media id `d[3][0][0]`, polled like any clip. 9 credits for a 3 s clip.
- `MZZa6b` (pictures as ingredients): `[[[[null,null,[[["<prompt>"]]]],[[null,"<imageId>"]],"macaron_cookie_r2v_8s",1,null,[null,null,null,null,"<uuid>","<uuid>"]]],<clientContext>,["<uuid>",1]]`. Seen, not sent.
- The first video upload of an account shows "Rights to use this video": the account holder answers it, never the tool.
