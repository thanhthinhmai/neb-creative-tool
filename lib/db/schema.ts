import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import type { OverlayStyle } from '../domain/captions';
import type { ClipQc, ClipVersion, FrameQc, FrameVersion, QcRounds, ShotMust } from '../social/clipQcTypes';
import type { ClipPost, TemplateShot } from '../social/templateTypes';
import type { EditHistoryEntry, EditState } from '../videoEdit/types';

/**
 * One row per brand/workspace — the switcher in the top-left of the sidebar.
 * Credits are held per brand, not per user, because an agency runs many brands
 * off one login and needs the spend separated.
 */
export const brands = pgTable('brands', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  /**
   * The brand's look for static ads: logo, colours and fonts (uploaded font
   * files), applied to a design when it asks for the brand kit.
   */
  kit: jsonb('kit').$type<{ logoUrl?: string | null; colors?: { primary?: string; secondary?: string; text?: string; card?: string }; fonts?: { headline?: { name: string; url: string } | null; body?: { name: string; url: string } | null } }>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Append-only credit ledger. Never store a balance as a mutable column —
 * a balance is a projection of this table, and a lost update here is a
 * customer generating video you never charged for.
 *
 * `delta` is negative for spend, positive for grants/refunds.
 * A `hold` is written when a run is confirmed and reconciled when it finishes,
 * so a crashed run cannot silently consume the allowance.
 */
export const creditLedger = pgTable(
  'credit_ledger',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'cascade' }),
    delta: doublePrecision('delta').notNull(),
    kind: text('kind').$type<'grant' | 'hold' | 'settle' | 'release' | 'spend'>().notNull(),
    reason: text('reason').notNull(),
    runId: uuid('run_id'),
    segmentId: uuid('segment_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('credit_ledger_brand_idx').on(t.brandId, t.createdAt)],
);

/** Product / style / character / explainer reference images, max 3 per kind. */
export const references = pgTable(
  'references',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<'product' | 'style' | 'character' | 'explainer'>().notNull(),
    url: text('url').notNull(),
    label: text('label'),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('references_brand_kind_idx').on(t.brandId, t.kind)],
);

export const runs = pgTable(
  'runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),

    // ── Wizard inputs, all locked before the estimate is shown ──
    script: text('script').notNull(),
    characterStyleId: text('character_style_id').notNull(),
    explainerOverride: text('explainer_override').notNull().default('auto'),
    voiceId: text('voice_id').notNull(),
    speed: doublePrecision('speed').notNull().default(1.1),
    brief: text('brief'),
    aspectRatio: text('aspect_ratio').$type<'9:16' | '1:1' | '16:9'>().notNull().default('9:16'),
    referenceIds: jsonb('reference_ids').$type<string[]>().notNull().default([]),
    /**
     * Which image model draws this run's frames: null = the environment's
     * default (IMAGE_PROVIDER), else "vendor" or "vendor:model" ('openai',
     * 'chatgpt', 'flow:Nano Banana 3') — see lib/providers/catalog.ts.
     * Per run, so two models can be compared on the same brief.
     */
    imageProvider: text('image_provider'),
    /**
     * The image model that actually drew this run's frames, as the provider
     * names itself ("openai:gpt-image-2.5-sunburst"). Written when the images
     * stage starts, because the environment's default can change afterwards —
     * read later, it would name a model this run never used. Null on runs made
     * before it was recorded.
     */
    imageModel: text('image_model'),
    /**
     * Which video model animates this run's clips, picked in the wizard as
     * the image model is: null = the environment's default (VIDEO_PROVIDER),
     * else "vendor" or "vendor:model" ("flow:Veo 3.1 - Fast", "grok") — see
     * lib/providers/catalog.ts.
     */
    videoProvider: text('video_provider'),
    /** The video model that actually made the clips, recorded as imageModel is. */
    videoModel: text('video_model'),

    mode: text('mode').$type<'full_auto' | 'review_prompts'>().notNull().default('full_auto'),
    /** How fast the ad cuts (lib/domain/segmenter.ts Pace): calm, normal or fast. */
    pace: text('pace').$type<'calm' | 'normal' | 'fast'>().notNull().default('calm'),
    status: text('status').notNull().default('draft'),

    /** The estimate the user actually confirmed. Kept for dispute resolution. */
    estimate: jsonb('estimate').$type<{ lines: unknown[]; total: number } | null>(),
    /**
     * Measured USD cost of the planning call, from its `usage` block. Stored
     * because settlement may happen in a later invocation than planning (a
     * review_prompts run is pushed on afterwards), and an LLM call is the one
     * cost that cannot be recomputed from what the run produced.
     */
    plannerUsd: doublePrecision('planner_usd'),
    /** What the vendors actually billed for this run, in the estimate's units (estimate.total), written whenever it settles — billing on or off. */
    actualUsd: doublePrecision('actual_usd'),
    /** Per-stage progress, shaped for the run screen. */
    stages: jsonb('stages').$type<Record<string, unknown>>().notNull().default({}),

    // ── Produced by the voiceover stage; the source of truth for timing ──
    audioUrl: text('audio_url'),
    audioSeconds: doublePrecision('audio_seconds'),
    words: jsonb('words').$type<{ word: string; start: number; end: number }[]>(),
    /**
     * What is said in the run's sound, as heard (speech-to-text). A Social
     * clone keeps the reference's own sound, whose words were never written
     * down: a copied voice still naming the reference's product went unseen.
     * Kept apart from `words`, which the render turns into captions.
     */
    /** A voiced clone's lines as read and placed (lib/voice/speak.ts), so one line can be re-read. */
    voiceLines: jsonb('voice_lines').$type<{ start: number; end: number; ref: string; text: string; at: number; seconds: number; tempo: number }[]>(),
    /** The catalogue voice that read them. */
    voiceLinesVoiceId: text('voice_lines_voice_id'),
    soundTranscript: jsonb('sound_transcript').$type<{ text: string; words: { word: string; start: number; end: number }[]; at: string }>(),

    error: text('error'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    /** The signed-in user who made it (app_users.id); null = before this was recorded. Members delete only their own. */
    createdBy: uuid('created_by'),
    /** Secret token of its review link (/share/video/<token>); null = not shared. */
    shareToken: text('share_token'),
    /** The last reviewer's answer on the review link. */
    review: jsonb('review').$type<{ status: 'approved' | 'changes'; comment: string; by: string; at: string } | null>(),
    /** A/B hook test: runs made from one video with different openings share this id (the original's run id). */
    variantGroup: uuid('variant_group'),
    /** Its letter in the test: A (the original), B, C… */
    variantLabel: text('variant_label'),
    /** The opening it tests, as written (on-screen text / first line). */
    variantHook: text('variant_hook'),
    /** Made as one of a batch (video_batches.id). */
    batchId: uuid('batch_id'),
    /** The whole-run QC rounds (all frames, all clips, speed) and the auto-fix state (lib/queue/autoFix.ts). */
    qcRounds: jsonb('qc_rounds').$type<QcRounds | null>(),
    /** The library folder it is filed in (folders.id); null = none. A folder deleted leaves its videos unfiled. */
    folderId: uuid('folder_id').references((): AnyPgColumn => folders.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('runs_brand_idx').on(t.brandId, t.createdAt), index('runs_folder_idx').on(t.folderId)],
);

/** Library folders (/folders): a name per brand; videos are filed in one each (runs.folder_id). */
export const folders = pgTable(
  'folders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('folders_brand_idx').on(t.brandId, t.name)],
);

/**
 * Social channels of the brand (/channels): our own, to see how what we post
 * does, and competitors', to find their outliers worth cloning. Read with
 * yt-dlp, never signed in (lib/channels); Instagram and Facebook usually need
 * a sign-in to list, so their videos are added by link and counted by hand.
 */
export const channels = pgTable(
  'channels',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'cascade' }),
    /** 'tiktok' | 'youtube' | 'instagram' | 'facebook' */
    platform: text('platform').notNull(),
    /** 'own' | 'competitor' */
    kind: text('kind').notNull(),
    /** The profile link, normalized (lib/channels/platform.ts): one row per channel per brand. */
    url: text('url').notNull(),
    handle: text('handle').notNull(),
    /** The name shown; the platform's when null (filled by a scan, kept once renamed). */
    name: text('name'),
    note: text('note'),
    followerCount: bigint('follower_count', { mode: 'number' }),
    /** Median views of its latest videos: what "×N median" is measured against. */
    medianViews: bigint('median_views', { mode: 'number' }),
    lastScanAt: timestamp('last_scan_at', { withTimezone: true }),
    /** Why the last scan failed (shown on the card); null after a good one. */
    lastScanError: text('last_scan_error'),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('channels_brand_url_uidx').on(t.brandId, t.url), index('channels_brand_idx').on(t.brandId)],
);

/** A video on a channel, read by a scan or added by link; run_id = the app video it is (Mark as published…). */
export const channelVideos = pgTable(
  'channel_videos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    /** The platform's video id (the link itself when none can be read from it). */
    platformId: text('platform_id').notNull(),
    url: text('url').notNull(),
    title: text('title').notNull().default(''),
    durationS: real('duration_s'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    thumbnailUrl: text('thumbnail_url'),
    runId: uuid('run_id').references(() => runs.id, { onDelete: 'set null' }),
    views: bigint('views', { mode: 'number' }),
    likes: bigint('likes', { mode: 'number' }),
    comments: bigint('comments', { mode: 'number' }),
    /** Views ÷ the channel's median views. */
    score: real('score'),
    outlier: boolean('outlier').notNull().default(false),
    /** 'scan' | 'manual' */
    source: text('source').notNull().default('scan'),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('channel_videos_channel_platform_uidx').on(t.channelId, t.platformId),
    index('channel_videos_channel_idx').on(t.channelId),
    index('channel_videos_run_idx').on(t.runId),
  ],
);

/** A video's numbers over time: one row per video per day (today's is updated, not added to). */
export const channelVideoStats = pgTable(
  'channel_video_stats',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    videoId: uuid('video_id')
      .notNull()
      .references(() => channelVideos.id, { onDelete: 'cascade' }),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    views: bigint('views', { mode: 'number' }),
    likes: bigint('likes', { mode: 'number' }),
    comments: bigint('comments', { mode: 'number' }),
  },
  (t) => [index('channel_video_stats_video_at_idx').on(t.videoId, t.at)],
);

/**
 * Who manages one of our channels (lib/channels/access.ts): a member sees in
 * the library the videos tagged to the channels they manage (and their own),
 * and on /channels only those of our channels. Set by the owner.
 */
export const channelManagers = pgTable(
  'channel_managers',
  {
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references((): AnyPgColumn => appUsers.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.userId] }), index('channel_managers_user_idx').on(t.userId)],
);

/**
 * A video meant for one of our channels (lib/channels/targets.ts): one row per
 * (video, channel). Tagged at creation on the project (project_id; run_id is
 * filled when the project becomes a run) or later on the run. Carries what
 * posting will need (caption, hashtags, planned time) and whether it went out:
 * 'planned' → 'published' when a post on that channel is linked to the run
 * (channel_video_id), back to 'planned' when it is unlinked; 'skipped' by hand.
 */
export const videoTargets = pgTable(
  'video_targets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'cascade' }),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    runId: uuid('run_id').references(() => runs.id, { onDelete: 'cascade' }),
    /** The Social project it was tagged on before it had a run; a project deleted leaves the run's tag (set null). */
    projectId: uuid('project_id').references((): AnyPgColumn => socialProjects.id, { onDelete: 'set null' }),
    caption: text('caption'),
    /** As typed, e.g. "#summer #linen" (normalized: one space between tags, each with its #). */
    hashtags: text('hashtags'),
    plannedAt: timestamp('planned_at', { withTimezone: true }),
    /** 'planned' | 'published' | 'skipped' */
    status: text('status').$type<'planned' | 'published' | 'skipped'>().notNull().default('planned'),
    /** The post on the channel that it is, once linked (Mark as published / Mark as posted). */
    channelVideoId: uuid('channel_video_id').references(() => channelVideos.id, { onDelete: 'set null' }),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('video_targets_run_channel_uidx').on(t.runId, t.channelId).where(sql`run_id is not null`),
    uniqueIndex('video_targets_project_channel_uidx').on(t.projectId, t.channelId).where(sql`project_id is not null`),
    index('video_targets_channel_idx').on(t.channelId, t.status),
    index('video_targets_brand_planned_idx').on(t.brandId, t.plannedAt),
  ],
);

/**
 * A guess that a post found by a scan of one of our channels is an app video
 * tagged to that channel (lib/channels/suggest.ts, scored by lib/channels/match.ts):
 * "Suggested: <video> [Confirm] [Not this]" on the channel page. Confirm links the
 * post (the tag becomes published) and the post's other guesses go; Not this keeps
 * the row as 'dismissed' so the same pair is never suggested again.
 */
export const postSuggestions = pgTable(
  'post_suggestions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channelVideoId: uuid('channel_video_id')
      .notNull()
      .references(() => channelVideos.id, { onDelete: 'cascade' }),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    targetId: uuid('target_id').references(() => videoTargets.id, { onDelete: 'set null' }),
    /** 0–1: planned time near the post's date, length near the export's, words in common. */
    score: real('score').notNull(),
    /** Why, in words ("posted 1 day after its planned time", …). */
    reasons: jsonb('reasons').$type<string[]>().notNull().default([]),
    /** 'open' | 'dismissed' */
    status: text('status').$type<'open' | 'dismissed'>().notNull().default('open'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('post_suggestions_video_run_uidx').on(t.channelVideoId, t.runId),
    index('post_suggestions_run_idx').on(t.runId),
  ],
);

/**
 * Channel notices already sent (lib/channels/notices.ts), one row per key, so
 * each goes out once: "ready:<target id>", "outlier:<channel video id>",
 * "digest:<brand id>:<day>". Claimed by insert before sending (the app and the
 * worker never both send it).
 */
export const channelNotices = pgTable('channel_notices', {
  key: text('key').primaryKey(),
  sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * A character whose identity must survive across every shot in a run.
 * `identityFrameUrl` is the whole consistency mechanism: a single good frame,
 * fed back as a reference image. No embeddings, no fine-tuning.
 */
export const characters = pgTable(
  'characters',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    key: text('key').notNull(), // e.g. "main-woman"
    description: text('description').notNull(),
    identityFrameUrl: text('identity_frame_url'),
  },
  (t) => [index('characters_run_idx').on(t.runId)],
);

export const segments = pgTable(
  'segments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    index: integer('index').notNull(),
    key: text('key').notNull(), // "body-7"
    role: text('role').$type<'hook' | 'body' | 'cta'>().notNull(),
    shotType: text('shot_type').$type<'character' | 'explainer'>().notNull(),

    // Timing — written once by the segmenter, never updated.
    startS: doublePrecision('start_s').notNull(),
    endS: doublePrecision('end_s').notNull(),
    /**
     * Social: where this shot sits in the reference video (seconds), written
     * when the run is made. A clone that skips shots has its own timeline, so
     * startS/endS no longer point at the shot's stretch of the reference; the
     * measured clip checks compare against this window instead
     * (lib/social/clipQc.ts shotWindow). Null for an added scene, script ads
     * and runs made before it existed (they keep the old rule).
     */
    refStartS: doublePrecision('ref_start_s'),
    refEndS: doublePrecision('ref_end_s'),
    text: text('text').notNull(),

    styleId: text('style_id').notNull(),
    characterKey: text('character_key'),
    /** Segment key whose end frame seeds this segment's starter frame. */
    continuityRef: text('continuity_ref'),
    /**
     * Segment key of an earlier shot in the same place (Social: sameSetAs). Its
     * frame goes to the image model as the set to keep — background, surface,
     * props, light — so two shots on one table are drawn on one table.
     */
    setRef: text('set_ref'),
    productInShot: boolean('product_in_shot').notNull().default(false),
    /** The product itself is the subject: built from the real photo, not generated. */
    productHero: boolean('product_hero').notNull().default(false),
    /**
     * Where this segment's media came from.
     *   generated — the vendor made it, and billed us for it
     *   reference — built here from an uploaded photo: exact packaging, no cost
     * Settlement reads this, so a locally built shot is never charged for.
     */
    mediaSource: text('media_source').$type<'generated' | 'reference'>().notNull().default('generated'),
    productRefId: uuid('product_ref_id'),

    genLength: integer('gen_length').notNull(),
    /**
     * Seconds the vendor actually produced, which is what we are billed for.
     *
     * Not the same as genLength: vendors clamp. Seedance has a 4s floor, so a
     * 3s request comes back as 4s of generated video. Settling on genLength
     * charged for three and paid for four on every short segment.
     */
    generatedSeconds: doublePrecision('generated_seconds'),
    /**
     * The creative half of the prompt — subject, composition, action — with no
     * style words in it. This is what a human edits and what "Fix with AI"
     * rewrites. Kept separate so editing a prompt cannot mangle the style
     * fragment, and so a style change can be re-composed without an LLM call.
     */
    frameSubject: text('frame_subject').notNull().default(''),
    animationSubject: text('animation_subject').notNull().default(''),
    /** Composed: subject + character description + style fragment. Sent to the vendor. */
    framePrompt: text('frame_prompt').notNull().default(''),
    animationPrompt: text('animation_prompt').notNull().default(''),
    needsEndFrame: boolean('needs_end_frame').notNull().default(false),
    /**
     * The drawn end frame also goes to the video model (start + end). Off: the end frame is
     * only drawn to check the shot against the reference's last moment. Copied shots set it
     * from the analysis (useEndFrame: the product turns, a hand enters or leaves).
     */
    endFrameToVideo: boolean('end_frame_to_video').notNull().default(true),
    /**
     * What this shot must show to pass (lib/social/clipQcTypes.ts ShotMust), from the plan;
     * the frame and clip checks grade it item by item. Null: planned before it existed, or nothing stated.
     */
    must: jsonb('must').$type<ShotMust[]>(),
    /** On-screen text for this shot (Social). Burned in at render, shown on the canvas. */
    overlayText: text('overlay_text'),
    /** Where and how big the overlay sits, copied from the reference shot. Null = bottom, medium. */
    overlayStyle: jsonb('overlay_style').$type<OverlayStyle>(),
    /**
     * A copied shot whose reference camera does not move: the video model is
     * told so at the model level (camera_fixed), not only in the prompt. Null
     * on other shots, which follow their style's camera.
     */
    cameraFixed: boolean('camera_fixed'),
    /**
     * A copied shot (Social): the reference shot's first and last frames. The
     * image model redraws each with our product in it (refUrls), and the clip
     * is retimed to the shot's exact length rather than cut short, so the
     * motion ends where the reference's does.
     */
    sceneUrl: text('scene_url'),
    sceneEndUrl: text('scene_end_url'),
    /** How the end frame is redrawn when it differs from the start's (the product turned to its back); null = framePrompt. */
    endFramePrompt: text('end_frame_prompt'),
    /**
     * How a shot built from a real product photo moves (Social): push-in,
     * pull-out, pan-left, pan-right, pan-up, pan-down. Null = push-in.
     */
    photoMove: text('photo_move'),
    /**
     * Reference images for THIS shot, overriding the run's product references
     * (Social: a worn shot gets the front + patch photos, not all eight).
     */
    refUrls: jsonb('ref_urls').$type<string[]>(),
    /**
     * A Social shot drawn from a written prompt (SOCIAL_PIPELINE=prompt): its
     * prompts are used as written — no style fragment — and its clip is
     * retimed to the shot's exact length, as a copied shot's is.
     */
    fitToShot: boolean('fit_to_shot').notNull().default(false),
    /**
     * What is done to this shot's vendor clip before it is fitted to the shot
     * (a Social template's recipe): which stretch of it is used, a push-in, a
     * fade. Null = the whole clip, squeezed into the shot.
     */
    post: jsonb('post').$type<ClipPost>(),

    state: text('state').notNull().default('planned'),
    frameUrl: text('frame_url'),
    endFrameUrl: text('end_frame_url'),
    videoUrl: text('video_url'),
    /** The kind of the last failure (lib/domain/vendorErrors.ts): quota, rate_limited, content_policy… */
    errorCode: text('error_code'),
    qualityFlags: jsonb('quality_flags').$type<string[]>().notNull().default([]),
    /** The automatic check of the clip against its frame and the reference (lib/social/clipQc.ts); null = not checked. */
    /** The automatic check of the start/end frames against the reference frame and the product photos; null = not checked. */
    frameQc: jsonb('frame_qc').$type<FrameQc>(),
    /** Earlier frame versions (newest first), kept when a redraw, zoom or crop replaces them — so a good one can be put back. */
    frameHistory: jsonb('frame_history').$type<FrameVersion[]>().notNull().default([]),
    qc: jsonb('qc').$type<ClipQc>(),
    /**
     * The vendor's clip as it came (Veo's 8s), before fitClipToShot squeezed it
     * into the shot: what a clip edit (post: trim, push, fade) is cut from
     * again, without a new generation. Null for clips made before it was kept.
     */
    rawVideoUrl: text('raw_video_url'),
    /** Earlier clips (newest first), kept when a regeneration, edit or restore replaces them. */
    videoHistory: jsonb('video_history').$type<ClipVersion[]>().notNull().default([]),
    /** Every re-roll of this segment, for cost attribution and debugging. */
    attempts: integer('attempts').notNull().default(0),

    error: text('error'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('segments_run_idx').on(t.runId, t.index)],
);

/**
 * Flo — the chat agent.
 *
 * This is the ONE place in the product where a model is allowed to decide what
 * to do next, and it is deliberately fenced: Flo writes and researches, and
 * everything it produces is an editable document. It never touches the run
 * pipeline, never spends a run's budget, and never ships final copy — the
 * creator of the reference product was explicit that automating the script
 * itself "doesn't work that well", and this is the shape that concession takes.
 */
export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'cascade' }),
    title: text('title').notNull().default('New chat'),
    model: text('model').notNull().default('claude-opus-5-5'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('conversations_brand_idx').on(t.brandId, t.updatedAt)],
);

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    role: text('role').$type<'user' | 'assistant'>().notNull(),
    /** Anthropic content blocks, stored verbatim so the thread can be replayed. */
    content: jsonb('content').$type<unknown[]>().notNull(),
    /** The tool-activity chips shown above the reply, in the order they ran. */
    activity: jsonb('activity').$type<{ label: string; detail?: string }[]>().notNull().default([]),
    /** Skill invoked with this message, if any. */
    skill: text('skill'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('chat_messages_conversation_idx').on(t.conversationId, t.createdAt)],
);

/**
 * Everything Flo produces and everything it can read.
 *
 * `brand_brief` is the canonical brand document the /brand skill writes once
 * and every other skill reads — the grounding that stops the agent inventing
 * mechanisms and proof.
 */
export const documents = pgTable(
  'documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'cascade' }),
    conversationId: uuid('conversation_id').references(() => conversations.id, {
      onDelete: 'set null',
    }),
    kind: text('kind')
      .$type<'brand_brief' | 'document' | 'research' | 'image' | 'video'>()
      .notNull()
      .default('document'),
    title: text('title').notNull(),
    /** Markdown for text kinds; empty for media. */
    body: text('body').notNull().default(''),
    /** Set for image/video artifacts. */
    mediaUrl: text('media_url'),
    skill: text('skill'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('documents_brand_idx').on(t.brandId, t.kind, t.updatedAt)],
);

/**
 * Durable work queue for single-clip operations.
 *
 * Editor operations used to run inline in the HTTP handler, which is fine
 * against mocks and impossible against a real vendor: a Seedance generation
 * takes minutes and the request would time out with the credits already spent.
 * So the handler now charges, enqueues, and returns 202; this table is what the
 * worker claims, and it survives a deploy or a crash.
 *
 * `vendorCalls` exists for the refund rule: a job that dies before it ever
 * reached the vendor cost us nothing, so the charge goes back. Once a vendor
 * call has been made we have been billed, and it does not.
 */
export const jobs = pgTable(
  'jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'cascade' }),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<'regenerate_segment' | 'create_clip' | 'render_export'>().notNull(),
    segmentId: uuid('segment_id'),
    assetId: uuid('asset_id'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    status: text('status')
      .$type<'queued' | 'running' | 'done' | 'failed' | 'cancelled'>()
      .notNull()
      .default('queued'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(1),
    vendorCalls: integer('vendor_calls').notNull().default(0),
    chargedCredits: doublePrecision('charged_credits').notNull().default(0),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [index('jobs_status_idx').on(t.status, t.createdAt), index('jobs_run_idx').on(t.runId)],
);

/**
 * A generated clip that is not (yet) placed on the timeline.
 *
 * The editor's "New clip" tab produces these, and "Replace" swaps one into a
 * segment. Keeping them separate from `segments` is what makes the three
 * Generate tabs coherent: a segment owns a slot on the fixed timeline, an
 * asset owns none, and replacing is just pointing a slot at a different asset.
 */
export const clipAssets = pgTable(
  'clip_assets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    framePrompt: text('frame_prompt').notNull(),
    animationPrompt: text('animation_prompt').notNull(),
    styleId: text('style_id'),
    genLength: integer('gen_length').notNull(),
    frameUrl: text('frame_url'),
    videoUrl: text('video_url'),
    /** Frame borrowed from another clip to keep an identity consistent. */
    identityFrameUrl: text('identity_frame_url'),
    state: text('state').notNull().default('working'),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('clip_assets_run_idx').on(t.runId, t.createdAt)],
);

/**
 * The editor project produced by the "Building Editor" stage.
 * The timeline is just the segment list plus caption styling — there are no
 * cross-clip dependencies, which is exactly why any single clip can be
 * swapped without disturbing the rest.
 */
export const projects = pgTable(
  'projects',
  {
  id: uuid('id').primaryKey().defaultRandom(),
  runId: uuid('run_id')
    .notNull()
    .references(() => runs.id, { onDelete: 'cascade' }),
  captionStyle: jsonb('caption_style').$type<Record<string, unknown>>().notNull(),
  headline: jsonb('headline').$type<Record<string, unknown> | null>(),
  musicUrl: text('music_url'),
  /** Level of musicUrl under the run's own sound (0-1), ducked when the voice speaks (lib/render/render.ts). */
  musicVolume: doublePrecision('music_volume'),
  exportUrl: text('export_url'),
  /**
   * Playback speed of the whole ad, applied at render time on top of the 1x
   * timeline (lib/domain/playbackSpeed.ts). The timings stored everywhere else
   * stay at 1x, so the speed can be changed at any time without regenerating.
   */
  speed: doublePrecision('speed').notNull().default(1),
  /** The speed the current exportUrl was rendered at — to flag a stale export. */
  exportSpeed: doublePrecision('export_speed'),
  /**
   * When the render behind exportUrl started reading the run. A segment or
   * project edited after it means the file no longer shows the ad as it is,
   * and a download renders afresh first (GET /api/editor/:runId/export).
   */
  exportedAt: timestamp('exported_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  // One per run: two rows doubled the run's card in the library.
  (t) => [uniqueIndex('projects_run_uidx').on(t.runId)],
);

/**
 * A Social clone: a reference video broken into shots, the product photos it
 * will be rebuilt from, and the plan that maps one onto the other. Becomes an
 * ordinary run (runId) when created, so the editor, speed and export apply.
 */
type VoiceLineRow = { start: number; end: number; ref: string; text: string };
type TranscriptRow = { text: string; words: { word: string; start: number; end: number }[] };

export const socialProjects = pgTable('social_projects', {
  id: uuid('id').primaryKey().defaultRandom(),
  brandId: uuid('brand_id')
    .notNull()
    .references(() => brands.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  productName: text('product_name').notNull(),
  brief: text('brief'),
  aspectRatio: text('aspect_ratio').$type<'9:16' | '1:1' | '16:9'>().notNull().default('9:16'),
  referenceVideoUrl: text('reference_video_url').notNull(),
  /** The link the reference was downloaded from, when it came from a link (Instagram, TikTok…). */
  sourceUrl: text('source_url'),
  durationS: doublePrecision('duration_s').notNull(),
  /** [{ url, view, description }] — view as classified by the analysis. */
  photos: jsonb('photos').$type<unknown[]>().notNull().default([]),
  /** The reference video, shot by shot (lib/social/schema.ts ReferenceAnalysis). */
  analysis: jsonb('analysis').$type<Record<string, unknown> | null>(),
  /** The clone plan (lib/social/schema.ts ClonePlan), edited in the UI. */
  plan: jsonb('plan').$type<Record<string, unknown> | null>(),
  musicUrl: text('music_url'),
  /** The music's level under the voice (0-1) when it plays as a bed with ducking; the track alone when audioSource is 'music'. */
  musicVolume: doublePrecision('music_volume'),
  /**
   * What kind of ad the reference is turned into (social, ugc, vsl): the
   * user's choice, which sets defaults — the voice, its register.
   */
  adKind: text('ad_kind').$type<'social' | 'ugc' | 'vsl'>().notNull().default('social'),
  /** What the reference says (speech-to-text), with times; null = not written down or no sound. */
  referenceTranscript: jsonb('reference_transcript').$type<TranscriptRow>(),
  /** Its lines and ours in the same places (lib/voice/lines.ts), edited on the plan page. */
  voiceLines: jsonb('voice_lines').$type<VoiceLineRow[]>(),
  /** The catalogue voice that reads voiceLines (lib/domain/voices.ts). */
  voiceId: text('voice_id'),
  /**
   * The words on screen: the reference's on-screen text rewritten (Social),
   * captions following the voice word by word (UGC, VSL), or none.
   */
  textMode: text('text_mode').$type<'onscreen' | 'captions' | 'none'>().notNull().default('onscreen'),
  /** reference = the reference video's own audio; music = musicUrl; none = silent; voice = voiceLines read by voiceId. */
  audioSource: text('audio_source').$type<'reference' | 'music' | 'none' | 'voice'>().notNull().default('reference'),
  styleId: text('style_id').notNull().default('hyper-realism'),
  runId: uuid('run_id').references(() => runs.id, { onDelete: 'set null' }),
  /** Made from a template (socialTemplates): no analysis, the template's recipe is used. */
  templateId: uuid('template_id'),
  /** The library product it is for (/products), when it was picked there or has its link: facts corrected on the run can go back to it. */
  productId: uuid('product_id').references((): AnyPgColumn => products.id, { onDelete: 'set null' }),
  /**
   * What the user has confirmed about the product (a patch's side, an outline
   * or none, both sleeves…), one per line. The frame and clip checks take it
   * over what they read from small catalogue photos.
   */
  productFacts: text('product_facts'),
  /**
   * Who stands in for the reference's person in copied shots that show a face
   * (lib/social/build.ts TALENT_KEY): a description the run's talent portrait
   * is drawn from. Null = DEFAULT_TALENT.
   */
  talent: text('talent'),
  /** The signed-in user who made it (app_users.id); null = before this was recorded. */
  createdBy: uuid('created_by'),
  /** Made as one of a batch (video_batches.id). */
  batchId: uuid('batch_id'),
  status: text('status').notNull().default('draft'),
  error: text('error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * A finished Social clone kept as a recipe: the reference video and, per shot,
 * which moment of it the frame is copied from, the frame and motion
 * instructions, camera lock, on-screen text and the edit applied to the clip.
 * Used with new product photos, the instructions are adapted to that product
 * (lib/social/template.ts) and everything else is reused as it is.
 */
export const socialTemplates = pgTable('social_templates', {
  id: uuid('id').primaryKey().defaultRandom(),
  brandId: uuid('brand_id')
    .notNull()
    .references(() => brands.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description'),
  /** What kind of product it was made for and fits ("baseball jersey on a hanger"). */
  productKind: text('product_kind'),
  /** The product it was built with, as described then — the base the instructions are adapted from. */
  exampleProduct: text('example_product').notNull(),
  sourceProjectId: uuid('source_project_id'),
  sourceRunId: uuid('source_run_id'),
  referenceVideoUrl: text('reference_video_url').notNull(),
  sourceUrl: text('source_url'),
  durationS: doublePrecision('duration_s').notNull(),
  aspectRatio: text('aspect_ratio').$type<'9:16' | '1:1' | '16:9'>().notNull().default('9:16'),
  audioSource: text('audio_source').$type<'reference' | 'music' | 'none' | 'voice'>().notNull().default('reference'),
  musicUrl: text('music_url'),
  styleId: text('style_id').notNull().default('hyper-realism'),
  adKind: text('ad_kind').$type<'social' | 'ugc' | 'vsl'>().notNull().default('social'),
  referenceTranscript: jsonb('reference_transcript').$type<TranscriptRow>(),
  /** The example product's lines: rewritten for each new product from their `ref`. */
  voiceLines: jsonb('voice_lines').$type<VoiceLineRow[]>(),
  voiceId: text('voice_id'),
  /** A frame of the finished video, for the picker. */
  thumbnailUrl: text('thumbnail_url'),
  /** The finished video it was saved from, to preview. */
  previewUrl: text('preview_url'),
  shots: jsonb('shots').$type<TemplateShot[]>().notNull(),
  /** What every clone of this template must get right, for the frame and clip checks (each shot has its own too). */
  qcNotes: text('qc_notes'),
  /** How many videos were made from it. */
  uses: integer('uses').notNull().default(0),
  /**
   * The preview as the template was saved: previewUrl follows every later
   * export of the source video (lib/render/render.ts), the recipe does not.
   * Set once — from previewUrl at save time, or the first export after it.
   */
  previewFrozenUrl: text('preview_frozen_url'),
  /** The signed-in user who saved it (app_users.id); null = before this was recorded. */
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Saving a video as a template, done in the background (it makes several
 * model calls per shot): its state for the button that started it, so the
 * page can be left and the save is not started twice.
 */
export const templateSaves = pgTable(
  'template_saves',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').notNull(),
    name: text('name').notNull(),
    productKind: text('product_kind'),
    description: text('description'),
    status: text('status').$type<'working' | 'done' | 'failed'>().notNull().default('working'),
    templateId: uuid('template_id'),
    error: text('error'),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('template_saves_project_idx').on(t.projectId, t.createdAt)],
);

/**
 * Every export of a video, kept: a re-export no longer replaces the file it
 * had (projects.exportUrl points at the current one). Also the other formats
 * of the same video (4:5, 1:1, 16:9 next to its own 9:16), rendered from the
 * same clips (lib/render/render.ts: crop to fill, or a blurred fill when the
 * format is much wider than the clips).
 */
export const exportVersions = pgTable(
  'export_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    aspectRatio: text('aspect_ratio').notNull(),
    /** True for the video's own format (what projects.exportUrl shows), false for another format of it. */
    native: boolean('native').notNull().default(true),
    /** How the picture was fitted to a format other than its own: 'crop' (cover) or 'blur' (blurred fill behind the whole picture). */
    fit: text('fit').$type<'native' | 'crop' | 'blur'>().notNull().default('native'),
    durationS: doublePrecision('duration_s'),
    speed: doublePrecision('speed'),
    placeholders: integer('placeholders').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('export_versions_run_idx').on(t.runId, t.createdAt)],
);

/**
 * One template made for many products in one go (/create/batch): each product
 * becomes its own project and run, made one after another, each stopping at
 * its frame review like any other video.
 */
export const videoBatches = pgTable(
  'video_batches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** The template every product is made from; null for an import (each row its own reference video). */
    templateId: uuid('template_id'),
    /** template: one template, many products (/create/batch); import: a file of reference videos + products (/create/import). */
    kind: text('kind').$type<'template' | 'import'>().notNull().default('template'),
    /** [{ productName, link?, photos: [{url}], facts?, projectId?, status: queued|preparing|created|failed, error? }] */
    items: jsonb('items').$type<BatchItem[]>().notNull().default([]),
    options: jsonb('options').$type<Record<string, string | null>>().notNull().default({}),
    /** The estimate shown and confirmed before it started (per video × products). */
    estimateTotal: doublePrecision('estimate_total'),
    status: text('status').$type<'running' | 'done' | 'stopped'>().notNull().default('running'),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('video_batches_brand_idx').on(t.brandId, t.createdAt)],
);

export interface BatchItem {
  productName: string;
  link?: string | null;
  photos: { url: string }[];
  facts?: string | null;
  projectId?: string | null;
  status: 'queued' | 'preparing' | 'created' | 'failed';
  error?: string | null;
  /** Import only: the reference video this row clones (a post link). */
  videoLink?: string | null;
  /** Import only: photo links to download (when no product link gives them). */
  photoLinks?: string[];
  /** Import only: social / ugc / vsl, the video's own name, and notes for the writer. */
  adKind?: 'social' | 'ugc' | 'vsl' | null;
  name?: string | null;
  brief?: string | null;
  /** Import only: this row's image / video model (catalog ids); null = the import's own. */
  imageModel?: string | null;
  videoModel?: string | null;
  /** Import only: press Approve for the user as soon as it can be pressed (runs.qc_rounds.autoApprove); null = the import's own. */
  autoApprove?: boolean | null;
  /** Our channels (channels.id) the video is meant for: tagged on its project when it is made (video_targets). */
  channelIds?: string[];
}

/**
 * Worker processes that are alive: each writes its row every few seconds
 * (scripts/worker.ts), so the app can say when nothing is there to pick runs up.
 */
export const workers = pgTable('workers', {
  /** host:pid */
  id: text('id').primaryKey(),
  role: text('role').notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  beatAt: timestamp('beat_at', { withTimezone: true }).notNull().defaultNow(),
  /** What it is working on ("run <id>", "job <id>"), null when idle. */
  busyWith: text('busy_with'),
});

/**
 * A static (image) ad: a picture — for now a frame of a finished video,
 * already checked against the product — with its words laid over by code,
 * never drawn by the image model (it misspells). The layout is edited and
 * re-exported at will; each export is a PNG per size.
 */
export const staticAds = pgTable('static_ads', {
  id: uuid('id').primaryKey().defaultRandom(),
  brandId: uuid('brand_id')
    .notNull()
    .references(() => brands.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  /** The picture under the words. */
  imageUrl: text('image_url').notNull(),
  /** Where it came from: a video's shot (kept when the video is deleted). */
  sourceRunId: uuid('source_run_id'),
  sourceSegmentId: uuid('source_segment_id'),
  /**
   * overlay: words set on one picture (layout); composite: a reference ad's
   * concept rebuilt from the product's own photos (spec, lib/static/compose.ts).
   */
  kind: text('kind').$type<'overlay' | 'composite'>().notNull().default('overlay'),
  /** A composite's design: template, words, photos per slot, colours (lib/static/compose.ts CompositeSpec). */
  spec: jsonb('spec').$type<Record<string, unknown>>(),
  /** The reference ad it copies (its image, and the link it came from). */
  referenceUrl: text('reference_url'),
  referenceLink: text('reference_link'),
  /** The product: its page, name, what is true of it, and its photos. */
  product: jsonb('product').$type<{
    url?: string;
    title: string;
    facts: string;
    photos: string[];
    /**
     * A personalised product's example ("team BLADES, name JORDAN, number 17"):
     * used instead of the store photos' placeholders (YOUR TEAM / 00) in the
     * words and in scene photos.
     */
    example?: string;
    /** Scene photos made by an image model from the real ones (lib/static/scenes.ts), with their check. */
    scenes?: { url: string; prompt: string; from: number; qc: { ok: boolean; issues: string[] } | null }[];
  }>(),
  /** Every card of a carousel reference (its first is referenceUrl until another is picked). */
  referenceOptions: jsonb('reference_options').$type<string[]>(),
  /** Meta results imported from an Ads Manager export (lib/static/results.ts). */
  results: jsonb('results').$type<{ impressions?: number; clicks?: number; ctr?: number; spend?: number; results?: number; costPerResult?: number; adName: string; importedAt: string }>(),
  /** A reviewer's verdict from the share link: approved, or changes asked for. */
  review: jsonb('review').$type<{ status: 'approved' | 'changes'; comment: string; by: string; at: string }>(),
  /** The share link's secret (/share/<token>); null = not shared. */
  shareToken: text('share_token'),
  /** The design before the last redesign, to go back to. */
  previousSpec: jsonb('previous_spec').$type<Record<string, unknown>>(),
  /**
   * Earlier renders, newest first (lib/static/versions.ts): each one's design,
   * files, check and the review it had — so "which file was approved / ran"
   * has an answer, and an older version can be put back. Capped.
   */
  versions: jsonb('versions')
    .$type<
      {
        id: string;
        at: string;
        spec?: Record<string, unknown> | null;
        layout?: Record<string, unknown> | null;
        exports: Record<string, string>;
        qc?: Record<string, unknown> | null;
        review?: { status: 'approved' | 'changes'; comment: string; by: string; at: string } | null;
        note?: string;
      }[]
    >()
    .notNull()
    .default([]),
  /** The language its words are written in (en, vi …); null = English. */
  language: text('language'),
  /** The sizes it is rendered at (lib/static/compose.ts SIZES ids, or "custom:WxH"); null = the four Meta sizes. */
  sizes: jsonb('sizes').$type<string[]>(),
  /** The last check of the rendered ad (lib/static/qc.ts). */
  qc: jsonb('qc').$type<{
    /** error = the check itself could not run (Claude signed out, rate limited …): shown with "Check again". */
    verdict: 'pass' | 'warn' | 'fail' | 'error';
    issues: { severity: 'severe' | 'minor'; size?: string; note: string }[];
    checkedAt: string;
    error?: string;
  }>(),
  /** queued (a batch waits its turn); working while the reference is fetched and read; ready; failed (error). */
  status: text('status').notNull().default('ready'),
  error: text('error'),
  /** The words and the look (components/static/layout.ts StaticLayout). */
  layout: jsonb('layout').$type<Record<string, unknown>>().notNull().default({}),
  /** The last export, per size: { '1:1': url, '4:5': url, '9:16': url }. */
  exports: jsonb('exports').$type<Record<string, string>>().notNull().default({}),
  exportedAt: timestamp('exported_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Reference ads kept to clone again — a swipe file. With a design attached
 * (saved from a finished clone), a clone keeps that design and only fits the
 * new product's words and photos into it.
 */
export const staticReferences = pgTable('static_references', {
  id: uuid('id').primaryKey().defaultRandom(),
  brandId: uuid('brand_id')
    .notNull()
    .references(() => brands.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  imageUrl: text('image_url').notNull(),
  link: text('link'),
  note: text('note'),
  /** What kind of product it suits ("book nook kit", "jersey flat lay"): warned about when a very different one is cloned. */
  productKind: text('product_kind'),
  /** A proven design (CompositeSpec) to reuse as it is; null = a plain reference, designed afresh each time. */
  spec: jsonb('spec').$type<Record<string, unknown>>(),
  /** The ad it was saved from, when it was. */
  fromAdId: uuid('from_ad_id'),
  uses: integer('uses').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * People who can sign in to this app (lib/auth). The first one is the owner,
 * made on the first visit to /login. Passwords: scrypt with a salt of their
 * own, never stored as typed.
 */
export const appUsers = pgTable('app_users', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Kept lower-case: names are compared without case. */
  username: text('username').notNull().unique(),
  /** "scrypt$<N>$<salt b64>$<hash b64>" */
  passwordHash: text('password_hash').notNull(),
  /** owner: everything; member: the creative app, not Account / Settings. */
  role: text('role').$type<'owner' | 'member'>().notNull().default('member'),
  disabled: boolean('disabled').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
});

/** A signed-in browser. Only the SHA-256 of the cookie's token is kept, so the table alone signs no one in. */
export const appSessions = pgTable(
  'app_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tokenHash: text('token_hash').notNull().unique(),
    userId: uuid('user_id')
      .notNull()
      .references(() => appUsers.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    userAgent: text('user_agent'),
  },
  (t) => [index('app_sessions_user_idx').on(t.userId)],
);

/** Failed sign-ins, by "user:<name>" and "ip:<address>": five in 15 minutes locks that name or address for 15 minutes. */
export const appLoginFailures = pgTable(
  'app_login_failures',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: text('key').notNull(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('app_login_failures_key_idx').on(t.key, t.at)],
);

/**
 * API tokens for scripts and agents (Settings › API tokens). Sent as
 * "Authorization: Bearer ct_…"; only the SHA-256 is kept, the token itself is
 * shown once. A token acts as the user who made it, limited to `role`
 * (never more than that user's own role).
 */
export const apiTokens = pgTable(
  'api_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    /** The first characters ("ct_ab12cd"), shown so a token can be recognised. */
    prefix: text('prefix').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => appUsers.id, { onDelete: 'cascade' }),
    role: text('role').$type<'owner' | 'member'>().notNull().default('member'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    /** null = never ends. */
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    /** May call the paid operations (lib/api/paid.ts). Off: those answer 403. */
    canSpend: boolean('can_spend').notNull().default(false),
    /** At most this many paid calls per day (local day); null = no daily limit. */
    dailyPaidLimit: integer('daily_paid_limit'),
    /** Requests per minute; more answer 429. */
    rateLimit: integer('rate_limit').notNull().default(60),
    /** Addresses allowed to use it (IPs or CIDR ranges); empty = any. */
    allowIps: text('allow_ips').array().notNull().default([]),
    /** Telegram/webhook notice once a day when its paid calls pass this many; null = none. */
    alertPaidAt: integer('alert_paid_at'),
  },
  (t) => [index('api_tokens_user_idx').on(t.userId)],
);

/**
 * Every request made with an API token, as proxy.ts saw it: allowed through,
 * or stopped (no right to spend, daily limit, too fast, address not allowed).
 * The route's own answer is not known there, so "allowed" means let through.
 * Kept 30 days.
 */
export const apiTokenRequests = pgTable(
  'api_token_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tokenId: uuid('token_id')
      .notNull()
      .references(() => apiTokens.id, { onDelete: 'cascade' }),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    method: text('method').notNull(),
    path: text('path').notNull(),
    /** The documented paid operation ("/api/runs/{id}/approve"), or null for a call that spends nothing. */
    paid: text('paid'),
    outcome: text('outcome').$type<'allowed' | 'replay' | 'no-spend' | 'daily-limit' | 'rate-limit' | 'ip'>().notNull(),
    ip: text('ip'),
  },
  (t) => [index('api_token_requests_token_idx').on(t.tokenId, t.at)],
);

/**
 * Idempotency-Key bookkeeping for paid calls (lib/api/idempotency.ts): a retried
 * request with the same key replays the first answer instead of starting the
 * work again. Keyed by who sent it (`token:<id>` or a browser session id).
 * Rows older than 24 hours are dropped now and then.
 */
export const apiIdempotency = pgTable(
  'api_idempotency',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    owner: text('owner').notNull(),
    key: text('key').notNull(),
    method: text('method').notNull(),
    path: text('path').notNull(),
    /** SHA-256 of method, path and body. */
    requestHash: text('request_hash').notNull(),
    state: text('state').$type<'running' | 'done'>().notNull().default('running'),
    status: integer('status'),
    body: jsonb('body'),
    contentType: text('content_type'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('api_idempotency_owner_key_idx').on(t.owner, t.key), index('api_idempotency_created_idx').on(t.createdAt)],
);

/**
 * API webhooks (Settings › Webhooks, lib/webhooks): addresses told when work
 * finishes — a video's frames wait for review, its clips are made, it is
 * exported or failed, a static ad clone is ready — so an agent need not poll.
 * Each POST is signed with the endpoint's secret (HMAC-SHA256); the secret is
 * kept sealed by the vault (lib/accounts/vault.ts) and shown once.
 */
export const webhookEndpoints = pgTable('webhook_endpoints', {
  id: uuid('id').primaryKey().defaultRandom(),
  url: text('url').notNull(),
  description: text('description').notNull().default(''),
  /** Event types it gets (lib/webhooks WEBHOOK_EVENTS); `ping` always reaches it from "Send test". */
  events: jsonb('events').$type<string[]>().notNull().default([]),
  enabled: boolean('enabled').notNull().default(true),
  /** The signing secret, sealed (lib/accounts/vault.ts Sealed). Never sent back after it is made. */
  secret: jsonb('secret').$type<Record<string, unknown>>().notNull(),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Each try to deliver an event to an endpoint; the last 50 per endpoint are kept. */
export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    endpointId: uuid('endpoint_id')
      .notNull()
      .references(() => webhookEndpoints.id, { onDelete: 'cascade' }),
    /** The event's id (the payload's `id`, header X-CT-Delivery): the same on every retry. */
    eventId: uuid('event_id').notNull(),
    eventType: text('event_type').notNull(),
    /** 1 = first try, up to 4. */
    attempt: integer('attempt').notNull(),
    ok: boolean('ok').notNull(),
    statusCode: integer('status_code'),
    ms: integer('ms').notNull(),
    error: text('error'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('webhook_deliveries_endpoint_idx').on(t.endpointId, t.at)],
);

/**
 * An uploaded video edited by chat (Edit video page). The source file stays
 * as uploaded; `state` is the edit (lib/videoEdit/types.ts) and `history`
 * the states before each change, for undo. The run holds what the editor and
 * the render read (segments, audio, words), rebuilt from `state` after each
 * change (lib/videoEdit/build.ts); the conversation is the chat with the agent.
 */
export const editProjects = pgTable(
  'edit_projects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    runId: uuid('run_id').references(() => runs.id, { onDelete: 'set null' }),
    conversationId: uuid('conversation_id').references(() => conversations.id, { onDelete: 'set null' }),
    /** processing (upload being analysed) | ready | failed */
    status: text('status').notNull().default('processing'),
    error: text('error'),
    state: jsonb('state').$type<EditState | null>(),
    history: jsonb('history').$type<EditHistoryEntry[]>().notNull().default([]),
    /** The latest render of the current state (a preview, not an export version). */
    previewUrl: text('preview_url'),
    previewAt: timestamp('preview_at', { withTimezone: true }),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('edit_projects_brand_idx').on(t.brandId, t.updatedAt)],
);

/**
 * License keys for the desktop app (lib/license/*). Only the install that
 * issues them (the VPS, with LICENSE_SIGNING_KEY set) fills these tables; on
 * every other install they stay empty. One key per person: a computer
 * activates it, renews a signed lease every 15 minutes, and stops working
 * when the key is revoked or expires.
 */
export const licenses = pgTable('licenses', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** sha256 of the key; the key itself is shown once, when it is made. */
  keyHash: text('key_hash').notNull().unique(),
  /** The last characters ("…7F3K"), so a key can be recognised. */
  keyLast4: text('key_last4').notNull(),
  /** Who it is for ("An — design team"). */
  label: text('label').notNull(),
  note: text('note'),
  /** How many computers may use it at once. */
  maxDevices: integer('max_devices').notNull().default(1),
  /** null = never ends. */
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  /** Set = revoked: the next renewal is refused and the app locks. */
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** A computer that activated a key. Removed computers free their seat and are refused. */
export const licenseDevices = pgTable(
  'license_devices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    licenseId: uuid('license_id')
      .notNull()
      .references(() => licenses.id, { onDelete: 'cascade' }),
    /** sha256 of the computer's own id (MachineGuid / IOPlatformUUID), sent by the app. */
    deviceId: text('device_id').notNull(),
    deviceName: text('device_name'),
    os: text('os'),
    appVersion: text('app_version'),
    lastIp: text('last_ip'),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    /** Set = taken off the key ("Remove computer"): its seat is free and it is refused. */
    removedAt: timestamp('removed_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('license_devices_license_device_idx').on(t.licenseId, t.deviceId)],
);

/**
 * Schedules (/schedules, lib/schedules): jobs that run by themselves at set
 * times — scan channels, make a batch from a template, clone competitors' new
 * outliers. Every video made stops at its frame review, like any batch.
 */
export const schedules = pgTable(
  'schedules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    kind: text('kind').$type<ScheduleKind>().notNull(),
    enabled: boolean('enabled').notNull().default(true),
    /** When it runs (lib/schedules/when.ts). */
    timing: jsonb('timing').$type<ScheduleTiming>().notNull(),
    /** What it does, by kind (lib/schedules/types.ts). */
    config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
    /** Kept between runs: the next product in turn, the outliers already cloned. */
    state: jsonb('state').$type<Record<string, unknown>>().notNull().default({}),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }),
    lastRunAt: timestamp('last_run_at', { withTimezone: true }),
    /** Paused: it does not run by the clock before this (it stays on and comes back by itself). */
    pausedUntil: timestamp('paused_until', { withTimezone: true }),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('schedules_brand_idx').on(t.brandId), index('schedules_due_idx').on(t.enabled, t.nextRunAt)],
);

export type ScheduleKind = 'scan' | 'batch' | 'clone_outliers';

export interface ScheduleTiming {
  /** times: at these clock times on these days; every: every N hours. */
  mode: 'times' | 'every';
  /** "08:00", "20:30" (mode times). */
  times?: string[];
  /** 0 = Sunday … 6 = Saturday; empty = every day (mode times). */
  days?: number[];
  /** 1–24 (mode every). */
  everyHours?: number;
  /** IANA time zone the clock times are in, e.g. "Asia/Ho_Chi_Minh". */
  tz: string;
}

/** One run of a schedule: when, how it went, and the batch it started. */
export const scheduleRuns = pgTable(
  'schedule_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    scheduleId: uuid('schedule_id')
      .notNull()
      .references(() => schedules.id, { onDelete: 'cascade' }),
    /** clock: at its time; now: Run now; missed: late, the app was off at its time; picked: a person cloned an outlier it found. */
    trigger: text('trigger').$type<'clock' | 'now' | 'missed' | 'picked'>().notNull(),
    status: text('status').$type<'running' | 'ok' | 'failed' | 'skipped'>().notNull().default('running'),
    message: text('message'),
    batchId: uuid('batch_id'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [index('schedule_runs_schedule_idx').on(t.scheduleId, t.startedAt)],
);

/**
 * A competitor's outlier a clone schedule found, waiting for a person to pick
 * the product and clone it, or dismiss it (/schedules). Never offered twice
 * by the same schedule.
 */
export const scheduleProposals = pgTable(
  'schedule_proposals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    scheduleId: uuid('schedule_id')
      .notNull()
      .references(() => schedules.id, { onDelete: 'cascade' }),
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'cascade' }),
    channelVideoId: uuid('channel_video_id').references(() => channelVideos.id, { onDelete: 'set null' }),
    url: text('url').notNull(),
    title: text('title').notNull().default(''),
    handle: text('handle').notNull().default(''),
    platform: text('platform').notNull(),
    score: real('score'),
    views: bigint('views', { mode: 'number' }),
    thumbnailUrl: text('thumbnail_url'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    status: text('status').$type<'open' | 'cloned' | 'dismissed'>().notNull().default('open'),
    batchId: uuid('batch_id'),
    decidedBy: uuid('decided_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('schedule_proposals_schedule_url_uidx').on(t.scheduleId, t.url), index('schedule_proposals_brand_status_idx').on(t.brandId, t.status)],
);

/**
 * The brand's products, kept once and picked in schedules and in Batch
 * (/products): a name, its page (photos and facts are read from it), photos of
 * our own that go with the page's, facts the writer should know, and tags (a team, a holiday…) a clone schedule matches
 * against a competitor's video to pick the product it is cloned for.
 */
export const products = pgTable(
  'products',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'cascade' }),
    productName: text('product_name').notNull().default(''),
    link: text('link').notNull(),
    facts: text('facts').notNull().default(''),
    tags: text('tags').array().notNull().default([]),
    /** Added by a person ("/generated/….jpg"), used with the page's in every video for it. */
    photos: text('photos').array().notNull().default([]),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('products_brand_link_uidx').on(t.brandId, t.link), index('products_brand_idx').on(t.brandId)],
);

/**
 * Trends (/channels?tab=trends, lib/trends): words and #hashtags the brand
 * follows, searched on TikTok, Instagram and YouTube through ScrapeCreators;
 * the videos found, scored against the median of their search (views; likes on
 * Instagram, whose search gives no views); and what a person hid from the list.
 */
export const trendTerms = pgTable(
  'trend_terms',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'cascade' }),
    /** "serum review" or "#skincareroutine", lower case. */
    term: text('term').notNull(),
    /** Where it is searched: 'tiktok' | 'instagram' | 'youtube'; empty = all three. */
    platforms: text('platforms').array().notNull().default([]),
    lastScanAt: timestamp('last_scan_at', { withTimezone: true }),
    /** Why the last search failed, per platform when only some did; null after a good one. */
    lastScanError: text('last_scan_error'),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('trend_terms_brand_term_uidx').on(t.brandId, t.term)],
);

/** A video a keyword search found (one row per video per brand; the term that found it first). */
export const trendVideos = pgTable(
  'trend_videos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'cascade' }),
    termId: uuid('term_id')
      .notNull()
      .references(() => trendTerms.id, { onDelete: 'cascade' }),
    /** 'tiktok' | 'instagram' | 'youtube' */
    platform: text('platform').notNull(),
    platformId: text('platform_id').notNull(),
    url: text('url').notNull(),
    title: text('title').notNull().default(''),
    /** The account that posted it: "@handle", and its profile link (Watch this channel). */
    handle: text('handle').notNull().default(''),
    authorUrl: text('author_url'),
    authorFollowers: bigint('author_followers', { mode: 'number' }),
    durationS: real('duration_s'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    thumbnailUrl: text('thumbnail_url'),
    views: bigint('views', { mode: 'number' }),
    likes: bigint('likes', { mode: 'number' }),
    comments: bigint('comments', { mode: 'number' }),
    /** The sound it uses (TikTok music, Instagram audio): Sounds counts them. */
    soundId: text('sound_id'),
    soundTitle: text('sound_title'),
    /** Views (Instagram: likes) ÷ the median of its search on that platform. */
    score: real('score'),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('trend_videos_brand_platform_uidx').on(t.brandId, t.platform, t.platformId), index('trend_videos_term_idx').on(t.termId)],
);

/** What Claude saw on a rising video's cover (lib/trends/look.ts), by its link: is a product shown that we could remake it for. */
export const trendLooks = pgTable(
  'trend_looks',
  {
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    /** Its cover, kept here: the sites' own links expire within hours. null: it could not be read. */
    cover: text('cover'),
    /** 'copy' | 'no' */
    verdict: text('verdict').notNull(),
    /** What is shown ("jersey"), the name on it ("Los Angeles Dodgers"), and how ("on a hanger"). */
    product: text('product').notNull().default(''),
    name: text('name').notNull().default(''),
    format: text('format').notNull().default(''),
    lookedAt: timestamp('looked_at', { withTimezone: true }).notNull().defaultNow(),
    /** All of it seen before it is offered as ready to clone (lib/sales/watch.ts): 'ok' | 'bad' | 'failed' (could not be fetched). null: not yet. */
    watched: text('watched'),
    /** Why it is bad. */
    why: text('why').notNull().default(''),
    watchedAt: timestamp('watched_at', { withTimezone: true }),
    /** The video itself (/generated/…), kept while it is ready to clone: the clone then downloads nothing. */
    file: text('file'),
  },
  (t) => [primaryKey({ columns: [t.brandId, t.url] })],
);

/** A video or sound a person hid from Trends, by its link. */
export const trendHides = pgTable(
  'trend_hides',
  {
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    hiddenBy: uuid('hidden_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.brandId, t.url] })],
);

/**
 * Sales (/products?tab=sales, lib/sales): what sold, per product per day, to say
 * which product to make videos for. Only counts and money: never a customer.
 * A shop is one place we sell: a Shopify store read by its API, a
 * store or Etsy shop of the person's own order system, or a name typed for the CSV files imported from a marketplace (Etsy, TikTok Shop…).
 */
export const salesShops = pgTable(
  'sales_shops',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    brandId: uuid('brand_id')
      .notNull()
      .references(() => brands.id, { onDelete: 'cascade' }),
    source: text('source').$type<'shopify' | 'own' | 'csv'>().notNull(),
    /** "store.myshopify.com"; the own system's store code or "Etsy: <shop>"; or the name typed for a CSV ("Etsy"). */
    shop: text('shop').notNull(),
    currency: text('currency'),
    /** The full days read so far, first and last ("2026-12-21", the shop's time zone): a day with no row in between sold nothing. */
    firstDay: date('first_day'),
    lastDay: date('last_day'),
    /** The last good read; the last try, and why it failed (null = it did not). */
    syncedAt: timestamp('synced_at', { withTimezone: true }),
    triedAt: timestamp('tried_at', { withTimezone: true }),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('sales_shops_brand_shop_uidx').on(t.brandId, t.source, t.shop)],
);

/** A product as one shop sells it; productId joins the same product across shops through the library. */
export const salesItems = pgTable(
  'sales_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: uuid('shop_id')
      .notNull()
      .references(() => salesShops.id, { onDelete: 'cascade' }),
    /** The shop's own id; from a CSV its listing id, else its name. */
    externalId: text('external_id').notNull(),
    title: text('title').notNull(),
    link: text('link'),
    /** Its first photos at the shop (their addresses there), to know it by sight. */
    images: text('images').array().notNull().default([]),
    skus: text('skus').array().notNull().default([]),
    /** Units left; null = not known or not counted. */
    stock: integer('stock'),
    /** Cannot be bought now: no variant left, or taken off sale. */
    soldOut: boolean('sold_out').notNull().default(false),
    productId: uuid('product_id').references(() => products.id, { onDelete: 'set null' }),
    /** A person set productId (or cleared it): matching by link and SKU leaves it alone. */
    linkedByHand: boolean('linked_by_hand').notNull().default(false),
    /** "Not now": not suggested before this. */
    hiddenUntil: timestamp('hidden_until', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('sales_items_shop_external_uidx').on(t.shopId, t.externalId), index('sales_items_product_idx').on(t.productId)],
);

/** One product's sales on one day (the shop's time zone). */
export const salesDays = pgTable(
  'sales_days',
  {
    itemId: uuid('item_id')
      .notNull()
      .references(() => salesItems.id, { onDelete: 'cascade' }),
    day: date('day').notNull(),
    orders: integer('orders').notNull().default(0),
    /** Units ordered, and how many of them were refunded or removed since. */
    units: integer('units').notNull().default(0),
    refunded: integer('refunded').notNull().default(0),
    /** After discounts and refunds, in the shop's currency. */
    revenue: doublePrecision('revenue').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.itemId, t.day] })],
);

/**
 * Where the buyers of a product came from, per day (lib/sales/sources.ts): only the orders whose
 * landing link the order system tells, so fewer than salesDays. Nothing of the link is kept but these.
 */
export const salesSources = pgTable(
  'sales_sources',
  {
    itemId: uuid('item_id')
      .notNull()
      .references(() => salesItems.id, { onDelete: 'cascade' }),
    day: date('day').notNull(),
    /** A key of SOURCE_LABEL (lib/sales/sources.ts). */
    source: text('source').notNull(),
    /** The video whose product link was followed (the tag of its run); '' = none. */
    video: text('video').notNull().default(''),
    orders: integer('orders').notNull().default(0),
    /** Those where this is the first product of the order: summed, each order counts once. */
    firsts: integer('firsts').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.itemId, t.day, t.source, t.video] }), index('sales_sources_video_idx').on(t.video)],
);
