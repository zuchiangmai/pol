// 播客 (`@pol-market/podcast`): local-first multitrack podcast recorder,
// non-destructive transcript and waveform editor, device-side `-16 LUFS`
// mastering studio, and Podcasting 2.0 multi-platform publisher.
//
// Object layer run inside an SES compartment: folds `pod/show`, `pod/episode`,
// and `tape/take` via pure projection units, keeps encrypted episode projects
// (`pod/draft`) and persistent sound templates (`pod/kit`) in `ctx.data`,
// connects optional `svc.stt`, `svc.ai`, `near`, and `garden`, and exposes
// `model.podcast` via `ctx.views.show("podcast", model)`.

import { type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { type PodcastCtx, podcastStudio } from "./studio.ts";

export type {
  ChapterItem,
  CompiledFeedArtifacts,
  EpisodeDraft,
  PodcastHostSlotOwner,
  PodcastModel,
  PodcastPlaces,
  PodcastShow,
  PodcastSnapshot,
  PublishedEpisode,
  TrackStem,
  TranscriptUnit,
} from "./model.ts";
export { types } from "./types.ts";

export const name = "podcast";

export const inject = {
  required: [...PAGE_SERVICES, "data", "files"],
  optional: ["svc.stt", "svc.ai", "near", "garden"],
} as const;

export const grants: Grants = {
  keys: { types: ["pod/show", "pod/episode"] },
  data: { read: ["pod/draft", "pod/kit"], write: ["pod/draft", "pod/kit"] },
  files: { write: ["audio/*", "image/*", "application/json", "text/vtt", "application/rss+xml"] },
  near: { topics: ["podcast.recorder"] },
};

export function apply(ctx: PodcastCtx): void {
  ctx.views.show("podcast", podcastStudio(ctx));
}
