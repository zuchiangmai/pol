import { cell } from "@pol/app-kit";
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

test("podcast-r2 status and push wait for cold-start domain.podcast hydration and stay bounded offline", async () => {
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
      const realPauseClock = {
        ...ctx.clock,
        pause: (ms = 0): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, ms)),
      };
      r2App.apply(Object.assign(ctx, { clock: realPauseClock }));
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
  await model.saveConfig({
    endpoint: "https://acct.r2.cloudflarestorage.com",
    region: "auto",
    bucket: "zuchiangmai-pod",
    accessKeyId: "AKIA123",
    secretAccessKey: "SECRET456",
    publicBaseUrl: "https://pod.zuchiangmai.com",
    encryptVault: true,
  });
  expect(coldStudio.getSnapshot().loaded).toBe(false);

  const timer = setTimeout(() => {
    coldStudio.set({
      loaded: true,
      show: null,
      drafts: [sampleDraft(draftId, exportCid)],
      episodes: [],
    });
  }, 15);

  const [statusRes, pushRes] = await Promise.all([model.commands.status.run({}), model.commands.push.run({ draftId, dryRun: true })]);
  clearTimeout(timer);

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
  expect(await checkCommandsOffline("podcast-r2", stuckModel.commands, 500)).toEqual([]);
  const stuckStatus = await stuckModel.commands.status.run({});
  expect(stuckStatus.ok).toBe(true);
  if (stuckStatus.ok) {
    expect(stuckStatus.data.podcastConnected).toBe(true);
    expect(stuckStatus.data.draftCount).toBe(0);
  }
  stuckDev.dispose();

  const noPauseStudio = cell<PodcastDomainSnapshot>({ loaded: false, show: null, drafts: [], episodes: [] });
  const noPauseDev = start(
    {
      ...r2App,
      apply(ctx: Parameters<typeof r2App.apply>[0]) {
        (ctx as unknown as { provide(service: string, value: unknown): void }).provide("domain.podcast", { studio: noPauseStudio });
        const clockWithoutPause = {
          now: ctx.clock.now,
          zone: ctx.clock.zone,
          ...(ctx.clock.day ? { day: ctx.clock.day } : {}),
        };
        r2App.apply(Object.assign(ctx, { clock: clockWithoutPause }));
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
  const noPauseModel = noPauseDev.model<PodcastR2Model>("podcast-r2");
  expect(await checkCommandsOffline("podcast-r2", noPauseModel.commands, 500)).toEqual([]);
  const noPauseStatus = await noPauseModel.commands.status.run({});
  expect(noPauseStatus.ok).toBe(true);
  if (noPauseStatus.ok) {
    expect(noPauseStatus.data.podcastConnected).toBe(true);
    expect(noPauseStatus.data.draftCount).toBe(0);
  }
  noPauseDev.dispose();
});
