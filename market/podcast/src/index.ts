import { derive, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import type { PodcastDomainSnapshot } from "./model.ts";
import { type PodcastCtx, podcastStudio } from "./studio.ts";

export type {
  CompiledFeedArtifacts,
  EpisodeDraft,
  PodcastDomainSnapshot,
  PodcastHostSlotOwner,
  PodcastModel,
  PodcastPlaces,
  PodcastShow,
  PodcastSnapshot,
  PublishedEpisode,
  SttChunkInput,
  SttToken,
  Transcript,
  TranscriptChunk,
  TranscriptJob,
  TranscriptSeg,
} from "./model.ts";
export { types } from "./types.ts";

export const name = "podcast";

export const inject = {
  required: [...PAGE_SERVICES, "data", "files"],
  optional: ["svc.stt", "domain.services", "domain.events"],
} as const;

export const grants: Grants = {
  keys: { types: ["pod/show", "pod/episode", "space/hold", "form/entry"] },
  data: { read: ["pod/draft", "pod/kit"], write: ["pod/draft", "pod/kit"] },
  files: { write: ["audio/*", "image/*"] },
};

export function apply(ctx: PodcastCtx): void {
  const model = podcastStudio(ctx);
  ctx.provide("model.podcast", model);
  const studio = derive(
    [model.sources.studio],
    (snap): PodcastDomainSnapshot => ({
      loaded: snap.loaded,
      show: snap.show,
      drafts: snap.drafts,
      episodes: snap.episodes,
    }),
  );
  ctx.provide("domain.podcast", { studio });
}
