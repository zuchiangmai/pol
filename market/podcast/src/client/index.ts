// Interface plugin for `@pol-market/podcast`: wires `model.podcast`, the
// microphone, the live player and rendering (face.ts) into `main` under the
// key "podcast". `podcast.host` is declared for `@pol-market/podcast-r2`; the
// editor does not draw it while publishing is not part of it.

import { cell } from "@pol/app-kit";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { PodcastModel, PodcastPlaces } from "../model.ts";
import { type AudioInputInfo, createRecorder } from "./audio.ts";
import { createFace, type Work } from "./face.ts";
import { createNoise } from "./noise.ts";
import { PodcastPage } from "./page.tsx";
import { createPlayer } from "./player.ts";
import { podcastStore } from "./store.ts";

export const inject = ["slots", "model.podcast"];

const PLACES: { readonly [K in keyof PodcastPlaces]: { readonly kind: "list"; readonly scope: "root" } } = {
  "podcast.host": { kind: "list", scope: "root" },
};

export function apply(ctx: Context): void {
  const model: PodcastModel = ctx["model.podcast"];
  const actions = withSaid(
    {
      createDraft: model.createDraft,
      setFields: model.setFields,
      edit: model.edit,
      undo: model.undo,
      redo: model.redo,
      bin: model.bin,
      unbin: model.unbin,
      deleteDraft: model.deleteDraft,
      addSounds: model.addSounds,
      importTapeTake: model.importTapeTake,
      recordExport: model.recordExport,
      saveShow: model.saveShow,
      saveSoundKit: model.saveSoundKit,
      storeAsset: model.storeAsset,
      ...(model.pickArchiveCover ? { pickArchiveCover: model.pickArchiveCover } : {}),
      ...(model.loadTapeQuotes ? { loadTapeQuotes: model.loadTapeQuotes } : {}),
    },
    "podcast",
  );
  const recorder = createRecorder();
  const noise = createNoise((cid) => model.readAsset(cid));
  const player = createPlayer((cid) => model.readAsset(cid), noise);
  const inputs = cell<readonly AudioInputInfo[]>([]);
  const work = cell<Work>({ kind: "", share: 0 });
  ctx.effect(
    () => () => {
      recorder.dispose();
      player.dispose();
      noise.dispose();
    },
    "podcast.media",
  );
  // The noise model comes down as soon as 播客 is on this device, so cleaning a track never waits for the network.
  void noise.fetchModel();
  const face = createFace(model, actions, { recorder, player, inputs, work, noise });
  const said = withSaid(
    {
      addFiles: face.addFiles,
      addKitMusic: face.addKitMusic,
      startRecording: face.startRecording,
      stopRecording: face.stopRecording,
      exportEpisode: face.exportEpisode,
      setDenoise: face.setDenoise,
      saveExport: face.saveExport,
      uploadImage: face.uploadImage,
      setKit: face.setKit,
    },
    "podcast",
  );
  const store = podcastStore();
  ctx.slots.inject("main", () =>
    ctx.slots.register(
      { name: "main", key: "podcast", locale: "podcast", store, inject: () => ({ ...face, ...said }), children: PLACES },
      PodcastPage,
    ),
  );
}
