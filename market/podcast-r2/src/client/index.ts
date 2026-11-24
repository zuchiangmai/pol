// Interface plugin for `@pol-market/podcast-r2`: injects into `"podcast.host"`
// declared by `@pol-market/podcast`, driving pure WebCrypto S3/R2 `PUT`
// publishing (`feed.xml` + audio + chapters + `.vtt` + Podcast Index ping) and
// `4 MiB` chunked `AES-256-GCM` raw stem vault backups.

import { cell } from "@pol/app-kit";
import { withSaid } from "@pol/ui/helpers";
import { utf8 } from "@pol/zu";
import type { PodcastHostSlotOwner } from "@pol-market/podcast";
import type { Context } from "cordis";
import type { PodcastR2Model } from "../model.ts";
import { type R2Face, R2HostPanel, type R2PushStatus } from "./panel.tsx";
import { encryptVaultBytes, pingPodcastIndex, putR2Object } from "./s3-crypto.ts";

export const inject = ["slots", "model.podcast-r2"];

export interface R2ClientDeps {
  readonly fetcher?: typeof fetch;
  readonly copy?: (text: string) => Promise<boolean>;
}

export function createR2Face(model: PodcastR2Model, deps: R2ClientDeps = {}): R2Face {
  const actions = withSaid(
    {
      saveConfig: model.saveConfig,
      markSynced: model.markSynced,
      rotateVaultKey: model.rotateVaultKey,
    },
    "podcast-r2",
  );

  const statusCell = cell<R2PushStatus>({ busy: false, step: "" });

  const copy =
    deps.copy ??
    (async (text: string): Promise<boolean> => {
      try {
        await globalThis.navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    });

  const pushRaw = async (owner: PodcastHostSlotOwner): Promise<{ readonly feedUrl: string; readonly encryptedTracks: number }> => {
    const cfg = model.sources.config.getSnapshot();
    if (!cfg.endpoint || !cfg.bucket || !cfg.accessKeyId || !cfg.secretAccessKey || !cfg.publicBaseUrl) {
      throw new Error("请先填写完整的 R2 / S3 配置");
    }
    const draft = owner.activeDraft;
    if (!draft) {
      throw new Error("请先选择或新建单集");
    }

    const base = cfg.publicBaseUrl.replace(/\/+$/, "");
    const slug = `ep-${draft.episodeNumber || 1}-${draft.id}`;
    const audioKey = `episodes/${slug}.wav`;
    const chaptersKey = `episodes/${slug}-chapters.json`;
    const vttKey = `episodes/${slug}.vtt`;
    const audioUrl = `${base}/${audioKey}`;
    const feedUrl = `${base}/feed.xml`;

    statusCell.set({ busy: true, step: "合成母带…" });
    try {
      const master = await owner.renderMasterAudio();
      const artifacts = owner.compileForBaseUrl(base) ?? owner.compiled;
      if (!artifacts) throw new Error("未能生成订阅源内容");

      statusCell.set({ busy: true, step: "上传单集音频…" });
      await putR2Object({
        config: cfg,
        objectKey: audioKey,
        contentType: master.mime || "audio/wav",
        body: master.bytes,
        ...(deps.fetcher ? { fetcher: deps.fetcher } : {}),
      });

      statusCell.set({ busy: true, step: "上传章节与字幕…" });
      await putR2Object({
        config: cfg,
        objectKey: chaptersKey,
        contentType: "application/json",
        body: utf8(artifacts.chaptersJson),
        ...(deps.fetcher ? { fetcher: deps.fetcher } : {}),
      });
      await putR2Object({
        config: cfg,
        objectKey: vttKey,
        contentType: "text/vtt; charset=utf-8",
        body: utf8(artifacts.transcriptVtt),
        ...(deps.fetcher ? { fetcher: deps.fetcher } : {}),
      });

      let encryptedTracks = 0;
      if (cfg.encryptVault && draft.tracks.length > 0) {
        statusCell.set({ busy: true, step: "加密分轨母带…" });
        for (const track of draft.tracks) {
          const rawBytes = await owner.readStemBytes(track.cid);
          if (!rawBytes || rawBytes.byteLength === 0) continue;
          const cipher = await encryptVaultBytes(rawBytes, cfg.vaultKeyHex);
          await putR2Object({
            config: cfg,
            objectKey: `vault/${draft.id}/${track.id}.podv`,
            contentType: "application/octet-stream",
            body: cipher,
            ...(deps.fetcher ? { fetcher: deps.fetcher } : {}),
          });
          encryptedTracks += 1;
        }
      }

      statusCell.set({ busy: true, step: "更新 feed.xml…" });
      await putR2Object({
        config: cfg,
        objectKey: "feed.xml",
        contentType: "application/rss+xml; charset=utf-8",
        body: utf8(artifacts.feedXml),
        ...(deps.fetcher ? { fetcher: deps.fetcher } : {}),
      });

      await pingPodcastIndex(feedUrl, deps.fetcher);
      await owner.onExternalPublished({
        audioUrl,
        feedUrl,
        audioBytes: master.bytes,
        audioMime: master.mime,
        durationSec: master.durationSec,
      });
      await actions.markSynced();

      return { feedUrl, encryptedTracks };
    } finally {
      statusCell.set({ busy: false, step: "" });
    }
  };

  const pushWrapped = withSaid({ pushToR2: pushRaw }, "podcast-r2");

  return {
    hooks: {
      config: model.sources.config,
      status: statusCell,
    },
    saveConfig: actions.saveConfig,
    rotateVaultKey: actions.rotateVaultKey,
    pushToR2: pushWrapped.pushToR2,
    copy,
  };
}

export function apply(ctx: Context): void {
  const face = createR2Face(ctx["model.podcast-r2"]);
  ctx.slots.inject("podcast.host", () =>
    ctx.slots.register(
      {
        name: "podcast.host",
        id: "podcast-r2",
        locale: "podcast-r2",
        inject: () => face,
      },
      R2HostPanel,
    ),
  );
}
