import {
  type AppContext,
  cell,
  type Grants,
  local,
  PAGE_SERVICES,
  recordCodeMap,
  refusal,
  resolveRecordSlug,
  type Source,
  s,
} from "@pol/app-kit";
import { toHex, utf8 } from "@pol/zu";
import type { EpisodeDraft, PodcastDomainSnapshot } from "@pol-market/podcast";
import { podcastR2Commands } from "./commands.ts";
import { compileR2Bundle } from "./feed.ts";
import type { PodcastR2Model, R2BucketConfig, R2ConfigInput, R2PushInput, R2PushOutput, R2PushStatus, R2Transport } from "./model.ts";
import { encryptVaultBytes, pingPodcastIndex, putR2Object, signS3PutRequest } from "./s3-crypto.ts";

export type { PodcastR2Model, R2BucketConfig, R2ConfigInput, R2PushInput, R2PushOutput, R2PushStatus, R2Transport } from "./model.ts";
export { types } from "./types.ts";

export const name = "podcast-r2";

export const inject = {
  required: [...PAGE_SERVICES, "data", "random", "files"],
  optional: ["domain.podcast"],
} as const;

export const grants: Grants = {
  data: { read: ["pod-r2/config"], write: ["pod-r2/config"] },
};

type R2Ctx = AppContext<(typeof inject.required)[number], (typeof inject.optional)[number]>;

const ConfigSchema = s.object({
  endpoint: s.string(500),
  region: s.string(64),
  bucket: s.string(128),
  accessKeyId: s.string(200),
  secretAccessKey: s.string(300),
  publicBaseUrl: s.string(500),
  encryptVault: s.boolean(),
  vaultKeyHex: s.string(64),
  lastSyncedAt: s.optional(s.int()),
});

const ConfigStore = local("pod-r2/config", ConfigSchema);

function podcastSourceOf(raw: unknown): Source<PodcastDomainSnapshot> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const candidate = (raw as { studio?: unknown }).studio;
  if (
    candidate &&
    typeof candidate === "object" &&
    typeof (candidate as { getSnapshot?: unknown }).getSnapshot === "function" &&
    typeof (candidate as { subscribe?: unknown }).subscribe === "function"
  ) {
    return candidate as Source<PodcastDomainSnapshot>;
  }
  return undefined;
}

interface PodcastBarrier {
  readonly source: Source<PodcastDomainSnapshot>;
  awaitReady(signal?: AbortSignal): Promise<PodcastDomainSnapshot>;
  dispose(): void;
}

function createPodcastBarrier(
  studio: Source<PodcastDomainSnapshot>,
  onDispose: Set<() => void>,
  isDisposed: () => boolean,
): PodcastBarrier {
  let resolved = studio.getSnapshot().loaded || isDisposed();
  let stop: (() => void) | undefined;
  let disposeBarrier = (): void => {};
  const readyPromise = resolved
    ? Promise.resolve()
    : new Promise<void>((resolve) => {
        const done = (): void => {
          if (resolved) return;
          resolved = true;
          stop?.();
          stop = undefined;
          onDispose.delete(done);
          resolve();
        };
        disposeBarrier = done;
        onDispose.add(done);
        stop = studio.subscribe(() => {
          if (studio.getSnapshot().loaded) done();
        });
        if (studio.getSnapshot().loaded || isDisposed()) done();
      });

  return {
    source: studio,
    dispose: disposeBarrier,
    async awaitReady(signal?: AbortSignal): Promise<PodcastDomainSnapshot> {
      const current = studio.getSnapshot();
      if (current.loaded || resolved || signal?.aborted) return current;
      if (!signal) {
        await readyPromise;
        return studio.getSnapshot();
      }
      await new Promise<void>((resolve) => {
        const onAbort = (): void => {
          resolve();
        };
        signal.addEventListener("abort", onAbort, { once: true });
        void readyPromise.then(() => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        });
      });
      return studio.getSnapshot();
    },
  };
}

function audioExtension(mime: string, format?: string): string {
  if (format === "mp3" || mime.includes("mpeg")) return "mp3";
  if (format === "m4a" || mime.includes("mp4") || mime.includes("aac")) return "m4a";
  return "wav";
}

function audioMimeFromFormat(format?: string): string {
  if (format === "mp3") return "audio/mpeg";
  if (format === "m4a") return "audio/mp4";
  return "audio/wav";
}

export function apply(ctx: R2Ctx): void {
  const freshVaultKey = (): string => toHex(ctx.random.bytes(32));

  const emptyConfig = (): R2BucketConfig => ({
    endpoint: "",
    region: "auto",
    bucket: "podcast",
    accessKeyId: "",
    secretAccessKey: "",
    publicBaseUrl: "",
    encryptVault: true,
    vaultKeyHex: freshVaultKey(),
  });

  const configCell = cell<R2BucketConfig>(emptyConfig());
  const statusCell = cell<R2PushStatus>({ busy: false, step: "" });
  let transport: R2Transport | undefined;
  let disposed = false;
  const onDispose = new Set<() => void>();
  let barrier: PodcastBarrier | undefined;

  const ready = (async (): Promise<void> => {
    const list = await ConfigStore.list(ctx.data);
    if (disposed) return;
    const saved = list.find((item) => item.key === "primary")?.value;
    if (saved) {
      configCell.set(saved);
    } else {
      const init = emptyConfig();
      await ConfigStore.put(ctx.data, "primary", init);
      if (!disposed) configCell.set(init);
    }
  })();

  const settled = ready.catch(() => undefined);
  ctx.effect(() => () => {
    disposed = true;
    for (const fn of [...onDispose]) fn();
    onDispose.clear();
    return settled;
  });

  const readConfig = async (): Promise<R2BucketConfig> => {
    await ready;
    return configCell.getSnapshot();
  };

  const readPodcast = async (signal?: AbortSignal): Promise<PodcastDomainSnapshot | undefined> => {
    const src = podcastSourceOf(ctx["domain.podcast"]);
    if (!src) {
      barrier?.dispose();
      barrier = undefined;
      return undefined;
    }
    if (barrier?.source !== src) {
      barrier?.dispose();
      barrier = createPodcastBarrier(src, onDispose, () => disposed);
    }
    return barrier.awaitReady(signal);
  };

  const saveConfig = async (input: R2ConfigInput): Promise<R2BucketConfig> => {
    await ready;
    const endpoint = input.endpoint.trim().replace(/\/+$/, "");
    const bucket = input.bucket.trim();
    const publicBaseUrl = input.publicBaseUrl.trim().replace(/\/+$/, "");
    if (endpoint && !/^https?:\/\//i.test(endpoint)) {
      throw refusal("Enter an endpoint URL that starts with https://.");
    }
    if (publicBaseUrl && !/^https?:\/\//i.test(publicBaseUrl)) {
      throw refusal("Enter a public URL that starts with https://.");
    }
    const prev = configCell.getSnapshot();
    const next: R2BucketConfig = {
      endpoint: endpoint.slice(0, 500),
      region: input.region.trim().slice(0, 64) || "auto",
      bucket: bucket.slice(0, 128) || "podcast",
      accessKeyId: input.accessKeyId.trim().slice(0, 200),
      secretAccessKey: input.secretAccessKey.trim().slice(0, 300),
      publicBaseUrl: publicBaseUrl.slice(0, 500),
      encryptVault: input.encryptVault,
      vaultKeyHex: prev.vaultKeyHex.length === 64 ? prev.vaultKeyHex : freshVaultKey(),
      ...(prev.lastSyncedAt !== undefined ? { lastSyncedAt: prev.lastSyncedAt } : {}),
    };
    await ConfigStore.put(ctx.data, "primary", next);
    configCell.set(next);
    return next;
  };

  const markSynced = async (): Promise<number> => {
    await ready;
    const prev = configCell.getSnapshot();
    const now = ctx.clock.now();
    const next: R2BucketConfig = { ...prev, lastSyncedAt: now };
    await ConfigStore.put(ctx.data, "primary", next);
    configCell.set(next);
    return now;
  };

  const rotateVaultKey = async (): Promise<string> => {
    await ready;
    const prev = configCell.getSnapshot();
    const vaultKeyHex = freshVaultKey();
    const next: R2BucketConfig = { ...prev, vaultKeyHex };
    await ConfigStore.put(ctx.data, "primary", next);
    configCell.set(next);
    return vaultKeyHex;
  };

  const resolveTargetDraft = (pod: PodcastDomainSnapshot | undefined, draftId: string | undefined): EpisodeDraft | undefined => {
    if (!pod) return undefined;
    if (draftId !== undefined && draftId.trim() !== "") {
      const codes = recordCodeMap(pod.drafts.map((d) => d.id));
      return resolveRecordSlug(draftId.trim(), pod.drafts, (d) => d.id, undefined, codes);
    }
    return pod.drafts.find((d) => Boolean(d.lastExport?.cid)) ?? pod.drafts[0];
  };

  const push = async (input: R2PushInput = {}, signal?: AbortSignal): Promise<R2PushOutput> => {
    const cfg = await readConfig();
    if (!cfg.endpoint || !cfg.bucket || !cfg.accessKeyId || !cfg.secretAccessKey || !cfg.publicBaseUrl) {
      throw refusal("Fill in all R2 or S3 settings first.");
    }

    const pod = await readPodcast(signal);
    const draft = resolveTargetDraft(pod, input.draftId);
    if ((input.draftId && !draft && !input.audioBytes) || (!draft && !input.audioBytes)) {
      throw refusal("Choose or create an episode first.");
    }

    const dryRun = input.dryRun === true;
    const activeTransport = transport;
    if (!dryRun && !activeTransport) {
      throw Object.assign(refusal("Couldn’t create the feed."), { word: "none" });
    }

    const base = cfg.publicBaseUrl.replace(/\/+$/, "");
    const epId = draft?.id ?? input.draftId?.trim() ?? `ep-${ctx.clock.now()}`;
    const epNumber = input.episodeNumber ?? draft?.episodeNumber ?? 1;
    const slug = `ep-${epNumber || 1}-${epId}`;
    const audioMime = input.audioMime || audioMimeFromFormat(draft?.lastExport?.format);
    const ext = audioExtension(audioMime, draft?.lastExport?.format);
    const audioKey = `episodes/${slug}.${ext}`;
    const chaptersKey = `episodes/${slug}-chapters.json`;
    const vttKey = `episodes/${slug}.vtt`;
    const audioUrl = `${base}/${audioKey}`;
    const feedUrl = `${base}/feed.xml`;

    statusCell.set({ busy: true, step: "Mixing master…" });
    try {
      const audioBytes = input.audioBytes ?? (draft?.lastExport?.cid ? await ctx.files.read(draft.lastExport.cid) : undefined);
      if (!audioBytes || audioBytes.byteLength === 0) {
        throw refusal("Couldn’t create the feed.");
      }
      const durationSec = input.durationSec ?? Math.round((draft?.lastExport?.durationMs ?? 0) / 1000);
      const compiled = compileR2Bundle({
        baseUrl: base,
        show: pod?.show ?? null,
        episodes: pod?.episodes ?? [],
        ...(draft ? { draft } : {}),
        slug,
        audioKey,
        audioMime,
        audioSize: audioBytes.byteLength,
        durationSec,
        ...(input.title ? { title: input.title } : {}),
        nowMs: ctx.clock.now(),
      });
      const feedXml = input.feedXml ?? compiled.feedXml;
      const chaptersJson = input.chaptersJson ?? compiled.chaptersJson;
      const transcriptVtt = input.transcriptVtt ?? compiled.transcriptVtt;

      const uploads: { readonly objectKey: string; readonly contentType: string; readonly body: Uint8Array; readonly step: string }[] = [
        { objectKey: audioKey, contentType: audioMime, body: audioBytes, step: "Uploading episode audio…" },
        { objectKey: chaptersKey, contentType: "application/json", body: utf8(chaptersJson), step: "Uploading chapters and captions…" },
        { objectKey: vttKey, contentType: "text/vtt; charset=utf-8", body: utf8(transcriptVtt), step: "Uploading chapters and captions…" },
      ];

      let encryptedTracks = 0;
      if (cfg.encryptVault && draft && draft.assets.length > 0) {
        statusCell.set({ busy: true, step: "Encrypting multitrack master…" });
        for (const asset of draft.assets) {
          const rawBytes = await ctx.files.read(asset.cid);
          if (!rawBytes || rawBytes.byteLength === 0) continue;
          const cipher = await encryptVaultBytes(rawBytes, cfg.vaultKeyHex, undefined, (n) => ctx.random.bytes(n));
          uploads.push({
            objectKey: `vault/${draft.id}/${asset.id}.podv`,
            contentType: "application/octet-stream",
            body: cipher,
            step: "Encrypting multitrack master…",
          });
          encryptedTracks += 1;
        }
      }

      uploads.push({
        objectKey: "feed.xml",
        contentType: "application/rss+xml; charset=utf-8",
        body: utf8(feedXml),
        step: "Updating feed.xml…",
      });

      const objectKeys: string[] = [];
      for (const item of uploads) {
        statusCell.set({ busy: true, step: item.step });
        const nowMs = ctx.clock.now();
        if (dryRun) {
          await signS3PutRequest({
            config: cfg,
            objectKey: item.objectKey,
            contentType: item.contentType,
            body: item.body,
            nowMs,
          });
        } else if (activeTransport) {
          await putR2Object({
            config: cfg,
            objectKey: item.objectKey,
            contentType: item.contentType,
            body: item.body,
            nowMs,
            fetcher: activeTransport,
          });
        }
        objectKeys.push(item.objectKey);
      }

      if (!dryRun && activeTransport) {
        await pingPodcastIndex(feedUrl, activeTransport);
        await markSynced();
      }

      return { feedUrl, audioUrl, encryptedTracks, uploaded: !dryRun, objectKeys };
    } finally {
      statusCell.set({ busy: false, step: "" });
    }
  };

  const attachTransport = (next: R2Transport | undefined): (() => void) => {
    transport = next;
    return () => {
      if (transport === next) transport = undefined;
    };
  };

  const commands = podcastR2Commands({
    readConfig,
    podcastSummary: async (signal, wait = true) => {
      if (!wait) {
        const src = podcastSourceOf(ctx["domain.podcast"]);
        const snap = src?.getSnapshot();
        return { connected: snap !== undefined, draftCount: snap?.drafts.length ?? 0 };
      }
      const pod = await readPodcast(signal);
      return { connected: pod !== undefined, draftCount: pod?.drafts.length ?? 0 };
    },
    saveConfig,
    markSynced,
    rotateVaultKey,
    push,
  });

  const model: PodcastR2Model = {
    sources: { config: configCell, status: statusCell },
    commands,
    attachTransport,
  };

  ctx.provide("model.podcast-r2", model);
}
