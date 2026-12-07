import { checkCommandSchemas, checkCommandsOffline, start } from "@pol/app-kit/testing";
import { utf8 } from "@pol/zu";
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
