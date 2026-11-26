// 播客 (`@pol-market/podcast`): records, cuts and exports an episode on this
// device. Object layer run inside an SES compartment: keeps drafts (`pod/draft`)
// and the show's sound kit (`pod/kit`) in `ctx.data`, reads the person's show
// (`pod/show`), published episodes (`pod/episode`) and recordings (`tape/take`)
// through projection units, uses the city's transcription (`svc.stt`) when
// there is one, and offers `model.podcast` through `ctx.views.show`.

import { type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { type PodcastCtx, podcastStudio } from "./studio.ts";

export type {
  CompiledFeedArtifacts,
  EpisodeDraft,
  PodcastHostSlotOwner,
  PodcastModel,
  PodcastPlaces,
  PodcastShow,
  PodcastSnapshot,
  PublishedEpisode,
} from "./model.ts";
export { types } from "./types.ts";

export const name = "podcast";

export const inject = {
  required: [...PAGE_SERVICES, "data", "files"],
  optional: ["svc.stt"],
} as const;

export const grants: Grants = {
  keys: { types: ["pod/show", "pod/episode"] },
  data: { read: ["pod/draft", "pod/kit"], write: ["pod/draft", "pod/kit"] },
  files: { write: ["audio/*", "image/*"] },
};

export function apply(ctx: PodcastCtx): void {
  ctx.views.show("podcast", podcastStudio(ctx));
}
