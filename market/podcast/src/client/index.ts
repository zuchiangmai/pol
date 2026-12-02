import { backTo, cell } from "@pol/app-kit";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { PodcastModel, PodcastPlaces } from "../model.ts";
import { type AudioInputInfo, createRecorder } from "./audio.ts";
import { createFace, type Work } from "./face.ts";
import { createNoise } from "./noise.ts";
import { PodcastPage } from "./page.tsx";
import { createPlayer } from "./player.ts";
import { type PodcastEventFace, PodcastRecap } from "./recap.tsx";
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
      createEventDraft: model.createEventDraft,
      recordExport: model.recordExport,
      saveShow: model.saveShow,
      saveSoundKit: model.saveSoundKit,
      storeAsset: model.storeAsset,
      ...(model.pickArchiveCover ? { pickArchiveCover: model.pickArchiveCover } : {}),
      ...(model.loadTapeQuotes ? { loadTapeQuotes: model.loadTapeQuotes } : {}),
      ...(model.startTranscript ? { startTranscript: model.startTranscript } : {}),
      ...(model.resumeTranscript ? { resumeTranscript: model.resumeTranscript } : {}),
      ...(model.cancelTranscript ? { cancelTranscript: model.cancelTranscript } : {}),
      ...(model.bookRoom ? { bookRoom: model.bookRoom } : {}),
      ...(model.cancelRoomBooking ? { cancelRoomBooking: model.cancelRoomBooking } : {}),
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
  void noise.fetchModel();
  const face = createFace(model, actions, { recorder, player, inputs, work, noise, backTo });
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
      transcribeEpisode: face.transcribeEpisode,
      resumeTranscript: face.resumeTranscript,
      cancelTranscript: face.cancelTranscript,
      ...(face.bookRoom ? { bookRoom: face.bookRoom } : {}),
      ...(face.cancelRoomBooking ? { cancelRoomBooking: face.cancelRoomBooking } : {}),
      exportTranscript: face.exportTranscript,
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
  const eventFace: PodcastEventFace = { hooks: { events: model.sources.events } };
  ctx.slots.inject("events.recap", () =>
    ctx.slots.register({ name: "events.recap", id: "podcast", order: 40, locale: "podcast", inject: () => eventFace }, PodcastRecap),
  );
}
