import { backTo, cell, unwrapOutcome } from "@pol/app-kit";
import { bindCommands, sayError } from "@pol/ui/helpers";
import type { Context } from "cordis";
import { chapterTimes } from "../edit.ts";
import type { AddedSound, DraftFields, Edit, EpisodeDraft, PodcastModel, PodcastPlaces, SttChunkInput } from "../model.ts";
import { type AudioInputInfo, alignOffsetMs, createRecorder, type DecodedSound, listInputs, resampleMono } from "./audio.ts";
import { copyText, readFileBytes, saveFile, saveTextFile } from "./browser.ts";
import { compressForStt, decodeSound, importSoundFile, isVideoFile } from "./media.ts";
import { createNoise } from "./noise.ts";
import { PodcastPage } from "./page.tsx";
import { createPlayer } from "./player.ts";
import { type PodcastEventFace, PodcastRecap } from "./recap.tsx";
import { fileOf, renderEpisode } from "./render.ts";
import { podcastStore } from "./store.ts";
import { type PodcastFace, stamp, type Work } from "./types.ts";

export const inject = ["slots", "model.podcast"];

const PLACES: { readonly [K in keyof PodcastPlaces]: { readonly kind: "list"; readonly scope: "root" } } = {
  "podcast.host": { kind: "list", scope: "root" },
};

function fileName(draft: EpisodeDraft, ext: string): string {
  const base = (draft.title || "episode")
    .replace(/[\\/:*?"<>|]+/g, " ")
    .trim()
    .slice(0, 60);
  return `${base || "episode"}.${ext}`;
}

function editPayload(id: string, edit: Edit) {
  switch (edit.op) {
    case "cut":
      return { id, op: edit.op, fromMs: edit.fromMs, toMs: edit.toMs };
    case "shorten":
      return { id, op: edit.op, spans: edit.spans };
    case "skipPauses":
      return { id, op: edit.op, keys: edit.keys };
    case "split":
    case "restore":
      return { id, op: edit.op, atMs: edit.atMs };
    case "move":
      return { id, op: edit.op, clip: edit.clip, to: edit.to };
    case "mute":
      return { id, op: edit.op, asset: edit.asset, fromMs: edit.fromMs, toMs: edit.toMs };
    case "unmute":
      return { id, op: edit.op, mute: edit.mute };
    case "muteTrack":
      return { id, op: edit.op, asset: edit.asset, muted: edit.muted };
    case "chapter":
      return { id, op: edit.op, atMs: edit.atMs, title: edit.title };
    case "renameChapter":
      return { id, op: edit.op, chapter: edit.chapter, title: edit.title };
    case "removeChapter":
      return { id, op: edit.op, chapter: edit.chapter };
    case "placeMusic":
      return { id, op: edit.op, asset: edit.asset, atMs: edit.atMs };
    case "fadeMusic":
      return { id, op: edit.op, music: edit.music, fadeInMs: edit.fadeInMs, fadeOutMs: edit.fadeOutMs };
    case "removeMusic":
      return { id, op: edit.op, music: edit.music };
    case "renameAsset":
      return { id, op: edit.op, asset: edit.asset, speaker: edit.speaker };
    case "removeAsset":
      return { id, op: edit.op, asset: edit.asset };
    case "correctTranscript":
      return { id, op: edit.op, segId: edit.segId, text: edit.text };
    case "ignoreTranscript":
    case "deleteTranscript":
    case "restoreTranscript":
      return { id, op: edit.op, segIds: edit.segIds };
    case "renameSpeaker":
      return { id, op: edit.op, speakerId: edit.speakerId, name: edit.name };
  }
}

function updatePayload(id: string, fields: DraftFields) {
  return {
    id,
    ...(fields.title !== undefined ? { title: fields.title } : {}),
    ...(fields.about !== undefined ? { about: fields.about } : {}),
    ...(fields.episodeNumber !== undefined ? { episodeNumber: fields.episodeNumber } : {}),
    ...(fields.cover === null ? { clearCover: true } : fields.cover ? { cover: fields.cover } : {}),
    ...(fields.export
      ? {
          exportFormat: fields.export.format,
          exportStereo: fields.export.stereo,
          exportLufs: fields.export.lufs,
          exportChapters: fields.export.chapters,
          exportTags: fields.export.tags,
        }
      : {}),
    ...(fields.sound ? { denoise: fields.sound.denoise } : {}),
    ...(fields.pauseRule ? { pauseMinMs: fields.pauseRule.minMs, pauseKeepMs: fields.pauseRule.keepMs } : {}),
  };
}

function localError(message: string): Error {
  const said = sayError("podcast", new Error(message));
  return said instanceof Error ? said : new Error(message);
}

export function apply(ctx: Context): void {
  const model: PodcastModel = ctx["model.podcast"];
  const cmds = bindCommands(model.commands, "podcast");
  const recorder = createRecorder();
  const noise = createNoise((cid) => model.readAsset(cid));
  const player = createPlayer((cid) => model.readAsset(cid), noise);
  const inputs = cell<readonly AudioInputInfo[]>([]);
  const work = cell<Work>({ kind: "", share: 0 });
  const exported = new Map<string, { bytes: Uint8Array; mime: string; ext: string }>();

  ctx.effect(
    () => () => {
      recorder.dispose();
      player.dispose();
      noise.dispose();
    },
    "podcast.media",
  );
  void noise.fetchModel();

  const voices = (draft: EpisodeDraft): string[] => draft.assets.filter((a) => a.kind === "voice").map((a) => a.cid);
  const soundOf =
    (draft: EpisodeDraft) =>
    async (cid: string): Promise<Uint8Array | undefined> => {
      const level = draft.sound?.denoise ?? "off";
      if (level !== "off" && voices(draft).includes(cid)) {
        const cleaned = await noise.cleaned(cid, level);
        if (cleaned) return cleaned;
      }
      return model.readAsset(cid);
    };
  const draftOf = (id: string): EpisodeDraft | undefined => model.sources.studio.getSnapshot().drafts.find((d) => d.id === id);
  const refreshPlayer = async (draftId: string): Promise<void> => {
    const d = draftOf(draftId);
    if (d) await player.refresh(d);
  };

  const face = (): PodcastFace => ({
    hooks: {
      studio: model.sources.studio,
      recorder: recorder.state,
      player: player.state,
      waves: player.waves,
      inputs,
      work,
      noise: noise.state,
    },
    createDraft: async () => (await unwrapOutcome(cmds.create({}))).id,
    setFields: async (draftId, fields) => {
      await unwrapOutcome(cmds.update(updatePayload(draftId, fields)));
    },
    edit: async (draftId, edit) => {
      await unwrapOutcome(cmds.edit(editPayload(draftId, edit)));
      await refreshPlayer(draftId);
    },
    undo: async (draftId) => {
      await unwrapOutcome(cmds.undo({ id: draftId }));
      await refreshPlayer(draftId);
    },
    redo: async (draftId) => {
      await unwrapOutcome(cmds.redo({ id: draftId }));
      await refreshPlayer(draftId);
    },
    bin: async (draftId) => {
      await unwrapOutcome(cmds.bin({ id: draftId }));
    },
    unbin: async (draftId) => {
      await unwrapOutcome(cmds.bin({ id: draftId, restore: true }));
    },
    deleteDraft: async (draftId) => {
      await unwrapOutcome(cmds.remove({ id: draftId }));
    },
    addFiles: async (draftId, files, as) => {
      if (files.length === 0) return;
      const firstIsVideo = isVideoFile(files[0] as File);
      work.set({ kind: firstIsVideo ? "extract" : "import", share: 0 });
      try {
        const sounds: AddedSound[] = [];
        let first: DecodedSound | undefined;
        for (const [i, file] of files.entries()) {
          const video = isVideoFile(file);
          const imported = await importSoundFile(file, (p) =>
            work.set({ kind: video ? "extract" : "import", share: (i + p) / (files.length + 1) }),
          );
          const alignShape: DecodedSound = {
            sampleRate: imported.sampleRate,
            samples: imported.alignSamples,
            durationMs: imported.durationMs,
            peaks: imported.peaks,
            cues: imported.cues,
          };
          let offsetMs = 0;
          if (as === "session") {
            if (first) offsetMs = alignOffsetMs(first, alignShape);
            else first = alignShape;
          }
          sounds.push({
            name: imported.name,
            source: "file",
            bytes: imported.bytes,
            mime: imported.mime,
            durationMs: imported.durationMs,
            peaks: imported.peaks,
            offsetMs,
            cues: imported.cues,
          });
          work.set({ kind: video ? "extract" : "import", share: (i + 1) / (files.length + 1) });
        }
        await unwrapOutcome(cmds.importAudio({ id: draftId, sounds, as }));
      } finally {
        work.set({ kind: "", share: 0 });
      }
      const d = draftOf(draftId);
      if (d) void player.prepare(d);
    },
    importTapeTake: async (draftId, takeKey) => {
      await unwrapOutcome(cmds.importTape({ id: draftId, takeKey }));
    },
    createEventDraft: async (event) => (await unwrapOutcome(cmds.createEventDraft({ event }))).id,
    backTo,
    addKitMusic: async (draftId, slot) => {
      const item = model.sources.studio.getSnapshot().soundKit[slot];
      if (!item) return;
      const bytes = await model.readAsset(item.cid);
      if (!bytes) throw localError("This music isn’t on this device.");
      const decoded = await decodeSound(bytes);
      await unwrapOutcome(
        cmds.importAudio({
          id: draftId,
          as: "music",
          sounds: [
            {
              name: item.label,
              source: "file",
              bytes,
              mime: item.mime,
              durationMs: decoded.durationMs,
              peaks: decoded.peaks,
              offsetMs: 0,
              cues: [],
            },
          ],
        }),
      );
    },
    refreshInputs: async () => {
      inputs.set(await listInputs());
    },
    startRecording: (deviceId) => recorder.start(deviceId),
    markRecording: () => recorder.mark(),
    stopRecording: async (draftId) => {
      const done = await recorder.stop();
      if (!done || done.bytes.byteLength === 0) return;
      const decoded = await decodeSound(done.bytes);
      await unwrapOutcome(
        cmds.importAudio({
          id: draftId,
          as: "pieces",
          sounds: [
            {
              name: "",
              source: "mic",
              bytes: done.bytes,
              mime: done.mime,
              durationMs: decoded.durationMs,
              peaks: decoded.peaks,
              offsetMs: 0,
              cues: done.marks.map((atMs) => ({ atMs, label: "" })),
            },
          ],
        }),
      );
      inputs.set(await listInputs());
    },
    play: (draft, fromMs) => player.play(draft, fromMs),
    pause: () => player.pause(),
    seek: (draft, ms) => player.seek(draft, ms),
    preparePlay: (draft) => player.prepare(draft),
    setDenoise: async (draft, level) => {
      await unwrapOutcome(cmds.update({ id: draft.id, denoise: level }));
      await noise.prepare(voices(draft), level);
    },
    prepareNoise: (draft) => noise.prepare(voices(draft), draft.sound?.denoise ?? "off"),
    exportEpisode: async (draft) => {
      player.pause();
      work.set({ kind: "export", share: 0 });
      try {
        const r = await renderEpisode(draft, soundOf(draft), (step, share) =>
          work.set({ kind: "export", share: step === "decode" ? share * 0.3 : step === "mix" ? 0.3 + share * 0.3 : 0.65 }),
        );
        const picture = draft.cover ?? model.sources.studio.getSnapshot().show?.cover ?? undefined;
        const coverBytes = picture ? await model.readAsset(picture.cid) : undefined;
        const cover = picture && coverBytes ? { bytes: coverBytes, mime: picture.mime } : undefined;
        const file = await fileOf(draft, r, draft.title.trim(), cover, (share) => work.set({ kind: "export", share: 0.65 + share * 0.35 }));
        exported.set(draft.id, file);
        await unwrapOutcome(
          cmds.recordExport({
            id: draft.id,
            at: Date.now(),
            format: draft.export.format,
            size: file.bytes.byteLength,
            durationMs: r.durationMs,
            lufsTenths: Math.round(r.lufs * 10),
            peakTenths: Math.round(r.peakDb * 10),
            chapters: draft.export.format === "m4a" ? 0 : r.chapters.length,
            from: draft.editedAt,
            bytes: file.bytes,
            mime: file.mime,
          }),
        );
      } finally {
        work.set({ kind: "", share: 0 });
      }
    },
    saveExport: async (draft) => {
      const kept = exported.get(draft.id);
      if (kept) return saveFile(fileName(draft, kept.ext), kept.bytes, kept.mime);
      const last = draft.lastExport;
      const bytes = last?.cid ? await model.readAsset(last.cid) : undefined;
      if (!last || !bytes) throw localError("This file wasn’t kept on this device. Export it again.");
      await saveFile(
        fileName(draft, last.format),
        bytes,
        last.format === "wav" ? "audio/wav" : last.format === "mp3" ? "audio/mpeg" : "audio/mp4",
      );
    },
    copyNotes: (draft, chapterWord) => {
      const lines = chapterTimes(draft)
        .filter((c) => c.atMs !== undefined)
        .map((c) => `${stamp(c.atMs ?? 0)} ${c.chapter.title || chapterWord}`);
      return copyText([draft.about.trim(), lines.join("\n")].filter(Boolean).join("\n\n"));
    },
    uploadImage: async (file) => {
      const { bytes, mime, name } = await readFileBytes(file);
      return unwrapOutcome(cmds.storeAsset({ bytes, mime, path: `covers/${name}` }));
    },
    ...(model.pickArchiveCover ? { pickArchiveCover: (cid, mime) => unwrapOutcome(cmds.pickArchiveCover({ cid, mime })) } : {}),
    ...(model.loadTapeQuotes ? { loadTapeQuotes: async (itemId) => (await unwrapOutcome(cmds.loadTapeQuotes({ itemId }))).quotes } : {}),
    saveShow: async (input) => {
      await unwrapOutcome(cmds.saveShow(input));
    },
    setKit: async (slot, file, kit) => {
      if (!file) {
        const { [slot]: _gone, ...rest } = kit;
        await unwrapOutcome(cmds.saveSoundKit(rest));
        return;
      }
      const { bytes, mime, name } = await readFileBytes(file);
      const decoded = await decodeSound(bytes);
      const stored = await unwrapOutcome(cmds.storeAsset({ bytes, mime, path: `kit/${slot}-${name}` }));
      await unwrapOutcome(
        cmds.saveSoundKit({
          ...kit,
          [slot]: {
            label: name.replace(/\.[^.]+$/, ""),
            cid: stored.cid,
            mime: stored.mime,
            size: stored.size,
            durationMs: decoded.durationMs,
          },
        }),
      );
    },
    transcribeEpisode: async (draft, lang) => {
      if (!model.startTranscript) throw localError("This city doesn’t have speech transcription.");
      work.set({ kind: "transcribe", share: 0 });
      try {
        const sttRate = 16_000;
        const activeSessions = draft.sessions.filter((s) => draft.assets.some((a) => a.kind === "voice" && a.session === s.id && !a.muted));
        if (activeSessions.length === 0) throw localError("Add or unmute a voice track to transcribe.");
        const readSound = soundOf(draft);
        const chunks: SttChunkInput[] = [];
        for (const [si, session] of activeSessions.entries()) {
          const tracks = draft.assets.filter((a) => a.kind === "voice" && a.session === session.id && !a.muted);
          const mix = new Float32Array(Math.max(1, Math.ceil((session.durationMs / 1000) * sttRate)));
          for (const [ti, asset] of tracks.entries()) {
            const bytes = await readSound(asset.cid);
            if (!bytes) throw localError("Some of this episode’s sound isn’t on this device.");
            const decoded = await decodeSound(bytes);
            const pcm16 = resampleMono(decoded.samples, decoded.sampleRate, sttRate);
            const off = Math.round((asset.offsetMs / 1000) * sttRate);
            for (let k = 0; k < pcm16.length; k++) {
              const at = off + k;
              if (at >= 0 && at < mix.length) mix[at] = (mix[at] ?? 0) + (pcm16[k] ?? 0);
            }
            const baseShare = si / activeSessions.length;
            work.set({ kind: "transcribe", share: baseShare + ((ti + 1) / tracks.length) * (0.45 / activeSessions.length) });
          }
          const sessionChunks = await compressForStt(mix, sttRate, session.id, {}, (p) => {
            const baseShare = si / activeSessions.length;
            work.set({ kind: "transcribe", share: baseShare + (0.45 + p * 0.5) / activeSessions.length });
          });
          chunks.push(...sessionChunks);
        }
        work.set({ kind: "transcribe", share: 0.98 });
        await unwrapOutcome(cmds.startTranscript({ id: draft.id, chunks, ...(lang ? { lang } : {}) }));
      } finally {
        work.set({ kind: "", share: 0 });
      }
    },
    resumeTranscript: async (draftId) => {
      await unwrapOutcome(cmds.resumeTranscript({ id: draftId }));
    },
    cancelTranscript: async (draftId) => {
      await unwrapOutcome(cmds.cancelTranscript({ id: draftId }));
    },
    ...(model.bookRoom ? { bookRoom: (input) => unwrapOutcome(cmds.bookRoom(input)) } : {}),
    ...(model.cancelRoomBooking
      ? {
          cancelRoomBooking: async (holdId) => {
            await unwrapOutcome(cmds.cancelRoomBooking({ holdId }));
          },
        }
      : {}),
    exportTranscript: async (draft, format, fallbackSpeaker) => {
      const sample = fallbackSpeaker("1");
      const prefix = sample.endsWith("1") ? sample.slice(0, -1) : `${sample} `;
      const out =
        format === "txt"
          ? await unwrapOutcome(cmds.exportTxt({ id: draft.id, speakerPrefix: prefix }))
          : format === "srt"
            ? await unwrapOutcome(cmds.exportSrt({ id: draft.id, speakerPrefix: prefix }))
            : await unwrapOutcome(cmds.exportVtt({ id: draft.id, speakerPrefix: prefix }));
      const mime =
        format === "vtt" ? "text/vtt;charset=utf-8" : format === "srt" ? "application/x-subrip;charset=utf-8" : "text/plain;charset=utf-8";
      await saveTextFile(fileName(draft, format), out.content, mime);
    },
  });

  const store = podcastStore();
  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: "podcast", locale: "podcast", store, inject: face, children: PLACES }, PodcastPage),
  );
  const eventFace: PodcastEventFace = { hooks: { events: model.sources.events } };
  ctx.slots.inject("events.recap", () =>
    ctx.slots.register({ name: "events.recap", id: "podcast", order: 40, locale: "podcast", inject: () => eventFace }, PodcastRecap),
  );
}
