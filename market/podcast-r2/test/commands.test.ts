import { cell, type Source, unwrapOutcome } from "@pol/app-kit";
import { checkCommandSchemas, checkCommandsOffline, start } from "@pol/app-kit/testing";
import { utf8 } from "@pol/zu";
import type { EpisodeDraft, PodcastDomainSnapshot } from "@pol-market/podcast";
import { expect, test } from "vitest";
import * as r2App from "../src/index.ts";
import type { PodcastR2Model } from "../src/model.ts";

const NOW = Date.UTC(2026, 10, 26, 12, 0, 0);

test("podcast-r2 commands pass schema and offline dead-host checks on cold start", async () => {
  const dev = start(r2App, {
    me: "did:zu:ada",
    city: "did:zu:city",
    residents: ["did:zu:ada"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  const model = dev.model<PodcastR2Model>("podcast-r2");

  expect(checkCommandSchemas("podcast-r2", model.commands)).toEqual([]);
  expect(await checkCommandsOffline("podcast-r2", model.commands)).toEqual([]);

  const st = await model.commands.status.run({});
  expect(st.ok).toBe(true);
  if (st.ok) {
    expect(st.data.configured).toBe(false);
    expect(st.data.podcastConnected).toBe(false);
    expect(st.data.encryptVault).toBe(true);
  }

  const badCfg = await model.commands.configure.run({
    endpoint: "ftp://bad.example",
    accessKeyId: "ak",
    secretAccessKey: "sk",
    publicBaseUrl: "https://pod.zuchiangmai.com",
  });
  expect(badCfg.ok).toBe(false);
  if (!badCfg.ok) {
    expect(badCfg.error.code).toBe("invalid");
    expect(badCfg.error.field).toBe("endpoint");
  }

  const pushBeforeCfg = await model.commands.push.run({ dryRun: true });
  expect(pushBeforeCfg.ok).toBe(false);
  if (!pushBeforeCfg.ok) expect(pushBeforeCfg.error.code).toBe("invalid");

  const configured = await model.commands.configure.run({
    endpoint: "https://acct.r2.cloudflarestorage.com/",
    region: "auto",
    bucket: "zuchiangmai-pod",
    accessKeyId: "AKIA123",
    secretAccessKey: "SECRET456",
    publicBaseUrl: "https://pod.zuchiangmai.com/",
    encryptVault: true,
  });
  expect(configured.ok).toBe(true);
  if (configured.ok) {
    expect(configured.data.configured).toBe(true);
    expect(configured.data.feedUrl).toBe("https://pod.zuchiangmai.com/feed.xml");
  }

  const dry = await model.commands.push.run({
    title: "Cold Start Dry Run",
    episodeNumber: 3,
    audioBytes: utf8("RIFF_DRY_RUN"),
    audioMime: "audio/wav",
    durationSec: 42,
    dryRun: true,
  });
  expect(dry.ok).toBe(true);
  if (dry.ok) {
    expect(dry.data.uploaded).toBe(false);
    expect(dry.data.feedUrl).toBe("https://pod.zuchiangmai.com/feed.xml");
    expect(dry.data.objectKeys).toContain("feed.xml");
  }

  expect(model.commands.rotateVaultKey.confirm).toBe(true);
  const rotated = await model.commands.rotateVaultKey.run({});
  expect(rotated.ok).toBe(true);
  if (rotated.ok) expect(rotated.data.vaultKeyHex).toHaveLength(64);

  dev.dispose();
});

function sampleDraft(id: string, exportCid: string): EpisodeDraft {
  return {
    v: 2,
    id,
    title: "Hydrated Episode",
    about: "Loaded after pod-r2/config",
    episodeNumber: 7,
    assets: [],
    sessions: [],
    clips: [],
    music: [],
    mutes: [],
    chapters: [],
    export: { format: "wav", stereo: true, lufs: -16, chapters: true, tags: true },
    lastExport: {
      at: NOW,
      format: "wav",
      size: 12,
      durationMs: 42_000,
      lufsTenths: -160,
      peakTenths: -10,
      chapters: 0,
      from: NOW,
      cid: exportCid,
    },
    editedAt: NOW,
    updatedAt: NOW,
  };
}

test("podcast-r2 status and push wait deterministically for domain.podcast hydration under pinned clock and delayed loads", async () => {
  const coldStudio = cell<PodcastDomainSnapshot>({
    loaded: false,
    show: null,
    drafts: [],
    episodes: [],
  });
  const appWithColdPodcast = {
    ...r2App,
    apply(ctx: Parameters<typeof r2App.apply>[0]) {
      (ctx as unknown as { provide(service: string, value: unknown): void }).provide("domain.podcast", { studio: coldStudio });
      r2App.apply(ctx);
    },
  };

  const dev = start(appWithColdPodcast, {
    me: "did:zu:ada",
    city: "did:zu:city",
    residents: ["did:zu:ada"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  const draftId = "draft-cold-1";
  const exportCid = "bafy-cold-master";
  dev.files.set(exportCid, { bytes: utf8("RIFF_COLD_MASTER"), type: "audio/wav", state: "sent" });

  const model = dev.model<PodcastR2Model>("podcast-r2");
  await unwrapOutcome(
    model.commands.configure.run({
      endpoint: "https://acct.r2.cloudflarestorage.com",
      region: "auto",
      bucket: "zuchiangmai-pod",
      accessKeyId: "AKIA123",
      secretAccessKey: "SECRET456",
      publicBaseUrl: "https://pod.zuchiangmai.com",
      encryptVault: true,
    }),
  );
  expect(coldStudio.getSnapshot().loaded).toBe(false);

  const pendingStatus = model.commands.status.run({});
  const pendingPush = model.commands.push.run({ draftId, dryRun: true });

  await new Promise((resolve) => setTimeout(resolve, 260));
  coldStudio.set({
    loaded: true,
    show: null,
    drafts: [sampleDraft(draftId, exportCid)],
    episodes: [],
  });

  const [statusRes, pushRes] = await Promise.all([pendingStatus, pendingPush]);
  expect(statusRes.ok).toBe(true);
  if (statusRes.ok) {
    expect(statusRes.data.podcastConnected).toBe(true);
    expect(statusRes.data.draftCount).toBe(1);
  }
  expect(pushRes.ok).toBe(true);
  if (pushRes.ok) {
    expect(pushRes.data.uploaded).toBe(false);
    expect(pushRes.data.audioUrl).toBe(`https://pod.zuchiangmai.com/episodes/ep-7-${draftId}.wav`);
    expect(pushRes.data.objectKeys).toContain(`episodes/ep-7-${draftId}.wav`);
    expect(pushRes.data.objectKeys).toContain("feed.xml");
  }
  expect(await checkCommandsOffline("podcast-r2", model.commands, 500)).toEqual([]);
  dev.dispose();

  const stuckStudio = cell<PodcastDomainSnapshot>({ loaded: false, show: null, drafts: [], episodes: [] });
  const stuckDev = start(
    {
      ...r2App,
      apply(ctx: Parameters<typeof r2App.apply>[0]) {
        (ctx as unknown as { provide(service: string, value: unknown): void }).provide("domain.podcast", { studio: stuckStudio });
        r2App.apply(ctx);
      },
    },
    {
      me: "did:zu:ada",
      city: "did:zu:city",
      residents: ["did:zu:ada"],
      now: NOW,
      offline: true,
      hangHost: true,
    },
  );
  const stuckModel = stuckDev.model<PodcastR2Model>("podcast-r2");
  const ac = new AbortController();
  const abortedCall = stuckModel.commands.status.run({}, { signal: ac.signal });
  ac.abort();
  const abortedRes = await abortedCall;
  expect(abortedRes.ok).toBe(true);
  if (abortedRes.ok) {
    expect(abortedRes.data.podcastConnected).toBe(true);
    expect(abortedRes.data.draftCount).toBe(0);
  }
  const disposeCall = stuckModel.commands.status.run({});
  stuckDev.dispose();
  const disposedRes = await disposeCall;
  expect(disposedRes.ok).toBe(true);
});

test("swapping domain.podcast studio before loaded unsubscribes the previous barrier immediately", async () => {
  let activeListeners = 0;
  const firstListeners = new Set<() => void>();
  const firstStudio: Source<PodcastDomainSnapshot> = {
    getSnapshot: () => ({ loaded: false, show: null, drafts: [], episodes: [] }),
    subscribe(listener) {
      firstListeners.add(listener);
      activeListeners += 1;
      return () => {
        if (firstListeners.delete(listener)) activeListeners -= 1;
      };
    },
  };
  const secondStudio = cell<PodcastDomainSnapshot>({
    loaded: true,
    show: null,
    drafts: [],
    episodes: [],
  });
  let currentStudio: Source<PodcastDomainSnapshot> = firstStudio;
  const dev = start(
    {
      ...r2App,
      apply(ctx: Parameters<typeof r2App.apply>[0]) {
        Object.defineProperty(ctx, "domain.podcast", {
          configurable: true,
          value: {
            get studio() {
              return currentStudio;
            },
          },
        });
        r2App.apply(ctx);
      },
    },
    {
      me: "did:zu:ada",
      city: "did:zu:city",
      residents: ["did:zu:ada"],
      now: NOW,
      offline: true,
      hangHost: true,
    },
  );
  const model = dev.model<PodcastR2Model>("podcast-r2");
  const firstPending = model.commands.status.run({});
  await Promise.resolve();
  expect(activeListeners).toBe(1);

  currentStudio = secondStudio;
  const secondRes = await model.commands.status.run({});
  expect(secondRes.ok).toBe(true);
  expect(activeListeners).toBe(0);
  const firstRes = await firstPending;
  expect(firstRes.ok).toBe(true);
  dev.dispose();
});

test("closing a Pod while its settings load does not initialize a bucket in the next account", async () => {
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  let saves = 0;
  const dev = start({
    ...r2App,
    apply(ctx: Parameters<typeof r2App.apply>[0]) {
      r2App.apply({
        ...ctx,
        data: {
          ...ctx.data,
          async read() {
            await gate;
            return [];
          },
          async write() {
            saves++;
          },
        },
      });
    },
  });
  const status = dev.model<PodcastR2Model>("podcast-r2").commands.status.run({});
  dev.dispose();
  resume();
  await status;
  expect(saves).toBe(0);
});
